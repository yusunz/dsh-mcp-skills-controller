/**
 * 打开本机目录：把「查看所在目录」这个动作留在宿主半。
 *
 * 浏览器半没有本机文件系统能力，也不能把任意路径直接交给系统打开——那样
 * RPC 会变成一条任意路径启动器。路径的唯一来源是 index.js 从技能目录里解析
 * 出的指令文件位置，本模块只负责按平台选择固定的打开命令。
 *
 * 命令以 argv 数组直接 spawn，不经过 shell；两个平台抽象（platform /
 * spawnImpl）都可注入，便于在 Windows 上覆盖三条平台分支的测试。
 *
 * @module reveal
 */

import { spawn } from 'node:child_process'

/**
 * 平台对应的目录打开命令。
 * @param platform Node 平台标识。
 * @returns 命令名；不支持的平台返回 undefined。
 */
export function openerCommand(platform = process.platform) {
  if (platform === 'win32') return 'explorer.exe'
  if (platform === 'darwin') return 'open'
  if (platform === 'linux') return 'xdg-open'
  return undefined
}

/**
 * 用系统文件管理器打开一个目录。
 * @param directory 绝对目录路径（调用方已确认存在）。
 * @param options.platform 平台覆盖（测试用）。
 * @param options.spawnImpl spawn 实现覆盖（测试用）。
 * @returns Promise<void> 进程成功启动即 resolve；启动失败 reject。
 */
export async function openDirectory(directory, options = {}) {
  const platform = options.platform ?? process.platform
  const spawnImpl = options.spawnImpl ?? spawn
  const command = openerCommand(platform)
  if (command === undefined) throw new Error(`当前平台不支持打开目录：${platform}`)

  const child = spawnImpl(command, [directory], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  })

  // 只等「进程已经启动」这一个事实，不等退出：Windows 的 explorer.exe 把
  // 请求转交给正在运行的文件资源管理器后立刻退出，退出码并不表达打开结果。
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  child.unref()
}
