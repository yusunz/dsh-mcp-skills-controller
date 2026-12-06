/**
 * 快照行映射：会话面与设置页共用同一套字段口径。
 *
 * 这里只做「目录行 + 决策表 + state」到可发送 payload 的纯映射，不读目录、
 * 不装掩码。index.js 只负责取目录、算决策和组装外层信封。
 *
 * 分类字段（scope / origin / group）来自 skill-origin；其中只有 scope 影响
 * 控制语义，origin 与 group 仅用于展示。
 *
 * @module views
 */

import { globalServerOn, globalToolMode, globalToolOn } from './mcp-effective.js'
import { mcpToolSessionMode, sessionMode } from './merge.js'
import { skillGroupOf, skillOrigin } from './skill-origin.js'
import { isPackedPath } from './skill-path.js'

/**
 * 服务器的工具行：优先用目录的 `toolDetails`（含描述）；旧目录结构只给了
 * `tools`/`toolNames` 时退化出可渲染的行，不让快照因目录形状而失败。
 */
function toolRowsOf(server) {
  if (Array.isArray(server.toolDetails)) return server.toolDetails
  return (server.tools ?? []).map((name) => ({ name, rawName: name, description: '' }))
}

/** 全局技能是否开启（缺省开）。 */
function skillGlobalOn(state, name) {
  return state?.skills?.defaults?.[name]?.enabled !== false
}

/** 工具行聚合：总数与生效数，供组头三态开关与行内统计。 */
function toolStatsOf(rows, key) {
  return {
    total: rows.length,
    on: rows.filter((row) => row[key] === true).length,
  }
}

/**
 * 目录行 → 快照分类字段。返回值即 payload 的三枚键，避免两处各算一遍。
 * @param source 技能的 source 标签。
 */
function skillFacts(source) {
  const { scope, origin } = skillOrigin(source)
  return { scope, origin, group: skillGroupOf(origin) }
}

/**
 * 会话 MCP 快照：目录 + 生效值 + 三态模式（服务器行附带工具行）。
 * `toolsReadable` 为 false 表示当前部署读不到工具清单，服务端无法展开 deny：
 * 客户端据此置灰开关并提示，不做「看起来能用」的假象。
 */
export function sessionMcpView({ sessionId, catalog, decisions, state, toolsReadable = true }) {
  return {
    session: sessionId,
    mcp: {
      readable: toolsReadable,
      servers: catalog.map((server) => {
        const toolRows = toolRowsOf(server).map((tool) => ({
          name: tool.name,
          rawName: tool.rawName,
          description: tool.description,
          global: globalToolOn(state, server.name, tool.rawName),
          mode: mcpToolSessionMode(state, sessionId, server.name, tool.rawName),
          effective: decisions.get(tool.name) === true,
        }))
        return {
          name: server.name,
          transport: server.transport,
          target: server.target,
          tools: server.tools.length,
          connected: server.connected,
          // 注入方式：on-demand 服务器的工具不直接注入，由模型经加载器按需取用。
          toolLoading: server.toolLoading ?? 'eager',
          offeredTools: server.offeredTools,
          global: globalServerOn(state, server.name),
          mode: sessionMode(state, 'mcp', sessionId, server.name),
          effective: decisions.get(server.name) === true,
          toolStats: toolStatsOf(toolRows, 'effective'),
          toolRows,
        }
      }),
    },
  }
}

/** 会话 skills 快照：项目标记、分类字段、生效值与目录完整度。 */
export function sessionSkillsView({ sessionId, catalog, decisions, state }) {
  const { skills, complete } = catalog
  const rows = skills.map((row) => {
    const facts = skillFacts(row.source)
    return {
      name: row.name,
      description: row.description,
      source: row.source,
      provider: row.provider,
      invocation: row.invocation,
      ...facts,
      // 兼容字段：现有 merge/shadows 与客户端按 project 布尔判定项目级。
      project: facts.scope === 'project',
      global: skillGlobalOn(state, row.name),
      mode: sessionMode(state, 'skills', sessionId, row.name),
      effective: decisions.get(row.name) === true,
    }
  })
  return {
    session: sessionId,
    skills: { skills: rows, complete },
  }
}

/** 设置页 MCP 快照：服务器行附带工具行（全局工具层三态）。 */
export function globalMcpView({ catalog, state, toolsReadable = true }) {
  return {
    mcp: {
      readable: toolsReadable,
      servers: catalog.map((server) => {
        const toolRows = toolRowsOf(server).map((tool) => ({
          name: tool.name,
          rawName: tool.rawName,
          description: tool.description,
          enabled: globalToolOn(state, server.name, tool.rawName),
          mode: globalToolMode(state, server.name, tool.rawName),
        }))
        return {
          name: server.name,
          transport: server.transport,
          target: server.target,
          tools: server.tools.length,
          toolNames: server.toolNames,
          connected: server.connected,
          toolLoading: server.toolLoading ?? 'eager',
          offeredTools: server.offeredTools,
          enabled: globalServerOn(state, server.name),
          toolStats: toolStatsOf(toolRows, 'enabled'),
          toolRows,
        }
      }),
    },
  }
}

/** 设置页 skills 快照：项目级技能只属于会话，全局视图过滤。 */
export function globalSkillsView({ catalog, state }) {
  const { skills, complete } = catalog
  return {
    skills: {
      skills: skills
        .filter((row) => skillOrigin(row.source).scope !== 'project')
        .map((row) => ({
          name: row.name,
          description: row.description,
          source: row.source,
          provider: row.provider,
          invocation: row.invocation,
          path: row.path,
          // asar 内的路径在系统文件管理器里不可进入；客户端据此隐藏「所在目录」。
          packed: isPackedPath(row.path),
          ...skillFacts(row.source),
          enabled: skillGlobalOn(state, row.name),
        })),
      complete,
    },
  }
}
