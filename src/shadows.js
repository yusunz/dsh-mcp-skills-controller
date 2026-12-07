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
 * 冷启动竞态（0.4.3 修复）：会话创建时 provider / preset 可能尚未注册完，
 * 目录读回空或 `complete:false`，此时 install 不会安装任何遮蔽，而
 * `agent/created` 只发生一次；首个 `agent/pre-step` 仍会发布全量目录。因此增加
 * 两件事：① 把「目录未就绪 / 服务缺失 / 安装失败」记为未完成记录；② 在
 * `agent/pre-step` 里做一次有界幂等对账——它先于 `dsh-tool-skill` 发布目录的
 * 后置逻辑执行，保证首个请求看到的就是遮蔽后的目录。
 *
 * @module shadows
 */

import { createFrozenRegistry } from './frozen-registry.js'
import { catalogKey, cwdOf, presetOf } from './session.js'
import { isProjectSource } from './skill-origin.js'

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
 * @param params.readAgentCatalog 可选：按 agent 作用域读取其实际可见目录
 *   `(agent, signal, keepRuntimeNames) => Promise<{ skills, complete }>`；
 *   缺省回退到 `readCatalog`（测试与旧接线兼容）。
 * @returns 引擎句柄。
 */
export function createSkillShadowEngine({ ctx, log, state, readCatalog, readAgentCatalog }) {
  /**
   * 跨代共享的冻结决策登记表。遮蔽产物是同名 runtime disposer 差量；登记/决策/
   * 显式覆盖合并由 frozen-registry 统一。
   */
  const registry = createFrozenRegistry({
    ctx,
    state,
    kind: 'skills',
    symbolKey: SHADOWS_KEY,
    isProjectRow: (row) => isProjectSource(row.source),
  })
  const { installed, generation, decisionsFor, clearSession } = registry

  /**
   * 每次目录读取分配递增序号：读取是异步的，「启动早、完成晚」的旧读数不能
   * 覆盖更新的安装（否则会把刚补上的遮蔽又撤掉）。
   */
  let readSeq = 0

  /**
   * pre-step 兜底对账的次数上限。目录长期不完整时不能每个步骤都冷读一次；
   * 达到上限后等下一次 `skills/change` 重置再试。
   */
  const MAX_ENSURE_ATTEMPTS = 5

  /** 每个会话已尝试的 pre-step 兜底次数；安装完成后清除。 */
  const ensureAttempts = new Map()

  /** 由决策表取遮蔽目标：决策为 false 的技能名，排序后作为指纹。 */
  const targetsFrom = (catalog, decisions) => catalog
    .filter((row) => decisions.get(row.name) === false)
    .map((row) => row.name)
    .sort()

  /** 已装遮蔽的行名集合：ensure 的 agent 目录读取要把它们放回来。 */
  const shadowNamesOf = (record) => new Set(record?.disposers instanceof Map
    ? record.disposers.keys()
    : [])

  /**
   * 按目标清单为一个会话安装遮蔽。**内部方法，入口是 applyFor/applyToAgent/ensureAgent。**
   *
   * 同代记录做**真差量**：仍在目标里的沿用旧 disposer（不重注册，减少缓存失效
   * 与 skills/change 抖动），消失的撤销，新增的注册。跨代记录（热重载接手）不
   * 沿用旧 disposer——旧代插件 ctx 卸载时已把它的 effect 撤掉，同名遮蔽可能已被
   * 撤销而 disposer 失效，此时全量重装才可靠（mcp-toggles 的代际教训）。
   * 同层同名先到先得，因此撤销必须先于注册。
   * `explicit` 是该会话的显式覆盖项集合（RPC 切换写入；reconcile 从上一代接手）。
   * `meta.complete === false`（目录不完整）时**只增不撤**：provider 暂时没注册
   * 不等于技能被删除；只有用户明确开启的项（决策为 true）才立即撤销。
   * `meta.seq` 是本次读取的序号，用于丢弃晚到的旧读数。
   */
  const install = (agent, catalog, decisions, explicit, meta = {}) => {
    const sessionId = String(agent.id)
    const seq = typeof meta.seq === 'number' ? meta.seq : ++readSeq
    const complete = meta.complete !== false
    const previous = installed.get(sessionId)
    // 旧读数晚到：已有更新的安装，直接跳过。
    if (previous !== undefined && (previous.appliedSeq ?? 0) > seq) return
    // 不完整读数里缺失的技能没有新决策：沿用上一轮冻结值，否则目录恢复时会被
    // 「当下 state」重新定型，破坏「创建时定型」。
    const merged = complete || previous?.decisions === undefined
      ? decisions
      : new Map([...previous.decisions, ...decisions])
    const targets = targetsFrom(catalog, merged)
    const key = targets.join('\n')
    // skills 服务经机会式 get 获取：agent ctx 上没有 `skills` 属性访问器
    // （agent fiber 未 inject skills，属性访问会被 cordis 拒绝：cannot get
    // property "skills" without inject）。官方 tool-skill 测试证实：从 scoped
    // ctx 调 `ctx.get('skills')` 得到的实例，其 register 落到该 agent 的层——
    // 这正是遮蔽要的落点。
    const agentSkills = agent.ctx?.get?.('skills')

    // 空目录视为「provider 尚未注册」，不是「没有技能」：启动早期 snapshot 会
    // 返回空且 complete，按 complete 处理会把未完成记录误标记成已就位。
    const unresolved = !complete || catalog.length === 0

    // 需要安装但 skills 服务尚未就绪：不留下「已就位」记录（否则下一轮指纹
    // 相同会早退，遮蔽永远不装）；保留现有产物并标记未完成，等 pre-step / 下一轮重试。
    if (targets.length > 0 && agentSkills === undefined) {
      if (previous !== undefined) {
        previous.decisions = merged
        previous.explicit = explicit
        previous.incomplete = true
        previous.appliedSeq = seq
        return
      }
      registry.register(sessionId, {
        generation,
        key: '',
        disposers: new Map(),
        decisions: merged,
        explicit,
        failed: new Set(),
        incomplete: true,
        appliedSeq: seq,
        release: () => {},
      })
      return
    }

    // 指纹相同、没有待重试项、且目录已完整：指纹只描述「已装产物」，决策表与
    // 显式集合是状态，必须写回本次结果，否则后续重算会读到旧决策。
    if (previous !== undefined && previous.generation === generation && previous.key === key
      && previous.incomplete !== true && (previous.failed === undefined || previous.failed.size === 0)) {
      previous.decisions = merged
      previous.explicit = explicit
      previous.appliedSeq = seq
      ensureAttempts.delete(sessionId)
      return
    }

    const carry = previous !== undefined && previous.generation === generation
      ? previous.disposers
      : new Map()
    // failed 记录本轮装不上的名字：下一轮早退不成立，差量沿用已装的、重试失败项。
    const record = {
      generation,
      key,
      disposers: new Map(),
      decisions: merged,
      explicit,
      failed: new Set(),
      incomplete: unresolved,
      appliedSeq: seq,
      release: () => {
        for (const dispose of record.disposers.values()) {
          try { dispose() } catch {}
        }
        record.disposers.clear()
      },
    }
    // 先撤销不再需要的目标。决策为 true（用户明确开启）的项无论目录是否完整都撤；
    // 目录不完整时其余旧遮蔽一律保留（只增不撤）。
    for (const [name, dispose] of carry) {
      const explicitlyOn = merged.get(name) === true
      if (!explicitlyOn && (complete ? targets.includes(name) : true)) {
        record.disposers.set(name, dispose)
        continue
      }
      try { dispose() } catch {}
    }
    registry.register(sessionId, record)
    for (const name of targets) {
      // 差量沿用：同代旧 disposer 仍然有效（遮蔽还在注册表里）。
      const existing = record.disposers.get(name)
      if (existing !== undefined) continue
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
    if (record.failed.size === 0 && !unresolved) ensureAttempts.delete(sessionId)
  }

  /**
   * 全量对账一次：按会话 cwd 去重冷读目录（同一工作区的会话共享一次读数），
   * 逐会话差量安装。由单飞链驱动，串行执行。
   */
  const runOnce = async () => {
    const agents = ctx.get('agents')?.list?.() ?? []
    /** @type {Map<string, { catalog: { skills: unknown[], complete: boolean }, seq: number }>} */
    const byCwd = new Map()
    for (const agent of agents) {
      const presetId = presetOf(agent)
      // cwd 相同但 preset 不同时目录不同，缓存键必须带上 preset。
      const cacheKey = catalogKey(cwdOf(agent), presetId)
      if (!byCwd.has(cacheKey)) {
        // 序号在读取前分配：晚到的旧读数由 install 的 appliedSeq 守卫丢弃。
        byCwd.set(cacheKey, { seq: ++readSeq, catalog: await readCatalog(cwdOf(agent), presetId) })
      }
    }
    for (const agent of agents) {
      const presetId = presetOf(agent)
      const entry = byCwd.get(catalogKey(cwdOf(agent), presetId))
      const sessionId = String(agent.id)
      install(
        agent,
        entry.catalog.skills,
        decisionsFor(agent, sessionId, entry.catalog.skills),
        installed.get(sessionId)?.explicit ?? new Set(),
        { complete: entry.catalog.complete, seq: entry.seq },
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
   * 按 agent 作用域读一次目录（不扫描其他会话）。读取口径与
   * `dsh-tool-skill` 发布 catalog 时一致，且会预热技能注册表的发现缓存；
   * 缺省 `readAgentCatalog` 时回退到按 (cwd, preset) 冷读（测试与旧接线）。
   */
  const readForAgent = (agent, signal, keep) => {
    if (typeof readAgentCatalog === 'function') return readAgentCatalog(agent, signal, keep)
    return readCatalog(cwdOf(agent), presetOf(agent))
  }

  /**
   * pre-step 兜底对账：只有「记录缺失 / 未完成 / 有失败项」的会话才读一次目录。
   *
   * 这是冷启动竞态的最后一层保证：`agent/created` 可能早于 skill provider 注册，
   * 那一次读不到目录；首个 `agent/pre-step` 里的这次对账先于 tool-skill 发布
   * catalog 的后置逻辑执行，因此首条请求看到的就是遮蔽后的目录。
   *
   * 次数上限避免目录长期不完整时每个步骤都冷读；`skills/change` 会重置上限。
   *
   * @param agent 目标 agent。
   * @param signal 步骤取消信号（可省略）。
   * @returns Promise，对账完成或失败后 resolve；本函数不会 reject。
   */
  const ensureAgent = (agent, signal) => {
    const sessionId = String(agent?.id ?? '')
    if (sessionId.length === 0) return Promise.resolve()
    const previous = installed.get(sessionId)
    const needsEnsure = previous === undefined
      || previous.generation !== generation
      || previous.incomplete === true
      || (previous.failed !== undefined && previous.failed.size > 0)
    if (!needsEnsure) return Promise.resolve()
    const attempts = ensureAttempts.get(sessionId) ?? 0
    if (attempts >= MAX_ENSURE_ATTEMPTS) return Promise.resolve()
    ensureAttempts.set(sessionId, attempts + 1)

    // 与全量对账共享登记表但**不排进 chain**：chain 可能被启动期的慢读占住，
    // 首条请求不能等它。install 是同步的，并用 appliedSeq 丢弃晚到的旧读数。
    const seq = ++readSeq
    const keep = shadowNamesOf(previous)
    return Promise.resolve()
      .then(() => readForAgent(agent, signal, keep))
      .then((catalog) => {
        install(
          agent,
          catalog.skills,
          decisionsFor(agent, sessionId, catalog.skills),
          installed.get(sessionId)?.explicit ?? new Set(),
          { complete: catalog.complete, seq },
        )
      })
      .catch((error) => {
        log?.debug?.(`mcp-skills-controller: skills ensure failed for ${sessionId}: ${String(error?.message ?? error)}`)
      })
  }

  /**
   * `skills/change` 到达：目录可能已变化，重置兜底次数并把本代记录标为未完成，
   * 让各会话的首个 pre-step 立即用新目录补装（不必等全量对账慢慢读完）。
   */
  const noteSkillsChanged = () => {
    ensureAttempts.clear()
    for (const record of installed.values()) {
      if (record.generation === generation) record.incomplete = true
    }
  }

  /**
   * 只对单个会话对账一次（agent/created 用）：读该会话的可见目录并安装，
   * 不扫描其他会话。与全量 reconcile 共用单飞链，避免并发交叉安装。
   * @param agent 刚创建的 agent。
   */
  const applyFor = (agent) => {
    const run = chain.then(async () => {
      const sessionId = String(agent.id)
      const seq = ++readSeq
      const keep = shadowNamesOf(installed.get(sessionId))
      const catalog = await readForAgent(agent, undefined, keep)
      install(
        agent,
        catalog.skills,
        decisionsFor(agent, sessionId, catalog.skills),
        installed.get(sessionId)?.explicit ?? new Set(),
        { complete: catalog.complete, seq },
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
      const keep = shadowNamesOf(installed.get(sessionId))
      const catalog = catalogOverride ?? await readForAgent(agent, undefined, keep)
      const { decisions, explicit } = registry.mergeChanges(agent, sessionId, catalog.skills, changes)
      // 用户显式操作永远最后写入：分配当前最新序号，避免被在途的旧读数盖掉。
      install(agent, catalog.skills, decisions, explicit, {
        complete: catalog.complete,
        seq: ++readSeq,
      })
    })
    chain = run.catch(() => {})
    return run
  }

  /** 会话销毁/清空：登记表与兜底计数一起丢掉。 */
  const clearSessionState = (sessionId) => {
    ensureAttempts.delete(sessionId)
    clearSession(sessionId)
  }

  return {
    reconcile,
    applyFor,
    applyToAgent,
    ensureAgent,
    noteSkillsChanged,
    /** 供快照使用：生效决策表（空白会话实时跟随，已开始会话显示定型值）。 */
    decisionsFor: (agent, sessionId, catalog) => decisionsFor(agent, sessionId, catalog),
    /** @internal 某会话当前应遮蔽的技能名（按生效决策）。 */
    targetsFor: (agent, sessionId, catalog) => targetsFrom(catalog, decisionsFor(agent, sessionId, catalog)),
    clearSession: clearSessionState,
    disposeMine: () => {
      ensureAttempts.clear()
      registry.disposeMine()
    },
  }
}
