/**
 * skills 遮蔽引擎：把合并结果落到每个会话的技能目录上。
 *
 * 机制（rc.5 `@deepseek-ai/dsh-skill` 实证）：注册表读合并按
 * `[全局层, ...作用域链]` 进行，**最近作用域层的同名条目无条件胜出（与 rank
 * 无关）**。在 `agent/created` 监听器里调 `agent.ctx.skills.register()` 落入该
 * agent 作用域层，注册同名 runtime 技能、`invocation` 双 false——该会话的模型
 * catalog 与 `/` 命令里这条技能即消失，其他会话不受影响。注册随 agent 作用域
 * 销毁自动撤销（Cordis effect 语义），这里再用插件 ctx 持有一份 disposer 兜底。
 *
 * 「创建时定型」与 MCP 掩码引擎同构：每个会话一张内存冻结决策表（skillName →
 * on/off），目录里首次见到的技能按当时 state 冻结；全局默认变更不追溯运行中
 * 会话；会话内手动切换实时生效；agent 销毁丢弃冻结表，resume 重新定型。
 *
 * 与掩码引擎的差异：技能目录冷读是**异步**的（provider 逐个 list），因此对账
 * 用单飞 promise 链串行化，`agent/created` 监听器会 await 它——注册在首批
 * prompt 组装前完成（serial 事件契约）。指纹相同的会话直接跳过，遮蔽注册触发
 * 的 `skills/change` 不会引起死循环。
 *
 * @module shadows
 */

import { effectiveOn } from './merge.js'
import { isSessionBlank } from './session.js'
import { isProjectSource } from './skill-catalog.js'

/**
 * 进程级遮蔽登记表的键（热重载代际接手，语义同 masks.js 的 MASKS_KEY）。
 * @type {Map<string, { generation: symbol, key: string, disposers: Map<string, () => void>, decisions: Map<string, boolean>, explicit: Set<string> }>}
 */
const SHADOWS_KEY = Symbol.for('dsh-mcp-skills-controller.shadows')

/**
 * 构造 skills 遮蔽引擎。
 * @param params.ctx 插件上下文。
 * @param params.log 日志对象。
 * @param params.state 权威状态对象（单写者，与 index.js 共享同一引用）。
 * @param params.readCatalog 目录冷读回调 `(cwd, presetId) => Promise<{ skills, complete }>`。
 * @returns 引擎句柄。
 */
export function createSkillShadowEngine({ ctx, log, state, readCatalog }) {
  /** 会话实际装备的 preset id；旧会话没有记录时传 undefined，由目录读取方保守处理。 */
  const presetOf = (agent) => {
    const id = agent?.session?.header?.agentPreset
    return typeof id === 'string' && id.length > 0 ? id : undefined
  }

  /** @type {Map<string, { generation: symbol, key: string, disposers: Map<string, () => void>, decisions: Map<string, boolean> }>} */
  const installed = globalThis[SHADOWS_KEY] ??= new Map()

  /** 本代模块的身份（见 SHADOWS_KEY 注释）。 */
  const generation = Symbol('mcp-skills-controller shadows generation')

  /** 本代模块亲手装过的会话；卸载时只清理这些。 */
  const mine = new Set()

  /**
   * 汇总一个会话对给定目录的决策：已开始（非空白）会话已冻结值优先，新技能按
   * 当前 state 冻结；空白（未开始）会话显式覆盖项钉住，其余项实时跟随当前 state
   * —— 全局默认变更即时作用于尚未开始的会话。
   * @param agent 目标 agent（快照对未运行会话传 undefined，按已开始语义处理）。
   * @param sessionId 会话 id。
   * @param catalog SkillRow[]。
   */
  const decisionsFor = (agent, sessionId, catalog) => {
    const previous = installed.get(sessionId)
    const blank = isSessionBlank(ctx, agent)
    const frozen = previous?.decisions
    const explicit = previous?.explicit
    const decisions = new Map()
    for (const row of catalog) {
      const pinned = blank && explicit?.has(row.name) === true
        ? frozen?.get(row.name)
        : undefined
      if (pinned !== undefined) {
        decisions.set(row.name, pinned)
        continue
      }
      if (!blank) {
        const value = frozen?.get(row.name)
        if (value !== undefined) {
          decisions.set(row.name, value)
          continue
        }
      }
      decisions.set(row.name, effectiveOn(state, 'skills', sessionId, row.name, {
        project: isProjectSource(row.source),
      }))
    }
    return decisions
  }

  /** 由决策表取遮蔽目标：决策为 false 的技能名，排序后作为指纹。 */
  const targetsFrom = (catalog, decisions) => catalog
    .filter((row) => decisions.get(row.name) === false)
    .map((row) => row.name)
    .sort()

  /** 撤掉某会话的全部遮蔽并丢弃冻结表。 */
  const clearSession = (sessionId) => {
    const previous = installed.get(sessionId)
    if (previous === undefined) return
    installed.delete(sessionId)
    for (const dispose of previous.disposers.values()) {
      try { dispose() } catch {}
    }
    previous.disposers.clear()
  }

  /**
   * 按目标清单为一个会话安装遮蔽。**内部方法，入口是 applyFor/applyToAgent。**
   *
   * 同代记录做**真差量**：仍在目标里的沿用旧 disposer（不重注册，减少缓存失效
   * 与 skills/change 抖动），消失的撤销，新增的注册。跨代记录（热重载接手）不
   * 沿用旧 disposer——旧代插件 ctx 卸载时已把它的 effect 撤掉，同名遮蔽可能已被
   * 撤销而 disposer 失效，此时全量重装才可靠（mcp-toggles 的代际教训）。
   * 同层同名先到先得，因此撤销必须先于注册。
   * `explicit` 是该会话的显式覆盖项集合（RPC 切换写入；reconcile 从上一代接手）。
   */
  const install = (agent, catalog, decisions, explicit) => {
    const sessionId = String(agent.id)
    const targets = targetsFrom(catalog, decisions)
    const key = targets.join('\n')
    const previous = installed.get(sessionId)
    // skills 服务经机会式 get 获取：agent ctx 上没有 `skills` 属性访问器
    // （agent fiber 未 inject skills，属性访问会被 cordis 拒绝：cannot get
    // property "skills" without inject）。官方 tool-skill 测试证实：从 scoped
    // ctx 调 `ctx.get('skills')` 得到的实例，其 register 落到该 agent 的层——
    // 这正是遮蔽要的落点。
    const agentSkills = agent.ctx?.get?.('skills')

    // 需要安装但 skills 服务尚未就绪：不留下「已就位」记录（否则下一轮指纹
    // 相同会早退，遮蔽永远不装）；撤销旧记录并等下一轮重试，对齐 masks 的做法。
    if (targets.length > 0 && agentSkills === undefined) {
      if (previous !== undefined) clearSession(sessionId)
      return
    }

    // 指纹相同且没有待重试项：指纹只描述「已装产物」，决策表与显式集合是状态，
    // 必须写回本次结果，否则后续重算会读到旧决策。
    if (previous !== undefined && previous.generation === generation && previous.key === key
      && (previous.failed === undefined || previous.failed.size === 0)) {
      previous.decisions = decisions
      previous.explicit = explicit
      return
    }

    const carry = previous !== undefined && previous.generation === generation
      ? previous.disposers
      : new Map()
    // 先撤销不再需要的目标。
    for (const [name, dispose] of carry) {
      if (targets.includes(name)) continue
      try { dispose() } catch {}
    }
    // failed 记录本轮装不上的名字：下一轮早退不成立，差量沿用已装的、重试失败项。
    const record = { generation, key, disposers: new Map(), decisions, explicit, failed: new Set() }
    installed.set(sessionId, record)
    mine.add(sessionId)
    for (const name of targets) {
      // 差量沿用：同代旧 disposer 仍然有效（遮蔽还在注册表里）。
      const existing = carry.get(name)
      if (existing !== undefined) {
        record.disposers.set(name, existing)
        continue
      }
      const row = catalog.find((entry) => entry.name === name)
      // 目录行缺失（读数与安装之间技能刚好消失）时记入 failed：下一轮重新对齐。
      if (row === undefined) {
        record.failed.add(name)
        continue
      }
      try {
        const dispose = ctx.effect(() => agentSkills.register({
          name,
          // 描述借原技能：遮蔽条目不出现在任何 catalog（双 false），但描述保持
          // 可读，便于诊断；原描述恒非空（注册表校验保证），这里仍留兜底文案。
          description: row.description.length > 0 ? row.description : `已在该会话停用的技能 ${name}`,
          source: 'runtime',
          content: '',
          invocation: { modelInvocable: false, userInvocable: false },
        }), `mcp-skills-controller: shadow ${sessionId} ${name}`)
        record.disposers.set(name, dispose)
        log?.debug?.(`mcp-skills-controller: session ${sessionId} shadows skill "${name}"`)
      } catch (error) {
        // 名字非法或注册失败：记入 failed 让下一轮重试，面板仍按决策表显示停用态。
        record.failed.add(name)
        log?.debug?.(`mcp-skills-controller: cannot shadow "${name}" for ${sessionId}: ${String(error?.message ?? error)}`)
      }
    }
  }

  /**
   * 全量对账一次：按会话 cwd 去重冷读目录（同一工作区的会话共享一次读数），
   * 逐会话差量安装。由单飞链驱动，串行执行。
   */
  const runOnce = async () => {
    const agents = ctx.get('agents')?.list?.() ?? []
    /** @type {Map<string, { skills: unknown[], complete: boolean }>} */
    const byCwd = new Map()
    for (const agent of agents) {
      const cwd = typeof agent.session?.header?.cwd === 'string' ? agent.session.header.cwd : undefined
      const presetId = presetOf(agent)
      // cwd 相同但 preset 不同时目录不同，缓存键必须带上 preset。
      const cacheKey = `${cwd ?? ''}\u0000${presetId ?? ''}`
      if (!byCwd.has(cacheKey)) byCwd.set(cacheKey, await readCatalog(cwd, presetId))
    }
    for (const agent of agents) {
      const cwd = typeof agent.session?.header?.cwd === 'string' ? agent.session.header.cwd : undefined
      const presetId = presetOf(agent)
      const catalog = byCwd.get(`${cwd ?? ''}\u0000${presetId ?? ''}`)
      const sessionId = String(agent.id)
      install(
        agent,
        catalog.skills,
        decisionsFor(agent, sessionId, catalog.skills),
        installed.get(sessionId)?.explicit ?? new Set(),
      )
    }
  }

  /** 单飞链：期间到来的对账请求折叠成当前一轮的追加扫描，不嵌套执行。 */
  let chain = Promise.resolve()
  let queued = false

  const reconcile = () => {
    queued = true
    const run = chain.then(async () => {
      while (queued) {
        queued = false
        try {
          await runOnce()
        } catch (error) {
          // 目录读失败不该打断对账循环：失败会话保持上一份遮蔽，下一轮再对齐。
          log?.warn?.(`mcp-skills-controller: skills reconcile failed: ${String(error?.message ?? error)}`)
        }
      }
    })
    chain = run.catch(() => {})
    return run
  }

  /**
   * 只对单个会话对账一次（agent/created 用）：读该会话 cwd 的目录并安装，
   * 不扫描其他会话。与全量 reconcile 共用单飞链，避免并发交叉安装。
   * @param agent 刚创建的 agent。
   */
  const applyFor = (agent) => {
    const run = chain.then(async () => {
      const sessionId = String(agent.id)
      const cwd = typeof agent.session?.header?.cwd === 'string' ? agent.session.header.cwd : undefined
      const catalog = await readCatalog(cwd, presetOf(agent))
      install(
        agent,
        catalog.skills,
        decisionsFor(agent, sessionId, catalog.skills),
        installed.get(sessionId)?.explicit ?? new Set(),
      )
    })
    chain = run.catch(() => {})
    return run
  }

  /**
   * 实时切换单个会话后立即重算（RPC 写路径调用）。
   * @param agent 目标 agent。
   * @param changes 本次变更 Map<skillName, 'on'|'off'|'follow'>；'on'/'off' 写入
   *   显式覆盖集合（钉住），'follow' 从集合移除并按当下全局重算该项；未提及的
   *   项沿用既有值。
   * @param catalogOverride 调用方已读的目录（写路径复用，省一次冷读）。
   * @returns Promise，安装完成后 resolve；与全量对账共用单飞链。
   */
  const applyToAgent = (agent, changes, catalogOverride) => {
    const run = chain.then(async () => {
      const sessionId = String(agent.id)
      const cwd = typeof agent.session?.header?.cwd === 'string' ? agent.session.header.cwd : undefined
      const catalog = catalogOverride ?? await readCatalog(cwd, presetOf(agent))
      const previous = installed.get(sessionId)
      const frozen = previous?.decisions
      const explicit = new Set(previous?.explicit ?? [])
      const decisions = new Map()
      for (const row of catalog.skills) {
        const change = changes?.get?.(row.name)
        if (change === 'on' || change === 'off') {
          decisions.set(row.name, change === 'on')
          explicit.add(row.name)
          continue
        }
        if (change === 'follow') {
          decisions.set(row.name, effectiveOn(state, 'skills', sessionId, row.name, {
            project: isProjectSource(row.source),
          }))
          explicit.delete(row.name)
          continue
        }
        const value = frozen?.get(row.name)
        decisions.set(row.name, value !== undefined
          ? value
          : effectiveOn(state, 'skills', sessionId, row.name, { project: isProjectSource(row.source) }))
      }
      install(agent, catalog.skills, decisions, explicit)
    })
    chain = run.catch(() => {})
    return run
  }

  return {
    reconcile,
    applyFor,
    applyToAgent,
    /** 供快照使用：生效决策表（空白会话实时跟随，已开始会话显示定型值）。 */
    decisionsFor: (agent, sessionId, catalog) => decisionsFor(agent, sessionId, catalog),
    /** 某会话当前应遮蔽的技能名（按生效决策）。 */
    targetsFor: (agent, sessionId, catalog) => targetsFrom(catalog, decisionsFor(agent, sessionId, catalog)),
    clearSession,
    disposeMine: () => {
      for (const sessionId of [...mine]) clearSession(sessionId)
      mine.clear()
    },
  }
}
