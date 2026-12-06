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

/**
 * mcp-manager 的单服务器 row（`@deepseek-ai/dsh-mcp-manager/server`）。
 *
 * 0.2.3 起的标准形态：每台服务器独占一个 row，config 与 mcp-client 行同形
 * （`serverName` + transport/url/command），但由 manager 注册，因此 Connectors
 * 面板能列出、`mcpManager.list()` 能读到状态。开关在 row 的 `disabled` 上。
 */
export const MCP_SERVER_ROW_PACKAGE = '@deepseek-ai/dsh-mcp-manager/server'

/**
 * mcp-manager 的包名。它把服务器放在一张 `servers` 表里（Settings 写的也是
 * 这张表），再按条目动态挂载 mcp-client 实例——所以那些服务器没有独立的
 * mcp-client 行，只读 mcp-client 行会丢掉 transport / target。
 */
export const MCP_MANAGER_PACKAGE = '@deepseek-ai/dsh-mcp-manager'

/** 由 `@deepseek-ai/dsh-mcp-resources` 注册的共享资源工具。 */
export const SHARED_RESOURCE_TOOLS = [
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
]

/** 工具名前缀：`mcp__<serverName>__<rawName>`。 */
export const PUBLIC_PREFIX = 'mcp__'

/**
 * on-demand 模式在服务器命名空间里注册的加载器裸名。
 * mcp-client 为 `toolLoading: 'on-demand'` 的服务器只注册这一个工具，真实工具由
 * 模型经它按需加载，因此它不参与工具级开关，只作为服务器级开关的掩码目标。
 */
export const LOADER_RAW_NAME = 'load_tools'

/** 从 `mcp__<server>__<tool>` 里取回服务器名的兜底解析。 */
const FALLBACK_PARSE = /^mcp__(.+?)__(.+)$/

/**
 * 读工具清单的两代入口（唯一出处）。
 *
 * DSH 0.2.2 及以前是 `tools.schemas(scope?, toolSet?)`；0.2.3 起工具注册表被
 * root 抽象，`schemas()` / `definitions()` 由 `tools.getAll(scope?)` 取代（返回
 * ToolDefinition，模型需要的 name / description 与 ToolSchema 相同）。
 * 省略 scope 时两者都读全局视图；给 scope 时读该作用域的可见集（已应用 shadowing
 * 与限制），所以调用方拿到的始终是「谁看得见什么」。
 * @param tools 工具服务（可能缺失）。
 * @param scope 可选查看作用域（agent）。
 * @returns 定义数组；两代 API 都不存在或服务缺失时 undefined。
 */
export function readToolDefinitions(tools, scope) {
  if (tools === undefined || tools === null) return undefined
  if (typeof tools.schemas === 'function') return tools.schemas(scope)
  if (typeof tools.getAll === 'function') return tools.getAll(scope)
  return undefined
}

/**
 * 构造目录读取器。
 * @param ctx 插件上下文（经 `ctx.get` 机会式获取 `configEditor` 与 `tools`）。
 * @param log 日志对象（可为 console）。
 * @param extraServers 额外要识别的服务器名（服务器暂时没有工具时也能列出）。
 * @returns {{ serverCatalog: () => Array<{ name: string, transport: string, target: string, tools: string[], toolNames: string[], toolDetails: Array<{ name: string, rawName: string, description: string }>, connected: boolean }> }}
 */
export function createMcpCatalog(ctx, log, extraServers = []) {
  /**
   * 读 `configEditor` 里的 MCP 配置事实，拿到服务器名与连接参数。
   *
   * 两个来源：独立的 mcp-client 行（每个行一台服务器），以及 mcp-manager 的
   * `servers` 表（Settings 编辑的就是它，manager 按条目动态挂载实例，因此没有
   * 独立的 mcp-client 行）。同名时以 mcp-client 行为准——它更具体。
   *
   * 配置读取用 fiber 求值结果优先：`!!js` 表达式在 options.config 里保留为
   * `{ __jsExpr }` 节点，求值结果挂在 `entry.fiber.config` 上（skill-mcp-center
   * 实证的坑）；本目录只读 serverName/transport/url/command 几个字面量字段，
   * 但仍按 fiber 优先、options 兜底，避免未来字段被表达式化时读错。
   * @returns Map<serverName, { name, transport, target, rowId, toolLoading }>
   */
  const configuredServers = () => {
    /** 从一行配置里取目录要用的字段；两个来源的形状在这几项上一致。 */
    const serverFacts = (serverName, raw, rowId) => ({
      name: serverName,
      transport: typeof raw.transport === 'string' ? raw.transport : 'stdio',
      target: typeof raw.url === 'string'
        ? raw.url
        : typeof raw.command === 'string' ? raw.command : '',
      rowId,
      // 配置里的显式声明；运行时还会用加载器是否存在再确认一次。
      toolLoading: raw.toolLoading === 'on-demand' ? 'on-demand' : 'eager',
    })

    /** @type {Map<string, { name: string, transport: string, target: string, rowId: string, toolLoading: string }>} */
    const found = new Map()
    try {
      const editor = ctx.get('configEditor')
      // 不在这里提前 return：extraServers 必须在 configEditor 缺失时也生效。
      if (editor !== undefined) {
        for (const entry of editor.entries()) {
          const pkg = entry?.options?.name
          if (pkg !== MCP_CLIENT_PACKAGE && pkg !== MCP_SERVER_ROW_PACKAGE && pkg !== MCP_MANAGER_PACKAGE) continue
          const raw = entry.fiber?.config ?? entry.options.config
          if (typeof raw !== 'object' || raw === null) continue
          const rowId = typeof entry.options.id === 'string' ? entry.options.id : ''
          // 两种单服务器行同形：mcp-client（兼容形态）与 mcp-manager/server（0.2.3 标准形态）。
          if (pkg === MCP_CLIENT_PACKAGE || pkg === MCP_SERVER_ROW_PACKAGE) {
            const serverName = typeof raw.serverName === 'string' ? raw.serverName : undefined
            if (serverName === undefined || serverName.length === 0) continue
            found.set(serverName, serverFacts(serverName, raw, rowId))
            continue
          }
          // mcp-manager：读它的 servers 表，逐台补充；已有条目由 mcp-client 行决定。
          const servers = raw.servers
          if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) continue
          for (const [serverName, config] of Object.entries(servers)) {
            if (serverName.length === 0) continue
            if (typeof config !== 'object' || config === null) continue
            if (found.has(serverName)) continue
            found.set(serverName, serverFacts(serverName, config, rowId))
          }
        }
      }
    } catch (error) {
      // configEditor 可能因版本差异或 profile 状态不可用；列不出服务器并不
      // 妨碍已连接服务器的开关，所以只记一次调试日志，不放大成故障。
      log?.debug?.(`mcp-skills-controller: configEditor unavailable: ${String(error?.message ?? error)}`)
    }
    for (const serverName of extraServers) {
      if (found.has(serverName)) continue
      found.set(serverName, {
        name: serverName,
        transport: 'unknown',
        target: '',
        rowId: '',
        toolLoading: 'eager',
      })
    }
    return found
  }

  /**
   * 读一次全局工具视图：名字 + 描述。
   *
   * DSH 0.2.2 及以前用 `tools.schemas()`；0.2.3 起注册表被 root 抽象，
   * `schemas()` / `definitions()` 由 `getAll()` 取代（返回 ToolDefinition，模型
   * 需要的 name / description 字段与 ToolSchema 相同）。两者都不带 scope 调用
   * 时是全局视图，所以这里只投影名字与描述，不持有 definition 引用。
   *
   * `readable` 表示这次是否真的拿到了清单：工具服务缺失、两代 API 都不存在、
   * 当前部署没有挂 root（0.2.3 的 `TOOL_REGISTRY_UNAVAILABLE`）或读取抛错都是 false。
   * 目录、掩码与设置页共用这一次读数。
   * @returns {{ names: string[], descriptions: Map<string, string>, readable: boolean }}
   */
  const readGlobalTools = () => {
    const tools = ctx.get('tools')
    if (tools === undefined) return { names: [], descriptions: new Map(), readable: false }
    try {
      const definitions = readToolDefinitions(tools)
      if (definitions === undefined) return { names: [], descriptions: new Map(), readable: false }
      const names = []
      const descriptions = new Map()
      for (const definition of definitions) {
        const name = typeof definition?.name === 'string' ? definition.name : undefined
        if (name === undefined) continue
        names.push(name)
        descriptions.set(name, typeof definition.description === 'string' ? definition.description : '')
      }
      return { names, descriptions, readable: true }
    } catch (error) {
      // 0.2.3 起没有挂 root 时 getAll() 会抛 TOOL_REGISTRY_UNAVAILABLE。
      log?.warn?.(`mcp-skills-controller: cannot read global tool schemas: ${String(error?.message ?? error)}`)
      return { names: [], descriptions: new Map(), readable: false }
    }
  }

  /**
   * 从全局工具视图里按服务器归组 MCP 工具。
   *
   * 优先用 configEditor 给的名字做前缀匹配（服务器名本身可能含 `__`），
   * 再用 `mcp__<server>__<tool>` 兜底解析没匹配上的名字。
   * @param configured 调用方已读的 configEditor 目录（复用，避免重复读 entries）。
   * @param toolView 调用方已读的全局工具视图（名字与描述）。
   * @returns Map<serverName, 公开工具名列表>
   */
  const toolsByServer = (configured, toolView) => {
    /** @type {Map<string, string[]>} */
    const grouped = new Map()
    if (toolView.names.length === 0) return grouped
    const known = [...(configured ?? configuredServers()).keys()].sort((left, right) => right.length - left.length)
    const push = (server, toolName) => {
      const list = grouped.get(server)
      if (list === undefined) grouped.set(server, [toolName])
      else list.push(toolName)
    }
    for (const toolName of toolView.names) {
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
   * 读一遍 mcp-manager 的服务器状态（机会式）。
   *
   * on-demand 服务器的工具不进全局注册表，`status.toolCount` 是加载器挂起的
   * 工具数量（即该服务器实际提供多少把工具），是「按需加载 · N 个工具」的唯一
   * 无副作用来源。服务缺失或读取失败时返回空 Map，界面退化为只显示「按需加载」。
   * @returns Map<serverName, status>
   */
  const managedStatuses = () => {
    const manager = ctx.get('mcpManager')
    if (manager === undefined || typeof manager.list !== 'function') return new Map()
    try {
      return new Map(manager.list().map((view) => [view.name, view.status]))
    } catch (error) {
      log?.debug?.(`mcp-skills-controller: mcpManager.list unavailable: ${String(error?.message ?? error)}`)
      return new Map()
    }
  }

  /**
   * 当前进程里可开关的 MCP 服务器：已配置的行 ∪ 当前有工具的服务器。
   *
   * 每行额外带出注入方式：
   *   - `toolLoading`：`'eager'` 或 `'on-demand'`；
   *   - `loaderTool`：on-demand 服务器只注册的加载器全名（工具级开关不碰它）；
   *   - `offeredTools`：on-demand 服务器实际提供的工具数量（拿不到时 undefined）。
   * @returns 按名字排序的服务器目录。
   */
  const serverCatalog = () => {
    const configured = configuredServers()
    const toolView = readGlobalTools()
    const grouped = toolsByServer(configured, toolView)
    const statuses = managedStatuses()
    const names = new Set([...configured.keys(), ...grouped.keys()])
    return [...names].sort((left, right) => left.localeCompare(right)).map((serverName) => {
      const row = configured.get(serverName)
      const groupedTools = grouped.get(serverName) ?? []
      // 强判据：全局只剩一个名字，且它就是加载器名。on-demand 的真实工具不会
      // 出现在全局注册表，配置里显式声明则用于服务器尚未连上时的兜底。
      const onlyLoader = groupedTools.length === 1
        && stripServerPrefix(groupedTools[0], serverName) === LOADER_RAW_NAME
      const toolLoading = row?.toolLoading === 'on-demand' || onlyLoader ? 'on-demand' : 'eager'
      const loaderTool = toolLoading === 'on-demand'
        ? groupedTools.find((toolName) => stripServerPrefix(toolName, serverName) === LOADER_RAW_NAME)
        : undefined
      // 加载器不属于「可开关的工具」：它由服务器级决策整体控制。真实工具
      // （on-demand 下为空）才是工具级开关的目标。
      const tools = loaderTool === undefined
        ? groupedTools
        : groupedTools.filter((toolName) => toolName !== loaderTool)
      const status = statuses.get(serverName)
      const offeredTools = toolLoading === 'on-demand' && status?.state === 'connected'
        && typeof status.toolCount === 'number'
        ? status.toolCount
        : undefined
      return {
        name: serverName,
        transport: row?.transport ?? 'unknown',
        target: row?.target ?? '',
        // tools 是掩码要用的公开全名（mcp__<server>__<tool>）；toolNames 与
        // toolDetails 是设置页展开区给人看的裸工具名与描述，不参与决策。
        tools,
        toolNames: tools.map((toolName) => stripServerPrefix(toolName, serverName)),
        toolDetails: tools.map((toolName) => ({
          name: toolName,
          rawName: stripServerPrefix(toolName, serverName),
          description: toolView.descriptions.get(toolName) ?? '',
        })),
        connected: grouped.has(serverName),
        toolLoading,
        loaderTool,
        offeredTools,
      }
    })
  }

  /**
   * 当前部署能否读到 MCP 工具清单。
   *
   * 两种读不到：读取本身失败；或读到的是「模型表层」——例如把 PTC root 挂到
   * 全局的部署只暴露 `run_code`，此时 mcp-manager 报告有工具、清单里却没有任何
   * `mcp__` 名字。全部服务器都没连上时清单为空是正常的，不判为不可读。
   * 不可读意味着没有工具名可展开 deny：工具级与服务器级控制都无法生效。
   * @returns 清单是否可用。
   */
  const toolsReadable = () => {
    const view = readGlobalTools()
    if (!view.readable) return false
    if (view.names.some((name) => name.startsWith(PUBLIC_PREFIX))) return true
    for (const status of managedStatuses().values()) {
      if (status?.state === 'connected' && typeof status.toolCount === 'number' && status.toolCount > 0) {
        return false
      }
    }
    return true
  }

  return { serverCatalog, toolsReadable }
}

/** 去掉 `mcp__<server>__` 前缀；解析不出（例如兜底分组）时保留原名。 */
function stripServerPrefix(toolName, serverName) {
  const prefix = `${PUBLIC_PREFIX}${serverName}__`
  return toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName
}
