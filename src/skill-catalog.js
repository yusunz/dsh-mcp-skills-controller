/**
 * skills 全清单冷读：不创建 Agent 就拿到「全局层 + 各 agent preset 层」的合并目录。
 *
 * DSH 的 skills 注册表是分层结构：宿主行与仓库插件落在全局层，agent preset 的
 * standing 组合落在各自 preset 层；读合并按 `[全局层, ...作用域链]` 进行，最近层
 * 同名条目无条件胜出。宿主侧无作用域的 `ctx.skills.list()` 只能看到全局层，preset
 * 提供的技能（官方 agent-preset 的 dsh-doc 等）必须经 `agentPresets.acquireScope(id)`
 * 拿到 preset 层的 scope key 再冷读——这是 rc.5 就存在的官方回退通道。
 *
 * 合并规则与注册表一致：preset 层条目覆盖全局层同名（preset 层离 agent 更近）。
 *
 * @module skill-catalog
 */

/**
 * @typedef {Object} SkillRow
 * @property {string} name kebab-case 技能名。
 * @property {string} description 路由描述。
 * @property {string} source 发现来源标签。
 * @property {string} provider 拥有技能体的 provider。
 * @property {{ modelInvocable: boolean, userInvocable: boolean }} invocation 调用策略。
 * @property {string | undefined} [path] 指令文件绝对路径（虚拟技能没有）。
 */

/**
 * 是否项目级技能：DSH skill-filesystem 的项目根来源是 `project-dsh`
 * （`<projectRoot>/.dsh/skills`）与 `project-agents`（`<projectRoot>/.agents/skills`）。
 * 项目级技能只在会话级出现，没有全局默认，忽略 state.skills.global。
 * @param source 技能的 source 标签。
 */
export function isProjectSource(source) {
  return typeof source === 'string' && source.startsWith('project-')
}

/**
 * 冷读一次技能目录。
 * @param ctx 插件上下文（经 `ctx.get` 机会式获取 `skills` 与 `agentPresets`）。
 * @param log 日志对象（可为 console）。
 * @param cwd 会话工作区；传入时项目级技能根参与发现，省略时为全局视图。
 * @param options.presetId 会话实际装备的 preset；传入时只读该 preset 层
 *   （避免列出本会话没有装备的其它 preset 技能）；省略时读全部 preset 层
 *   （设置页全局视图用）。
 * @returns Promise<{ skills: SkillRow[], complete: boolean }> complete=false 表示
 *   有 provider 未完成发现或某个 preset 层读取失败，目录可能不完整。
 */
export async function readSkillCatalog(ctx, log, cwd, options = {}) {
  const skills = ctx.get('skills')
  if (skills === undefined) {
    return { skills: [], complete: false }
  }
  const presetId = typeof options?.presetId === 'string' && options.presetId.length > 0
    ? options.presetId
    : undefined
  /** @type {Map<string, SkillRow>} */
  const merged = new Map()
  let complete = true

  // 1) 全局层。snapshot 比 list 多返回 complete，供 UI 提示「可能不完整」。
  try {
    const globalView = await skills.snapshot({ cwd })
    for (const row of globalView.skills) merged.set(row.name, row)
    if (!globalView.complete) complete = false
  } catch (error) {
    // 全局目录服务不可用不该让整个面板失败：preset 层仍有价值，标记不完整。
    complete = false
    log?.warn?.(`mcp-skills-controller: global skill catalog failed: ${String(error?.message ?? error)}`)
  }

  // 2) preset 层。agentPresets 缺失（rosterless 部署）时只有全局层，不算失败。
  const presets = ctx.get('agentPresets')
  if (presets !== undefined) {
    let roster = []
    try {
      roster = await presets.list()
    } catch (error) {
      complete = false
      log?.warn?.(`mcp-skills-controller: agentPresets.list failed: ${String(error?.message ?? error)}`)
    }
    if (presetId !== undefined) {
      // 只读本会话实际装备的 preset 层；找不到说明 roster/header 不一致，标记不完整。
      roster = roster.filter((preset) => preset.id === presetId)
      if (roster.length === 0) complete = false
    }
    for (const preset of roster) {
      try {
        // acquireScope 返回 { key, [Symbol.asyncDispose] } 租约：读到 preset 层的
        // 当前修订而不创建 Agent；用完必须释放，否则 generation 一直被保留。
        const lease = await presets.acquireScope(preset.id)
        try {
          const presetView = await skills.snapshot({ scope: lease.key, cwd })
          for (const row of presetView.skills) merged.set(row.name, row)
          if (!presetView.complete) complete = false
        } finally {
          await lease[Symbol.asyncDispose]()
        }
      } catch (error) {
        // 单个 preset 损坏（挂载失败/不存在）只影响它自己那一层，标记不完整后继续。
        complete = false
        log?.debug?.(`mcp-skills-controller: preset "${preset.id}" catalog failed: ${String(error?.message ?? error)}`)
      }
    }
  }

  const rows = [...merged.values()].sort((left, right) => compareCodePoints(left.name, right.name))
  return { skills: rows, complete }
}

/** 按码点比较（与注册表排序一致，避免 locale 依赖）。 */
function compareCodePoints(left, right) {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}
