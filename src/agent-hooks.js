/**
 * 会话创建监听器的可测试体。
 *
 * `agent/created` 是 serial 事件：任一监听器 reject 都会回滚会话创建。因此这里
 * 不依赖 Cordis ctx，只接收两个引擎与 logger；任何异常（含 logger 自身抛错）
 * 都在函数内部吞掉，返回的 Promise 永远 resolve。index.js 只做接线。
 *
 * @module agent-hooks
 */

/**
 * 对新创建的 agent 应用掩码与遮蔽，绝不 reject。
 * @param deps.masks 掩码引擎（`applyFor` 同步）。
 * @param deps.shadows 遮蔽引擎（`applyFor` 异步）。
 * @param deps.log 日志对象。
 * @param payload `agent/created` 载荷。
 * @returns Promise<void>，任何失败都只记日志。
 */
export async function handleAgentCreated({ masks, shadows, log }, payload) {
  try {
    const agent = payload?.agent
    if (agent === undefined) return
    masks.applyFor(agent)
    await shadows.applyFor(agent)
  } catch (error) {
    try {
      log?.warn?.(`mcp-skills-controller: agent/created apply failed: ${String(error?.message ?? error)}`)
    } catch {
      // logger 自身失败也不能让 serial 监听器 reject（否则会回滚会话创建）。
    }
  }
}

/**
 * `agent/pre-step` 兜底体：在 skill 目录发布前补一次遮蔽对账。
 *
 * `agent/created` 只发生一次，且可能早于 skill provider 注册；那次目录读空后
 * 首个 pre-step 仍会发布全量目录。本监听器在 `next()` 之前对账，而
 * `dsh-tool-skill` 发布目录的逻辑在 `next()` 之后，因此首个请求一定能看到
 * 遮蔽后的目录。任何异常都只记日志，绝不改变本步骤的决策。
 *
 * @param deps.shadows 遮蔽引擎（`ensureAgent` 异步）。
 * @param deps.log 日志对象。
 * @param payload `agent/pre-step` 载荷。
 * @param next 继续执行后续 waterfall 监听器的函数。
 * @returns 后续监听器的决策；本函数自身不会 reject。
 */
export async function handlePreStep({ shadows, log }, payload, next) {
  try {
    const agent = payload?.agent
    if (agent !== undefined && typeof shadows?.ensureAgent === 'function') {
      await shadows.ensureAgent(agent, payload?.signal)
    }
  } catch (error) {
    try {
      log?.debug?.(`mcp-skills-controller: agent/pre-step ensure failed: ${String(error?.message ?? error)}`)
    } catch {
      // 日志失败不能影响步骤决策。
    }
  }
  return next()
}
