/**
 * MCP 掩码引擎：把合并结果落到每个会话的工具可见性上。
 *
 * 挂载点契约（由 index.js 接线）：`agent/created` 是 serial 事件且首批 prompt
 * 组装会等监听器跑完，因此在监听器里调用的 `agent.ctx.tools.restrict({ deny })`
 * 在首轮对话前就位——创建即定型。`restrict` 的 allow/deny 是精确工具名的 Set
 * （rc.5 校验未知名字直接抛错，不支持通配符），所以 deny 必须由目录展开成实际
 * 工具名清单。
 *
 * 「创建时定型」的实现：每个会话有一张**内存冻结决策表**（serverName → on/off）。
 * 目录里首次见到某服务器时按当时的 state 算出并冻结；此后 tools/change 触发的
 * 重算只按冻结决策展开工具名，全局默认变更不追溯运行中会话。会话内手动切换经
 * `applyToAgent` 更新冻结表（实时生效）；agent 销毁时冻结表随记录丢弃，resume
 * 视为新的 agent 创建、按当下全局重新定型。冻结表挂在登记记录上，热重载后新
 * 模块经共享登记表接手上一代的冻结值，不会意外重定型。
 *
 * 幂等与热重载安全照搬 mcp-toggles 的实证做法：deny 指纹相同不重装；登记表放
 * `Symbol.for` 全局键（掩码本体挂在 agent 作用域，不随模块代际消失）；本代亲手
 * 装过的会话记入 `mine`，卸载时只清自己的。
 *
 * @module masks
 */

import { effectiveOn } from './merge.js'
import { isSessionBlank } from './session.js'
import { SHARED_RESOURCE_TOOLS } from './mcp-catalog.js'

/**
 * 进程级掩码登记表的键。热重载会重新求值本模块，模块级 Map 随之丢掉，而
 * `restrict()` 装下的掩码属于 agent 作用域、并不随模块销毁——旧 disposer 一旦
 * 丢失，那层掩码就永久生效。登记表放在全局，新模块直接接手上一代留下的记录
 * （含冻结决策表）。
 */
const MASKS_KEY = Symbol.for('dsh-mcp-skills-controller.masks')

/**
 * 构造 MCP 掩码引擎。
 * @param params.ctx 插件上下文。
 * @param params.log 日志对象。
 * @param params.state 权威状态对象（单写者，与 index.js 共享同一引用）。
 * @param params.serverCatalog 目录读取回调（`createMcpCatalog(...).serverCatalog`）。
 * @param params.sharedResourceTools 全部服务器关闭时是否连带隐藏共享资源工具。
 * @returns 引擎句柄。
 */
export function createMcpMaskEngine({ ctx, log, state, serverCatalog, sharedResourceTools = true }) {
  /**
   * 每个会话当前已装的掩码记录：`key` 是生效的 deny 指纹，用于幂等判断
   * （`restrict` 会触发 `tools/change`，指纹相同就不再重装，避免自激）；
   * `decisions` 是该会话的决策表（已开始会话=定型值；空白会话=最近一次现算值）；
   * `explicit` 是显式覆盖项集合（RPC 切换写入，空白会话的显式项跨 reconcile 钉住）。
   * @type {Map<string, { generation: symbol, key: string, dispose?: () => void, decisions: Map<string, boolean>, explicit: Set<string> }>}
   */
  const installed = globalThis[MASKS_KEY] ??= new Map()

  /** 本代模块的身份：只比指纹会把上一代已失效记录误当现役，详见 MASKS_KEY。 */
  const generation = Symbol('mcp-skills-controller masks generation')

  /** 本代模块亲手装过的会话；卸载时只清理这些，不误伤下一代接手的记录。 */
  const mine = new Set()

  /**
   * 汇总一个会话对目录中每个服务器的生效决策。
   *
   * 已开始（非空白）会话：已冻结值优先（含上一代接手的），新目录项按当前 state
   * 冻结 —— 全局默认变更不追溯。空白（未开始）会话：显式覆盖项钉住，其余项
   * **实时跟随当前 state**（不读定型快照），直到首个回合开始才冻结。
   */
  const decisionsFor = (agent, sessionId, catalog) => {
    const previous = installed.get(sessionId)
    const blank = isSessionBlank(ctx, agent)
    const frozen = previous?.decisions
    const explicit = previous?.explicit
    const decisions = new Map()
    for (const server of catalog) {
      const pinned = blank && explicit?.has(server.name) === true
        ? frozen?.get(server.name)
        : undefined
      if (pinned !== undefined) {
        decisions.set(server.name, pinned)
        continue
      }
      if (!blank) {
        const value = frozen?.get(server.name)
        if (value !== undefined) {
          decisions.set(server.name, value)
          continue
        }
      }
      decisions.set(server.name, effectiveOn(state, 'mcp', sessionId, server.name))
    }
    return decisions
  }

  /** 由决策表展开 deny 名单；全部关闭时按配置连带共享资源工具。 */
  const denyFrom = (catalog, decisions) => {
    const deny = []
    for (const server of catalog) {
      if (decisions.get(server.name) === true) continue
      deny.push(...server.tools)
    }
    if (sharedResourceTools && catalog.length > 0
      && catalog.every((server) => decisions.get(server.name) === false)) {
      deny.push(...SHARED_RESOURCE_TOOLS)
    }
    return deny.sort()
  }

  /** 撤掉某会话已装的掩码并丢弃冻结表；agent/disposed 时掩码已随作用域销毁，这里只清登记。 */
  const clearSession = (sessionId) => {
    const previous = installed.get(sessionId)
    if (previous === undefined) return
    installed.delete(sessionId)
    try { previous.dispose?.() } catch {}
  }

  /**
   * 按给定决策表为一个会话安装掩码。**内部方法，入口是 applyFor/applyToAgent。**
   *
   * `restrict()` 与它返回的 disposer 都会同步发出 `tools/change`；若允许在这两次
   * 调用之间重入，就会装出第二层掩码，随后被覆盖的记录再也撤销不掉。reconcile
   * 用一次性重试把同步重入折叠成收尾的一轮，这里因此可以按「先摘旧、再装新」
   * 的直线顺序写。掩码注册在 `agent.ctx` 上，但用插件自己的 ctx 包一层 effect
   * 作为第二个持有点：插件热重载或会话销毁都不会留下抹不掉的掩码。
   * `explicit` 是该会话的显式覆盖项集合（RPC 切换写入；reconcile 从上一代接手）。
   */
  const install = (agent, catalog, decisions, explicit) => {
    const sessionId = String(agent.id)
    const deny = denyFrom(catalog, decisions)
    const key = deny.join('\n')
    const previous = installed.get(sessionId)
    // 只有本代装下的、指纹相同的记录才算已就位。指纹只描述「已装产物」，
    // 决策表与显式集合仍是状态：必须写回，否则目录暂空（deny 为空）时
    // 本次切换会被吞掉，快照读到旧决策。
    if (previous !== undefined && previous.generation === generation && previous.key === key) {
      previous.decisions = decisions
      previous.explicit = explicit
      return
    }
    clearSession(sessionId)
    // 记录无条件建立：deny 为空只是不装掩码，冻结决策表必须留存——否则全开
    // 会话在后续 tools/change 重算时会按当下 global 重新定型，违背「创建时定型」。
    const record = { generation, key, dispose: undefined, decisions, explicit }
    installed.set(sessionId, record)
    mine.add(sessionId)
    if (deny.length === 0) return
    const agentTools = agent.ctx?.tools
    if (agentTools === undefined) {
      // agent.ctx 缺失属异常场景：撤掉记录，下一轮对账重试。
      installed.delete(sessionId)
      mine.delete(sessionId)
      return
    }
    try {
      record.dispose = ctx.effect(() => agentTools.restrict({ deny }), 'mcp-skills-controller: mcp mask')
      log?.debug?.(`mcp-skills-controller: session ${sessionId} hides ${deny.length} MCP tool(s)`)
    } catch (error) {
      // `restrict` 对未知名字抛错：服务器刚断线时工具可能在两次读取之间消失。
      // 收尾那一轮会用新的名字集合重算，所以这里不放大成故障。
      if (installed.get(sessionId) === record) installed.delete(sessionId)
      mine.delete(sessionId)
      log?.debug?.(`mcp-skills-controller: cannot install mask for ${sessionId}: ${String(error?.message ?? error)}`)
    }
  }

  /** 全量对账入口：决策沿用各会话冻结值（空白会话实时跟随），目录变化只影响 deny 展开。 */
  const applyFor = (agent, catalog) => {
    const sessionId = String(agent.id)
    install(agent, catalog, decisionsFor(agent, sessionId, catalog), installed.get(sessionId)?.explicit ?? new Set())
  }

  /** 正在对账；期间到来的变更折叠成收尾的一轮。 */
  let reconciling = false
  /** 对账期间是否又有变更要求重算。 */
  let rescan = false

  /**
   * 对全部在线 agent 对账一次。
   *
   * 与 `tools/change` 的自激靠两层挡住：deny 指纹相同的会话直接跳过；期间的
   * 同步重入只置 `rescan`，不嵌套执行，收尾时再跑一轮。
   */
  const reconcile = () => {
    if (reconciling) {
      rescan = true
      return
    }
    reconciling = true
    try {
      do {
        rescan = false
        const catalog = serverCatalog()
        const agents = ctx.get('agents')
        for (const agent of agents?.list?.() ?? []) applyFor(agent, catalog)
      } while (rescan)
    } finally {
      reconciling = false
    }
  }

  /**
   * 实时切换单个会话后立即重算（RPC 写路径调用）。
   * @param agent 目标 agent。
   * @param changes 本次变更 Map<serverName, 'on'|'off'|'follow'>；'on'/'off' 写入
   *   显式覆盖集合（钉住），'follow' 从集合移除并按当下全局重算该项；未提及的
   *   项沿用既有值。
   */
  const applyToAgent = (agent, changes) => {
    const sessionId = String(agent.id)
    const catalog = serverCatalog()
    const previous = installed.get(sessionId)
    const frozen = previous?.decisions
    const explicit = new Set(previous?.explicit ?? [])
    const decisions = new Map()
    for (const server of catalog) {
      const change = changes?.get?.(server.name)
      if (change === 'on' || change === 'off') {
        decisions.set(server.name, change === 'on')
        explicit.add(server.name)
        continue
      }
      if (change === 'follow') {
        decisions.set(server.name, effectiveOn(state, 'mcp', sessionId, server.name))
        explicit.delete(server.name)
        continue
      }
      const value = frozen?.get(server.name)
      decisions.set(server.name, value !== undefined ? value : effectiveOn(state, 'mcp', sessionId, server.name))
    }
    install(agent, catalog, decisions, explicit)
  }

  return {
    reconcile,
    applyFor,
    applyToAgent,
    /** 供快照统计隐藏工具数：按生效决策展开，不改动任何登记。 */
    denyFor: (agent, sessionId, catalog) => denyFrom(catalog, decisionsFor(agent, sessionId, catalog)),
    /** 供快照使用：生效决策表（空白会话实时跟随，已开始会话显示定型值）。 */
    decisionsFor: (agent, sessionId, catalog) => decisionsFor(agent, sessionId, catalog),
    clearSession,
    disposeMine: () => {
      for (const sessionId of [...mine]) clearSession(sessionId)
      mine.clear()
    },
  }
}
