/**
 * 会话状态判定：两个引擎共用的「空白会话」语义与 agent header 读取。
 *
 * DSH 的新会话页背后是一个提前创建的空白会话 agent；按「创建时定型」处理会让
 * 定型时点早于用户「新建会话」的心理时点。空白会话应实时跟随当前 state，首个
 * 回合开始后才冻结。判定经 `agents.turnBoundaryOf` 读取回合边界，失败（服务
 * 缺失/形状异常）保守视为已开始，保持冻结语义。
 *
 * @module session
 */

/**
 * 判定会话是否尚未开始：没有进行中的回合且没有任何历史回合。
 * @param ctx 插件上下文。
 * @param agent 目标 agent（可能为 undefined：快照对未运行会话按已开始处理）。
 * @returns 是否空白。
 */
export function isSessionBlank(ctx, agent) {
  try {
    const boundary = ctx.get('agents')?.turnBoundaryOf?.(agent?.session)
    if (boundary === undefined || boundary === null) return false
    return boundary.openTurnStartSeq === null && (boundary.lastTurn ?? 0) === 0
  } catch {
    return false
  }
}

/**
 * 会话工作区；未运行或字段缺失时返回 undefined。
 * @param agent 目标 agent。
 * @returns {string|undefined}
 */
export function cwdOf(agent) {
  const cwd = agent?.session?.header?.cwd
  return typeof cwd === 'string' ? cwd : undefined
}

/**
 * 会话实际装备的 preset id；旧会话没有记录时返回 undefined。
 * @param agent 目标 agent。
 * @returns {string|undefined}
 */
export function presetOf(agent) {
  const id = agent?.session?.header?.agentPreset
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/** 目录缓存键：同一 cwd 下不同 preset 的目录不同。 */
export function catalogKey(cwd, presetId) {
  return `${cwd ?? ''}\u0000${presetId ?? ''}`
}
