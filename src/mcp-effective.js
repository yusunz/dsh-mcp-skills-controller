/**
 * MCP 两层决策的纯函数：服务器级开关之上叠一层工具级覆盖。
 *
 * 生效顺序（后者覆盖前者）：默认开 → 服务器全局 → 工具全局 → 会话服务器 →
 * 会话工具。工具未记录时**跟随服务器生效值**（含会话服务器覆盖），不是跟随
 * 「默认开」；这正是覆盖式语义与「服务器关 + 单工具开」的实现点。
 *
 * 本模块不读写文件、不做 IO，所有函数对畸形输入返回安全默认值，绝不抛错。
 * 冻结/定型由 frozen-registry 调用这里的「当前值」函数完成。
 *
 * @module mcp-effective
 */

import { effectiveOn, sessionMode } from './merge.js'

/** 全局层：服务器是否开启（未记录 = 开）。 */
export function globalServerOn(state, serverName) {
  return state?.mcp?.global?.[serverName] !== false
}

/** 全局层：工具是否开启；未记录时跟随所属服务器的全局值。 */
export function globalToolOn(state, serverName, toolName) {
  const recorded = state?.mcpTools?.global?.[toolName]
  if (recorded === true) return true
  if (recorded === false) return false
  return globalServerOn(state, serverName)
}

/** 全局工具层三态：显式开 / 显式关 / 未记录（follow，交给服务器）。 */
export function globalToolMode(state, toolName) {
  const recorded = state?.mcpTools?.global?.[toolName]
  if (recorded === true) return 'on'
  if (recorded === false) return 'off'
  return 'follow'
}

/** 会话层：服务器是否开启（会话覆盖压过全局）。 */
export function resolveServer(state, sessionId, serverName) {
  return effectiveOn(state, 'mcp', sessionId, serverName) === true
}

/**
 * 会话层：工具是否开启。
 * @param serverEffective 已算好的服务器生效值（可能是冻结值，不能在这里重读 state）。
 */
export function resolveTool(state, sessionId, toolName, serverEffective) {
  const mode = sessionMode(state, 'mcpTools', sessionId, toolName)
  if (mode === 'on') return true
  if (mode === 'off') return false
  const recorded = state?.mcpTools?.global?.[toolName]
  if (recorded === true) return true
  if (recorded === false) return false
  return serverEffective === true
}
