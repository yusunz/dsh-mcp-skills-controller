/**
 * 技能指令文件路径的可用性判断。
 *
 * DSH 的桌面安装把部分随包技能放在 `resources/app.asar` 里：`ctx.fs` 能读，
 * 但操作系统文件管理器把 `app.asar` 当作单个文件，无法进入其内部目录。
 * 这里给宿主与快照提供同一套判断，避免 UI 给出一个必然失败的「所在目录」。
 *
 * @module skill-path
 */

/** 打包在 Electron asar 归档内的路径（按路径分隔符判断，兼容 Windows 与 POSIX）。 */
const PACKED_APP_ASAR = /(^|[\\/])app\.asar[\\/]/i

/**
 * 是否位于 `app.asar` 归档内。
 * @param path 技能指令文件路径；可能缺失或为任意值。
 * @returns 归档内返回 true；普通磁盘路径、`app.asar.unpacked` 等返回 false。
 */
export function isPackedPath(path) {
  return typeof path === 'string' && PACKED_APP_ASAR.test(path)
}
