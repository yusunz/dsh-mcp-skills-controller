// 状态模型 v3：默认层 + 会话层；MCP 按服务器聚簇，工具挂在服务器节点下。
//
// 结构：
//   { version: 3,
//     mcp: { defaults: { <server>: { enabled?: boolean, tools?: { <raw>: { enabled: boolean } } } },
//            sessions: { <sid>: { <server>: { enabled?: boolean, tools?: {...} } } } },
//     skills: { defaults: { <skill>: { enabled?: boolean } },
//               sessions: { <sid>: { <skill>: { enabled?: boolean } } } } }
//
// 约定（单写者模式）：
// - 键不存在 = 跟随：全局层缺省为「开」；工具缺省为跟随所属服务器；会话缺省为跟随全局。
// - 全局服务器 / 技能只落显式 false（默认开）；工具层 true / false 都保留——true 是
//   「服务器关但该工具开」的唯一表达。
// - 会话层落 true / false；与全局一致的服务器 / 技能覆盖在写入时抑制（等价跟随），
//   工具层不抑制（它的默认值随服务器变化）。
// - 所有函数就地修改传入 state 并返回同一对象；不抛异常。
//
// @module merge

/** 支持的资源种类；MCP 与 skills 的节点形状不同（MCP 服务器可挂工具）。 */
export const KINDS = Object.freeze(['mcp', 'skills'])

/** 当前状态文件版本；v3 起所有资源统一 `{ enabled: boolean }`。 */
export const CURRENT_VERSION = 3

/** 键是否为合法名字/会话 id：非空字符串。 */
function isKey(value) {
  return typeof value === 'string' && value.length > 0
}

/** 是否为普通对象（排除 null 与数组，二者 typeof 都是 'object'）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** kind 是否受支持。 */
function isKind(kind) {
  return KINDS.includes(kind)
}

/** 布尔或 undefined；其余一律视为未记录。 */
function booleanOrUndefined(value) {
  return value === true || value === false ? value : undefined
}

/** 返回全新空状态：带完整骨架，调用方与 UI 可直接取任意字段。 */
export function emptyState() {
  return {
    version: CURRENT_VERSION,
    mcp: { defaults: {}, sessions: {} },
    skills: { defaults: {}, sessions: {} },
  }
}

// #region 清洗与迁移

/** 清洗一组 MCP 工具表：键为裸工具名，值只能含布尔 enabled。 */
function sanitizeTools(raw) {
  const tools = {}
  if (!isPlainObject(raw)) return tools
  for (const [name, entry] of Object.entries(raw)) {
    if (!isKey(name) || !isPlainObject(entry)) continue
    const enabled = booleanOrUndefined(entry.enabled)
    if (enabled === undefined) continue
    tools[name] = { enabled }
  }
  return tools
}

/** 清洗一个 MCP 服务器节点；全局层丢弃冗余的 enabled:true（默认开）。 */
function sanitizeServerNode(raw, { session }) {
  const clean = {}
  const enabled = booleanOrUndefined(raw?.enabled)
  if (enabled !== undefined && (session || enabled === false)) clean.enabled = enabled
  const tools = sanitizeTools(raw?.tools)
  if (Object.keys(tools).length > 0) clean.tools = tools
  return clean
}

/** 清洗一组 MCP 资源（defaults + sessions）。 */
function sanitizeMcpGroup(raw) {
  const group = { defaults: {}, sessions: {} }
  const defaults = isPlainObject(raw?.defaults) ? raw.defaults : {}
  for (const [server, node] of Object.entries(defaults)) {
    if (!isKey(server) || !isPlainObject(node)) continue
    const clean = sanitizeServerNode(node, { session: false })
    // 工具值与服务器全局值一致时视作跟随，丢弃（历史遗留的冗余记录）。
    if (isPlainObject(clean.tools)) {
      const follow = clean.enabled !== false
      for (const [name, entry] of Object.entries(clean.tools)) {
        if (entry.enabled === follow) delete clean.tools[name]
      }
      if (Object.keys(clean.tools).length === 0) delete clean.tools
    }
    if (Object.keys(clean).length > 0) group.defaults[server] = clean
  }
  const sessions = isPlainObject(raw?.sessions) ? raw.sessions : {}
  for (const [sessionId, row] of Object.entries(sessions)) {
    if (!isKey(sessionId) || !isPlainObject(row)) continue
    const cleanRow = {}
    for (const [server, node] of Object.entries(row)) {
      if (!isKey(server) || !isPlainObject(node)) continue
      const clean = sanitizeServerNode(node, { session: true })
      // 会话工具与「跟随」会得到的值一致时同样丢弃：全局工具记录 > 会话服务器 > 全局服务器。
      if (isPlainObject(clean.tools)) {
        const serverFollow = clean.enabled !== undefined
          ? clean.enabled
          : group.defaults[server]?.enabled !== false
        for (const [name, entry] of Object.entries(clean.tools)) {
          const recorded = booleanOrUndefined(group.defaults[server]?.tools?.[name]?.enabled)
          const follow = recorded !== undefined ? recorded : serverFollow
          if (entry.enabled === follow) delete clean.tools[name]
        }
        if (Object.keys(clean.tools).length === 0) delete clean.tools
      }
      if (Object.keys(clean).length > 0) cleanRow[server] = clean
    }
    if (Object.keys(cleanRow).length > 0) group.sessions[sessionId] = cleanRow
  }
  return group
}

/** 清洗一组 skills（defaults + sessions）；全局层同样只留显式 false。 */
function sanitizeSkillsGroup(raw) {
  const group = { defaults: {}, sessions: {} }
  const defaults = isPlainObject(raw?.defaults) ? raw.defaults : {}
  for (const [name, entry] of Object.entries(defaults)) {
    if (!isKey(name) || !isPlainObject(entry)) continue
    if (entry.enabled === false) group.defaults[name] = { enabled: false }
  }
  const sessions = isPlainObject(raw?.sessions) ? raw.sessions : {}
  for (const [sessionId, row] of Object.entries(sessions)) {
    if (!isKey(sessionId) || !isPlainObject(row)) continue
    const cleanRow = {}
    for (const [name, entry] of Object.entries(row)) {
      if (!isKey(name) || !isPlainObject(entry)) continue
      const enabled = booleanOrUndefined(entry.enabled)
      if (enabled !== undefined) cleanRow[name] = { enabled }
    }
    if (Object.keys(cleanRow).length > 0) group.sessions[sessionId] = cleanRow
  }
  return group
}

/**
 * v1 / v2 迁移：把扁平的 global / bySession 搬到 defaults / sessions。
 * v2 的 mcpTools 记录在无目录上下文时无法可靠拆出服务器名（服务器名可能含 `__`），
 * 且该特性尚未发布，迁移时直接丢弃；旧文件的工具行为回到「跟随服务器」。
 */
function migrateLegacy(raw) {
  const state = emptyState()
  const mcp = isPlainObject(raw?.mcp) ? raw.mcp : {}
  const mcpGlobal = isPlainObject(mcp.global) ? mcp.global : {}
  for (const [server, enabled] of Object.entries(mcpGlobal)) {
    if (isKey(server) && enabled === false) state.mcp.defaults[server] = { enabled: false }
  }
  const mcpBySession = isPlainObject(mcp.bySession) ? mcp.bySession : {}
  for (const [sessionId, row] of Object.entries(mcpBySession)) {
    if (!isKey(sessionId) || !isPlainObject(row)) continue
    const cleanRow = {}
    for (const [server, mode] of Object.entries(row)) {
      if (!isKey(server) || (mode !== 'on' && mode !== 'off')) continue
      // 与全局一致的覆盖等价跟随，迁移时丢弃。
      const globalOff = state.mcp.defaults[server]?.enabled === false
      if ((mode === 'on' && !globalOff) || (mode === 'off' && globalOff)) continue
      cleanRow[server] = { enabled: mode === 'on' }
    }
    if (Object.keys(cleanRow).length > 0) state.mcp.sessions[sessionId] = cleanRow
  }

  const skills = isPlainObject(raw?.skills) ? raw.skills : {}
  const skillsGlobal = isPlainObject(skills.global) ? skills.global : {}
  for (const [name, enabled] of Object.entries(skillsGlobal)) {
    if (isKey(name) && enabled === false) state.skills.defaults[name] = { enabled: false }
  }
  const skillsBySession = isPlainObject(skills.bySession) ? skills.bySession : {}
  for (const [sessionId, row] of Object.entries(skillsBySession)) {
    if (!isKey(sessionId) || !isPlainObject(row)) continue
    const cleanRow = {}
    for (const [name, mode] of Object.entries(row)) {
      if (!isKey(name) || (mode !== 'on' && mode !== 'off')) continue
      const globalOff = state.skills.defaults[name]?.enabled === false
      if ((mode === 'on' && !globalOff) || (mode === 'off' && globalOff)) continue
      cleanRow[name] = { enabled: mode === 'on' }
    }
    if (Object.keys(cleanRow).length > 0) state.skills.sessions[sessionId] = cleanRow
  }
  return state
}

/**
 * 深度清洗外部来源（磁盘/调用方）的原始状态，返回新对象；畸形内容逐项丢弃，绝不抛错。
 * v3 形状（mcp.defaults / mcp.sessions）走清洗；旧扁平形状走迁移。
 */
export function normalizeState(raw) {
  if (!isPlainObject(raw)) return emptyState()
  const isV3 = isPlainObject(raw.mcp)
    && (isPlainObject(raw.mcp.defaults) || isPlainObject(raw.mcp.sessions))
  const state = isV3
    ? { version: CURRENT_VERSION, mcp: sanitizeMcpGroup(raw.mcp), skills: sanitizeSkillsGroup(raw.skills) }
    : migrateLegacy(raw)
  state.version = Number.isInteger(raw.version) && raw.version > CURRENT_VERSION
    ? raw.version
    : CURRENT_VERSION
  return state
}

// #endregion

// #region 节点操作

/** 取服务器 / 技能节点；不存在或形状不对返回 undefined。 */
function nodeOf(map, name) {
  return isPlainObject(map?.[name]) ? map[name] : undefined
}

/** 确保节点存在。 */
function ensureNode(map, name) {
  if (!isPlainObject(map[name])) map[name] = {}
  return map[name]
}

/** 删掉空节点（空 tools 一并清掉）。 */
function pruneNode(map, name) {
  const node = map[name]
  if (!isPlainObject(node)) return
  if (isPlainObject(node.tools) && Object.keys(node.tools).length === 0) delete node.tools
  if (Object.keys(node).length === 0) delete map[name]
}

/** 删掉空的会话行。 */
function pruneSessionRow(state, kind, sessionId) {
  const row = state[kind].sessions[sessionId]
  if (!isPlainObject(row)) return
  for (const name of Object.keys(row)) pruneNode(row, name)
  if (Object.keys(row).length === 0) delete state[kind].sessions[sessionId]
}

/** 删除会话层某名字的显式值（不触碰该节点的工具表）。 */
function deleteSessionEntry(state, kind, sessionId, name) {
  const row = state[kind].sessions?.[sessionId]
  if (!isPlainObject(row) || !isPlainObject(row[name])) return
  delete row[name].enabled
  pruneSessionRow(state, kind, sessionId)
}

/** 全局层某名字是否显式关闭。 */
function globalOff(state, kind, name) {
  return state?.[kind]?.defaults?.[name]?.enabled === false
}

// #endregion

// #region 通用三态（MCP 服务器 / skills）

/**
 * 判定某名字在指定会话下是否生效。
 * 顺序：会话覆盖优先；项目级技能跳过 global、默认开；否则看 global（只有显式 false 才关）。
 * sessionId 为空字符串/undefined 等无效值时跳过会话层，即全局视图。
 */
export function effectiveOn(state, kind, sessionId, name, options = {}) {
  if (!isKind(kind)) return true
  const session = isKey(sessionId) ? booleanOrUndefined(state?.[kind]?.sessions?.[sessionId]?.[name]?.enabled) : undefined
  if (session === true) return true
  if (session === false) return false
  if (options?.project === true) return true
  return !globalOff(state, kind, name)
}

/** 会话层三态：'on' / 'off' / 'follow'（未记录）。 */
export function sessionMode(state, kind, sessionId, name) {
  const value = isKey(sessionId)
    ? booleanOrUndefined(state?.[kind]?.sessions?.[sessionId]?.[name]?.enabled)
    : undefined
  return value === true ? 'on' : value === false ? 'off' : 'follow'
}

/**
 * 设置或清除一条会话覆盖。
 * 'on' / 'off' 写入显式值，但**与默认值一致的覆盖不落盘**（服务器 / 技能默认开，
 * 项目级技能默认开且忽略 global），'follow' 删除记录；工具层不抑制，见下方工具函数。
 */
export function setSessionMode(state, kind, sessionId, name, mode, options = {}) {
  if (!isPlainObject(state)) return state
  if (!isKind(kind) || !isKey(sessionId) || !isKey(name)) return state
  if (mode !== 'on' && mode !== 'off' && mode !== 'follow') return state
  if (mode === 'follow') {
    deleteSessionEntry(state, kind, sessionId, name)
    return state
  }
  const on = mode === 'on'
  const project = options?.project === true
  const equivalent = project ? on : (on ? !globalOff(state, kind, name) : globalOff(state, kind, name))
  if (equivalent) {
    deleteSessionEntry(state, kind, sessionId, name)
    return state
  }
  if (!isPlainObject(state[kind].sessions[sessionId])) state[kind].sessions[sessionId] = {}
  ensureNode(state[kind].sessions[sessionId], name).enabled = on
  return state
}

/**
 * 批量设置会话覆盖。mode 'follow' 时无视 items，删除该会话该资源的所有覆盖；
 * 'on' / 'off' 时逐项走 setSessionMode 语义。
 */
export function setSessionAll(state, kind, sessionId, mode, items, options = {}) {
  if (!isPlainObject(state)) return state
  if (!isKind(kind)) return state
  if (mode === 'follow') {
    if (isKey(sessionId) && isPlainObject(state[kind].sessions?.[sessionId])) {
      delete state[kind].sessions[sessionId]
    }
    return state
  }
  if (mode !== 'on' && mode !== 'off') return state
  if (!Array.isArray(items)) return state
  const projectItems = new Set(Array.isArray(options?.projectItems) ? options.projectItems : [])
  for (const name of items) {
    setSessionMode(state, kind, sessionId, name, mode, { project: projectItems.has(name) })
  }
  return state
}

/**
 * 设置全局开关。默认「开」= 删除显式记录（回到未记录）；显式关写 enabled:false。
 * 不触碰会话层，显式会话覆盖继续压过全局。
 */
export function setGlobalEnabled(state, kind, name, enabled) {
  if (!isPlainObject(state)) return state
  if (!isKind(kind) || !isKey(name) || typeof enabled !== 'boolean') return state
  if (enabled) {
    const node = nodeOf(state[kind].defaults, name)
    if (node !== undefined) {
      delete node.enabled
      pruneNode(state[kind].defaults, name)
    }
    return state
  }
  ensureNode(state[kind].defaults, name).enabled = false
  return state
}

/** 对 items 逐项执行 setGlobalEnabled。 */
export function setGlobalAll(state, kind, enabled, items) {
  if (!Array.isArray(items)) return state
  for (const name of items) setGlobalEnabled(state, kind, name, enabled)
  return state
}

/** 用三态写全局层：on / off / follow（删除记录）。 */
export function setGlobalMode(state, kind, name, mode) {
  if (!isPlainObject(state)) return state
  if (!isKind(kind) || !isKey(name)) return state
  if (mode === 'follow') {
    const node = nodeOf(state[kind].defaults, name)
    if (node !== undefined) {
      delete node.enabled
      pruneNode(state[kind].defaults, name)
    }
    return state
  }
  if (mode === 'on') return setGlobalEnabled(state, kind, name, true)
  if (mode === 'off') return setGlobalEnabled(state, kind, name, false)
  return state
}

// #endregion

// #region MCP 工具层

/**
 * 全局层工具的「跟随值」：只看服务器全局开关（工具全局层就是被写入的层）。
 */
function globalToolFollow(state, server) {
  return state?.mcp?.defaults?.[server]?.enabled !== false
}

/**
 * 会话层工具的「跟随值」：全局工具记录优先，其次会话服务器值，最后全局服务器。
 * 判断抑制时必须排除被写入的会话工具记录本身。
 */
function sessionToolFollow(state, sessionId, server, raw) {
  const recorded = booleanOrUndefined(state?.mcp?.defaults?.[server]?.tools?.[raw]?.enabled)
  if (recorded !== undefined) return recorded
  const sessionServer = booleanOrUndefined(state?.mcp?.sessions?.[sessionId]?.[server]?.enabled)
  if (sessionServer !== undefined) return sessionServer
  return state?.mcp?.defaults?.[server]?.enabled !== false
}

/** 会话层工具三态。 */
export function mcpToolSessionMode(state, sessionId, server, raw) {
  const value = isKey(sessionId)
    ? booleanOrUndefined(state?.mcp?.sessions?.[sessionId]?.[server]?.tools?.[raw]?.enabled)
    : undefined
  return value === true ? 'on' : value === false ? 'off' : 'follow'
}

/** 全局层工具三态。 */
export function mcpToolGlobalMode(state, server, raw) {
  const value = booleanOrUndefined(state?.mcp?.defaults?.[server]?.tools?.[raw]?.enabled)
  return value === true ? 'on' : value === false ? 'off' : 'follow'
}

/** 写会话层工具三态；follow 或与跟随值一致时删除记录（抑制）。 */
export function setMcpToolSession(state, sessionId, server, raw, mode) {
  if (!isPlainObject(state) || !isPlainObject(state.mcp)) return state
  if (!isKey(sessionId) || !isKey(server) || !isKey(raw)) return state
  const clear = () => {
    const node = state.mcp.sessions?.[sessionId]?.[server]
    if (isPlainObject(node?.tools)) delete node.tools[raw]
    pruneSessionRow(state, 'mcp', sessionId)
  }
  if (mode === 'follow') {
    clear()
    return state
  }
  if (mode !== 'on' && mode !== 'off') return state
  const value = mode === 'on'
  // 与「跟随」会得到的值一致时不落盘：关闭再打开不应留下显式 true。
  if (value === sessionToolFollow(state, sessionId, server, raw)) {
    clear()
    return state
  }
  if (!isPlainObject(state.mcp.sessions[sessionId])) state.mcp.sessions[sessionId] = {}
  const node = ensureNode(state.mcp.sessions[sessionId], server)
  if (!isPlainObject(node.tools)) node.tools = {}
  node.tools[raw] = { enabled: value }
  return state
}

/** 写全局层工具三态；follow 或与服务器全局值一致时删除记录（抑制）。 */
export function setMcpToolGlobal(state, server, raw, mode) {
  if (!isPlainObject(state) || !isPlainObject(state.mcp)) return state
  if (!isKey(server) || !isKey(raw)) return state
  const clear = () => {
    const node = nodeOf(state.mcp.defaults, server)
    if (node === undefined) return
    if (isPlainObject(node.tools)) delete node.tools[raw]
    pruneNode(state.mcp.defaults, server)
  }
  if (mode === 'follow') {
    clear()
    return state
  }
  if (mode !== 'on' && mode !== 'off') return state
  const value = mode === 'on'
  // 服务器全局开时写 true 是冗余；服务器关时写 true 才是「单工具突破」。
  if (value === globalToolFollow(state, server)) {
    clear()
    return state
  }
  const node = ensureNode(state.mcp.defaults, server)
  if (!isPlainObject(node.tools)) node.tools = {}
  node.tools[raw] = { enabled: value }
  return state
}

/** 清掉某服务器在会话层的全部工具例外（服务器开关 = 整组重置）。 */
export function clearMcpToolsSession(state, sessionId, server) {
  if (!isPlainObject(state) || !isPlainObject(state.mcp)) return state
  const row = state.mcp.sessions?.[sessionId]
  const node = isPlainObject(row?.[server]) ? row[server] : undefined
  if (node === undefined) return state
  delete node.tools
  pruneSessionRow(state, 'mcp', sessionId)
  return state
}

/** 清掉某服务器在全局层的全部工具例外。 */
export function clearMcpToolsGlobal(state, server) {
  if (!isPlainObject(state) || !isPlainObject(state.mcp)) return state
  const node = nodeOf(state.mcp.defaults, server)
  if (node === undefined) return state
  delete node.tools
  pruneNode(state.mcp.defaults, server)
  return state
}

/** 清掉某会话的全部 MCP 工具例外（服务器全集批量 = 整组重置）。 */
export function clearAllMcpToolsSession(state, sessionId) {
  if (!isPlainObject(state) || !isPlainObject(state.mcp)) return state
  const row = state.mcp.sessions?.[sessionId]
  if (!isPlainObject(row)) return state
  for (const server of Object.keys(row)) {
    if (isPlainObject(row[server])) delete row[server].tools
  }
  pruneSessionRow(state, 'mcp', sessionId)
  return state
}

/** 清掉全局的全部 MCP 工具例外。 */
export function clearAllMcpToolsGlobal(state) {
  if (!isPlainObject(state) || !isPlainObject(state.mcp)) return state
  for (const node of Object.values(state.mcp.defaults)) {
    if (isPlainObject(node)) delete node.tools
  }
  for (const server of Object.keys(state.mcp.defaults)) pruneNode(state.mcp.defaults, server)
  return state
}

// #endregion
