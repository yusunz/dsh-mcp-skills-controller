/**
 * 快照行映射：会话面与设置页共用同一套字段口径。
 *
 * 这里只做「目录行 + 决策表 + state」到可发送 payload 的纯映射，不读目录、
 * 不装掩码。index.js 只负责取目录、算决策和组装外层信封。
 *
 * @module views
 */

import { sessionMode } from './merge.js'
import { isProjectSource } from './skill-catalog.js'

/** 会话 MCP 快照：目录 + 生效值 + 三态模式。 */
export function sessionMcpView({ sessionId, catalog, decisions, state }) {
  return {
    session: sessionId,
    mcp: {
      servers: catalog.map((server) => ({
        name: server.name,
        transport: server.transport,
        target: server.target,
        tools: server.tools.length,
        connected: server.connected,
        global: state.mcp.global[server.name] !== false,
        mode: sessionMode(state, 'mcp', sessionId, server.name),
        effective: decisions.get(server.name) === true,
      })),
    },
  }
}

/** 会话 skills 快照：项目级标记、生效值与目录完整度。 */
export function sessionSkillsView({ sessionId, catalog, decisions, state }) {
  const { skills, complete } = catalog
  const rows = skills.map((row) => ({
    name: row.name,
    description: row.description,
    source: row.source,
    provider: row.provider,
    invocation: row.invocation,
    project: isProjectSource(row.source),
    global: state.skills.global[row.name] !== false,
    mode: sessionMode(state, 'skills', sessionId, row.name),
    effective: decisions.get(row.name) === true,
  }))
  return {
    session: sessionId,
    skills: { skills: rows, complete },
  }
}

/** 设置页 MCP 快照：展开区需要的裸工具名。 */
export function globalMcpView({ catalog, state }) {
  return {
    mcp: {
      servers: catalog.map((server) => ({
        name: server.name,
        transport: server.transport,
        target: server.target,
        tools: server.tools.length,
        toolNames: server.toolNames,
        connected: server.connected,
        enabled: state.mcp.global[server.name] !== false,
      })),
    },
  }
}

/** 设置页 skills 快照：项目级技能只属于会话，全局视图过滤。 */
export function globalSkillsView({ catalog, state }) {
  const { skills, complete } = catalog
  return {
    skills: {
      skills: skills
        .filter((row) => !isProjectSource(row.source))
        .map((row) => ({
          name: row.name,
          description: row.description,
          source: row.source,
          provider: row.provider,
          invocation: row.invocation,
          path: row.path,
          enabled: state.skills.global[row.name] !== false,
        })),
      complete,
    },
  }
}
