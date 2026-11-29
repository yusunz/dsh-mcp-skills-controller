/**
 * skills 来源分类：把 DSH 的 `source` 投影成两个正交维度。
 *
 * - `scope`：控制语义。`project` 只属于当前会话（无全局默认、不显示 ↺）；
 *   `global` 走「全局默认 + 会话覆盖」。
 * - `origin`：展示归属。`user` 用户根、`project` 项目根、`package` 随包、
 *   `custom` 配置挂载、`plugin` 运行时注册、`unknown` 未知。
 *
 * 注意：`preset` 不是 `source` 能表达的属性——它描述「谁挂载」，而 preset 层
 * 同时包含 custom 与用户根技能；host 层的 bundled 技能也不属于任何 preset。
 * 因此这里只按来源分类，`preset` 只作为设置页展示分组（package + custom）。
 *
 * @module skill-origin
 */

/** 设置页展示分组顺序：用户 → 插件 → 预设 → 其他（项目级不进入全局面板）。 */
export const SKILL_GROUPS = Object.freeze(['user', 'plugin', 'preset', 'other'])

/** `source` → `origin`。未知值按 family 前缀兜底，不猜测归属。 */
const ORIGIN_BY_SOURCE = Object.freeze({
  'user-dsh': 'user',
  'user-agents': 'user',
  'project-dsh': 'project',
  'project-agents': 'project',
  bundled: 'package',
  custom: 'custom',
  runtime: 'plugin',
})

/** `origin` → 展示分组。package 与 custom 都归入「预设」，plugin 单列。 */
const GROUP_BY_ORIGIN = Object.freeze({
  user: 'user',
  project: 'project',
  package: 'preset',
  custom: 'preset',
  plugin: 'plugin',
  unknown: 'other',
})

/**
 * 只读取映射表自有键；`source` 可能来自第三方 provider，避免命中原型链
 * （如 `constructor` / `__proto__`）后把函数当成 origin。
 * @param map 冻结的映射表。
 * @param key 外部传入的键。
 * @returns 命中的值，或 undefined。
 */
function ownValue(map, key) {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined
}

/**
 * 把 DSH 的 `source` 投影成 `{ scope, origin }`。
 * @param source 技能来源标签；可能缺失，也可能是任意第三方字符串。
 */
export function skillOrigin(source) {
  if (typeof source === 'string') {
    const known = ownValue(ORIGIN_BY_SOURCE, source)
    if (known !== undefined) {
      return { scope: known === 'project' ? 'project' : 'global', origin: known }
    }
    // DSH 允许第三方扩展 source；按 family 前缀兜底比精确表更耐新增值。
    if (source.startsWith('project-')) return { scope: 'project', origin: 'project' }
    if (source.startsWith('user-')) return { scope: 'global', origin: 'user' }
  }
  return { scope: 'global', origin: 'unknown' }
}

/**
 * `origin` → 设置页分组；未知 origin 一律归入 other。
 * @param origin {@link skillOrigin} 产出的归属。
 */
export function skillGroupOf(origin) {
  return ownValue(GROUP_BY_ORIGIN, origin) ?? 'other'
}

/**
 * 是否项目级技能。只认 `scope`，不在各调用点重复字符串前缀规则。
 * @param source 技能的 source 标签。
 */
export function isProjectSource(source) {
  return skillOrigin(source).scope === 'project'
}
