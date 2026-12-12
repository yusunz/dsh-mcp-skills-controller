/**
 * dsh-mcp-skills-controller — 宿主半接线。
 *
 * 以「全局持久化默认 + 会话级三态覆盖」统一管理 MCP 服务器与 skills 的注入可见性：
 *   - 状态文件 `$DSH_HOME/dsh-mcp-skills-controller/state.json` 单写者维护（tmp + rename
 *     原子替换，损坏回退「全默认开启」），重启不丢；
 *   - MCP：`agent/created` 时按冻结决策把 `tools.restrict({ deny })` 装到会话作用域
 *     （serial 事件保证首批 prompt 组装前就位）；deny 是展开后的精确工具名。
 *     决策分服务器级与工具级两层：工具级显式值压过服务器级（覆盖式），因此
 *     「服务器关 + 单工具开」也成立；工具级同样创建时定型；
 *   - skills：`agent/created` 时经 `ctx.get('skills')` 注册同名 runtime 遮蔽
 *     （invocation 双 false），最近作用域层无条件胜出，模型 catalog 与 `/`
 *     命令同时消失；
 *   - 子代理：各自有 session id，按自己的覆盖与全局默认计算，不继承父会话；
 *   - 全局默认变更不追溯运行中会话（创建时定型；会话内手动切换仍实时生效）；
 *     resume 视为新的 agent 创建，按当下全局重新定型。
 *
 * 浏览器半（client.js）经 src/rpc.js 的前缀路由读写，不直接触碰状态文件。
 *
 * @module dsh-mcp-skills-controller
 */

import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  clearAllMcpToolsGlobal,
  clearAllMcpToolsSession,
  clearMcpToolsGlobal,
  clearMcpToolsSession,
  setGlobalAll,
  setGlobalEnabled,
  setMcpToolGlobal,
  setMcpToolSession,
  setSessionAll,
  setSessionMode,
} from './src/merge.js'
import { loadStateReport, saveState } from './src/state.js'
import { createCatalogs } from './src/catalogs.js'
import { isProjectSource, skillGroupOf, skillOrigin } from './src/skill-origin.js'
import { isPackedPath } from './src/skill-path.js'
import { createMcpMaskEngine } from './src/masks.js'
import { globalServerOn, globalToolOn, resolveServer, resolveTool } from './src/mcp-effective.js'
import { createSkillShadowEngine } from './src/shadows.js'
import * as views from './src/views.js'
import { openDirectory } from './src/reveal.js'
import { collectOrphans, pruneSessions } from './src/session-gc.js'
import { InvalidArgument, injectTokenMeta, registerRpc } from './src/rpc.js'
import { handleAgentCreated, handlePreStep } from './src/agent-hooks.js'

export const name = 'mcp-skills-controller'
/** webServer 是硬依赖（RPC 路由）；其余服务全部经 ctx.get 机会式获取，缺失降级不崩。 */
export const inject = ['webServer']

/**
 * 解析插件配置（cordis.patch.yml 的 entry config；无静态 schema，保持零依赖）。
 * @param config 原始配置。
 * @returns 归一化后的配置。
 */
export function resolveConfig(config = {}) {
  return {
    /** 全部 MCP 服务器被某会话关闭时，是否连带隐藏共享资源工具。 */
    sharedResourceTools: config.sharedResourceTools !== false,
    /** 额外要识别为 MCP 服务器的名字（服务器暂时没有工具时也能列出）。 */
    extraServers: Array.isArray(config.extraServers)
      ? config.extraServers.filter((name) => typeof name === 'string' && name.length > 0)
      : [],
  }
}

/**
 * 插件入口：装配状态、目录、两个引擎、RPC 路由与事件接线。
 * @param ctx 插件上下文。
 * @param rawConfig 行配置。
 */
export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const log = ctx.logger?.('mcp-skills-controller') ?? console
  // 每次加载生成一枚随机令牌（加密随机源）：这是挡住跨站改写状态的东西。
  const token = randomBytes(32).toString('hex')
  // 权威 state 只在内存持有这一份引用；所有变更经 merge.js 就地修改后统一落盘。
  // 读取时保留恢复报告：损坏文件已备份并回退默认，UI 需要如实提示。
  const stateReport = loadStateReport()
  const state = stateReport.state
  const stateWarning = stateReport.recovered
    ? { recovered: true, ...(stateReport.backupPath === undefined ? {} : { backupPath: stateReport.backupPath }) }
    : undefined
  const persist = () => saveState(state)

  const catalogs = createCatalogs({ ctx, log, config })
  const masks = createMcpMaskEngine({
    ctx,
    log,
    state,
    serverCatalog: catalogs.mcp,
    sharedResourceTools: config.sharedResourceTools,
  })
  const shadows = createSkillShadowEngine({
    ctx,
    log,
    state,
    readCatalog: catalogs.readSkills,
    // pre-step 兜底对账按 agent 作用域读：与 tool-skill 发布 catalog 的口径一致，
    // 也避免启动期走 agentPresets 全量列举（可能等到 loader 稳定）。
    readAgentCatalog: catalogs.readAgentSkills,
  })

  // #region 会话查找与快照

  /** 在线 agent 查找；会话未运行时返回 undefined，掩码/遮蔽在下次创建时装配。 */
  const findAgent = (sessionId) => (ctx.get('agents')?.list?.() ?? [])
    .find((agent) => String(agent.id) === sessionId)

  /**
   * 汇总「仍然存在」的会话 id，三个来源全部取自 DSH 的服务契约：
   *   - `sessions.list()`：在线会话；
   *   - `sessionPersistence.list()`：持久化存储里的会话（归档不删日志，归档会话仍在此列）；
   *   - `workspaceRegistry.list()` 的 `Workspace.sessionIds`：工作区记账槽，
   *     归档会话保留槽位，取消归档时回到原位。
   * 不读 `workspaceRegistry.archivedSessionIds`：它是运行时 getter，未列入服务
   * 契约，DSH 不保证长期保留。
   * 任何只读来源不可用都抛错——存储故障不能被当成会话消失，否则清理会误删。
   */
  const knownSessionIds = async () => {
    const ids = new Set()
    for (const session of ctx.get('sessions')?.list?.() ?? []) {
      const id = session?.header?.id ?? session?.id
      if (typeof id === 'string' && id.length > 0) ids.add(id)
    }
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined || typeof persistence.list !== 'function') {
      throw new Error('sessionPersistence 不可用，无法确认会话是否存在')
    }
    for (const snapshot of await persistence.list()) {
      const id = snapshot?.header?.id
      if (typeof id === 'string' && id.length > 0) ids.add(id)
    }
    const registry = ctx.get('workspaceRegistry')
    if (registry !== undefined) {
      if (typeof registry.list !== 'function') {
        throw new Error('workspaceRegistry.list 不可用，无法确认工作区会话')
      }
      for (const workspace of registry.list()) {
        const sessionIds = workspace?.sessionIds
        if (!Array.isArray(sessionIds)) {
          throw new Error('workspaceRegistry.list().sessionIds 不可用，无法确认工作区会话')
        }
        for (const id of sessionIds) {
          if (typeof id === 'string' && id.length > 0) ids.add(id)
        }
      }
    }
    return ids
  }

  /** 会话级技能目录：只读全局层 + 本会话 preset 层，项目 skill 随 cwd 发现。 */
  const readSessionSkills = (sessionId) => catalogs.skillsFor(findAgent(sessionId))

  /**
   * 在 MCP 目录里按公开全名（`mcp__<server>__<tool>`）找工具归属。
   * 状态里工具键是裸名，所以同时返回 rawName；归属由宿主判定，客户端只传名字。
   */
  const findMcpTool = (catalog, name) => {
    for (const server of catalog) {
      const detail = Array.isArray(server.toolDetails)
        ? server.toolDetails.find((tool) => tool.name === name)
        : undefined
      if (detail !== undefined) return { server: server.name, raw: detail.rawName }
      if (Array.isArray(server.tools) && server.tools.includes(name)) {
        const prefix = `mcp__${server.name}__`
        return { server: server.name, raw: name.startsWith(prefix) ? name.slice(prefix.length) : name }
      }
    }
    return undefined
  }

  /** 目录里的工具 → { fullName, rawName }，供批量写工具层使用。 */
  const mcpToolTargets = (server) => {
    if (Array.isArray(server.toolDetails)) {
      return server.toolDetails.map((tool) => ({ fullName: tool.name, rawName: tool.rawName }))
    }
    return (server.tools ?? []).map((fullName) => {
      const prefix = `mcp__${server.name}__`
      return {
        fullName,
        rawName: fullName.startsWith(prefix) ? fullName.slice(prefix.length) : fullName,
      }
    })
  }

  /**
   * 工具写完后归一：某服务器的全部工具都生效为开、而服务器本身是关的，就提升为
   * 「服务器开 + 清空全部工具例外」——避免「服务器关着逐个打开工具」留下一堆
   * 冗余记录与 ↺。部分工具开仍然是例外，不动。
   * @param scope 'global' | 'session'
   * @returns 是否发生了归一。
   */
  const promoteServerIfAllOn = (scope, sessionId, catalog, serverName) => {
    const server = catalog.find((entry) => entry.name === serverName)
    if (server === undefined) return false
    const targets = mcpToolTargets(server)
    if (targets.length === 0) return false
    const isGlobal = scope === 'global'
    const serverOn = isGlobal
      ? globalServerOn(state, serverName)
      : resolveServer(state, sessionId, serverName)
    if (serverOn) return false
    const allOn = targets.every((tool) => (isGlobal
      ? globalToolOn(state, serverName, tool.rawName)
      : resolveTool(state, sessionId, serverName, tool.rawName, false)))
    if (!allOn) return false
    if (isGlobal) {
      setGlobalEnabled(state, 'mcp', serverName, true)
      clearMcpToolsGlobal(state, serverName)
    } else {
      setSessionMode(state, 'mcp', sessionId, serverName, 'on')
      clearMcpToolsSession(state, sessionId, serverName)
    }
    return true
  }

  /**
   * 工具写完后归一（关闭方向）：某服务器的全部工具都生效为关、而服务器本身是开的，
   * 就收敛为「服务器关 + 清空全部工具例外」。与 promote 对称，避免逐个关闭后留下
   * 一堆 `false` 记录与 ↺。部分工具关仍然是例外，不动。
   * @param scope 'global' | 'session'
   * @returns 是否发生了归一。
   */
  const demoteServerIfAllOff = (scope, sessionId, catalog, serverName) => {
    const server = catalog.find((entry) => entry.name === serverName)
    if (server === undefined) return false
    const targets = mcpToolTargets(server)
    if (targets.length === 0) return false
    const isGlobal = scope === 'global'
    const serverOn = isGlobal
      ? globalServerOn(state, serverName)
      : resolveServer(state, sessionId, serverName)
    if (!serverOn) return false
    const allOff = targets.every((tool) => (isGlobal
      ? !globalToolOn(state, serverName, tool.rawName)
      : !resolveTool(state, sessionId, serverName, tool.rawName, true)))
    if (!allOff) return false
    if (isGlobal) {
      setGlobalEnabled(state, 'mcp', serverName, false)
      clearMcpToolsGlobal(state, serverName)
    } else {
      setSessionMode(state, 'mcp', sessionId, serverName, 'off')
      clearMcpToolsSession(state, sessionId, serverName)
    }
    return true
  }

  /**
   * 加载时归一历史数据：旧状态可能留下「服务器关 + 全部工具开」或
   * 「服务器开 + 全部工具关」。目录为空（服务未就绪）时自然跳过。
   */
  const normalizeAllMcpServers = () => {
    const catalog = catalogs.mcp()
    let changed = false
    const normalizeScope = (scope, sessionId) => {
      for (const server of catalog) {
        if (promoteServerIfAllOn(scope, sessionId, catalog, server.name)) changed = true
        if (demoteServerIfAllOff(scope, sessionId, catalog, server.name)) changed = true
      }
    }
    normalizeScope('global', undefined)
    for (const sessionId of Object.keys(state.mcp.sessions ?? {})) {
      normalizeScope('session', sessionId)
    }
    if (changed) persist()
  }

  // 目录可用时立刻归一一次；不可用（服务未就绪）时留到后续写操作再收敛。
  normalizeAllMcpServers()

  /** MCP 会话快照：目录 + 生效值 + 三态模式。 */
  const mcpSessionPayload = (sessionId) => {
    const agent = findAgent(sessionId)
    const catalog = catalogs.mcp()
    return views.sessionMcpView({
      sessionId,
      catalog,
      decisions: masks.decisionsFor(agent, sessionId, catalog),
      state,
      toolsReadable: catalogs.mcpReadable(),
    })
  }

  /** skills 会话快照：复用调用方已读目录，避免写路径重复冷读。 */
  const skillsSessionPayload = async (sessionId, catalogOverride) => {
    const agent = findAgent(sessionId)
    const catalog = catalogOverride ?? await catalogs.skillsFor(agent)
    return views.sessionSkillsView({
      sessionId,
      catalog,
      decisions: shadows.decisionsFor(agent, sessionId, catalog.skills),
      state,
    })
  }

  /**
   * 会话快照。kind 省略时同时返回 MCP 与 Skills；指定 kind 时只算那一类，
   * 客户端按钮按需请求即可省掉另一半冷读。skillsCatalog 供写路径复用同一份目录。
   */
  const sessionSnapshot = async (sessionId, options = {}) => {
    const kind = options.kind
    let payload
    if (kind === 'mcp') {
      payload = mcpSessionPayload(sessionId)
    } else if (kind === 'skills') {
      payload = await skillsSessionPayload(sessionId, options.skillsCatalog)
    } else {
      payload = {
        ...mcpSessionPayload(sessionId),
        ...(await skillsSessionPayload(sessionId, options.skillsCatalog)),
      }
    }
    return stateWarning === undefined ? payload : { ...payload, stateWarning }
  }

  /** 设置页全局快照：两类目录 + 全局默认值；状态恢复警告如实带出。 */
  const globalSnapshot = async () => {
    const payload = {
      ...views.globalMcpView({
        catalog: catalogs.mcp(),
        state,
        toolsReadable: catalogs.mcpReadable(),
      }),
      ...views.globalSkillsView({ catalog: await catalogs.skillsGlobal(), state }),
    }
    return stateWarning === undefined ? payload : { ...payload, stateWarning }
  }

  // #endregion

  // #region 变更处理（RPC handlers）

  /**
   * 会话变更后对运行中的会话立即重算（未运行的会话下次创建时自然生效）。
   * @param kind 资源种类。
   * @param sessionId 会话 id。
   * @param changes Map<name, 'on'|'off'|'follow'>，只含被切换的项。
   * @param skillsCatalog 调用方已读的技能目录（skills 写路径复用，省一次冷读）。
   */
  const reapply = async (kind, sessionId, changes, skillsCatalog) => {
    const agent = findAgent(sessionId)
    if (agent === undefined) return
    if (kind === 'mcp') masks.applyToAgent(agent, changes)
    else await shadows.applyToAgent(agent, changes, skillsCatalog)
  }

  /**
   * 会话写协议：变更 state → 落盘 → 对运行中的会话立即重算 → 返回同一份快照。
   * skills 写路径由调用方传入已读目录，避免重复冷读。
   */
  const commitSession = async ({ kind, session, mutate, changes, skillsCatalog }) => {
    mutate()
    const persisted = persist()
    await reapply(kind, session, changes, skillsCatalog)
    return { persisted, payload: await sessionSnapshot(session, { kind, skillsCatalog }) }
  }

  /** 全局写协议：变更 state → 落盘 → 两个引擎对账 → 返回全局快照。 */
  const commitGlobal = async (mutate) => {
    mutate()
    const persisted = persist()
    masks.reconcile()
    await shadows.reconcile()
    return { persisted, payload: await globalSnapshot() }
  }

  const handlers = {
    sessionSnapshot,

    /**
     * 单项三态切换。MCP 的 item 可以是服务器名，也可以是工具公开全名
     * （宿主按目录判定归属）；项目级技能忽略全局默认，'on' 即回到默认开。
     */
    sessionSet: async ({ session, kind, item, mode }) => {
      if (kind === 'mcp') {
        const catalog = catalogs.mcp()
        const tool = findMcpTool(catalog, item)
        if (tool !== undefined) {
          // 工具层：状态里按「服务器 → 裸工具名」存，覆盖式语义下压过服务器开关。
          const server = catalog.find((entry) => entry.name === tool.server)
          const targets = server === undefined ? [] : mcpToolTargets(server)
          const serverOn = resolveServer(state, session, tool.server)
          // 这是最后一个未开的工具时，写完后会归一为「服务器开」。
          const willAllOn = mode === 'on' && !serverOn && targets.length > 0
            && targets.every((entry) => (entry.fullName === item
              ? true
              : resolveTool(state, session, tool.server, entry.rawName, serverOn)))
          // 这是最后一个还开着的工具时，写完后会归一为「服务器关」。
          const willAllOff = mode === 'off' && serverOn && targets.length > 0
            && targets.every((entry) => (entry.fullName === item
              ? true
              : !resolveTool(state, session, tool.server, entry.rawName, serverOn)))
          const changes = willAllOn
            ? new Map([
              ...targets.map((entry) => [entry.fullName, 'follow']),
              [tool.server, 'on'],
            ])
            : willAllOff
              ? new Map([
                ...targets.map((entry) => [entry.fullName, 'follow']),
                [tool.server, 'off'],
              ])
              : new Map([[item, mode]])
          return commitSession({
            kind,
            session,
            changes,
            mutate: () => {
              setMcpToolSession(state, session, tool.server, tool.raw, mode)
              promoteServerIfAllOn('session', session, catalog, tool.server)
              demoteServerIfAllOff('session', session, catalog, tool.server)
            },
          })
        }
        const server = catalog.find((entry) => entry.name === item)
        if (server === undefined) {
          throw new InvalidArgument('invalid-item', `未知的 MCP 服务器或工具：${item}`)
        }
        const targets = mcpToolTargets(server)
        // 服务器开关是整组总开关：同时清掉该服务器的工具级例外，点开就是全开。
        return commitSession({
          kind,
          session,
          changes: new Map([
            [item, mode],
            ...targets.map((target) => [target.fullName, 'follow']),
          ]),
          mutate: () => {
            setSessionMode(state, 'mcp', session, item, mode)
            clearMcpToolsSession(state, session, item)
          },
        })
      }
      // skills 写路径只读一次目录：来源判断、立即重算与返回快照共用同一份读数。
      const skillsCatalog = await readSessionSkills(session)
      const row = skillsCatalog?.skills.find((entry) => entry.name === item)
      const project = row !== undefined && isProjectSource(row.source)
      return commitSession({
        kind,
        session,
        changes: new Map([[item, mode]]),
        skillsCatalog,
        mutate: () => setSessionMode(state, 'skills', session, item, mode, { project }),
      })
    },

    /**
     * 整组操作。'follow' = 删除该 kind 该会话全部覆盖并按当下全局重算全部项；
     * 'on'/'off' = 对目录全集逐项写显式覆盖。会话全集包含项目级技能，批量
     * 操作一并包含；项目级技能按自己的默认值（开）做覆盖抑制。
     *
     * MCP 带 `server` 时只作用于该服务器的工具组（写工具层），不碰服务器开关；
     * 省略则是服务器全集，保持原有整组语义。
     */
    sessionAll: async ({ session, kind, mode, server }) => {
      let items
      let projectItems = []
      let skillsCatalog
      if (kind === 'mcp') {
        const catalog = catalogs.mcp()
        if (server !== undefined) {
          const target = catalog.find((entry) => entry.name === server)
          if (target === undefined) {
            throw new InvalidArgument('invalid-server', `未知的 MCP 服务器：${server}`)
          }
          const targets = mcpToolTargets(target)
          const serverOn = resolveServer(state, session, target.name)
          const willAllOn = mode === 'on' && !serverOn && targets.length > 0
          const willAllOff = mode === 'off' && serverOn && targets.length > 0
          return commitSession({
            kind,
            session,
            changes: willAllOn
              ? new Map([
                ...targets.map((tool) => [tool.fullName, 'follow']),
                [target.name, 'on'],
              ])
              : willAllOff
                ? new Map([
                  ...targets.map((tool) => [tool.fullName, 'follow']),
                  [target.name, 'off'],
                ])
                : new Map(targets.map((tool) => [tool.fullName, mode])),
            mutate: () => {
              for (const tool of targets) {
                setMcpToolSession(state, session, target.name, tool.rawName, mode)
              }
              promoteServerIfAllOn('session', session, catalog, target.name)
              demoteServerIfAllOff('session', session, catalog, target.name)
            },
          })
        }
        items = catalog.map((entry) => entry.name)
        const toolNames = catalog.flatMap((entry) => mcpToolTargets(entry).map((tool) => tool.fullName))
        // 服务器全集批量也是整组重置：清掉全部工具级例外，冻结表里的工具项一起跟随。
        return commitSession({
          kind,
          session,
          changes: new Map([
            ...items.map((name) => [name, mode]),
            ...toolNames.map((name) => [name, 'follow']),
          ]),
          mutate: () => {
            setSessionAll(state, 'mcp', session, mode, items)
            clearAllMcpToolsSession(state, session)
          },
        })
      } else {
        skillsCatalog = await readSessionSkills(session)
        items = skillsCatalog.skills.map((row) => row.name)
        projectItems = skillsCatalog.skills
          .filter((row) => isProjectSource(row.source))
          .map((row) => row.name)
      }
      return commitSession({
        kind,
        session,
        changes: new Map(items.map((name) => [name, mode])),
        skillsCatalog,
        mutate: () => setSessionAll(state, kind, session, mode, items, { projectItems }),
      })
    },

    globalSnapshot,

    /**
     * 全局单项开关。服务器层「开」= 删除显式记录回到未记录态（默认开）；
     * 工具层用三态（mode：on / off / follow），因为它的默认值取决于服务器。
     * 随后重算全部在线会话：已开始会话因冻结决策表不动（不追溯），空白会话
     * （新会话页背后的提前创建 agent）实时跟随新默认。
     */
    globalSet: async ({ kind, item, enabled, mode }) => {
      if (kind === 'mcp') {
        const catalog = catalogs.mcp()
        const tool = findMcpTool(catalog, item)
        if (tool !== undefined) {
          const nextMode = mode ?? (enabled === true ? 'on' : 'off')
          return commitGlobal(() => {
            setMcpToolGlobal(state, tool.server, tool.raw, nextMode)
            promoteServerIfAllOn('global', undefined, catalog, tool.server)
            demoteServerIfAllOff('global', undefined, catalog, tool.server)
          })
        }
        const server = catalog.find((entry) => entry.name === item)
        if (server === undefined) {
          throw new InvalidArgument('invalid-item', `未知的 MCP 服务器或工具：${item}`)
        }
        // 服务器开关是整组总开关：同时清掉该服务器的工具级例外，点开就是全开。
        return commitGlobal(() => {
          setGlobalEnabled(state, 'mcp', item, enabled)
          clearMcpToolsGlobal(state, item)
        })
      }
      return commitGlobal(() => setGlobalEnabled(state, kind, item, enabled))
    },

    /**
     * 全局整组开关；重算语义同 globalSet。项目级技能不在全局目录里。
     * group 省略 = 全部 skills；指定时只作用于该展示分组（user / plugin /
     * preset / other），由宿主按 source 分类挑选，客户端不传名字列表。
     * MCP 带 `server` 时只作用于该服务器的工具组（写工具层）。
     */
    globalAll: async ({ kind, enabled, group, server, mode }) => {
      let items
      if (kind === 'mcp') {
        const catalog = catalogs.mcp()
        if (server !== undefined) {
          const target = catalog.find((entry) => entry.name === server)
          if (target === undefined) {
            throw new InvalidArgument('invalid-server', `未知的 MCP 服务器：${server}`)
          }
          const targets = mcpToolTargets(target)
          const nextMode = mode ?? (enabled === true ? 'on' : 'off')
          // 工具组「全部开」写成显式 true：覆盖式语义下它要能突破服务器关。
          return commitGlobal(() => {
            for (const tool of targets) {
              setMcpToolGlobal(state, target.name, tool.rawName, nextMode)
            }
            promoteServerIfAllOn('global', undefined, catalog, target.name)
            demoteServerIfAllOff('global', undefined, catalog, target.name)
          })
        }
        items = catalog.map((entry) => entry.name)
        // 服务器全集批量同样清掉工具例外，避免「全部关」后仍有工具可见。
        return commitGlobal(() => {
          setGlobalAll(state, 'mcp', enabled, items)
          clearAllMcpToolsGlobal(state)
        })
      } else {
        const catalog = await catalogs.skillsGlobal()
        items = catalog.skills
          .filter((row) => !isProjectSource(row.source))
          .filter((row) => group === undefined
            || skillGroupOf(skillOrigin(row.source).origin) === group)
          .map((row) => row.name)
      }
      return commitGlobal(() => setGlobalAll(state, kind, enabled, items))
    },

    /**
     * 只读诊断：定位「界面显示开启、模型却看不到工具」这类问题。
     * 返回在线 agent、目录、该会话实际可见的 MCP 工具名与已装掩码信息。
     */
    diagnose: async ({ session }) => {
      const agent = findAgent(session)
      const catalog = catalogs.mcp()
      return {
        session,
        liveAgents: (ctx.get('agents')?.list?.() ?? []).map((entry) => String(entry.id)),
        servers: catalog.map((server) => ({ name: server.name, tools: server.tools.length })),
        ...masks.debugFor(agent, session, catalog),
      }
    },

    /**
     * 只读预览：列出状态里已经不存在于任何会话来源的会话覆盖。
     * 只返回摘要，不返回会话内容；确认后走 cleanOrphanSessions。
     */
    orphanSessions: async () => {
      const known = await knownSessionIds()
      return { orphans: collectOrphans(state, known) }
    },

    /**
     * 清理孤立会话覆盖：重新确认存在性后删除两层会话行并落盘。
     * 删除的都不是在线/归档/存档中的会话；返回删除清单与最新全局快照。
     */
    cleanOrphanSessions: async () => {
      const known = await knownSessionIds()
      const orphans = collectOrphans(state, known)
      const removed = orphans.length === 0
        ? []
        : pruneSessions(state, orphans.map((row) => row.session))
      const persisted = removed.length === 0 ? true : persist()
      return { removed, persisted, payload: await globalSnapshot() }
    },

    /**
     * 「查看所在目录」：只接收技能名，指令文件位置由宿主目录解析——浏览器半
     * 不能把任意路径交给系统打开，否则 RPC 会变成一条任意路径启动器。
     * 目录不可用时返回 revealed:false + reason，让 UI 显示具体原因。
     */
    revealSkill: async ({ item }) => {
      const row = await catalogs.skillByName(item)
      if (row === undefined) return { revealed: false, reason: 'unknown-skill' }
      // 虚拟技能（由 provider 直接注册、没有指令文件）没有可打开的目录。
      if (typeof row.path !== 'string' || row.path.length === 0) {
        return { revealed: false, reason: 'no-path' }
      }
      // 打包在 app.asar 内的技能：ctx.fs 能读，但文件管理器进不去归档。
      if (isPackedPath(row.path)) return { revealed: false, reason: 'packed' }
      const directory = dirname(row.path)
      if (!existsSync(directory)) return { revealed: false, reason: 'missing-directory' }
      await openDirectory(directory)
      return { revealed: true }
    },
  }

  // #endregion

  // #region 接线

  // RPC 路由 + 页面令牌 meta 注入。
  ctx.effect(() => registerRpc(ctx, { token, log, handlers }), 'mcp-skills-controller: routes')
  ctx.effect(() => ctx.webServer.tapIndex((html) => injectTokenMeta(html, token)), 'mcp-skills-controller: token meta')

  // 新会话（含子代理）：只对刚创建的 agent 安装，避免每次创建都全量扫描已有会话。
  // serial 监听器 await 完成后首批 prompt 才组装；监听器绝不 reject——serial
  // agent/created 监听器失败会回滚会话创建。异常处理集中在 handleAgentCreated。
  ctx.on('agent/created', (payload) => handleAgentCreated({ masks, shadows, log }, payload))

  // 每个模型步骤前的兜底对账：`agent/created` 可能早于 skill provider 注册而读空
  // 目录，首个 pre-step 会发布全量目录。本监听器在 next() 之前补装遮蔽，而
  // tool-skill 的目录发布在 next() 之后，因此首个请求看到的就是遮蔽后的目录。
  // 只对未完成/缺失记录的会话读一次，绝不 reject 步骤。
  ctx.on('agent/pre-step', (payload, next) => handlePreStep({ shadows, log }, payload, next))

  // 会话销毁：掩码/遮蔽已随 agent 作用域销毁，这里丢弃登记与冻结决策表。
  ctx.on('agent/disposed', (payload) => {
    const agent = payload?.agent
    if (agent === undefined) return
    masks.clearSession(String(agent.id))
    shadows.clearSession(String(agent.id))
  })

  // 工具集合变化（服务器重连、工具列表更新）：先归一历史数据，再按冻结决策
  // 重算 deny 展开，指纹挡住自激。
  ctx.on('tools/change', () => {
    normalizeAllMcpServers()
    masks.reconcile()
  })

  // 技能目录变化（provider 注册/注销、preset 装载）：重置兜底次数后重算差量，
  // 指纹挡住自激。重算可能被启动期慢读拖住，pre-step 的兜底对账会先补上。
  ctx.on('skills/change', () => {
    shadows.noteSkillsChanged()
    shadows.reconcile()
  })

  // 插件加载时的存量会话补装；卸载时只清本代装过的记录（下一代接手共享登记表）。
  ctx.effect(() => {
    masks.reconcile()
    shadows.reconcile()
    return () => {
      masks.disposeMine()
      shadows.disposeMine()
    }
  }, 'mcp-skills-controller: initial reconcile')

  // #endregion
}
