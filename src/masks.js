/**
 * MCP 掩码引擎：把合并结果落到每个会话的工具可见性上。
 *
 * 挂载点契约（由 index.js 接线）：`agent/created` 是 serial 事件且首批 prompt
 * 组装会等监听器跑完，因此在监听器里调用的 `agent.ctx.tools.restrict({ deny })`
 * 在首轮对话前就位——创建即定型。`restrict` 的 allow/deny 是精确工具名的 Set
 * （rc.5 校验未知名字直接抛错，不支持通配符），所以 deny 必须由目录展开成实际
 * 工具名清单。
 *
 * 「创建时定型」的实现：每个会话有一张**内存冻结决策表**，键同时包含服务器名
 * 与工具全名（`mcp__<server>__<tool>`）。目录里首次见到某项时按当时的 state 算出
 * 并冻结；此后 tools/change 触发的重算只按冻结决策展开工具名，全局默认变更不
 * 追溯运行中会话。会话内手动切换经 `applyToAgent` 更新冻结表（实时生效）；agent
 * 销毁时冻结表随记录丢弃，resume 视为新的 agent 创建、按当下全局重新定型。
 * 冻结表挂在登记记录上，热重载后新模块经共享登记表接手上一代的冻结值，不会
 * 意外重定型。
 *
 * 幂等与热重载安全照搬 mcp-toggles 的实证做法：deny 指纹相同不重装；登记表放
 * `Symbol.for` 全局键（掩码本体挂在 agent 作用域，不随模块代际消失）；本代亲手
 * 装过的会话记入 `mine`，卸载时只清自己的。
 *
 * @module masks
 */

import { createFrozenRegistry } from './frozen-registry.js'
import { resolveServer, resolveTool } from './mcp-effective.js'
import { PUBLIC_PREFIX, readToolDefinitions, SHARED_RESOURCE_TOOLS } from './mcp-catalog.js'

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
   * 跨代共享的冻结决策登记表。掩码产物是 deny 名单；产物安装仍在下面的 install
   * 里完成，登记/决策/显式覆盖合并由 frozen-registry 统一。
   */
  const registry = createFrozenRegistry({
    ctx,
    state,
    kind: 'mcp',
    symbolKey: MASKS_KEY,
  })
  const { installed, generation, decisionsFor: frozenDecisions, clearSession } = registry
  /**
   * 正在安装掩码的会话集合，用于挡住 tools/change 的同步重入。
   * `restrict()` 与 disposer 都会同步发 `tools/change`；`clearSession()` 释放旧
   * 产物时触发的对账会再次进入 install。若让内层先装一层并登记，外层随后的
   * register 会覆盖内层记录、丢掉它的 disposer，留下撤不掉的孤儿掩码层。
   */
  const installing = new Set()

  /**
   * 把服务器目录展平成决策目标：服务器行在前、工具行在后。
   *
   * 工具行的 `now` 读取已算好的服务器决策（覆盖式语义：工具未记录时跟随服务器）；
   * `affectedBy` 让「会话内切服务器」级联重算工具，而显式覆盖过的工具由
   * frozen-registry 保留——否则切一次服务器就会冲掉用户手动设置的工具。
   */
  const decisionRows = (catalog) => {
    const rows = []
    for (const server of catalog) {
      rows.push({
        name: server.name,
        now: (sessionId) => resolveServer(state, sessionId, server.name),
      })
      const prefix = `${PUBLIC_PREFIX}${server.name}__`
      for (const tool of server.tools) {
        // 状态里工具键是裸名，目录里是公开全名；这里剥掉前缀再查决策。
        const raw = tool.startsWith(prefix) ? tool.slice(prefix.length) : tool
        rows.push({
          kind: 'tool',
          name: tool,
          server: server.name,
          now: (sessionId, decisions) => resolveTool(
            state,
            sessionId,
            server.name,
            raw,
            decisions.get(server.name) === true,
          ),
          affectedBy: (changes) => changes?.has?.(server.name) === true,
        })
      }
    }
    return rows
  }

  /**
   * 由决策表展开 deny 名单。
   *
   * 服务器决策与工具决策都在冻结表里；工具未记录时跟随服务器。全部服务器关闭
   * 时按配置连带隐藏共享资源工具。
   *
   * on-demand 服务器（`toolLoading: 'on-demand'`）的真实工具不在全局注册表里，
   * 没有任何工具名可 deny；它唯一注册的加载器就是服务器级开关的掩码目标。关掉
   * 加载器后模型无法再加载该服务器的工具，上游的系统提示词目录也会因为
   * 「加载器在这个 scope 不可见」而清空。
   */
  const denyFrom = (catalog, decisions) => {
    const deny = []
    for (const server of catalog) {
      const serverOn = decisions.get(server.name) !== false
      for (const tool of server.tools) {
        const toolDecision = decisions.get(tool)
        const on = toolDecision === undefined ? serverOn : toolDecision
        if (!on) deny.push(tool)
      }
      if (!serverOn && server.loaderTool !== undefined) deny.push(server.loaderTool)
    }
    if (sharedResourceTools && catalog.length > 0
      && catalog.every((server) => decisions.get(server.name) === false)) {
      deny.push(...SHARED_RESOURCE_TOOLS)
    }
    return deny.sort()
  }

  /**
   * 当前全局工具名集合（读取入口见 readToolDefinitions）；服务缺失、没有可用
   * API 或读取抛错时返回 undefined（调用方跳过求交）。
   */
  const globalToolNames = () => {
    try {
      const definitions = readToolDefinitions(ctx.get('tools'))
      if (definitions === undefined) return undefined
      return new Set(definitions.map((definition) => definition.name))
    } catch {
      return undefined
    }
  }

  /**
   * 装一层新掩码；失败时返回 undefined 且**不改动旧掩码**。
   *
   * 失败最常见的原因是 `restrict` 校验时工具已从全局消失（服务器断线 / 重连）：
   * 目录读数与调用之间有时间差。此时用当前全局工具名与 deny 求交再试一次，把
   * 竞态窗口压到最小；仍失败就保持旧掩码，下一轮对账再来。
   */
  const installMask = (agentTools, deny, sessionId) => {
    try {
      return ctx.effect(() => agentTools.restrict({ deny }), 'mcp-skills-controller: mcp mask')
    } catch (error) {
      const visible = globalToolNames()
      const trimmed = visible === undefined ? deny : deny.filter((name) => visible.has(name))
      if (visible !== undefined && trimmed.length < deny.length) {
        try {
          const dispose = ctx.effect(() => agentTools.restrict({ deny: trimmed }), 'mcp-skills-controller: mcp mask')
          log?.debug?.(`mcp-skills-controller: session ${sessionId} mask trimmed ${deny.length - trimmed.length} stale name(s)`)
          return dispose
        } catch {
          // 仍然失败：走下面的保底分支。
        }
      }
      log?.debug?.(`mcp-skills-controller: cannot install mask for ${sessionId}: ${String(error?.message ?? error)}`)
      return undefined
    }
  }

  /**
   * 按给定决策表为一个会话安装掩码。**内部方法，入口是 applyFor/applyToAgent。**
   *
   * 安装顺序是「先装新、成功后再撤旧」：这是已知 fail-open 的修复点。`restrict()`
   * 校验未知名字会抛错（服务器断线竞态），旧实现先撤旧再装新，失败时该会话在
   * 下一轮对账前完全放开；现在失败只意味着「新掩码没装上」，旧掩码继续生效。
   *
   * `restrict()` 与 disposer 都会同步发 `tools/change`，reconcile 用 rescan 折叠
   * 重入，所以这里可以按直线顺序写。掩码注册在 `agent.ctx` 上，再用插件 ctx 的
   * effect 包一层作为第二个持有点：插件热重载或会话销毁都不会留下抹不掉的掩码。
   * `explicit` 是该会话的显式覆盖项集合（RPC 切换写入；reconcile 从上一代接手）。
   */
  const install = (agent, catalog, decisions, explicit) => {
    const sessionId = String(agent.id)
    // 同一会话的同步重入一律跳过：外层安装完成后会用本次决策统一收尾。
    if (installing.has(sessionId)) return
    installing.add(sessionId)
    try {
      installOnce(agent, catalog, decisions, explicit)
    } finally {
      installing.delete(sessionId)
    }
  }

  /** 真正执行一次安装；只由带重入保护的 install 调用。 */
  const installOnce = (agent, catalog, decisions, explicit) => {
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
    const agentTools = agent.ctx?.tools
    if (deny.length > 0 && agentTools === undefined) {
      // agent.ctx 缺失属异常场景：保留旧掩码与旧记录，下一轮对账重试。
      return
    }
    let dispose
    if (deny.length > 0) {
      dispose = installMask(agentTools, deny, sessionId)
      if (dispose === undefined) {
        // 新掩码装不上：旧掩码继续生效，记录保持原样；下一轮对账按新名字集合重试。
        return
      }
      log?.debug?.(`mcp-skills-controller: session ${sessionId} hides ${deny.length} MCP tool(s)`)
    }
    // 新产物已就位（或本来就不需要掩码），此时才撤旧。
    if (previous !== undefined) clearSession(sessionId)
    // 记录无条件建立：deny 为空只是不装掩码，冻结决策表必须留存——否则全开
    // 会话在后续 tools/change 重算时会按当下 global 重新定型，违背「创建时定型」。
    const record = {
      generation,
      key,
      dispose,
      decisions,
      explicit,
      release: () => { try { dispose?.() } catch {} },
    }
    registry.register(sessionId, record)
  }

  /** 决策表（对外）：把服务器目录展开成决策目标后交给共享登记表。 */
  const decisionsFor = (agent, sessionId, catalog) => frozenDecisions(
    agent,
    sessionId,
    decisionRows(catalog),
  )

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
    const { decisions, explicit } = registry.mergeChanges(agent, sessionId, decisionRows(catalog), changes)
    install(agent, catalog, decisions, explicit)
  }

  /**
   * @internal 只读诊断：agent 是否找到、已装掩码指纹、agent 实际可见的 MCP 工具名。
   * 不修改任何登记，供排障使用。
   *
   * 注意「模型可见」在 0.2.3+ 的 PTC 会话里恒为 0：那类 root 只对外承认 `run_code`，
   * MCP 工具改为程序内绑定。这不是掩码失效——`restrict` 在该层之前就完成了过滤。
   */
  const debugFor = (agent, sessionId, catalog) => {
    const record = installed.get(sessionId)
    const tools = ctx.get('tools')
    let mcpVisible = []
    try {
      if (agent !== undefined) {
        const definitions = readToolDefinitions(tools, agent)
        if (definitions !== undefined) {
          mcpVisible = definitions
            .map((definition) => definition.name)
            .filter((name) => name.startsWith(PUBLIC_PREFIX))
        }
      }
    } catch (error) {
      mcpVisible = [`ERROR: ${String(error?.message ?? error)}`]
    }
    return {
      agentFound: agent !== undefined,
      deny: denyFrom(catalog, decisionsFor(agent, sessionId, catalog)),
      record: record === undefined
        ? undefined
        : {
          currentGeneration: record.generation === generation,
          keyLength: record.key.length,
          explicitCount: record.explicit?.size ?? 0,
        },
      mcpVisible,
    }
  }

  return {
    reconcile,
    applyFor,
    applyToAgent,
    /** @internal 供快照统计隐藏工具数，不改动任何登记。 */
    denyFor: (agent, sessionId, catalog) => denyFrom(catalog, decisionsFor(agent, sessionId, catalog)),
    /** 供快照使用：生效决策表（空白会话实时跟随，已开始会话显示定型值）。 */
    decisionsFor,
    debugFor,
    clearSession,
    disposeMine: registry.disposeMine,
  }
}
