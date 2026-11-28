/**
 * 冻结决策的跨代登记表与决策合并。
 *
 * MCP 掩码与 skills 遮蔽共享同一套状态机：每个会话的登记记录、代际、
 * 本代持有集合、已开始/空白会话的决策语义、显式覆盖合并。差异只在「产物」：
 * 掩码产出 deny 名单，遮蔽产出同名 runtime disposer 差量。把共同部分放在这里，
 * 任何「冻结/定型」规则改动只剩一处。
 *
 * @module frozen-registry
 */

import { effectiveOn } from './merge.js'
import { isSessionBlank } from './session.js'

/**
 * @param params.ctx 插件上下文（空白判定用）。
 * @param params.state 权威状态对象。
 * @param params.kind 资源种类（'mcp' | 'skills'）。
 * @param params.symbolKey 进程级登记表的 Symbol 键（热重载跨代接手）。
 * @param params.isProjectRow 判定目录行是否项目级技能；MCP 恒 false。
 * @returns 登记表与决策函数。
 */
export function createFrozenRegistry({ ctx, state, kind, symbolKey, isProjectRow = () => false }) {
  /**
   * 每个会话当前记录。`decisions` 是已开始会话的定型值、空白会话的最近一次
   * 现算值；`explicit` 是显式覆盖项；`release` 由各引擎提供，撤销本记录的产物。
   * @type {Map<string, { generation: symbol, key: string, decisions: Map<string, boolean>, explicit: Set<string>, release?: () => void }>}
   */
  const installed = globalThis[symbolKey] ??= new Map()

  /** 本代模块身份：只比指纹会把上一代失效记录误当现役。 */
  const generation = Symbol(`${String(symbolKey)} generation`)

  /** 本代亲手装过的会话；卸载时只清理这些。 */
  const mine = new Set()

  /**
   * 汇总一个会话对目录中每一项的生效决策。
   *
   * 已开始会话冻结值优先（含上一代接手的），新目录项按当前 state 冻结；
   * 空白会话显式覆盖项读取冻结值钉住，其余实时跟随当前 state。
   */
  const decisionsFor = (agent, sessionId, catalog) => {
    const previous = installed.get(sessionId)
    const blank = isSessionBlank(ctx, agent)
    const frozen = previous?.decisions
    const explicit = previous?.explicit
    const decisions = new Map()
    for (const row of catalog) {
      const name = row.name
      const pinned = blank && explicit?.has(name) === true ? frozen?.get(name) : undefined
      if (pinned !== undefined) {
        decisions.set(name, pinned)
        continue
      }
      if (!blank) {
        const value = frozen?.get(name)
        if (value !== undefined) {
          decisions.set(name, value)
          continue
        }
      }
      decisions.set(name, effectiveOn(state, kind, sessionId, name, {
        project: isProjectRow(row),
      }))
    }
    return decisions
  }

  /**
   * 合并本次 RPC 变更：on/off 写入显式覆盖并钉住，follow 删除覆盖并按当下
   * 全局重算，未提及项沿用冻结值；目录新项按当前 state 冻结。
   * @returns {{ decisions: Map<string, boolean>, explicit: Set<string> }}
   */
  const mergeChanges = (agent, sessionId, catalog, changes) => {
    const previous = installed.get(sessionId)
    const frozen = previous?.decisions
    const explicit = new Set(previous?.explicit ?? [])
    const decisions = new Map()
    for (const row of catalog) {
      const name = row.name
      const project = isProjectRow(row)
      const change = changes?.get?.(name)
      if (change === 'on' || change === 'off') {
        decisions.set(name, change === 'on')
        explicit.add(name)
        continue
      }
      if (change === 'follow') {
        decisions.set(name, effectiveOn(state, kind, sessionId, name, { project }))
        explicit.delete(name)
        continue
      }
      const value = frozen?.get(name)
      decisions.set(name, value !== undefined
        ? value
        : effectiveOn(state, kind, sessionId, name, { project }))
    }
    return { decisions, explicit }
  }

  /** 撤掉某会话记录并释放产物（agent/disposed 时产物已随作用域销毁，这里只清登记）。 */
  const clearSession = (sessionId) => {
    const previous = installed.get(sessionId)
    if (previous === undefined) return
    installed.delete(sessionId)
    try {
      if (typeof previous.release === 'function') {
        previous.release()
      } else if (typeof previous.dispose === 'function') {
        // 兼容热重载前旧代记录：掩码记录用单 disposer。
        previous.dispose()
      } else if (previous.disposers instanceof Map) {
        // 兼容热重载前旧代记录：遮蔽记录用 name → disposer 差量。
        for (const dispose of previous.disposers.values()) {
          try { dispose() } catch {}
        }
        previous.disposers.clear()
      }
    } catch {}
  }

  /** 登记一条本代记录；调用方保证记录带 release。 */
  const register = (sessionId, record) => {
    installed.set(sessionId, record)
    mine.add(sessionId)
  }

  /** 只清登记、不释放产物：安装失败时记录已无有效产物，下一轮重试。 */
  const forget = (sessionId) => {
    installed.delete(sessionId)
    mine.delete(sessionId)
  }

  /** 只清理本代装过的记录。 */
  const disposeMine = () => {
    for (const sessionId of [...mine]) clearSession(sessionId)
    mine.clear()
  }

  return {
    installed,
    generation,
    decisionsFor,
    mergeChanges,
    clearSession,
    register,
    forget,
    disposeMine,
  }
}
