/**
 * 孤立会话覆盖清理：状态里出现过、但已经不存在于任何会话来源的会话行。
 *
 * 这里只做纯数据操作；「会话是否仍然存在」由宿主接线层从 sessions /
 * sessionPersistence / workspaceRegistry 三处汇总后传入（工作区取
 * `list().sessionIds`，归档会话保留槽位）。调用方必须保证 known 集合完整
 * 可信——宁可少删，也不能把存储故障当成会话消失。
 *
 * @module session-gc
 */

/** 状态里出现过的会话 id 并集（MCP 与 skills 两层）。 */
export function sessionIdsOf(state) {
  const ids = new Set()
  for (const kind of ['mcp', 'skills']) {
    const sessions = state?.[kind]?.sessions
    if (sessions === null || typeof sessions !== 'object') continue
    for (const session of Object.keys(sessions)) ids.add(session)
  }
  return [...ids]
}

/**
 * 收集不在 known 集合里的会话行。
 * @param state 权威状态对象。
 * @param known 仍存在的会话 id 集合（Set 或数组）。
 * @returns 按 id 排序的摘要数组；不修改 state。
 */
export function collectOrphans(state, known) {
  const exists = known instanceof Set ? known : new Set(known ?? [])
  const rows = []
  for (const session of sessionIdsOf(state)) {
    if (exists.has(session)) continue
    rows.push({
      session,
      mcpServers: Object.keys(state.mcp?.sessions?.[session] ?? {}).length,
      skills: Object.keys(state.skills?.sessions?.[session] ?? {}).length,
    })
  }
  return rows.sort((left, right) => left.session.localeCompare(right.session))
}

/**
 * 删除指定会话的两层覆盖行。
 * @param state 权威状态对象（就地修改）。
 * @param sessions 会话 id 列表。
 * @returns 实际删除过的会话 id。
 */
export function pruneSessions(state, sessions) {
  const removed = []
  for (const session of sessions ?? []) {
    let hit = false
    for (const kind of ['mcp', 'skills']) {
      const rows = state?.[kind]?.sessions
      if (rows === null || typeof rows !== 'object') continue
      if (!Object.prototype.hasOwnProperty.call(rows, session)) continue
      delete rows[session]
      hit = true
    }
    if (hit) removed.push(session)
  }
  return removed
}
