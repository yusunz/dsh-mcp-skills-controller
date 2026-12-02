// 三态合并纯函数：维护 mcp / mcpTools / skills 三类资源的「全局开关 + 每会话覆盖」。
// 约定（单写者模式）：
// - 调用方（index.js）在内存持有权威 state 对象；除 emptyState/normalizeState 外，
//   本模块函数都就地修改传入 state 并返回同一个对象，不产生副本。
// - 默认 global 只落盘显式 false（关闭）；「开」与「未记录」语义等价，写 true 是
//   纯冗余 —— setGlobalEnabled(true) 删除显式记录，normalizeState 清洗遗留 true。
//   工具层（mcpTools）例外：它需要显式 true 表达「服务器关但该工具开」。
// - 默认 bySession[sessionId][name] 只落盘真正偏离全局的覆盖：'off' 遇全局关、
//   'on' 遇全局开 都等价于跟随，抑制不记录；工具层不做抑制（默认值随服务器变化）。
//   未记录 = 跟随全局；「跟随全局」即删除覆盖记录（mode 'follow'）。
// - 只读写内存对象，不做 IO，所有函数绝不抛异常。

/** 支持的资源种类；冻结防止调用方误改常量。 */
export const KINDS = Object.freeze(['mcp', 'mcpTools', 'skills'])

/** 当前状态文件版本；v2 引入 MCP 工具级（`mcpTools`）记录。 */
export const CURRENT_VERSION = 2

/**
 * 每种资源在全局层的存储规则。
 * - `explicitGlobalOn`：全局层是否允许存显式 `true`。只有工具层需要——它的
 *   「默认」取决于所属服务器的生效值，必须能表达「服务器关但该工具开」。
 * - `suppressMatchingOverride`：会话覆盖与该层默认值一致时是否抑制不落盘。
 *   工具层不做抑制：它的默认值随服务器变化，按写时值抑制会误删用户意图。
 */
const KIND_RULES = Object.freeze({
  mcp: { explicitGlobalOn: false, suppressMatchingOverride: true },
  mcpTools: { explicitGlobalOn: true, suppressMatchingOverride: false },
  skills: { explicitGlobalOn: false, suppressMatchingOverride: true },
})

/** 键是否为合法名字/会话 id：非空字符串。 */
function isKey(value) {
  return typeof value === 'string' && value.length > 0
}

/** 是否为普通对象（排除 null 与数组，二者 typeof 都是 'object'）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** kind 是否受支持；不支持的种类一律按「未记录」处理。 */
function isKind(kind) {
  return KINDS.includes(kind)
}

/** 返回全新空状态：带完整骨架，调用方与 UI 可直接取任意字段。 */
export function emptyState() {
  const state = { version: CURRENT_VERSION }
  for (const kind of KINDS) {
    state[kind] = { global: {}, bySession: {} }
  }
  return state
}

/** 只读取已存在的 kind 组；结构缺失或畸形时返回 undefined，不创建任何东西。 */
function findGroup(state, kind) {
  const group = isPlainObject(state) ? state[kind] : undefined
  return isPlainObject(group) ? group : undefined
}

/** 确保写路径所需的 state[kind] 骨架存在，缺失部分就地补齐；state 非普通对象时返回 undefined 表示无处可写。 */
function ensureGroup(state, kind) {
  if (!isPlainObject(state)) return undefined
  if (!isPlainObject(state[kind])) state[kind] = { global: {}, bySession: {} }
  const group = state[kind]
  if (!isPlainObject(group.global)) group.global = {}
  if (!isPlainObject(group.bySession)) group.bySession = {}
  return group
}

/** 删除一个会话的整条覆盖记录（不论内容形状）；bySession 随之为空时连组一起清掉。 */
function deleteSessionRow(group, sessionId) {
  delete group.bySession[sessionId]
  if (Object.keys(group.bySession).length === 0) delete group.bySession
}

/**
 * 深度清洗外部来源（磁盘/调用方）的原始状态，返回新对象；畸形内容逐项丢弃，绝不抛错。
 * - 非普通对象输入整体兜底为 emptyState()；
 * - 键必须是非空字符串：global 只收显式 false（显式 true 与「未记录=默认开」
 *   等价，清洗为未记录）；工具层例外——它允许显式 true，用来表达「服务器关但
 *   该工具开」；bySession 值只接受 'on'/'off'，做覆盖抑制的 kind 会把与 global
 *   一致的覆盖等价跟随、一并清洗；
 * - 条目全空的会话行不保留；畸形组与未知顶层字段丢弃后，对应槽位以空容器归位，
 *   保证输出恒为 emptyState 形状（loadState 的返回值直接作为权威 state，形状必须稳定）；
 * - version 缺失或非法按当前版本 1 处理；正整数原样保留，供上层识别数据来源版本。
 */
export function normalizeState(raw) {
  const state = emptyState()
  if (!isPlainObject(raw)) return state
  // 只升不降：比当前版本更高的状态（未来版本写下的）原样保留版本号，便于上层识别。
  state.version = Number.isInteger(raw.version) && raw.version > CURRENT_VERSION
    ? raw.version
    : CURRENT_VERSION
  for (const kind of KINDS) {
    const rules = KIND_RULES[kind]
    const group = raw[kind]
    if (!isPlainObject(group)) continue
    // global：默认只收显式 false；允许显式开的 kind（工具层）同时保留 true。
    if (isPlainObject(group.global)) {
      for (const [name, enabled] of Object.entries(group.global)) {
        if (!isKey(name)) continue
        if (enabled === false) state[kind].global[name] = false
        else if (enabled === true && rules.explicitGlobalOn) state[kind].global[name] = true
      }
    }
    // bySession：先在局部清洗每行，条目全空的行不进入输出；做覆盖抑制的 kind
    // 会把与 global 一致的覆盖清掉（遗留数据自动瘦身）。
    if (isPlainObject(group.bySession)) {
      for (const [sessionId, row] of Object.entries(group.bySession)) {
        if (!isKey(sessionId) || !isPlainObject(row)) continue
        const cleanRow = {}
        for (const [name, mode] of Object.entries(row)) {
          if (!isKey(name) || (mode !== 'on' && mode !== 'off')) continue
          if (rules.suppressMatchingOverride) {
            const globalOff = state[kind].global[name] === false
            if ((mode === 'on' && !globalOff) || (mode === 'off' && globalOff)) continue
          }
          cleanRow[name] = mode
        }
        if (Object.keys(cleanRow).length > 0) state[kind].bySession[sessionId] = cleanRow
      }
    }
  }
  return state
}

/**
 * 判定某名字在指定会话下是否生效。
 * 顺序：会话覆盖优先（'off' → false，'on' → true）；项目级技能（options.project）
 * 跳过 global 层、默认开启；否则看 global（只有显式 false 才关）；默认开启。
 * sessionId 为空字符串/undefined 等无效值时跳过会话层，即全局视图。
 * kind 非法视为未记录，返回默认开启 true。
 */
export function effectiveOn(state, kind, sessionId, name, options = {}) {
  if (!isKind(kind)) return true
  // 逐层防御取值：state 缺字段或形状畸形一律当作「未记录」，不抛错。
  const group = isPlainObject(state) ? state[kind] : undefined
  const override = isKey(sessionId) && isPlainObject(group?.bySession)
    ? group.bySession[sessionId]?.[name]
    : undefined
  if (override === 'off') return false
  if (override === 'on') return true
  // 项目级技能只跟随项目存在，没有全局默认：全局记录对它不适用。
  if (options?.project === true) return true
  if (group?.global?.[name] === false) return false
  return true
}

/**
 * 会话层覆盖模式：'on'/'off' 为显式覆盖，'follow' 为未记录（跟随全局）。
 * kind 非法、sessionId 无效或无覆盖记录都返回 'follow'。
 */
export function sessionMode(state, kind, sessionId, name) {
  const override = isKind(kind) && isKey(sessionId)
    ? state?.[kind]?.bySession?.[sessionId]?.[name]
    : undefined
  return override === 'on' || override === 'off' ? override : 'follow'
}

/**
 * 设置或清除一条会话覆盖记录。
 * mode 'on'/'off' 写覆盖（骨架缺失就地补齐），但**与默认值一致的覆盖抑制不落盘**
 * （'on' 遇全局开、'off' 遇全局关都等价于跟随 —— 只记录真正偏离默认的覆盖，
 * 避免批量开关把整组无意义条目写进状态文件）；项目级技能（options.project）
 * 的默认值恒为开、忽略 global：'on' 删除记录，'off' 照常写入。
 * 'follow' 删除记录，行随之为空则删行，bySession 组随之为空则连组一起清掉；
 * 其余 mode 不认识，不做任何事。kind/sessionId/name 非法时一律不动，原样返回 state。
 */
export function setSessionMode(state, kind, sessionId, name, mode, options = {}) {
  if (!isKind(kind) || !isKey(sessionId) || !isKey(name)) return state
  if (mode !== 'on' && mode !== 'off' && mode !== 'follow') return state
  if (mode === 'follow') {
    // follow 只删除该名字的覆盖；行随之为空才删行。整个 kind 的恢复由 setSessionAll 负责。
    const group = findGroup(state, kind)
    const bySession = isPlainObject(group?.bySession) ? group.bySession : undefined
    const row = isPlainObject(bySession?.[sessionId]) ? bySession[sessionId] : undefined
    if (row !== undefined && name in row) {
      delete row[name]
      if (Object.keys(row).length === 0) deleteSessionRow(group, sessionId)
    }
    return state
  }
  const group = ensureGroup(state, kind)
  if (!group) return state
  // 覆盖抑制：与默认值一致的覆盖等价于跟随，不落盘。项目级技能的默认值恒为开，
  // 因此 'on' 一律删除记录、'off' 一律保留（不受同名 global 记录影响）。
  // 工具层不做抑制（见 KIND_RULES）：它的默认值随服务器变化，抑制会误删意图。
  const rules = KIND_RULES[kind]
  const project = options?.project === true
  if (rules.suppressMatchingOverride) {
    const globalOff = group.global[name] === false
    if ((mode === 'on' && (project || !globalOff)) || (mode === 'off' && !project && globalOff)) {
      if (isPlainObject(group.bySession[sessionId])) {
        delete group.bySession[sessionId][name]
        if (Object.keys(group.bySession[sessionId]).length === 0) deleteSessionRow(group, sessionId)
      }
      return state
    }
  }
  // 该会话已有畸形行时直接重置为空对象，保证写入结果形状可靠。
  if (!isPlainObject(group.bySession[sessionId])) group.bySession[sessionId] = {}
  group.bySession[sessionId][name] = mode
  return state
}

/**
 * 批量设置一个会话下多个名字的覆盖。
 * mode 'follow' 时无视 items，把该 kind 该会话的整行删除；
 * mode 'on'/'off' 时逐项走 setSessionMode 语义，items 为空数组或非数组则不动。
 * options.projectItems 列出本次批量里属于项目级的名字（项目技能忽略 global）。
 */
export function setSessionAll(state, kind, sessionId, mode, items, options = {}) {
  if (!isKind(kind)) return state
  if (mode === 'follow') {
    if (!isKey(sessionId)) return state
    const group = findGroup(state, kind)
    if (isPlainObject(group?.bySession) && sessionId in group.bySession) {
      deleteSessionRow(group, sessionId)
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
 * 设置 global 开关，enabled 必须严格 boolean 才生效；不触碰 bySession，显式覆盖继续压过 global。
 * 「开」与「未记录」语义等价：写 true 是纯冗余（一次无操作的「全部开」会把整个
 * 目录写满条目），因此 enabled=true 删除显式记录回到未记录态。
 */
export function setGlobalEnabled(state, kind, name, enabled) {
  if (!isKind(kind) || !isKey(name) || typeof enabled !== 'boolean') return state
  const group = ensureGroup(state, kind)
  if (!group) return state
  if (enabled) {
    // 默认「开」= 回到未记录态（默认开），而不是写 true；工具层例外——它必须
    // 保留显式 true 才能在所属服务器关闭时仍然生效。
    if (KIND_RULES[kind].explicitGlobalOn) group.global[name] = true
    else delete group.global[name]
    return state
  }
  group.global[name] = false
  return state
}

/** 对 items 逐项执行 setGlobalEnabled；items 非数组视为无操作。 */
export function setGlobalAll(state, kind, enabled, items) {
  if (!Array.isArray(items)) return state
  for (const name of items) {
    setGlobalEnabled(state, kind, name, enabled)
  }
  return state
}

/**
 * 用三态写全局层：`on` / `off` / `follow`（删除记录、回到未记录）。
 * 与 `setSessionMode` 对称，供工具层这类需要「恢复跟随」的全局开关使用；
 * 其余 kind 的 `on` 仍是删除记录（默认开）。
 */
export function setGlobalMode(state, kind, name, mode) {
  if (!isKind(kind) || !isKey(name)) return state
  if (mode === 'follow') {
    const group = ensureGroup(state, kind)
    if (!group) return state
    delete group.global[name]
    return state
  }
  if (mode === 'on') return setGlobalEnabled(state, kind, name, true)
  if (mode === 'off') return setGlobalEnabled(state, kind, name, false)
  return state
}
