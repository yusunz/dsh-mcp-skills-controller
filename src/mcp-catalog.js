/**
 * MCP 服务器目录：进程里「可开关」的服务器清单。
 *
 * MCP 服务器在 profile 里是进程级的：`@deepseek-ai/dsh-mcp-client` 每行连一个
 * 服务器，并把 `mcp__<serverName>__<tool>` 注册到全局工具层。目录来自两个事实源：
 *   1. `configEditor.entries()` 里的 MCP 行——即使服务器一个工具都没连上也能列出，
 *      用户可以预先关掉；
 *   2. 全局工具名按服务器前缀分组——反映当前真实连接与工具集合。
 * 两者取并集；configEditor 缺失时退回纯前缀推断（与 mcp-toggles 同款兜底）。
 *
 * @module mcp-catalog
 */

/** mcp-client 的包名：`configEditor.entries()` 里它就是 MCP 行。 */
export const MCP_CLIENT_PACKAGE = '@deepseek-ai/dsh-mcp-client'

/** 由 `@deepseek-ai/dsh-mcp-resources` 注册的共享资源工具。 */
export const SHARED_RESOURCE_TOOLS = [
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
]

/** 工具名前缀：`mcp__<serverName>__<rawName>`。 */
export const PUBLIC_PREFIX = 'mcp__'

/** 从 `mcp__<server>__<tool>` 里取回服务器名的兜底解析。 */
const FALLBACK_PARSE = /^mcp__(.+?)__(.+)$/

/**
 * 构造目录读取器。
 * @param ctx 插件上下文（经 `ctx.get` 机会式获取 `configEditor` 与 `tools`）。
 * @param log 日志对象（可为 console）。
 * @param extraServers 额外要识别的服务器名（服务器暂时没有工具时也能列出）。
 * @returns {{ serverCatalog: () => Array<{ name: string, transport: string, target: string, tools: string[], toolNames: string[], connected: boolean }> }}
 */
export function createMcpCatalog(ctx, log, extraServers = []) {
  /**
   * 读 `configEditor` 里所有 MCP 行，拿到 serverName 与连接参数事实。
   *
   * 配置读取用 fiber 求值结果优先：`!!js` 表达式在 options.config 里保留为
   * `{ __jsExpr }` 节点，求值结果挂在 `entry.fiber.config` 上（skill-mcp-center
   * 实证的坑）；本目录只读 serverName/transport/url/command 几个字面量字段，
   * 但仍按 fiber 优先、options 兜底，避免未来字段被表达式化时读错。
   * @returns Map<serverName, { name, transport, target, rowId }>
   */
  const configuredServers = () => {
    /** @type {Map<string, { name: string, transport: string, target: string, rowId: string }>} */
    const found = new Map()
    try {
      const editor = ctx.get('configEditor')
      // 不在这里提前 return：extraServers 必须在 configEditor 缺失时也生效。
      if (editor !== undefined) {
        for (const entry of editor.entries()) {
          if (entry?.options?.name !== MCP_CLIENT_PACKAGE) continue
          const raw = entry.fiber?.config ?? entry.options.config
          if (typeof raw !== 'object' || raw === null) continue
          const serverName = typeof raw.serverName === 'string' ? raw.serverName : undefined
          if (serverName === undefined || serverName.length === 0) continue
          found.set(serverName, {
            name: serverName,
            transport: typeof raw.transport === 'string' ? raw.transport : 'stdio',
            target: typeof raw.url === 'string'
              ? raw.url
              : typeof raw.command === 'string' ? raw.command : '',
            rowId: typeof entry.options.id === 'string' ? entry.options.id : '',
          })
        }
      }
    } catch (error) {
      // configEditor 可能因版本差异或 profile 状态不可用；列不出服务器并不
      // 妨碍已连接服务器的开关，所以只记一次调试日志，不放大成故障。
      log?.debug?.(`mcp-skills-controller: configEditor unavailable: ${String(error?.message ?? error)}`)
    }
    for (const serverName of extraServers) {
      if (found.has(serverName)) continue
      found.set(serverName, { name: serverName, transport: 'unknown', target: '', rowId: '' })
    }
    return found
  }

  /**
   * 从全局工具视图里按服务器归组 MCP 工具。
   *
   * 优先用 configEditor 给的名字做前缀匹配（服务器名本身可能含 `__`），
   * 再用 `mcp__<server>__<tool>` 兜底解析没匹配上的名字。
   * @param configured 调用方已读的 configEditor 目录（复用，避免重复读 entries）。
   * @returns Map<serverName, 公开工具名列表>
   */
  const toolsByServer = (configured) => {
    /** @type {Map<string, string[]>} */
    const grouped = new Map()
    const tools = ctx.get('tools')
    if (tools === undefined) return grouped
    let names = []
    try {
      names = tools.schemas().map((schema) => schema.name)
    } catch (error) {
      log?.warn?.(`mcp-skills-controller: cannot read global tool schemas: ${String(error?.message ?? error)}`)
      return grouped
    }
    const known = [...(configured ?? configuredServers()).keys()].sort((left, right) => right.length - left.length)
    const push = (server, toolName) => {
      const list = grouped.get(server)
      if (list === undefined) grouped.set(server, [toolName])
      else list.push(toolName)
    }
    for (const toolName of names) {
      if (!toolName.startsWith(PUBLIC_PREFIX)) continue
      const matched = known.find((server) => toolName.startsWith(`${PUBLIC_PREFIX}${server}__`))
      if (matched !== undefined) {
        push(matched, toolName)
        continue
      }
      const parsed = FALLBACK_PARSE.exec(toolName)
      if (parsed !== null) push(parsed[1], toolName)
    }
    for (const list of grouped.values()) list.sort()
    return grouped
  }

  /**
   * 当前进程里可开关的 MCP 服务器：已配置的行 ∪ 当前有工具的服务器。
   * @returns 按名字排序的服务器目录。
   */
  const serverCatalog = () => {
    const configured = configuredServers()
    const grouped = toolsByServer(configured)
    const names = new Set([...configured.keys(), ...grouped.keys()])
    return [...names].sort((left, right) => left.localeCompare(right)).map((serverName) => {
      const row = configured.get(serverName)
      const tools = grouped.get(serverName) ?? []
      return {
        name: serverName,
        transport: row?.transport ?? 'unknown',
        target: row?.target ?? '',
        // tools 是掩码要用的公开全名（mcp__<server>__<tool>）；toolNames 是
        // 设置页展开区给人看的裸工具名，只做展示，不参与任何决策。
        tools,
        toolNames: tools.map((toolName) => stripServerPrefix(toolName, serverName)),
        connected: grouped.has(serverName),
      }
    })
  }

  return { serverCatalog }
}

/** 去掉 `mcp__<server>__` 前缀；解析不出（例如兜底分组）时保留原名。 */
function stripServerPrefix(toolName, serverName) {
  const prefix = `${PUBLIC_PREFIX}${serverName}__`
  return toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName
}
