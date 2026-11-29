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

import { sessionMode } from './merge.js'
import { skillGroupOf, skillOrigin } from './skill-origin.js'
import { isPackedPath } from './skill-path.js'

/**
 * 目录行 → 快照分类字段。返回值即 payload 的三枚键，避免两处各算一遍。
 * @param source 技能的 source 标签。
 */
function skillFacts(source) {
  const { scope, origin } = skillOrigin(source)
  return { scope, origin, group: skillGroupOf(origin) }
}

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
      global: state.skills.global[row.name] !== false,
      mode: sessionMode(state, 'skills', sessionId, row.name),
      effective: decisions.get(row.name) === true,
    }
  })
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
          enabled: state.skills.global[row.name] !== false,
        })),
      complete,
    },
  }
}
