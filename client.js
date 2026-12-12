/**
 * dsh-mcp-skills-controller — 浏览器半（client.js）。
 *
 * 会话标题栏与新会话页各放 MCP / Skills 两枚独立按钮：点开浮层对当前会话
 * 做三态覆盖（跟随全局 / 开 / 关）；设置页提供全局默认管理面板。
 * 浏览器半不持有任何持久状态 —— 读写一律经 HTTP 调宿主半的 RPC 路由
 * （/mcp-skills-controller/api/*），本文件只做取数与渲染。
 *
 * 模块自包含：唯一依赖是平台种子 `react`，禁止 require 其他 DSH client 包。
 */

window.__ModuleLoader__.load({
  id: 'dsh-mcp-skills-controller',
  factory: (require) => {
    const React = require('react')

    const NS = 'mcp-skills-controller'
    const API = '/mcp-skills-controller/api'
    const TOKEN_META = 'dsh-mcp-skills-controller'
    // 设置页 skills 展示分组顺序；项目级只属于会话，不进入全局面板。
    const SKILL_GROUP_ORDER = ['user', 'plugin', 'preset', 'other']

    // settings.section 槽位按契约不声明 locale 字段，拿不到槽注入的 t；
    // apply 时绑定一份模块级兜底，GlobalPanel 内 `props.t ?? boundT`。
    let boundT = (key) => key

    // #region 文案

    const zh = {
      'menu.title.mcp': '管理本会话可用的 MCP 服务器',
      'menu.title.skills': '管理本会话可见的 skills',
      'scope.session': '仅本会话生效',
      'scope.default': '将用于之后新建的会话',
      'scope.project': '项目',
      'group.user': '用户',
      'group.plugin': '插件',
      'group.preset': '预设',
      'group.other': '其他',
      'action.followAll': '跟随全局',
      'action.followItem': '恢复跟随全局默认',
      'action.allOn': '全部开',
      'action.allOff': '全部关',
      'action.groupOn': '分组开',
      'action.groupOff': '分组关',
      'state.loading': '读取中…',
      'state.failed': '读取失败',
      'state.retry': '重试',
      'state.saving': '保存中…',
      'state.unsaved': '未写入磁盘',
      'state.corrupt': '状态文件损坏，已备份并恢复默认',
      'global.on': '全局默认：开',
      'global.off': '全局默认：关',
      'badge.all': '全开',
      'badge.none': '全关',
      'mcp.empty': '没有已安装的 MCP 服务器',
      'mcp.emptyHint': '在 设置 → 插件 里安装一个 MCP 服务器后，它会出现在这里。',
      'mcp.disconnected': '未连接',
      'mcp.connected': '已连接',
      'mcp.tools': '个工具',
      'mcp.toolGroup': '工具',
      'skills.empty': '没有可见的 skills',
      'skills.incomplete': '清单可能不完整',
      'settings.title': 'MCP & Skills 全局默认',
      'settings.note': '全局默认影响新建会话；会话内可用会话按钮单独覆盖',
      'section.mcp': 'MCP 服务器',
      'section.skills': 'Skills',
      'action.refresh': '刷新',
      'action.orphans': '清理孤立覆盖',
      'action.orphansClean': '确认清理',
      'action.cancel': '取消',
      'orphans.confirm': '将清理孤立会话覆盖：',
      'orphans.none': '没有孤立会话覆盖',
      'orphans.cleaned': '已清理孤立会话覆盖',
      'action.expand': '展开详情',
      'action.collapse': '收起详情',
      'action.reveal': '所在目录',
      'mcp.noTools': '没有工具',
      'mcp.onDemand': '按需加载',
      'mcp.onDemandHint': '工具不直接注入；模型按需通过加载器取用，关闭服务器即无法加载。',
      'mcp.unreadable': '当前部署读不到工具清单，MCP 开关无法生效。',
      'reveal.unknownSkill': '技能已不存在',
      'reveal.noPath': '该技能没有文件位置',
      'reveal.missingDirectory': '目录已不存在',
      'reveal.packed': '该技能打包在应用内，没有可打开的本地目录',
      'reveal.failed': '打开目录失败',
    }

    const en = {
      'menu.title.mcp': 'Choose the MCP servers this conversation can use',
      'menu.title.skills': 'Choose the skills this conversation can use',
      'scope.session': 'This conversation only',
      'scope.default': 'Applies to new conversations from here',
      'scope.project': 'Project',
      'group.user': 'Users',
      'group.plugin': 'Plugins',
      'group.preset': 'Preset',
      'group.other': 'Other',
      'action.followAll': 'Follow global',
      'action.followItem': 'Follow global default',
      'action.allOn': 'All on',
      'action.allOff': 'All off',
      'action.groupOn': 'Group on',
      'action.groupOff': 'Group off',
      'state.loading': 'Loading…',
      'state.failed': 'Load failed',
      'state.retry': 'Retry',
      'state.saving': 'Saving…',
      'state.unsaved': 'not written to disk',
      'state.corrupt': 'The state file was corrupt; backed up and reset to defaults',
      'global.on': 'Global default: On',
      'global.off': 'Global default: Off',
      'badge.all': 'All on',
      'badge.none': 'All off',
      'mcp.empty': 'No MCP server is installed',
      'mcp.emptyHint': 'Install an MCP server under Settings → Plugins and it shows up here.',
      'mcp.disconnected': 'not connected',
      'mcp.connected': 'Connected',
      'mcp.tools': 'tools',
      'mcp.toolGroup': 'Tools',
      'skills.empty': 'No skills are visible',
      'skills.incomplete': 'The skill list may be incomplete',
      'settings.title': 'MCP & Skills defaults',
      'settings.note': 'Global defaults apply to new conversations; override them per conversation with the session buttons.',
      'section.mcp': 'MCP servers',
      'section.skills': 'Skills',
      'action.refresh': 'Refresh',
      'action.orphans': 'Clean orphan overrides',
      'action.orphansClean': 'Clean',
      'action.cancel': 'Cancel',
      'orphans.confirm': 'Overrides to remove:',
      'orphans.none': 'No orphaned session overrides',
      'orphans.cleaned': 'Orphaned overrides removed',
      'action.expand': 'Show details',
      'action.collapse': 'Hide details',
      'action.reveal': 'Folder',
      'mcp.noTools': 'No tools',
      'mcp.onDemand': 'on demand',
      'mcp.onDemandHint': 'Tools are not injected directly; the model loads them through a loader, and turning the server off blocks loading.',
      'mcp.unreadable': 'This deployment exposes no tool list, so the MCP toggles cannot take effect.',
      'reveal.unknownSkill': 'The skill no longer exists',
      'reveal.noPath': 'This skill has no file location',
      'reveal.missingDirectory': 'The folder no longer exists',
      'reveal.packed': 'This skill is packaged inside the app and has no local folder to open',
      'reveal.failed': 'Could not open the folder',
    }

    // #endregion

    // #region 令牌与请求

    let cachedToken

    /** 从页面 meta 读令牌；插件晚于页面加载时退回路由获取。 */
    async function token() {
      if (cachedToken !== undefined) return cachedToken
      const meta = document.querySelector(`meta[name="${TOKEN_META}"]`)
      if (meta !== null) {
        const value = meta.getAttribute('content')
        if (typeof value === 'string' && value.length > 0) {
          cachedToken = value
          return cachedToken
        }
      }
      const response = await fetch(`${API}/token`, { credentials: 'same-origin' })
      if (!response.ok) throw new Error(`token ${response.status}`)
      const payload = await response.json()
      if (typeof payload?.token !== 'string' || payload.token.length === 0) {
        throw new Error('token response is empty')
      }
      cachedToken = payload.token
      return cachedToken
    }

    /** 用给定令牌发一次请求；鉴权失败带 status 抛出，供 api 决定是否重取。 */
    async function request(path, options, requestToken) {
      const headers = { 'x-mcp-skills-controller-token': requestToken }
      if (options.payload !== undefined) headers['content-type'] = 'application/json'
      const response = await fetch(`${API}${path}`, {
        method: options.method ?? 'GET',
        headers,
        credentials: 'same-origin',
        signal: options.signal,
        ...options.payload === undefined ? {} : { body: JSON.stringify(options.payload) },
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload?.ok === false) {
        const error = new Error(payload?.error?.message ?? `HTTP ${response.status}`)
        error.status = response.status
        throw error
      }
      return payload
    }

    /**
     * 统一请求。宿主每次加载会换令牌：403 时清缓存、重取并只重试一次；
     * 第二次仍失败就如实抛错，避免无限重试。
     */
    async function api(path, options = {}) {
      const firstToken = await token()
      try {
        return await request(path, options, firstToken)
      } catch (error) {
        if (error?.status !== 403) throw error
        cachedToken = undefined
        const retryToken = await token()
        return request(path, options, retryToken)
      }
    }

    /**
     * 快照读取协议：phase / attempt / error / notice / 请求序号，以及「旧响应
     * 不覆盖新请求 / 不属于当前会话的快照丢弃」。会话面与设置页共用。
     * @param load (signal) => Promise<payload>
     * @param validate (payload) => boolean
     * @param key 会话或资源标识；变化时重新取数。
     * @param enabled 未绑定会话时跳过请求。
     */
    function useSnapshot(load, validate, key, enabled = true) {
      const loadRef = React.useRef(load)
      const validateRef = React.useRef(validate)
      loadRef.current = load
      validateRef.current = validate
      const [state, setState] = React.useState({ phase: 'loading' })
      const [attempt, setAttempt] = React.useState(0)
      const [error, setError] = React.useState()
      const [notice, setNotice] = React.useState()
      const requestRef = React.useRef(0)

      const accept = (requestId, controller, payload) => {
        if (controller.signal.aborted || requestId !== requestRef.current) return false
        return validateRef.current === undefined || validateRef.current(payload)
      }

      React.useEffect(() => {
        if (!enabled) return undefined
        const requestId = ++requestRef.current
        setState({ phase: 'loading' })
        setError(undefined)
        const controller = new AbortController()
        loadRef.current(controller.signal).then((payload) => {
          if (!accept(requestId, controller, payload)) return
          setState({ phase: 'ready', data: payload })
          setNotice(undefined)
        }, (reason) => {
          if (controller.signal.aborted || requestId !== requestRef.current) return
          setState({ phase: 'failed', message: reason instanceof Error ? reason.message : String(reason) })
        })
        return () => controller.abort()
      }, [attempt, key, enabled])

      const retry = () => {
        setState({ phase: 'loading' })
        setError(undefined)
        setAttempt((value) => value + 1)
      }

      const refresh = () => {
        if (!enabled) return
        const requestId = ++requestRef.current
        const controller = new AbortController()
        loadRef.current(controller.signal).then((payload) => {
          if (!accept(requestId, controller, payload)) return
          setState({ phase: 'ready', data: payload })
        }, () => {})
      }

      return { state, setState, error, setError, notice, setNotice, requestRef, retry, refresh }
    }

    /** 写协议：序号校验、busyKey、错误/提示重置；旧写响应不覆盖新状态。 */
    async function runMutation({
      requestRef, setBusyKey, setError, setNotice, busy, run, validate, onSuccess,
    }) {
      const requestId = ++requestRef.current
      setBusyKey(busy)
      setError(undefined)
      setNotice(undefined)
      try {
        const payload = await run()
        if (requestId !== requestRef.current) return
        if (validate !== undefined && !validate(payload)) return
        onSuccess(payload)
      } catch (reason) {
        if (requestId === requestRef.current) {
          setError(reason instanceof Error ? reason.message : String(reason))
        }
      } finally {
        if (requestId === requestRef.current) setBusyKey(undefined)
      }
    }

    // #endregion

    // #region 图标

    /**
     * 官方产品图标：直接引用 ui-theme 挂在 body 开头的图标 sprite
     * （id 由 ui-primitives 的 iconSymbolId 生成，见 artwork.ts）。
     * 不复制 svg path；主题替换 artwork 时这里自动跟随。
     */
    function SpriteIcon({ name, size = 16, className }) {
      const id = `dsw-icon-${name}-regular`
      return React.createElement('svg', {
        width: size, height: size, className, 'data-icon': id, 'aria-hidden': true,
      }, React.createElement('use', { href: `#${id}` }))
    }

    /**
     * MCP 触发器图标。官方图标集没有专用的 MCP/插头符号；取插件接口
     * 图标（cordis-plugin-outline）表达「接入外部能力」的语汇。
     */
    function PlugGlyph({ size = 15 }) {
      return React.createElement(SpriteIcon, { name: 'cordis-plugin-outline', size })
    }

    /** Skills 触发器图标：官方 skill-outline（文档 + 星），与技能行同源。 */
    function SparkGlyph({ size = 15 }) {
      return React.createElement(SpriteIcon, { name: 'skill-outline', size })
    }

    /** 小箭头：官方 chevron-down-outline；14px / caption 色，不随菜单旋转，对齐 agent preset seat。 */
    function Caret({ size = 14, className }) {
      return React.createElement(SpriteIcon, { name: 'chevron-down-outline', size, className })
    }

    /** 设置页导航图标：官方 sliders-two-outline（双滑杆）。 */
    function SlidersGlyph({ size = 16 }) {
      return React.createElement(SpriteIcon, { name: 'sliders-two-outline', size })
    }

    // #endregion

    // 会话级按钮与浮层：逐值照抄官方基准 ——
    //   · trigger 对齐 ui-agent-preset 的 seat（28px 高、radius-sm 8px、
    //     13px/20px、padding 0 8px、gap 4px）+ ghost 交互填充（hover 与
    //     打开态都用 interactive-bg-hover，无 :active 高亮、disabled 0.4）；
    //     caret 取官方 14px chevron-down-outline、label-caption 色，不随菜单旋转；
    //     状态词「全开/n/m」是普通次级文字，不加徽标底 —— 对齐「2 个子智能体」
    //     的纯文字排布。
    //   · 浮层容器取 MenuSurface + SubagentCatalog.menu：radius-lg 16px、
    //     menu-surface-fill 半透明底 + blur(40px) saturate(150%) 毛玻璃、
    //     elevation-prominent 描边阴影（0.5px 发丝描边画在 box-shadow 里）、
    //     padding 6px、宽 360px、max-height min(560px, 100dvh-140px)。
    //   · 行取 CatalogTree 行：min-height 40px、padding 4px 6px 4px 9px、
    //     radius-md 12px、hover interactive-bg-hover（clickarea 基准）、
    //     标题 13px/17px 400、副行 12px/17px tertiary、连接状态用 StateDot 语义
    //     （6px 圆点：连接=success、未连接=error，对照子代理行的运行/停止）。
    //   · 浮层内文字按钮取 CatalogTree 的 .refresh（3px 5px、radius-sm、
    //     hover 底片）；空态与错误取 .notice/.error（11px/16px、padding 8px 10px）。
    const STYLE = `
.msc-wrap { position: relative; display: inline-flex; flex: none; align-self: center; }
.msc-trigger {
  box-sizing: border-box; display: inline-flex; align-items: center; gap: 4px;
  min-height: 28px; padding: 0 8px; max-width: 240px;
  border: none; border-radius: var(--dsw-radius-sm); outline: none;
  background: transparent; color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family); font-size: 13px; line-height: 20px; font-weight: 500;
  white-space: nowrap; cursor: pointer;
}
@media (hover: hover) {
  .msc-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
}
.msc-trigger[data-open="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.msc-trigger:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }
.msc-trigger:disabled { cursor: not-allowed; opacity: .4; }
.msc-icon { flex: none; display: inline-flex; align-items: center; }
.msc-name { overflow: hidden; text-overflow: ellipsis; }
.msc-state { flex: none; color: var(--dsw-alias-label-secondary); font-weight: 400; }
.msc-trigger[data-none="true"] .msc-state { color: var(--dsw-alias-label-caption); }
.msc-caret {
  flex: none; display: inline-flex; align-items: center;
  color: var(--dsw-alias-label-caption);
}
/* 窄视口沿用官方的「控件自限宽」而不是换行：hero 行与标题栏都靠 occupant
   自己变窄来腾空间（workspace chip 限宽 + ellipsis、headerActions 只收 gap）。
   这里两级收缩：先隐藏状态数字，再只留图标 + caret；title 仍带完整说明。 */
@media (max-width: 767px) {
  .msc-trigger { padding: 0 6px; gap: 3px; }
  .msc-state { display: none; }
}
@media (max-width: 560px) {
  .msc-name { display: none; }
}
/* 浮层：MenuSurface 材质（毛玻璃 + prominent 阴影）+ subagent 菜单几何。 */
.msc-menu {
  position: absolute; top: calc(100% + 5px); right: 0; z-index: 100;
  box-sizing: border-box;
  width: 360px; max-height: min(560px, calc(100dvh - 140px)); overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay));
  backdrop-filter: var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%));
  box-shadow: var(--dsw-elevation-prominent, var(--dsw-shadow-lv3));
  font-size: 12px; line-height: 17px;
  color: var(--dsw-alias-label-primary);
}
/* 浮层内部滚动但不显示滚动条：360px 的窄面板里滚动条会挤压内容，也破坏
   毛玻璃边缘；滚轮 / 触控板 / 键盘（PageUp/PageDown）仍可正常滚动。 */
.msc-menu {
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.msc-menu::-webkit-scrollbar { width: 0; height: 0; display: none; }
/* hero 在视口底部附近时向上开，max-height 由 measureMenu 实时写入 inline style。 */
.msc-menu[data-side="top"] { top: auto; bottom: calc(100% + 5px); }
.msc-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  flex-wrap: wrap;
  margin: 0 0 4px; padding: 4px 6px 6px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary);
}
.msc-headActions { display: inline-flex; align-items: center; gap: 2px; flex: none; }
/* 浮层内文字按钮：CatalogTree .refresh 基准（Enter/Space 由浏览器原生处理）。
   .msc-btn 与 .msc-link 只差颜色/过渡，公共声明合并，避免两处同步修改。 */
.msc-link, .msc-btn {
  display: inline-flex; align-items: center; gap: 3px;
  padding: 3px 5px; border: 0; border-radius: var(--dsw-radius-sm);
  background: transparent;
  font-family: var(--dsw-font-family); font-size: 12px; line-height: 18px;
  cursor: pointer;
}
@media (hover: hover) {
  .msc-link:hover:not(:disabled), .msc-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
/* 头部批量动作：次级文字色，hover 提到主文字色。 */
.msc-link { color: var(--dsw-alias-label-secondary); }
@media (hover: hover) {
  .msc-link:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
}
/* 错误区内联动作：继承错误区对比度，保留背景过渡。 */
.msc-btn { color: inherit; transition: background-color 120ms var(--ds-ease-in-out); }
.msc-btn-inline { color: var(--dsw-alias-label-primary); }
.msc-link:focus-visible, .msc-btn:focus-visible {
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.msc-link:disabled, .msc-btn:disabled { opacity: .4; cursor: default; }
/* 行：CatalogTree 行基准 —— hover 底片画在行容器（clickarea 基准）上。 */
.msc-item {
  display: flex; align-items: flex-start; gap: 7px;
  box-sizing: border-box; width: 100%;
  min-height: 40px; padding: 4px 6px 4px 9px;
  border-radius: var(--dsw-radius-md); cursor: default;
  color: var(--dsw-alias-label-primary);
  font-size: 12px; line-height: 17px;
}
@media (hover: hover) {
  .msc-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
.msc-item[data-busy="true"] { opacity: .4; }
/* 会话行外层：主行 + 可选展开的工具组，两者纵向排列。 */
.msc-itemWrap { display: flex; flex-direction: column; min-width: 0; }
.msc-itemActions { display: inline-flex; align-items: center; gap: 4px; flex: none; align-self: center; }
/* 行内开关容器：只做事件隔离，不改变布局。 */
.msc-itemSwitch { display: inline-flex; align-items: center; }
/* 可展开的会话行：整行可点（三角、连接点、标题都算），开关区除外。 */
.msc-item[data-expandable="true"] { cursor: pointer; }
/* 会话行展开的工具组：缩进到服务器名下方，与主行留出一点间距。 */
.msc-itemTools { display: flex; flex-direction: column; padding: 0 6px 6px 30px; min-width: 0; }
.msc-itemTools .msc-toolRow { padding: 2px 0; }
.msc-itemSlot {
  display: inline-flex; flex: none;
  align-items: center; justify-content: center;
  width: 14px; height: 17px;
}
.msc-dot { width: 6px; height: 6px; border-radius: 50%; corner-shape: round; }
.msc-dot[data-state="connected"] { background: var(--dsw-alias-state-success-primary); }
.msc-dot[data-state="disconnected"] { background: var(--dsw-alias-state-error-primary); }
.msc-itemBody { display: flex; flex: 1; flex-direction: column; min-width: 0; }
.msc-itemLabel {
  display: flex; align-items: center; gap: 6px;
  font-size: 13px; line-height: 17px; font-weight: 400;
  color: inherit;
}
/* 名字单独承担省略：项目标签固定在名字右侧，长名字不把标签挤出可视区。 */
.msc-itemName { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msc-itemSecondary {
  display: flex; align-items: baseline; gap: 6px; min-width: 0;
  color: var(--dsw-alias-label-tertiary);
}
/* 主段 flex:1 撑满剩余宽度：「全局默认」状态词钉死在行右缘（对齐三态控件
   左侧成一条线），不随描述长度浮动。 */
.msc-itemSecondaryMain { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msc-itemSecondaryGlob { flex: none; font-variant-numeric: tabular-nums; }
/* 会话行与设置页共用官方 Switch 外观：显式覆盖时右侧另起 ↺。 */
.msc-mode { flex: none; display: inline-flex; align-items: center; gap: 4px; align-self: center; }
/* 单项恢复跟随：24px 图标按钮，仅覆盖存在时出现。 */
.msc-follow {
  box-sizing: border-box; display: inline-flex;
  align-items: center; justify-content: center;
  width: 24px; height: 24px; padding: 0;
  border: none; border-radius: var(--dsw-radius-xs); outline: none;
  background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer;
  transition: color 120ms var(--ds-ease-in-out), background-color 120ms var(--ds-ease-in-out);
}
@media (hover: hover) {
  .msc-follow:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.msc-follow:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }
.msc-follow:disabled { opacity: .4; cursor: default; }
.msc-foot {
  padding: 4px 6px;
  font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary);
}
.msc-empty {
  padding: 8px 10px;
  font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary);
}
.msc-emptyHint { margin-top: 2px; color: var(--dsw-alias-label-caption); }
.msc-err {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  padding: 8px 10px;
  font-size: 11px; line-height: 16px;
  color: var(--dsw-alias-state-error-primary);
}

/* 设置页：逐条照抄原生设计基准 ——
   · 页面骨架取 ui-settings-models 的 ModelsSection（720px、gap 24px、
     页题 16px/24px 500、intro 14px/22px tertiary）；
   · 行取 ui-settings-general 的 DeveloperToolsRow（0.5px border-l2 分隔线、
     题 14px/20px、说明 12px/18px secondary）；整行主区（标题/说明/三角）是
     展开触发器，右侧原生开关是独立动作（点击不冒泡）；展开详情排在主行
     下方（技能描述与位置取 secondary/tertiary）；
   · 展开三角逐值照抄 ui-plugin-manager 的 .detailsToggle/.detailsChevron
     （无边框无背景、13px secondary、14px chevron、展开 rotate(180deg)、
     160ms ease）；图标引用 ui-theme 图标 sprite 的 dsw-icon-* 符号，
     不复制 svg path（主题替换 artwork 时自动跟随）；
   · 开关逐值照抄 ui-primitives 的 Switch.module.css（36×20 轨道、16px
     thumb、开=brand-primary、关=border-l3 轨道 + switch-thumb、位移 16px、
     120ms ease；focus ring 与 reduced-motion 同源）；
   · 动作按钮取 models 的紧凑 secondary 按钮（28px 高、
     0 10px、radius-sm、12px/18px、0.5px border-l3 描边、透明底、
     label-primary、hover interactive-bg-hover-solid）、未连接徽标取 rowTag
     （1px 6px、0.5px l3、radius-xs、11px/16px）、空态取 modelEmpty
     （1px dashed l3、radius-lg、居中 12px/18px）。
   类名与浮层（msc-link/msc-err/msc-empty 等）分开，避免波及会话浮层。 */
.msc-page { box-sizing: border-box; display: flex; flex-direction: column; gap: 24px; max-width: 720px; color: var(--dsw-alias-label-primary); }
.msc-pageHead { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.msc-pageHeaderText { display: flex; flex-direction: column; gap: 4px; }
.msc-pageActions { display: flex; flex: none; align-items: center; gap: 8px; }
.msc-orphanBar {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
  margin-top: 8px; font-size: 13px; line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.msc-pageTitle { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.msc-intro { margin: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-tertiary); }
.msc-section { display: flex; flex-direction: column; }
/* 组卡片：逐值照抄 models 的 rowCard（settings 材质），把整组行框进一张卡。 */
.msc-card {
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  background: var(--dsw-alias-settings-card-fill);
  border-radius: var(--dsw-radius-xl);
  padding: 2px 14px;
}
.msc-sectionHead { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; padding: 0 14px; }
/* 动作按钮组：间距取 models 的 .rowActions（gap 4px）。 */
.msc-sectionTitle { margin: 0; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.msc-spacer { flex: 1; }
/* 设置页 skills 分组：组头（标签 + 三态开关）与组卡片分开；组与组之间留出呼吸。 */
.msc-group { display: flex; flex-direction: column; gap: 8px; }
.msc-group + .msc-group { margin-top: 20px; }
.msc-groupHead { display: flex; align-items: center; gap: 12px; padding: 0 14px; }
.msc-groupTitle { margin: 0; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
/* 动作按钮：逐值照抄 ui-settings-models 的紧凑 secondary 按钮
   （提供方行的紧凑 secondary 按钮）——box-sizing、28px 高、0 10px、radius-sm、
   12px/18px、0.5px border-l3 描边、透明底、label-primary；hover 用
   interactive-bg-hover-solid；focus 用 0 0 0 2px ring；disabled .4。
   原文注释强调 DSH 没有全局 border-box reset，所以这里显式声明。 */
.msc-actionButton {
  box-sizing: border-box; display: inline-flex;
  align-items: center; justify-content: center; gap: 4px;
  height: 28px; padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 12px; line-height: 18px;
  cursor: pointer;
}
@media (hover: hover) {
  .msc-actionButton:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover-solid);
  }
}
.msc-actionButton:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.msc-actionButton:disabled { opacity: .4; cursor: default; }
/* 行改成纵向两段：主行（题/说明 + 动作）+ 可选展开详情，分隔线留在行容器上。 */
.msc-row {
  display: flex; flex-direction: column;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.msc-row:last-child { border-bottom: none; }
.msc-row[data-busy="true"] { opacity: .4; }
.msc-rowMain {
  display: flex; align-items: center; justify-content: space-between; gap: 24px;
  padding: 12px 0;
  cursor: pointer;
}
.msc-rowBody { min-width: 0; }
.msc-rowActions { display: inline-flex; align-items: center; gap: 8px; flex: none; }
.msc-rowTitle { display: flex; align-items: center; gap: 6px; font-size: 14px; line-height: 20px; color: var(--dsw-alias-label-primary); }
.msc-rowDesc {
  margin-top: 4px;
  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 未连接徽标（服务器行）。工具组样式见下方 .msc-tool*。 */
.msc-tag {
  flex: none; display: inline-flex; align-items: center;
  padding: 1px 6px;
  border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-xs, 4px);
  font-size: 11px; line-height: 16px;
  color: var(--dsw-alias-label-secondary);
}
.msc-tag[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
/* 展开三角：视觉指示（整行主区是触发器），取 ui-plugin-manager 的
   .detailsToggle / .detailsChevron 声明子集；chevron 展开 rotate(180deg)、
   160ms ease。图标本体引用主题 sprite，不手写 path。 */
.msc-detailsToggle {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 13px; color: var(--dsw-alias-label-secondary);
}
.msc-detailsChevron { transition: transform 160ms ease; }
.msc-row[data-open="true"] .msc-detailsChevron { transform: rotate(180deg); }
/* 会话行的展开三角走同一个类名，但外层是 .msc-item。 */
.msc-item[data-open="true"] .msc-detailsChevron { transform: rotate(180deg); }
/* 展开详情：与主行同宽；描述允许换行，路径允许任意位置折行。 */
.msc-rowDetail { display: flex; flex-direction: column; gap: 6px; padding: 0 0 12px; }
.msc-detailDesc {
  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.msc-detailMeta { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
.msc-detailEmpty { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
/* 工具组：设置页展开区与会话浮层共用。组头一行（小标题 + 恢复跟随 + 三态开关），
   下面是逐工具行：裸名 + 单行描述 + 三态控件（设置页右侧同款开关）。 */
.msc-toolHead { display: flex; align-items: center; gap: 8px; padding: 2px 0 6px; }
.msc-toolHeadTitle {
  font-size: 11px; line-height: 16px; font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}
.msc-toolRows { display: flex; flex-direction: column; gap: 2px; }
.msc-toolRow { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 3px 0; }
.msc-toolBody { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
.msc-toolName {
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-primary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.msc-toolDesc {
  font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.msc-pathRow { display: flex; align-items: flex-start; gap: 10px; margin-top: 2px; }
/* 长路径会折行；动作按钮不参与收缩，避免「所在目录」被压成两行。 */
.msc-pathRow .msc-actionButton { flex: none; white-space: nowrap; }
.msc-path {
  flex: 1 1 auto; min-width: 0;
  color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px;
  overflow-wrap: anywhere;
}
/* 开关：ui-primitives Switch 的逐值复刻（视觉状态挂在 aria-checked 上）。
   corner-shape: round 必须与满圆角配对——全局超椭圆（ui-theme corner-shape.css
   的 * / *::before / *::after 规则）会把胶囊两端方化、thumb 压成 squircle，
   官方 Switch 正是用这条声明退出的。 */
.msc-switch {
  box-sizing: border-box; position: relative; flex: 0 0 auto;
  width: 36px; height: 20px; padding: 2px;
  border: 0; border-radius: 999px; corner-shape: round;
  background: var(--dsw-alias-border-l3); cursor: pointer;
}
.msc-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }
.msc-switch:disabled { cursor: default; opacity: .5; }
.msc-switch:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.msc-switch::after {
  content: ""; display: block;
  width: 16px; height: 16px; border-radius: 50%; corner-shape: round;
  background: var(--dsw-alias-label-primary-foreground);
  transition: transform 120ms ease;
}
.msc-switch[aria-checked="false"]::after { background: var(--dsw-alias-switch-thumb); }
.msc-switch[aria-checked="true"]::after { transform: translateX(16px); }
/* 部分开启：保持开关的滑块结构——轨道同「开」态，滑块居中，内部一道
   轨道色横杠（减号），表示「既非全开也非全关」。比起空心圈 + 实心点，
   它仍然读作一个开关，而不是两个圆点。 */
.msc-switch[aria-checked="mixed"] { background: var(--dsw-alias-brand-primary); }
.msc-switch[aria-checked="mixed"]::after {
  transform: translateX(8px);
  background: var(--dsw-alias-label-primary-foreground);
}
.msc-switch[aria-checked="mixed"]::before {
  content: ""; position: absolute; z-index: 1;
  left: 50%; top: 50%;
  width: 6px; height: 2px;
  transform: translate(-50%, -50%);
  border-radius: 1px;
  background: var(--dsw-alias-brand-primary);
}
@media (prefers-reduced-motion: reduce) { .msc-switch::after { transition: none; } }
.msc-emptyCard {
  padding: 12px;
  border: 1px dashed var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-lg, 12px);
  text-align: center;
  color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px;
}
.msc-errorText { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary); }
.msc-statusText { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.msc-statusText[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
`

    // #endregion

    // #region 通用件

    /** 回到跟随全局：官方 refresh-outline（弧线 + 回指箭头）。 */
    function RestoreGlyph({ size = 12 }) {
      return React.createElement(SpriteIcon, { name: 'refresh-outline', size })
    }

    /** 一组布尔值的聚合：全开 true、全关 false、混合 'mixed'；空组按 false。 */
    function bulkState(values) {
      if (values.length === 0) return false
      if (values.every((value) => value === true)) return true
      if (values.every((value) => value !== true)) return false
      return 'mixed'
    }

    /** 官方 Switch 外观的通用按钮：会话行、设置页行、区块头与组头共用。
     *  checked 为 true / false / 'mixed'；mixed（部分开启）挂 aria-checked 的第三态。 */
    function SwitchButton({ checked, label, disabled, onClick, title }) {
      const ariaChecked = checked === 'mixed' ? 'mixed' : checked === true ? 'true' : 'false'
      return React.createElement('button', {
        type: 'button',
        className: 'msc-switch',
        role: 'switch',
        'aria-checked': ariaChecked,
        'aria-label': label,
        title,
        disabled: disabled === true,
        onClick,
      })
    }

    /** 会话行开关：显示当前实际生效值；有显式覆盖时右侧出现 ↺ 恢复跟随。 */
    function ModeControl({ checked, name, busy, followable, onFollow, onChange, t }) {
      return React.createElement('div', { className: 'msc-mode' },
      React.createElement(SwitchButton, {
        checked,
        label: name,
        disabled: busy === true,
        onClick: () => { onChange(checked === true ? 'off' : 'on') },
      }),
      followable && React.createElement('button', {
        type: 'button',
        className: 'msc-follow',
        title: t('action.followItem'),
        'aria-label': `${name} — ${t('action.followItem')}`,
        disabled: busy === true,
        onClick: () => { onFollow() },
      }, React.createElement(RestoreGlyph)))
    }

    /** 工具行：裸名 + 单行描述 + 三态控件。设置页与会话浮层共用。
     *  valueKey：全局视图传 'enabled'，会话视图传 'effective'——两者都是「当前
     *  实际状态」，控件显示它；显式覆盖时另出现 ↺ 恢复跟随。 */
    function ToolRow({ tool, valueKey, busy, onSet, t }) {
      const name = tool.rawName ?? tool.name
      return React.createElement('div', { className: 'msc-toolRow', 'data-busy': String(busy) },
      React.createElement('div', { className: 'msc-toolBody' },
      React.createElement('div', { className: 'msc-toolName', title: tool.name }, name),
      tool.description
        ? React.createElement('div', { className: 'msc-toolDesc', title: tool.description }, tool.description)
        : null),
      React.createElement(ModeControl, {
        checked: tool[valueKey] === true,
        name,
        busy: busy === true,
        followable: tool.mode !== 'follow',
        onFollow: () => { onSet(tool, 'follow') },
        onChange: (mode) => { onSet(tool, mode) },
        t,
      }))
    }

    /** 工具组头：只显示「工具 on/total」。整组开关由服务器开关承担（点击会清掉
     *  该服务器的工具级例外），这里不再放第二个「全开」开关，避免语义重叠。 */
    function ToolGroupSummary({ tools, valueKey, t }) {
      const on = tools.filter((tool) => tool[valueKey] === true).length
      return React.createElement('div', { className: 'msc-toolHead' },
      React.createElement('span', { className: 'msc-toolHeadTitle' },
      `${t('mcp.toolGroup')} ${on}/${tools.length}`))
    }

    /**
     * 服务器行的显示状态：以工具聚合为准。没有工具时退回服务器层；
     * 全开 true / 全关 false / 部分开启 'mixed'（= 存在工具级例外）。
     */
    function serverStateOf(row, valueKey) {
      const stats = row?.toolStats
      if (stats === undefined || stats.total === 0) return row?.[valueKey] === true
      if (stats.on === stats.total) return true
      if (stats.on === 0) return false
      return 'mixed'
    }

    /** skills 行共用的悬停摘要：来源、provider 与调用面只进 title，不占版面。 */
    function skillTip(item) {
      const inv = item.invocation
      const parts = [item.source, item.provider]
      if (inv !== undefined && inv !== null) {
        parts.push(`model ${inv.modelInvocable === true ? 'on' : 'off'} · user ${inv.userInvocable === true ? 'on' : 'off'}`)
      }
      const tip = parts.filter((part) => part !== undefined && part !== null && part !== '').join(' · ')
      return tip === '' ? item.name : `${item.name} — ${tip}`
    }

    /**
     * 行内的展开三角：整行主区是展开目标，三角只是视觉指示（非交互）。
     * 样式取 ui-plugin-manager 的 .detailsToggle/.detailsChevron；图标引用
     * 主题 sprite，不重复 aria 语义（行主区已有 aria-expanded）。
     */
    function ExpandIndicator({ open, t }) {
      return React.createElement('span', {
        className: 'msc-detailsToggle',
        'aria-hidden': true,
        title: open ? t('action.collapse') : t('action.expand'),
      }, React.createElement(Caret, { size: 14, className: 'msc-detailsChevron' }))
    }

    /** reveal 失败原因 → 本地化文案；未知原因回退通用提示。 */
    function revealFailureText(reason, t) {
      if (reason === 'no-path') return t('reveal.noPath')
      if (reason === 'packed') return t('reveal.packed')
      if (reason === 'missing-directory') return t('reveal.missingDirectory')
      if (reason === 'unknown-skill') return t('reveal.unknownSkill')
      return t('reveal.failed')
    }

    // #endregion

    // #region 会话按钮

    /**
     * 会话三态面板的共用骨架：读取 /state、开合浮层、批量跟随/全开/全关、
     * 状态行（加载/失败/重试/空态/保存/未写入磁盘）。MCP 与 Skills 两个按钮
     * 只是往里注入各自的图标、行渲染器与空态。
     *
     * 同一组件用于标题栏与新会话页 hero 行：两处槽都提供 `sessionId`，
     * 开关始终绑定同一个会话 —— 在新会话页改的覆盖，进入对话后依然生效。
     */
    function SessionToggles(props) {
      const { sessionId, kind, t, glyph, title, renderRow, renderEmpty, foot } = props

      const [open, setOpen] = React.useState(false)
      // 展开到工具行的服务器名集合：纯 UI 状态，不写 RPC、不落盘，刷新不重置。
      const [toolsOpen, setToolsOpen] = React.useState(() => new Set())
      // 浮层相对触发器的放置：hero 靠近视口底部时向上开，并按可用高度实时限高，
      // 避免绝对定位的菜单把整页撑出滚动条。
      const [menu, setMenu] = React.useState({ side: 'bottom', maxHeight: 560 })
      // 正在写入的项：'all' 或 '<kind>:<name>'；只有该行（或全部）置灰，不锁整组。
      const [busyKey, setBusyKey] = React.useState()
      const rootRef = React.useRef(null)

      /**
       * 按触发器在视口中的位置选上下方向，并把菜单限高到可用空间。
       * 可用空间不足时，内容在菜单内部滚动，而不是把整个页面撑出滚动条。
       */
      const measureMenu = React.useCallback(() => {
        const root = rootRef.current
        const trigger = root?.firstElementChild
        if (!(trigger instanceof Element)) return
        const rect = trigger.getBoundingClientRect()
        const viewport = window.innerHeight
        const gap = 5
        const margin = 12
        const below = viewport - rect.bottom - gap - margin
        const above = rect.top - gap - margin
        const side = below >= above ? 'bottom' : 'top'
        const available = Math.max(0, side === 'bottom' ? below : above)
        // 至少保留一个可用高度；正常情况下选中的一侧有半个视口以上。
        const maxHeight = Math.max(120, Math.min(560, available))
        setMenu((current) => (current.side === side && current.maxHeight === maxHeight
          ? current
          : { side, maxHeight }))
      }, [])

      // 覆盖按会话 id 保存；槽还没给出会话时没有可写的键。
      const scoped = sessionId !== undefined && sessionId !== null && String(sessionId) !== ''
      const sessionKey = scoped ? String(sessionId) : ''

      // 读当前会话的合并快照：首次渲染、切换会话与每次重试都读。
      const snapshot = useSnapshot(
        (signal) => api(`/state?session=${encodeURIComponent(sessionKey)}&kind=${kind}`, { signal }),
        (payload) => payload.session === undefined || String(payload.session) === sessionKey,
        `${scoped}:${sessionKey}:${kind}`,
        scoped,
      )
      const {
        state, setState, error, setError, notice, setNotice, requestRef, retry, refresh,
      } = snapshot

      // 清单可能在本插件之外变化（服务器重连、skills 热装）；打开浮层时刷新一次，
      // 失败静默 —— 保留已有渲染，不打断用户。
      React.useEffect(() => {
        if (open && scoped) refresh()
      }, [open, scoped, sessionKey, kind])

      // 点击外部或 Esc 关闭。
      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          if (rootRef.current !== null && !rootRef.current.contains(event.target)) setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      const data = state.phase === 'ready' ? state.data : undefined
      // /state 的顶层键与 kind 同名（mcp / skills），条目数组键随种类不同。
      const group = data === undefined ? undefined : data[kind]
      const items = kind === 'mcp' ? group?.servers ?? [] : group?.skills ?? []
      // 当前部署读不到工具清单时，MCP 开关无法展开 deny：保留可见但禁用，
      // 避免用户点了以为生效。skills 不受影响。
      const readable = kind !== 'mcp' || group?.readable !== false
      const effectiveCount = items.reduce((sum, item) => sum + (item.effective === true ? 1 : 0), 0)

      // 打开时、清单长度变化、展开工具组或窗口缩放/滚动时重新量一次。
      React.useLayoutEffect(() => {
        if (open) measureMenu()
      }, [open, measureMenu, items.length, toolsOpen.size])

      React.useEffect(() => {
        if (!open) return undefined
        const update = () => measureMenu()
        window.addEventListener('resize', update)
        window.addEventListener('scroll', update, true)
        return () => {
          window.removeEventListener('resize', update)
          window.removeEventListener('scroll', update, true)
        }
      }, [open, measureMenu])

      // 徽标只放短状态：全开 / 全关 / n/m；无条目或会话未知用 '—'，
      // 读取中用 '…'。完整说明留在浮层里，长句会把 220px 触发器撑破。
      const label = !scoped
        ? '—'
        : data === undefined
          ? '…'
          : items.length === 0
            ? '—'
            : effectiveCount === items.length
              ? t('badge.all')
              : effectiveCount === 0
                ? t('badge.none')
                : `${effectiveCount}/${items.length}`

      const none = items.length > 0 && effectiveCount === 0

      /** 批量设置整组会话覆盖（/session/all，mode 'follow' 即恢复跟随全局）。 */
      const setAll = (mode) => {
        if (!scoped || busyKey !== undefined) return
        void runMutation({
          requestRef,
          setBusyKey,
          setError,
          setNotice,
          busy: 'all',
          run: () => api('/session/all', {
            method: 'POST',
            payload: { session: sessionKey, kind, mode },
          }),
          validate: (payload) => payload.session === undefined || String(payload.session) === sessionKey,
          onSuccess: (payload) => {
            setState({ phase: 'ready', data: payload })
            if (payload.persisted === false) setNotice(t('state.unsaved'))
          },
        })
      }

      /** 写单个条目的会话覆盖（/session/set）。 */
      const setMode = (item, mode) => {
        if (!scoped || busyKey !== undefined) return
        void runMutation({
          requestRef,
          setBusyKey,
          setError,
          setNotice,
          busy: `${kind}:${item.name}`,
          run: () => api('/session/set', {
            method: 'POST',
            payload: { session: sessionKey, kind, item: item.name, mode },
          }),
          validate: (payload) => payload.session === undefined || String(payload.session) === sessionKey,
          onSuccess: (payload) => {
            setState({ phase: 'ready', data: payload })
            if (payload.persisted === false) setNotice(t('state.unsaved'))
          },
        })
      }

      /** 展开 / 收起某个服务器的工具组（纯 UI 状态）。 */
      const toggleTools = (name) => {
        setToolsOpen((current) => {
          const next = new Set(current)
          if (next.has(name)) next.delete(name)
          else next.add(name)
          return next
        })
      }

      return React.createElement('div', { className: 'msc-wrap', ref: rootRef },
      React.createElement('button', {
        type: 'button',
        className: 'msc-trigger',
        'data-open': String(open),
        'data-none': String(none),
        title: `${title} — ${label}`,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        onClick: () => { setOpen((value) => !value) },
      },
      React.createElement('span', { className: 'msc-icon' }, glyph),
      React.createElement('span', { className: 'msc-name' }, kind === 'mcp' ? 'MCP' : 'Skills'),
      // 状态词是普通次级文字（官方「2 个子智能体」的纯文字排布），不加徽标底；
      // 全部关闭是用户的正常选择，降到 caption 而非警示色。
      React.createElement('span', { className: 'msc-state' }, label),
      React.createElement('span', { className: 'msc-caret' }, React.createElement(Caret))),

      open && React.createElement('div', {
        className: 'msc-menu',
        role: 'dialog',
        'aria-label': title,
        'data-side': menu.side,
        style: { maxHeight: `${menu.maxHeight}px` },
      },
      React.createElement('div', { className: 'msc-head' },
      React.createElement('span', null, scoped ? t('scope.session') : t('scope.default')),
      React.createElement('span', { className: 'msc-headActions' },
      React.createElement('button', {
        type: 'button',
        className: 'msc-link',
        disabled: !scoped || busyKey !== undefined || !readable,
        onClick: () => { void setAll('follow') },
      }, t('action.followAll')),
      React.createElement('button', {
        type: 'button',
        className: 'msc-link',
        disabled: !scoped || busyKey !== undefined || !readable,
        onClick: () => { void setAll('on') },
      }, t('action.allOn')),
      React.createElement('button', {
        type: 'button',
        className: 'msc-link',
        disabled: !scoped || busyKey !== undefined || !readable,
        onClick: () => { void setAll('off') },
      }, t('action.allOff')))),

      !scoped && React.createElement('div', { className: 'msc-foot' }, t('scope.default')),
      scoped && state.phase === 'loading'
        && React.createElement('div', { className: 'msc-foot', role: 'status' }, t('state.loading')),
      state.phase === 'failed' && React.createElement('div', { className: 'msc-err', role: 'alert' },
      React.createElement('span', null, `${t('state.failed')}: ${state.message}`),
      React.createElement('button', {
        type: 'button',
        className: 'msc-btn msc-btn-inline',
        onClick: retry,
      }, t('state.retry'))),

      data !== undefined && items.length === 0 && renderEmpty,
      kind === 'mcp' && !readable && React.createElement('div', {
        className: 'msc-foot',
        'data-tone': 'warn',
        role: 'status',
      }, t('mcp.unreadable')),

      items.map((item) => renderRow({
        item,
        busy: busyKey === 'all' || busyKey === `${kind}:${item.name}` || !readable,
        busyKey,
        setMode,
        t,
        // 只有 MCP 行用到：展开工具组的纯 UI 状态与切换回调。
        toolsOpen: toolsOpen.has(item.name),
        onToggleTools: () => { toggleTools(item.name) },
      })),

      error !== undefined && React.createElement('div', { className: 'msc-err', role: 'alert' }, error),
      notice !== undefined && React.createElement('div', { className: 'msc-foot', role: 'status' }, notice),
      busyKey !== undefined && React.createElement('div', { className: 'msc-foot', role: 'status' }, t('state.saving')),
      foot?.(group)))
    }

    /** MCP 会话行：CatalogTree 行基准 —— 连接点 + 标题/副行 + 展开三角 + 三态控件。
     *  服务器控件以工具聚合为准：全开 / 全关 / 部分（有工具级例外）。 */
    function renderMcpRow({ item, busy, busyKey, setMode, t, toolsOpen, onToggleTools }) {
      // 副标题只放能一眼比较的短信息；完整 target 塞进 title（长命令被截断反而难辨认）。
      const onDemand = item.toolLoading === 'on-demand'
      // on-demand 服务器的 tools 恒为 0（真实工具不进全局注册表），数量改用加载器
      // 挂起的工具数（mcpManager 的 toolCount）；拿不到就只报注入方式。
      const toolCount = onDemand ? item.offeredTools : item.tools
      const toolsPart = typeof toolCount === 'number' ? `${toolCount} ${t('mcp.tools')}` : ''
      const meta = [onDemand ? t('mcp.onDemand') : '', toolsPart, item.transport]
        .filter((part) => part !== undefined && part !== null && part !== '')
        .join(' · ')
      const toolRows = Array.isArray(item.toolRows) ? item.toolRows : []
      const serverState = serverStateOf(item, 'effective')
      return React.createElement('div', { key: item.name, className: 'msc-itemWrap' },
      React.createElement('div', {
        className: 'msc-item',
        'data-busy': String(busy),
        'data-open': String(toolsOpen),
        'data-expandable': 'true',
        // 整行（连接点、标题、三角）都是展开目标；只有开关区阻止冒泡。
        onClick: onToggleTools,
        title: item.target ? `${item.name} — ${item.target}` : item.name,
      },
      // StateDot 语义：连接=success 绿点、未连接=error 红点（对照子代理行的运行/停止）。
      React.createElement('span', { className: 'msc-itemSlot' },
      React.createElement('span', {
        className: 'msc-dot',
        'data-state': item.connected === true ? 'connected' : 'disconnected',
        role: 'img',
        'aria-label': item.connected === true ? t('mcp.connected') : t('mcp.disconnected'),
      })),
      React.createElement('div', {
        className: 'msc-itemBody',
        role: 'button',
        tabIndex: 0,
        'aria-expanded': String(toolsOpen),
        onKeyDown: (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          onToggleTools()
        },
      },
      React.createElement('div', { className: 'msc-itemLabel' },
      React.createElement('span', { className: 'msc-itemName' }, item.name)),
      React.createElement('div', { className: 'msc-itemSecondary' },
      React.createElement('span', { className: 'msc-itemSecondaryMain' }, meta),
      React.createElement('span', { className: 'msc-itemSecondaryGlob' },
      item.global === true ? t('global.on') : t('global.off')))),
      React.createElement('div', { className: 'msc-itemActions' },
      React.createElement(ExpandIndicator, { open: toolsOpen, t }),
      React.createElement('span', {
        className: 'msc-itemSwitch',
        // 开关与 ↺ 是行内独立动作：不让它们触发整行的展开/收起。
        onClick: (event) => { event.stopPropagation() },
      },
      React.createElement(ModeControl, {
        // 服务器控件显示工具聚合值：部分开启 = 有工具级例外；点击即整组重置
        // （宿主会清掉该服务器的工具例外），所以这里不另设工具组开关。
        checked: serverState,
        name: item.name,
        busy,
        followable: item.mode !== 'follow',
        onFollow: () => { void setMode(item, 'follow') },
        onChange: (mode) => { void setMode(item, mode) },
        t,
      })))),
      toolsOpen && React.createElement('div', { className: 'msc-itemTools' },
      toolRows.length === 0
        ? React.createElement('div', { className: 'msc-foot' },
          onDemand ? t('mcp.onDemandHint') : t('mcp.noTools'))
        : React.createElement('div', { className: 'msc-toolRows' },
          React.createElement(ToolGroupSummary, {
            tools: toolRows,
            valueKey: 'effective',
            t,
          }),
          toolRows.map((tool) => React.createElement(ToolRow, {
            key: tool.name,
            tool,
            valueKey: 'effective',
            busy: busyKey === 'all' || busyKey === `mcp:${tool.name}`,
            onSet: (entry, mode) => { setMode({ name: entry.name }, mode) },
            t,
          })))))
    }

    /** Skills 会话行：标题=skill 名（项目级带「项目」标签），副行=描述单行省略。 */
    function renderSkillRow({ item, busy, setMode, t }) {
      const project = item.project === true
      return React.createElement('div', {
        key: item.name,
        className: 'msc-item',
        'data-busy': String(busy),
        title: skillTip(item),
      },
      React.createElement('div', { className: 'msc-itemBody' },
      React.createElement('div', { className: 'msc-itemLabel' },
      React.createElement('span', { className: 'msc-itemName' }, item.name),
      project && React.createElement('span', { className: 'msc-tag' }, t('scope.project'))),
      React.createElement('div', { className: 'msc-itemSecondary' },
      React.createElement('span', { className: 'msc-itemSecondaryMain' }, item.description ?? ''),
      // 项目级技能没有全局默认，副行右侧不再显示「全局默认：开/关」。
      !project && React.createElement('span', { className: 'msc-itemSecondaryGlob' },
      item.global === true ? t('global.on') : t('global.off')))),
      React.createElement(ModeControl, {
        checked: item.effective === true,
        name: item.name,
        busy,
        // 项目级技能没有「跟随全局」可恢复：不显示 ↺，点「开」即回到默认开。
        followable: !project && item.mode !== 'follow',
        onFollow: () => { void setMode(item, 'follow') },
        onChange: (mode) => { void setMode(item, mode) },
        t,
      }))
    }

    /** 会话按钮：MCP。 */
    function McpButton({ sessionId, t }) {
      return React.createElement(SessionToggles, {
        sessionId,
        kind: 'mcp',
        t,
        glyph: React.createElement(PlugGlyph, { size: 14 }),
        title: t('menu.title.mcp'),
        renderRow: renderMcpRow,
        renderEmpty: React.createElement('div', { className: 'msc-empty' },
        React.createElement('div', null, t('mcp.empty')),
        React.createElement('div', { className: 'msc-emptyHint' }, t('mcp.emptyHint'))),
      })
    }

    /** 会话按钮：Skills。清单不完整时在浮层底部如实提示一行。 */
    function SkillsButton({ sessionId, t }) {
      return React.createElement(SessionToggles, {
        sessionId,
        kind: 'skills',
        t,
        glyph: React.createElement(SparkGlyph, { size: 14 }),
        title: t('menu.title.skills'),
        renderRow: renderSkillRow,
        renderEmpty: React.createElement('div', { className: 'msc-empty' },
        React.createElement('div', null, t('skills.empty'))),
        foot: (group) => group?.complete === false
          ? React.createElement('div', { className: 'msc-foot' }, t('skills.incomplete'))
          : undefined,
      })
    }

    // #endregion

    // #region 设置页：全局默认面板

    /**
     * 设置页「MCP & Skills」区块：读 /global，行内二态开关写 /global/set，
     * 区块头批量 /global/all。全局默认只影响之后新建的会话；
     * 会话内的单独覆盖走会话按钮，两侧互不干扰。
     */
    function GlobalPanel(props) {
      const t = props?.t ?? boundT

      // 正在写入的行标识：'mcp:<name>' / 'skills:<name>' / 'all:<kind>'。
      const [busyKey, setBusyKey] = React.useState()
      // 展开的行：'mcp:<name>' / 'skills:<name>'；纯 UI 状态，不进 RPC 也不落盘。
      const [expanded, setExpanded] = React.useState(() => new Set())
      // 正在打开目录的技能名；只禁用对应按钮，不阻塞开关。
      const [revealing, setRevealing] = React.useState()
      // 孤立会话覆盖：undefined 表示没有待确认清单；数组为只读预览结果。
      const [orphans, setOrphans] = React.useState()
      const [orphanBusy, setOrphanBusy] = React.useState(false)

      // 全局默认快照：挂载与每次手动刷新都读。
      const snapshot = useSnapshot(
        (signal) => api('/global', { signal }),
        () => true,
        'global',
      )
      const {
        state, setState, error, setError, notice, setNotice, requestRef, retry,
      } = snapshot

      const data = state.phase === 'ready' ? state.data : undefined
      const mcpServers = data?.mcp?.servers ?? []
      // 同会话浮层：部署读不到工具清单时置灰 MCP 开关并提示。
      const mcpReadable = data === undefined || data.mcp?.readable !== false
      const skills = data?.skills?.skills ?? []
      const stateWarning = data?.stateWarning
      const skillsIncomplete = data?.skills?.complete === false

      /** 旧宿主兼容：缺 group 时按 origin 兜底；两者都没有则归其他。 */
      const groupOfSkill = (skill) => {
        if (typeof skill.group === 'string') return skill.group
        if (skill.origin === 'user') return 'user'
        if (skill.origin === 'package' || skill.origin === 'custom') return 'preset'
        if (skill.origin === 'plugin') return 'plugin'
        return 'other'
      }

      /** 按固定顺序分组；空组不渲染，避免出现没有行的标题。 */
      const skillGroups = SKILL_GROUP_ORDER
        .map((group) => ({ group, rows: skills.filter((skill) => groupOfSkill(skill) === group) }))
        .filter((entry) => entry.rows.length > 0)

      /** 写全局默认；item 省略表示整组。group 只在 item 省略时生效：
       * 指定后由宿主按分类挑选该组技能，客户端不传名字列表。 */
      const setGlobal = (kind, item, enabled, group) => {
        if (busyKey !== undefined) return
        const all = item === undefined
        const busy = all
          ? (group === undefined ? `all:${kind}` : `group:${kind}:${group}`)
          : `${kind}:${item}`
        const payload = all
          ? { kind, enabled, ...(group === undefined ? {} : { group }) }
          : { kind, item, enabled }
        void runMutation({
          requestRef,
          setBusyKey,
          setError,
          setNotice,
          busy,
          run: () => api(all ? '/global/all' : '/global/set', {
            method: 'POST',
            payload,
          }),
          onSuccess: (payload) => {
            setState({ phase: 'ready', data: payload })
            if (payload.persisted === false) setNotice(t('state.unsaved'))
          },
        })
      }

      /** 写工具层全局三态（/global/set + mode；_follow_ 删除工具记录）。 */
      const setGlobalTool = (tool, mode) => {
        if (busyKey !== undefined) return
        void runMutation({
          requestRef,
          setBusyKey,
          setError,
          setNotice,
          busy: `mcp:${tool.name}`,
          run: () => api('/global/set', {
            method: 'POST',
            payload: { kind: 'mcp', item: tool.name, mode },
          }),
          onSuccess: (payload) => {
            setState({ phase: 'ready', data: payload })
            if (payload.persisted === false) setNotice(t('state.unsaved'))
          },
        })
      }

      /** 只读预览孤立会话覆盖；有结果时进入确认条，不直接删除。 */
      const checkOrphans = async () => {
        if (orphanBusy) return
        setOrphanBusy(true)
        setError(undefined)
        setNotice(undefined)
        try {
          const payload = await api('/maintenance/orphans', {})
          const rows = Array.isArray(payload.orphans) ? payload.orphans : []
          if (rows.length === 0) {
            setOrphans(undefined)
            setNotice(t('orphans.none'))
          } else {
            setOrphans(rows)
          }
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : String(reason))
        } finally {
          setOrphanBusy(false)
        }
      }

      /** 确认后清理；宿主重新校验会话存在性，返回最新全局快照。 */
      const cleanOrphans = async () => {
        if (orphanBusy || orphans === undefined) return
        setOrphanBusy(true)
        setError(undefined)
        setNotice(undefined)
        try {
          const payload = await api('/maintenance/orphans/clean', { method: 'POST' })
          setState({ phase: 'ready', data: payload })
          setOrphans(undefined)
          const count = Array.isArray(payload.removed) ? payload.removed.length : 0
          setNotice(payload.persisted === false
            ? t('state.unsaved')
            : `${t('orphans.cleaned')} ${count}`)
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : String(reason))
        } finally {
          setOrphanBusy(false)
        }
      }

      /** 展开 / 收起某一行；刷新数据不会重置展开状态。 */
      const toggleExpanded = (kind, name) => {        setExpanded((current) => {
          const next = new Set(current)
          const key = `${kind}:${name}`
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
      }

      const isExpanded = (kind, name) => expanded.has(`${kind}:${name}`)

      /** 行主区键盘行为：Enter / Space 与点击等价（官方 disclosure 同款）。 */
      const onRowKeyDown = (event, kind, name) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        toggleExpanded(kind, name)
      }

      /**
       * 「所在目录」：宿主按技能名解析指令文件位置并打开所在文件夹。
       * 路径不经过浏览器，避免 RPC 变成任意路径启动器。
       */
      const revealSkill = async (name) => {
        if (revealing !== undefined) return
        setRevealing(name)
        setError(undefined)
        setNotice(undefined)
        try {
          const payload = await api('/skills/reveal', {
            method: 'POST',
            payload: { item: name },
          })
          if (payload.revealed !== true) setError(revealFailureText(payload.reason, t))
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : String(reason))
        } finally {
          setRevealing(undefined)
        }
      }

      /** 区块头：标题 + 与条目开关右缘对齐的三态开关（无条目时不显示）。 */
      const renderSectionHead = (titleKey, kind) => {
        const rows = kind === 'mcp' ? mcpServers : skills
        const state = bulkState(rows.map((row) => row.enabled === true))
        const action = state === true ? t('action.allOff') : t('action.allOn')
        return React.createElement('div', { className: 'msc-sectionHead' },
        React.createElement('h3', { className: 'msc-sectionTitle' }, t(titleKey)),
        React.createElement('span', { className: 'msc-spacer' }),
        rows.length > 0 && React.createElement(SwitchButton, {
          checked: state,
          label: t(titleKey),
          title: `${t(titleKey)} — ${action}`,
          disabled: busyKey !== undefined || (kind === 'mcp' && !mcpReadable),
          onClick: () => { void setGlobal(kind, undefined, state !== true) },
        }))
      }

      /** 全局 MCP 行：主行（题 + 说明 + 展开/开关）+ 展开后的工具行。
       *  服务器开关以工具聚合为准，点击整组重置（宿主清掉工具例外）。 */
      const renderMcpRow = (server) => {
        const open = isExpanded('mcp', server.name)
        const onDemand = server.toolLoading === 'on-demand'
        // 同会话浮层：on-demand 服务器的工具数量取自加载器挂起的 toolCount。
        const toolCount = onDemand ? server.offeredTools : server.tools
        const toolsPart = typeof toolCount === 'number' ? `${toolCount} ${t('mcp.tools')}` : ''
        const meta = [onDemand ? t('mcp.onDemand') : '', toolsPart, server.transport]
          .filter((part) => part !== undefined && part !== null && part !== '')
          .join(' · ')
        const toolRows = Array.isArray(server.toolRows) ? server.toolRows : []
        const serverState = serverStateOf(server, 'enabled')
        return React.createElement('div', {
          key: server.name,
          className: 'msc-row',
          'data-busy': String(busyKey === `mcp:${server.name}`),
          'data-open': String(open),
          title: server.target ? `${server.name} — ${server.target}` : server.name,
        },
        React.createElement('div', {
          className: 'msc-rowMain',
          onClick: () => { toggleExpanded('mcp', server.name) },
        },
        React.createElement('div', {
          className: 'msc-rowBody',
          role: 'button',
          tabIndex: 0,
          'aria-expanded': String(open),
          onKeyDown: (event) => { onRowKeyDown(event, 'mcp', server.name) },
        },
        React.createElement('div', { className: 'msc-rowTitle' },
        React.createElement('span', null, server.name),
        server.connected !== true && React.createElement('span', {
          className: 'msc-tag', 'data-tone': 'warn',
        }, t('mcp.disconnected'))),
        React.createElement('div', { className: 'msc-rowDesc' }, meta)),
        React.createElement('div', { className: 'msc-rowActions' },
        React.createElement(ExpandIndicator, { open, t }),
        React.createElement(SwitchButton, {
          checked: serverState,
          label: server.name,
          disabled: busyKey !== undefined || !mcpReadable,
          onClick: (event) => {
            // 开关是行内独立动作：阻止冒泡，避免点开关时同时展开/收起详情。
            event.stopPropagation()
            // 部分开启（有工具例外）视作「未全开」，点一下整组打开。
            void setGlobal('mcp', server.name, serverState !== true)
          },
        }))),
        open && React.createElement('div', { className: 'msc-rowDetail' },
        toolRows.length === 0
          ? React.createElement('div', { className: 'msc-detailEmpty' },
            onDemand ? t('mcp.onDemandHint') : t('mcp.noTools'))
          : React.createElement('div', { className: 'msc-toolRows' },
            React.createElement(ToolGroupSummary, {
              tools: toolRows,
              valueKey: 'enabled',
              t,
            }),
            toolRows.map((tool) => React.createElement(ToolRow, {
              key: tool.name,
              tool,
              valueKey: 'enabled',
              busy: busyKey === `mcp:${tool.name}` || !mcpReadable,
              onSet: (entry, mode) => { setGlobalTool(entry, mode) },
              t,
            })))))
      }

      /** 全局 Skills 行：主行（描述单行省略 + 展开/开关）+ 展开后的完整描述与位置。 */
      const renderSkillRow = (skill) => {
        const open = isExpanded('skills', skill.name)
        const path = typeof skill.path === 'string' && skill.path.length > 0 ? skill.path : undefined
        const packed = skill.packed === true
        const meta = [skill.source, skill.provider]
          .filter((part) => part !== undefined && part !== null && part !== '')
          .join(' · ')
        return React.createElement('div', {
          key: skill.name,
          className: 'msc-row',
          'data-busy': String(busyKey === `skills:${skill.name}`),
          'data-open': String(open),
          title: skillTip(skill),
        },
        React.createElement('div', {
          className: 'msc-rowMain',
          onClick: () => { toggleExpanded('skills', skill.name) },
        },
        React.createElement('div', {
          className: 'msc-rowBody',
          role: 'button',
          tabIndex: 0,
          'aria-expanded': String(open),
          onKeyDown: (event) => { onRowKeyDown(event, 'skills', skill.name) },
        },
        React.createElement('div', { className: 'msc-rowTitle' }, React.createElement('span', null, skill.name)),
        React.createElement('div', { className: 'msc-rowDesc' }, skill.description ?? '')),
        React.createElement('div', { className: 'msc-rowActions' },
        React.createElement(ExpandIndicator, { open, t }),
        React.createElement(SwitchButton, {
          checked: skill.enabled === true,
          label: skill.name,
          disabled: busyKey !== undefined,
          onClick: (event) => {
            // 开关是行内独立动作：阻止冒泡，避免点开关时同时展开/收起详情。
            event.stopPropagation()
            void setGlobal('skills', skill.name, skill.enabled !== true)
          },
        }))),
        open && React.createElement('div', { className: 'msc-rowDetail' },
        React.createElement('div', { className: 'msc-detailDesc' }, skill.description ?? ''),
        meta !== '' && React.createElement('div', { className: 'msc-detailMeta' }, meta),
        // 虚拟技能没有指令文件，展开区不显示位置行；asar 内的路径不可被文件管理器打开，
        // 只显示路径，不给出必然失败的动作按钮。
        path !== undefined && React.createElement('div', { className: 'msc-pathRow' },
        React.createElement('span', { className: 'msc-path' }, path),
        !packed && React.createElement('button', {
          type: 'button',
          className: 'msc-actionButton',
          disabled: revealing === skill.name,
          onClick: () => { void revealSkill(skill.name) },
        }, t('action.reveal')))))
      }

      /** 单个来源分组：组头标签 + 三态开关（开 / 关 / 部分开启）。 */
      const renderSkillGroup = ({ group, rows }) => {
        const label = t(`group.${group}`)
        const state = bulkState(rows.map((row) => row.enabled === true))
        const action = state === true ? t('action.groupOff') : t('action.groupOn')
        return React.createElement('div', { key: group, className: 'msc-group' },
        React.createElement('div', { className: 'msc-groupHead' },
        React.createElement('h4', { className: 'msc-groupTitle' }, label),
        React.createElement('span', { className: 'msc-spacer' }),
        React.createElement(SwitchButton, {
          checked: state,
          label,
          title: `${label} — ${action}`,
          disabled: busyKey !== undefined,
          onClick: () => { void setGlobal('skills', undefined, state !== true, group) },
        })),
        React.createElement('div', { className: 'msc-card' }, rows.map(renderSkillRow)))
      }

      return React.createElement('div', { className: 'msc-page' },
      React.createElement('div', { className: 'msc-pageHead' },
      React.createElement('div', { className: 'msc-pageHeaderText' },
      React.createElement('h2', { className: 'msc-pageTitle' }, t('settings.title')),
      React.createElement('p', { className: 'msc-intro' }, t('settings.note'))),
      React.createElement('div', { className: 'msc-pageActions' },
      React.createElement('button', {
        type: 'button',
        className: 'msc-actionButton',
        disabled: orphanBusy,
        onClick: () => { void checkOrphans() },
      }, t('action.orphans')),
      React.createElement('button', {
        type: 'button',
        className: 'msc-actionButton',
        disabled: busyKey !== undefined,
        onClick: retry,
      }, t('action.refresh')))),

      orphans !== undefined && React.createElement('div', { className: 'msc-orphanBar', role: 'status' },
      React.createElement('span', null, t('orphans.confirm'), ' ',
        React.createElement('strong', null, orphans.length)),
      React.createElement('button', {
        type: 'button',
        className: 'msc-actionButton',
        disabled: orphanBusy,
        onClick: () => { void cleanOrphans() },
      }, t('action.orphansClean')),
      React.createElement('button', {
        type: 'button',
        className: 'msc-actionButton',
        disabled: orphanBusy,
        onClick: () => setOrphans(undefined),
      }, t('action.cancel'))),

      state.phase === 'loading' && React.createElement('p', { className: 'msc-statusText', role: 'status' }, t('state.loading')),
      state.phase === 'failed' && React.createElement('div', { className: 'msc-pageHead' },
      React.createElement('p', { className: 'msc-errorText', role: 'alert' }, `${t('state.failed')}: ${state.message}`),
      React.createElement('button', {
        type: 'button',
        className: 'msc-actionButton',
        onClick: retry,
      }, t('state.retry'))),

      stateWarning !== undefined && React.createElement('p', {
        className: 'msc-statusText',
        'data-tone': 'warn',
        role: 'status',
      }, t('state.corrupt')),

      data !== undefined && React.createElement(React.Fragment, null,
      React.createElement('section', { className: 'msc-section' },
      renderSectionHead('section.mcp', 'mcp'),
      !mcpReadable && React.createElement('p', {
        className: 'msc-statusText',
        'data-tone': 'warn',
        role: 'status',
      }, t('mcp.unreadable')),
      React.createElement('div', { className: 'msc-card' },
      mcpServers.length === 0
        ? React.createElement('div', { className: 'msc-emptyCard' }, t('mcp.empty'))
        : mcpServers.map(renderMcpRow))),
      React.createElement('section', { className: 'msc-section' },
      renderSectionHead('section.skills', 'skills'),
      skills.length === 0
        ? React.createElement('div', { className: 'msc-card' },
          React.createElement('div', { className: 'msc-emptyCard' }, t('skills.empty')))
        : skillGroups.map(renderSkillGroup),
      skillsIncomplete && React.createElement('p', {
        className: 'msc-statusText',
        'data-tone': 'warn',
        role: 'status',
      }, t('skills.incomplete')))),

      error !== undefined && React.createElement('p', { className: 'msc-errorText', role: 'alert' }, error),
      notice !== undefined && React.createElement('p', { className: 'msc-statusText', 'data-tone': 'warn', role: 'status' }, notice),
      busyKey !== undefined && React.createElement('p', { className: 'msc-statusText', role: 'status' }, t('state.saving')))
    }

    // #endregion

    // #region 插件

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // settings 槽位不注入 locale，先绑一份模块级兜底 t（bind 不存在则保持键名回显）。
        if (typeof ctx.locale?.bind === 'function') boundT = ctx.locale.bind(NS)

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'msc: dictionaries')

        // 样式只注入一次：四个会话按钮实例与设置页共用同一份，避免每实例各渲染 <style>。
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-mcp-skills-controller', '')
          style.textContent = STYLE
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'msc: styles')

        // 会话标题栏右侧工具区：MCP 与 Skills 两枚独立按钮，各占一个座次。
        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'mcp-skills-controller-mcp',
          order: -7,
          locale: NS,
        }, McpButton)), 'msc: header mcp')

        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'mcp-skills-controller-skills',
          order: -6,
          locale: NS,
        }, SkillsButton)), 'msc: header skills')

        // 新会话落地页 hero 行。必需：该页的会话页头整体带 `hideChrome`，
        // 只挂标题栏会让按钮在新会话页上完全消失（mcp-toggles 同款结论）。
        ctx.effect(() => ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'mcp-skills-controller-mcp-hero',
          order: 20,
          locale: NS,
        }, (props) => React.createElement(McpButton, props))), 'msc: hero mcp')

        ctx.effect(() => ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'mcp-skills-controller-skills-hero',
          order: 21,
          locale: NS,
        }, (props) => React.createElement(SkillsButton, props))), 'msc: hero skills')

        // 设置页入口：导航图标（滑杆风格线性图标）+ 全局默认管理区块。
        ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'mcp-skills-controller',
          order: 60,
          label: () => 'MCP & Skills',
        }, (props) => React.createElement(SlidersGlyph, { size: props?.size ?? 16 }))), 'msc: settings icon')

        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'mcp-skills-controller',
          order: 60,
          label: () => 'MCP & Skills',
        }, GlobalPanel)), 'msc: settings panel')
      },
    }

    // #endregion
  },
})

