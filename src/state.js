// 状态文件读写：把内存中的权威 state 持久化到自管状态文件，并在启动时读回。
// 单写者模式：文件只由本插件进程写，本模块不做并发协调；
// 任何读写失败（不存在、损坏、权限等）都降级为安全值（空状态 / false），绝不抛异常，适配常驻服务。

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { emptyState, normalizeState } from './merge.js'

/** 状态目录名：带 `dsh-` 前缀，避免与 DSH_HOME 下其它工具的目录混在一起。 */
const STATE_DIR = 'dsh-mcp-skills-controller'
/** 旧版目录名：只用于一次性迁移，迁移后仍保留旧文件便于回退。 */
const LEGACY_STATE_DIR = 'mcp-skills-controller'

/** DSH 根目录：DSH_HOME 优先，缺省回退用户主目录下的 .dsh。 */
function stateHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

/**
 * 状态文件路径：`$DSH_HOME/dsh-mcp-skills-controller/state.json`。
 * 每次调用实时读取环境变量，测试才能通过改 DSH_HOME 重定向位置。
 */
export function stateFilePath() {
  return join(stateHome(), STATE_DIR, 'state.json')
}

/** 旧版状态文件路径；只用于读一次迁移。 */
function legacyStateFilePath() {
  return join(stateHome(), LEGACY_STATE_DIR, 'state.json')
}

/** 把损坏的状态文件复制到带时间戳的备份路径；失败时不阻断恢复。 */
function backupCorruptFile(file) {
  try {
    if (!existsSync(file)) return undefined
    const backup = `${file}.corrupt-${Date.now()}`
    copyFileSync(file, backup)
    return backup
  } catch {
    return undefined
  }
}

/**
 * 新目录尚不存在时尝试迁移旧目录状态：只接受能解析的合法 JSON；
 * 复制而不是移动，旧文件保留便于回退。写入失败时本次仍用读到的状态。
 * @param newFile 新状态文件路径。
 */
function loadLegacyReport(newFile) {
  const legacy = legacyStateFilePath()
  let raw
  try {
    raw = readFileSync(legacy, 'utf8')
  } catch {
    return { state: emptyState(), recovered: false }
  }
  try {
    const state = normalizeState(JSON.parse(raw))
    try {
      mkdirSync(dirname(newFile), { recursive: true })
      copyFileSync(legacy, newFile)
    } catch {
      // 复制失败不阻断读取；下一次启动会按旧路径再试一次。
    }
    return { state, recovered: false, migratedFrom: legacy }
  } catch {
    // 旧文件损坏时按没有状态处理，不迁移损坏内容。
    return { state: emptyState(), recovered: false }
  }
}

/**
 * 读状态并报告恢复情况：文件缺失是首次启动（不算恢复）；解析/读取失败时先备份
 * 损坏文件，再回退空状态，并把原因交给上层提示。
 * @returns {{ state: object, recovered: boolean, backupPath?: string, reason?: string, migratedFrom?: string }}
 */
export function loadStateReport() {
  const file = stateFilePath()
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return loadLegacyReport(file)
    const backupPath = backupCorruptFile(file)
    return {
      state: emptyState(),
      recovered: true,
      ...(backupPath === undefined ? {} : { backupPath }),
      reason: String(error?.message ?? error),
    }
  }
  try {
    return { state: normalizeState(JSON.parse(raw)), recovered: false }
  } catch (error) {
    const backupPath = backupCorruptFile(file)
    return {
      state: emptyState(),
      recovered: true,
      ...(backupPath === undefined ? {} : { backupPath }),
      reason: String(error?.message ?? error),
    }
  }
}

/** 读状态（兼容入口）：只返回 state；恢复详情用 loadStateReport。 */
export function loadState() {
  return loadStateReport().state
}

/**
 * 写状态：先建目录，内容写入同目录临时文件后原子 rename 替换，避免写一半被读到。
 * 返回是否成功；失败时尽力清理临时文件，不影响调用方继续使用内存 state。
 */
export function saveState(state) {
  const file = stateFilePath()
  const tmpFile = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(tmpFile, JSON.stringify(state, null, 2) + '\n', 'utf8')
    renameSync(tmpFile, file)
    return true
  } catch {
    try {
      unlinkSync(tmpFile)
    } catch {
      // 临时文件可能从未写成或已被 rename 走，清理失败无需处理。
    }
    return false
  }
}
