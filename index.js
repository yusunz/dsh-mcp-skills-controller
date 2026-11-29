/**
 * dsh-mcp-skills-controller — 宿主半接线。
 *
 * 以「全局持久化默认 + 会话级三态覆盖」统一管理 MCP 服务器与 skills 的注入可见性：
 *   - 状态文件 `$DSH_HOME/dsh-mcp-skills-controller/state.json` 单写者维护（tmp + rename
 *     原子替换，损坏回退「全默认开启」），重启不丢；
 *   - MCP：`agent/created` 时按冻结决策把 `tools.restrict({ deny })` 装到会话作用域
 *     （serial 事件保证首批 prompt 组装前就位）；deny 是展开后的精确工具名；
 *   - skills：`agent/created` 时经 `ctx.get('skills')` 注册同名 runtime 遮蔽
 *     （invocation 双 false），最近作用域层无条件胜出，模型 catalog 与 `/`
 *     命令同时消失；
 *   - 子代理：各自有 session id，按自己的覆盖与全局默认计算，不继承父会话；
 *   - 全局默认变更不追溯运行中会话（创建时定型；会话内手动切换仍实时生效）；
 *     resume 视为新的 agent 创建，按当下全局重新定型。
 *
 * 浏览器半（client.js）经 src/rpc.js 的前缀路由读写，不直接触碰状态文件。
 *
 * @module dsh-mcp-skills-controller
 */

import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  setSessionAll,
  setSessionMode,
  setGlobalAll,
  setGlobalEnabled,
} from './src/merge.js'
import { loadStateReport, saveState } from './src/state.js'
import { createCatalogs } from './src/catalogs.js'
import { isProjectSource, skillGroupOf, skillOrigin } from './src/skill-origin.js'
import { isPackedPath } from './src/skill-path.js'
import { createMcpMaskEngine } from './src/masks.js'
import { createSkillShadowEngine } from './src/shadows.js'
import * as views from './src/views.js'
import { openDirectory } from './src/reveal.js'
import { injectTokenMeta, registerRpc } from './src/rpc.js'
import { handleAgentCreated } from './src/agent-hooks.js'

export const name = 'mcp-skills-controller'
/** webServer 是硬依赖（RPC 路由）；其余服务全部经 ctx.get 机会式获取，缺失降级不崩。 */
export const inject = ['webServer']

/**
 * 解析插件配置（cordis.patch.yml 的 entry config；无静态 schema，保持零依赖）。
 * @param config 原始配置。
 * @returns 归一化后的配置。
 */
export function resolveConfig(config = {}) {
  return {
    /** 全部 MCP 服务器被某会话关闭时，是否连带隐藏共享资源工具。 */
    sharedResourceTools: config.sharedResourceTools !== false,
    /** 额外要识别为 MCP 服务器的名字（服务器暂时没有工具时也能列出）。 */
    extraServers: Array.isArray(config.extraServers)
      ? config.extraServers.filter((name) => typeof name === 'string' && name.length > 0)
      : [],
  }
}

/**
 * 插件入口：装配状态、目录、两个引擎、RPC 路由与事件接线。
 * @param ctx 插件上下文。
 * @param rawConfig 行配置。
 */
export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const log = ctx.logger?.('mcp-skills-controller') ?? console
  // 每次加载生成一枚随机令牌（加密随机源）：这是挡住跨站改写状态的东西。
  const token = randomBytes(32).toString('hex')
  // 权威 state 只在内存持有这一份引用；所有变更经 merge.js 就地修改后统一落盘。
  // 读取时保留恢复报告：损坏文件已备份并回退默认，UI 需要如实提示。
  const stateReport = loadStateReport()
  const state = stateReport.state
  const stateWarning = stateReport.recovered
    ? { recovered: true, ...(stateReport.backupPath === undefined ? {} : { backupPath: stateReport.backupPath }) }
    : undefined
  const persist = () => saveState(state)

  const catalogs = createCatalogs({ ctx, log, config })
  const masks = createMcpMaskEngine({
    ctx,
    log,
    state,
    serverCatalog: catalogs.mcp,
    sharedResourceTools: config.sharedResourceTools,
  })
  const shadows = createSkillShadowEngine({
    ctx,
    log,
    state,
    readCatalog: catalogs.readSkills,
  })

  // #region 会话查找与快照

  /** 在线 agent 查找；会话未运行时返回 undefined，掩码/遮蔽在下次创建时装配。 */
  const findAgent = (sessionId) => (ctx.get('agents')?.list?.() ?? [])
    .find((agent) => String(agent.id) === sessionId)

  /** 会话级技能目录：只读全局层 + 本会话 preset 层，项目 skill 随 cwd 发现。 */
  const readSessionSkills = (sessionId) => catalogs.skillsFor(findAgent(sessionId))

  /** MCP 会话快照：目录 + 生效值 + 三态模式。 */
  const mcpSessionPayload = (sessionId) => {
    const agent = findAgent(sessionId)
    const catalog = catalogs.mcp()
    return views.sessionMcpView({
      sessionId,
      catalog,
      decisions: masks.decisionsFor(agent, sessionId, catalog),
      state,
    })
  }

  /** skills 会话快照：复用调用方已读目录，避免写路径重复冷读。 */
  const skillsSessionPayload = async (sessionId, catalogOverride) => {
    const agent = findAgent(sessionId)
    const catalog = catalogOverride ?? await catalogs.skillsFor(agent)
    return views.sessionSkillsView({
      sessionId,
      catalog,
      decisions: shadows.decisionsFor(agent, sessionId, catalog.skills),
      state,
    })
  }

  /**
   * 会话快照。kind 省略时同时返回 MCP 与 Skills；指定 kind 时只算那一类，
   * 客户端按钮按需请求即可省掉另一半冷读。skillsCatalog 供写路径复用同一份目录。
   */
  const sessionSnapshot = async (sessionId, options = {}) => {
    const kind = options.kind
    let payload
    if (kind === 'mcp') {
      payload = mcpSessionPayload(sessionId)
    } else if (kind === 'skills') {
      payload = await skillsSessionPayload(sessionId, options.skillsCatalog)
    } else {
      payload = {
        ...mcpSessionPayload(sessionId),
        ...(await skillsSessionPayload(sessionId, options.skillsCatalog)),
      }
    }
    return stateWarning === undefined ? payload : { ...payload, stateWarning }
  }

  /** 设置页全局快照：两类目录 + 全局默认值；状态恢复警告如实带出。 */
  const globalSnapshot = async () => {
    const payload = {
      ...views.globalMcpView({ catalog: catalogs.mcp(), state }),
      ...views.globalSkillsView({ catalog: await catalogs.skillsGlobal(), state }),
    }
    return stateWarning === undefined ? payload : { ...payload, stateWarning }
  }

  // #endregion

  // #region 变更处理（RPC handlers）

  /**
   * 会话变更后对运行中的会话立即重算（未运行的会话下次创建时自然生效）。
   * @param kind 资源种类。
   * @param sessionId 会话 id。
   * @param changes Map<name, 'on'|'off'|'follow'>，只含被切换的项。
   * @param skillsCatalog 调用方已读的技能目录（skills 写路径复用，省一次冷读）。
   */
  const reapply = async (kind, sessionId, changes, skillsCatalog) => {
    const agent = findAgent(sessionId)
    if (agent === undefined) return
    if (kind === 'mcp') masks.applyToAgent(agent, changes)
    else await shadows.applyToAgent(agent, changes, skillsCatalog)
  }

  /**
   * 会话写协议：变更 state → 落盘 → 对运行中的会话立即重算 → 返回同一份快照。
   * skills 写路径由调用方传入已读目录，避免重复冷读。
   */
  const commitSession = async ({ kind, session, mutate, changes, skillsCatalog }) => {
    mutate()
    const persisted = persist()
    await reapply(kind, session, changes, skillsCatalog)
    return { persisted, payload: await sessionSnapshot(session, { kind, skillsCatalog }) }
  }

  /** 全局写协议：变更 state → 落盘 → 两个引擎对账 → 返回全局快照。 */
  const commitGlobal = async (mutate) => {
    mutate()
    const persisted = persist()
    masks.reconcile()
    await shadows.reconcile()
    return { persisted, payload: await globalSnapshot() }
  }

  const handlers = {
    sessionSnapshot,

    /** 单项三态切换。项目级技能忽略全局默认，'on' 即回到默认开。 */
    sessionSet: async ({ session, kind, item, mode }) => {
      // skills 写路径只读一次目录：来源判断、立即重算与返回快照共用同一份读数。
      const skillsCatalog = kind === 'skills' ? await readSessionSkills(session) : undefined
      const row = skillsCatalog?.skills.find((entry) => entry.name === item)
      const project = row !== undefined && isProjectSource(row.source)
      return commitSession({
        kind,
        session,
        changes: new Map([[item, mode]]),
        skillsCatalog,
        mutate: () => setSessionMode(state, kind, session, item, mode, { project }),
      })
    },

    /**
     * 整组操作。'follow' = 删除该 kind 该会话全部覆盖并按当下全局重算全部项；
     * 'on'/'off' = 对目录全集逐项写显式覆盖。会话全集包含项目级技能，批量
     * 操作一并包含；项目级技能按自己的默认值（开）做覆盖抑制。
     */
    sessionAll: async ({ session, kind, mode }) => {
      let items
      let projectItems = []
      let skillsCatalog
      if (kind === 'mcp') {
        items = catalogs.mcp().map((server) => server.name)
      } else {
        skillsCatalog = await readSessionSkills(session)
        items = skillsCatalog.skills.map((row) => row.name)
        projectItems = skillsCatalog.skills
          .filter((row) => isProjectSource(row.source))
          .map((row) => row.name)
      }
      return commitSession({
        kind,
        session,
        changes: new Map(items.map((name) => [name, mode])),
        skillsCatalog,
        mutate: () => setSessionAll(state, kind, session, mode, items, { projectItems }),
      })
    },

    globalSnapshot,

    /**
     * 全局单项开关。「开」= 删除显式记录回到未记录态（默认开），不写 true；
     * 随后重算全部在线会话：已开始会话因冻结决策表不动（不追溯），空白会话
     * （新会话页背后的提前创建 agent）实时跟随新默认。
     */
    globalSet: async ({ kind, item, enabled }) => commitGlobal(
      () => setGlobalEnabled(state, kind, item, enabled),
    ),

    /**
     * 全局整组开关；重算语义同 globalSet。项目级技能不在全局目录里。
     * group 省略 = 全部 skills；指定时只作用于该展示分组（user / plugin /
     * preset / other），由宿主按 source 分类挑选，客户端不传名字列表。
     */
    globalAll: async ({ kind, enabled, group }) => {
      let items
      if (kind === 'mcp') {
        items = catalogs.mcp().map((server) => server.name)
      } else {
        const catalog = await catalogs.skillsGlobal()
        items = catalog.skills
          .filter((row) => !isProjectSource(row.source))
          .filter((row) => group === undefined
            || skillGroupOf(skillOrigin(row.source).origin) === group)
          .map((row) => row.name)
      }
      return commitGlobal(() => setGlobalAll(state, kind, enabled, items))
    },

    /**
     * 「查看所在目录」：只接收技能名，指令文件位置由宿主目录解析——浏览器半
     * 不能把任意路径交给系统打开，否则 RPC 会变成一条任意路径启动器。
     * 目录不可用时返回 revealed:false + reason，让 UI 显示具体原因。
     */
    revealSkill: async ({ item }) => {
      const row = await catalogs.skillByName(item)
      if (row === undefined) return { revealed: false, reason: 'unknown-skill' }
      // 虚拟技能（由 provider 直接注册、没有指令文件）没有可打开的目录。
      if (typeof row.path !== 'string' || row.path.length === 0) {
        return { revealed: false, reason: 'no-path' }
      }
      // 打包在 app.asar 内的技能：ctx.fs 能读，但文件管理器进不去归档。
      if (isPackedPath(row.path)) return { revealed: false, reason: 'packed' }
      const directory = dirname(row.path)
      if (!existsSync(directory)) return { revealed: false, reason: 'missing-directory' }
      await openDirectory(directory)
      return { revealed: true }
    },
  }

  // #endregion

  // #region 接线

  // RPC 路由 + 页面令牌 meta 注入。
  ctx.effect(() => registerRpc(ctx, { token, log, handlers }), 'mcp-skills-controller: routes')
  ctx.effect(() => ctx.webServer.tapIndex((html) => injectTokenMeta(html, token)), 'mcp-skills-controller: token meta')

  // 新会话（含子代理）：只对刚创建的 agent 安装，避免每次创建都全量扫描已有会话。
  // serial 监听器 await 完成后首批 prompt 才组装；监听器绝不 reject——serial
  // agent/created 监听器失败会回滚会话创建。异常处理集中在 handleAgentCreated。
  ctx.on('agent/created', (payload) => handleAgentCreated({ masks, shadows, log }, payload))

  // 会话销毁：掩码/遮蔽已随 agent 作用域销毁，这里丢弃登记与冻结决策表。
  ctx.on('agent/disposed', (payload) => {
    const agent = payload?.agent
    if (agent === undefined) return
    masks.clearSession(String(agent.id))
    shadows.clearSession(String(agent.id))
  })

  // 工具集合变化（服务器重连、工具列表更新）：按冻结决策重算 deny 展开，
  // 指纹挡住自激。
  ctx.on('tools/change', () => { masks.reconcile() })

  // 技能目录变化（provider 注册/注销、preset 装载）：重算遮蔽差量，指纹挡住自激。
  ctx.on('skills/change', () => { shadows.reconcile() })

  // 插件加载时的存量会话补装；卸载时只清本代装过的记录（下一代接手共享登记表）。
  ctx.effect(() => {
    masks.reconcile()
    shadows.reconcile()
    return () => {
      masks.disposeMine()
      shadows.disposeMine()
    }
  }, 'mcp-skills-controller: initial reconcile')

  // #endregion
}
