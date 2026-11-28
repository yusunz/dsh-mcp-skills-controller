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
