/**
 * MCP 两层决策的纯函数：服务器节点（enabled）+ 其下的工具例外（tools）。
 *
 * 生效顺序（后者覆盖前者）：默认开 → 全局服务器 → 全局工具 → 会话服务器 →
 * 会话工具。工具未记录时**跟随服务器生效值**（含会话服务器覆盖），这是覆盖式
 * 语义与「服务器关 + 单工具开」的实现点。
 *
 * 本模块不读写文件、不做 IO，所有函数对畸形输入返回安全默认值，绝不抛错。
 *
 * @module mcp-effective
 */

import { effectiveOn } from './merge.js'

/** 布尔或 undefined；其余视为未记录。 */
function booleanOrUndefined(value) {
  return value === true || value === false ? value : undefined
}

/** 全局层：服务器是否开启（未记录 = 开）。 */
export function globalServerOn(state, serverName) {
  return state?.mcp?.defaults?.[serverName]?.enabled !== false
}

/** 全局层：工具是否开启；未记录时跟随所属服务器的全局值。 */
export function globalToolOn(state, serverName, rawName) {
  const recorded = booleanOrUndefined(state?.mcp?.defaults?.[serverName]?.tools?.[rawName]?.enabled)
  if (recorded !== undefined) return recorded
  return globalServerOn(state, serverName)
}

/** 全局工具层三态：显式开 / 显式关 / 未记录（follow，交给服务器）。 */
export function globalToolMode(state, serverName, rawName) {
  const recorded = booleanOrUndefined(state?.mcp?.defaults?.[serverName]?.tools?.[rawName]?.enabled)
  return recorded === true ? 'on' : recorded === false ? 'off' : 'follow'
}

/** 会话层：服务器是否开启（会话覆盖压过全局）。 */
export function resolveServer(state, sessionId, serverName) {
  return effectiveOn(state, 'mcp', sessionId, serverName) === true
}

/**
 * 会话层：工具是否开启。
 * @param serverEffective 已算好的服务器生效值（可能是冻结值，不能在这里重读 state）。
 */
export function resolveTool(state, sessionId, serverName, rawName, serverEffective) {
  const session = booleanOrUndefined(
    state?.mcp?.sessions?.[sessionId]?.[serverName]?.tools?.[rawName]?.enabled,
  )
  if (session !== undefined) return session
  const recorded = booleanOrUndefined(state?.mcp?.defaults?.[serverName]?.tools?.[rawName]?.enabled)
  if (recorded !== undefined) return recorded
  return serverEffective === true
}
