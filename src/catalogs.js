/**
 * 目录读取门面：把 MCP / skills 的目录来源收在一处，index.js 只按「会话 / 全局 /
 * 按名」取，不再分别记得哪条路径要传 cwd、哪个 preset。
 *
 * @module catalogs
 */

import { createMcpCatalog } from './mcp-catalog.js'
import { readAgentSkillCatalog, readSkillCatalog } from './skill-catalog.js'
import { cwdOf, presetOf } from './session.js'

/**
 * @param params.ctx 插件上下文。
 * @param params.log 日志对象。
 * @param params.config 解析后的插件配置。
 */
export function createCatalogs({ ctx, log, config }) {
  const mcp = createMcpCatalog(ctx, log, config.extraServers)

  /** 原始读取入口：shadows 引擎按会话的 (cwd, presetId) 复用调用。 */
  const readSkills = (cwd, presetId) => readSkillCatalog(ctx, log, cwd, { presetId })

  return {
    /** MCP 服务器目录（configEditor ∪ 工具前缀分组）。 */
    mcp: () => mcp.serverCatalog(),
    /** 当前部署能否读到 MCP 工具清单；false 时 MCP 开关整体不可用。 */
    mcpReadable: () => mcp.toolsReadable(),
    /** 会话 skills：全局层 + 该会话实际装备的 preset 层。 */
    skillsFor: (agent) => readSkills(cwdOf(agent), presetOf(agent)),
    /**
     * 某 agent 实际可见的技能目录（含 preset 作用域链与项目层）。
     * 供遮蔽的 pre-step 兜底对账使用；keepRuntimeNames 用于把已装遮蔽行放回来。
     */
    readAgentSkills: (agent, signal, keepRuntimeNames) => readAgentSkillCatalog(ctx, log, {
      cwd: cwdOf(agent),
      scope: agent,
      signal,
      keepRuntimeNames,
    }),
    /** 设置页 skills：全部 preset 层（全局默认对所有 preset 生效）。 */
    skillsGlobal: () => readSkillCatalog(ctx, log, undefined),
    /** 按技能名查全局目录；供「所在目录」使用。 */
    skillByName: async (name) => {
      const { skills } = await readSkillCatalog(ctx, log, undefined)
      return skills.find((row) => row.name === name)
    },
    readSkills,
  }
}
