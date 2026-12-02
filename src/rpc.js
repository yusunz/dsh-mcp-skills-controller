/**
 * RPC 路由：浏览器半访问宿主半的唯一通道。
 *
 * 安全模式与 mcp-toggles 一致（rc.5 桌面版实证）：`webServer.register({ kind:
 * 'prefix' })` 挂前缀路由；每次加载生成随机令牌，经 `webServer.tapIndex` 注入页面
 * meta，客户端回传令牌头才允许改状态；另做同源（sec-fetch-site）与 Origin 校验。
 * 令牌在进程内存中，重启即换，浏览器半从 meta 或 /token 兜底路由获取。
 *
 * 本模块只做 HTTP 管道（鉴权、读体、参数校验、响应信封），业务回调由 index.js
 * 以 `handlers` 注入；快照与变更的形状契约见 client.js 的 api() 注释。
 *
 * @module rpc
 */

/** API 前缀（与客户端半的常量保持一致）。 */
export const API_PREFIX = '/mcp-skills-controller/api'

/** 页面 meta 名：客户端据此拿到同源令牌。 */
export const TOKEN_META_NAME = 'dsh-mcp-skills-controller'

/** 请求头名。 */
export const TOKEN_HEADER = 'x-mcp-skills-controller-token'

/** 请求体上限。 */
const MAX_BODY_BYTES = 32 * 1024

/** 支持的资源种类（与 src/merge.js 的 KINDS 对齐，这里独立列出避免跨层依赖）。 */
const KINDS = ['mcp', 'skills']

/** 会话覆盖三态的合法值。 */
const MODES = ['on', 'off', 'follow']

/** 全局 skills 分组的合法值（项目级不进入全局面板）。 */
const GROUPS = ['user', 'plugin', 'preset', 'other']

/**
 * 参数校验失败时抛出带 code 的错误，路由层统一转 400 信封。
 * handlers（index.js）也复用它：宿主按目录判定 item 归属，未知名字要在
 * 业务层拒绝，不能静默写进状态。
 */
export class InvalidArgument extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/**
 * 创建并注册 RPC 路由。
 * @param ctx 插件上下文（须注入 webServer）。
 * @param params.token 本代模块的访问令牌。
 * @param params.log 日志对象。
 * @param params.handlers 业务回调（见模块注释），全部异步安全。
 * @returns Cordis disposer，由调用方包进 ctx.effect。
 */
export function registerRpc(ctx, { token, log, handlers }) {
  const sendJson = (res, status, body) => {
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(payload),
    })
    res.end(payload)
  }

  const readBody = async (req) => {
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      total += chunk.length
      if (total > MAX_BODY_BYTES) throw new InvalidArgument('body-too-large', '请求体过大')
      chunks.push(chunk)
    }
    if (chunks.length === 0) return {}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }

  /** 同源 + 令牌校验。 */
  const authorize = (req) => {
    if (req.headers[TOKEN_HEADER] !== token) return false
    const site = req.headers['sec-fetch-site']
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return false
    const origin = req.headers.origin
    if (origin !== undefined) {
      try {
        if (new URL(origin).origin !== ctx.webServer.getOrigin()) return false
      } catch {
        return false
      }
    }
    return true
  }

  /** 参数校验失败时抛出带 code 的错误，路由层统一转 400 信封。 */
  const requireSession = (value) => {
    if (typeof value !== 'string' || value.length === 0) {
      throw new InvalidArgument('missing-session', '缺少会话 id')
    }
    return value
  }

  const requireKind = (value) => {
    if (!KINDS.includes(value)) {
      throw new InvalidArgument('invalid-kind', "kind 必须是 'mcp' 或 'skills'")
    }
    return value
  }

  const requireItem = (value) => {
    if (typeof value !== 'string' || value.length === 0) {
      throw new InvalidArgument('invalid-item', 'item 必须是非空字符串')
    }
    return value
  }

  const requireMode = (value) => {
    if (!MODES.includes(value)) {
      throw new InvalidArgument('invalid-mode', "mode 必须是 'on'、'off' 或 'follow'")
    }
    return value
  }

  const requireEnabled = (value) => {
    if (typeof value !== 'boolean') {
      throw new InvalidArgument('invalid-enabled', 'enabled 必须是布尔值')
    }
    return value
  }

  const requireGroup = (value) => {
    if (!GROUPS.includes(value)) {
      throw new InvalidArgument('invalid-group', "group 必须是 'user'、'plugin'、'preset' 或 'other'")
    }
    return value
  }

  /** 可选服务器名（MCP 工具组批量）：省略表示整个服务器全集。 */
  const requireOptionalServer = (value) => {
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'string' || value.length === 0) {
      throw new InvalidArgument('invalid-server', 'server 必须是非空字符串')
    }
    return value
  }

  return ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', ctx.webServer.getOrigin())
      const route = url.pathname.slice(API_PREFIX.length) || '/'

      // 页面早于插件加载时，客户端从 meta 拿令牌失败，退回这条兜底路由。
      if (route === '/token' && req.method === 'GET') {
        return sendJson(res, 200, { token })
      }
      if (!authorize(req)) {
        return sendJson(res, 403, { ok: false, error: { code: 'forbidden', message: '未授权' } })
      }

      try {
        if (route === '/state' && req.method === 'GET') {
          const sessionId = requireSession(url.searchParams.get('session'))
          // kind 可选：指定时只返回那一类快照，客户端按钮可省掉另一半冷读。
          const kindParam = url.searchParams.get('kind')
          const kind = kindParam === null ? undefined : requireKind(kindParam)
          const payload = await handlers.sessionSnapshot(sessionId, kind === undefined ? {} : { kind })
          return sendJson(res, 200, { ok: true, ...payload })
        }

        if (route === '/session/set' && req.method === 'POST') {
          const body = await readBody(req)
          const args = {
            session: requireSession(body.session),
            kind: requireKind(body.kind),
            item: requireItem(body.item),
            mode: requireMode(body.mode),
          }
          const { persisted, payload } = await handlers.sessionSet(args)
          return sendJson(res, 200, { ok: true, persisted, ...payload })
        }

        if (route === '/session/all' && req.method === 'POST') {
          const body = await readBody(req)
          const args = {
            session: requireSession(body.session),
            kind: requireKind(body.kind),
            mode: requireMode(body.mode),
          }
          // server 只用于 MCP：限定「只对该服务器的工具组批处理」，省略即服务器全集。
          const server = requireOptionalServer(body.server)
          if (server !== undefined) {
            if (args.kind !== 'mcp') throw new InvalidArgument('invalid-server', 'server 仅适用于 mcp')
            args.server = server
          }
          const { persisted, payload } = await handlers.sessionAll(args)
          return sendJson(res, 200, { ok: true, persisted, ...payload })
        }

        if (route === '/global' && req.method === 'GET') {
          const payload = await handlers.globalSnapshot()
          return sendJson(res, 200, { ok: true, ...payload })
        }

        if (route === '/global/set' && req.method === 'POST') {
          const body = await readBody(req)
          const args = {
            kind: requireKind(body.kind),
            item: requireItem(body.item),
          }
          // 工具层要三态（含「恢复跟随」），服务器层仍是布尔；两者互斥。
          if (body.mode !== undefined) {
            if (args.kind !== 'mcp') {
              throw new InvalidArgument('invalid-mode', 'mode 仅适用于 mcp 工具')
            }
            args.mode = requireMode(body.mode)
          } else {
            args.enabled = requireEnabled(body.enabled)
          }
          const { persisted, payload } = await handlers.globalSet(args)
          return sendJson(res, 200, { ok: true, persisted, ...payload })
        }

        if (route === '/global/all' && req.method === 'POST') {
          const body = await readBody(req)
          const args = { kind: requireKind(body.kind) }
          const server = requireOptionalServer(body.server)
          // 工具组要支持「全部恢复跟随」，用 mode；服务器全集仍用布尔 enabled。
          if (body.mode !== undefined) {
            if (args.kind !== 'mcp' || server === undefined) {
              throw new InvalidArgument('invalid-mode', 'mode 仅适用于 mcp 工具组（需带 server）')
            }
            args.mode = requireMode(body.mode)
          } else {
            args.enabled = requireEnabled(body.enabled)
          }
          if (server !== undefined) {
            if (args.kind !== 'mcp') throw new InvalidArgument('invalid-server', 'server 仅适用于 mcp')
            args.server = server
          }
          // group 只用于 skills；MCP 没有分组概念，带上就直接拒绝，避免静默忽略。
          if (body.group !== undefined) {
            if (args.kind !== 'skills') {
              throw new InvalidArgument('invalid-group', 'group 仅适用于 skills')
            }
            args.group = requireGroup(body.group)
          }
          const { persisted, payload } = await handlers.globalAll(args)
          return sendJson(res, 200, { ok: true, persisted, ...payload })
        }

        // 只读诊断：不改状态，只回传 agent 可见工具与掩码信息。
        if (route === '/diagnose' && req.method === 'GET') {
          const sessionId = requireSession(url.searchParams.get('session'))
          const payload = await handlers.diagnose({ session: sessionId })
          return sendJson(res, 200, { ok: true, ...payload })
        }

        // 孤立会话覆盖：先只读预览，确认后再清理；清理路径会重新校验会话存在性。
        if (route === '/maintenance/orphans' && req.method === 'GET') {
          const payload = await handlers.orphanSessions()
          return sendJson(res, 200, { ok: true, ...payload })
        }
        if (route === '/maintenance/orphans/clean' && req.method === 'POST') {
          const { removed, persisted, payload } = await handlers.cleanOrphanSessions()
          return sendJson(res, 200, { ok: true, removed, persisted, ...payload })
        }

        // 「查看所在目录」：只传技能名，路径由宿主从技能目录解析；不接受客户端路径。
        if (route === '/skills/reveal' && req.method === 'POST') {
          const body = await readBody(req)
          const result = await handlers.revealSkill({ item: requireItem(body.item) })
          return sendJson(res, 200, { ok: true, ...result })
        }

        return sendJson(res, 404, { ok: false, error: { code: 'not-found', message: '未知路由' } })
      } catch (error) {
        if (error instanceof InvalidArgument) {
          return sendJson(res, 400, { ok: false, error: { code: error.code, message: error.message } })
        }
        log?.warn?.(`mcp-skills-controller: rpc ${route} failed: ${String(error?.message ?? error)}`)
        return sendJson(res, 500, { ok: false, error: { code: 'internal', message: String(error?.message ?? error) } })
      }
    },
  })
}

/** 把令牌 meta 注入页面 </head> 前；已有则不重复（与 mcp-toggles 同款幂等注入）。 */
export function injectTokenMeta(html, token) {
  if (html.includes(`name="${TOKEN_META_NAME}"`)) return html
  const meta = `<meta name="${TOKEN_META_NAME}" content="${token}">`
  const head = html.indexOf('</head>')
  return head === -1 ? meta + html : html.slice(0, head) + meta + html.slice(head)
}
