// 全域座舱状态契约（S1 落死，S2–S9 只读）。
//
// 唯一可变状态在 CockpitStateProvider；这里只放类型与纯派生。
// 设计约束（plans/cabin-cockpit-v12.md §2.1）：
//   · chat 未接上时恒为 null —— 舰桥/ticker 显示「未就绪」，绝不写 `--`；
//   · 浮窗几何/收起/锁定/透明度在 state，不在组件内部（ChatPane 全程挂载）；
//   · 特效只走 nonce 信号量，组件之间不互相 import；
//   · Esc 只有一个 capture 阶段监听（CockpitLayerStack），layer 栈按 priority + 注册序。

import type { LlmUsageAggregates } from '@octopus/shared'
import type { ContextUsageData, ChatSendMeta, ChatSeedMeta } from '@/lib/agent/types'
import type { ComposerContext, ComposerEffort, ModelPreset } from '@/lib/agent/composer-settings'
import type { MoodKey } from '@/components/cabin/cockpit'
import type { CrewId } from '../crew/crew-roster'
import type { SplitLayoutId } from '../chat/split-layout'
import type { DuoPanes } from '../chat/duo-layout'

/** 面上要显示哪一条：job / task / delegation / attention / project。
 *  全域只含入口舱（2026-11-15），cabinId 恒 = 入口舱；保留字段是为了 ref 形状稳定。
 *  project 的 id = 项目 key（org:<org>/<name> | local:<path>），舱籍面用 __roster__。 */
export type CockpitRef =
  | { kind: 'job'; cabinId: string; id: string }
  | { kind: 'task'; cabinId: string; id: string }
  /** 会话（cabin_delegations）：汐音委派与人自开同一本账；详情面 = 对接/文件/运行/调试/消耗/子代理。 */
  | { kind: 'delegation'; cabinId: string; id: string }
  | { kind: 'attention'; cabinId: string; id: string }
  | { kind: 'project'; cabinId: string; id: string }

export type CockpitRefKind = CockpitRef['kind']

/** 座舱页签。v22 #5（2026-11-23 用户）：详情不再承载 chat —— 编队对话是独立
 *  chat 窗，详情首签改为「运行」。`dialog` / `overview` 仍留在类型里给旧深链
 *  兜底：它们不在 COCKPIT_TABS / isCockpitTab 里，`?tab=dialog` 会自然落回默认。
 *  2026-11-25 用户：补「消耗 / 子代理」两签（classic 作业坞早有对应面）。 */
export type CockpitTab = 'dialog' | 'overview' | 'relay' | 'run' | 'changes' | 'accept' | 'archive' | 'files' | 'debug' | 'project' | 'usage' | 'agents'

/** 面来源（v22.3）：inbox = 从「要我处理」打开 → 详情让到浮层左侧；
 *  fleet / url / acceptance = 从编队 / 深链 / 验收流转打开 → 居中。 */
export type CockpitSelectSource = 'fleet' | 'inbox' | 'url' | 'acceptance'

/** 页签顺序 = 原型 .dtabs（v22 #5：首签「运行」，对话页签已删除）。
 *  2026-11-24：验收之后加「归档」—— 只读归档明细，操作仍在对话里完成；
 *  非任务类作业由渲染方过滤掉这一签。
 *  2026-11-25：末尾补「消耗 / 子代理」（原型 cockpit-v22 同款）。 */
export const COCKPIT_TABS: readonly CockpitTab[] = ['relay', 'run', 'changes', 'accept', 'archive', 'files', 'debug', 'project', 'usage', 'agents']

/** 会话（delegation）的六项基础页签（2026-11-25 用户）：
 *  没有任务口径的变更 / 验收 / 归档 / 项目；默认落「对接」。 */
export const COCKPIT_SESSION_TABS: readonly CockpitTab[] = ['relay', 'files', 'run', 'debug', 'usage', 'agents']

/** 详情默认页签：URL 里省略它，保持链接干净。 */
export const COCKPIT_DEFAULT_TAB: CockpitTab = 'run'

/** 按 ref 取默认页签：会话（delegation）落「对接」（六项的首签），其余落「运行」。 */
export function defaultTabForRef(ref: CockpitRef | null | undefined): CockpitTab {
  return ref?.kind === 'delegation' ? 'relay' : COCKPIT_DEFAULT_TAB
}

export const COCKPIT_TAB_LABELS: Record<CockpitTab, string> = {
  dialog: '对话',
  overview: '概览',
  relay: '对接',
  run: '运行',
  changes: '变更',
  accept: '验收',
  archive: '归档',
  files: '文件',
  debug: '调试',
  project: '项目',
  usage: '消耗',
  agents: '子代理',
}

export function isCockpitTab(value: string | null | undefined): value is CockpitTab {
  return value != null && (COCKPIT_TABS as readonly string[]).includes(value)
}

export function cockpitRefKey(ref: CockpitRef): string {
  return `${ref.kind}:${ref.cabinId}:${ref.id}`
}

export function sameCockpitRef(a: CockpitRef | null, b: CockpitRef | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.kind === b.kind && a.cabinId === b.cabinId && a.id === b.id
}

/** S5 通过 ChatPane.onTelemetry 写进来的只读对话能力。 */
export interface CockpitChatApi {
  model: string
  /** 显示用模型名：pi 下是别名解析出的真实模型（如 deepseek-v4-flash）。 */
  modelDisplay?: string
  /** 当前 provider 的 tier→真实模型映射（模型列表里替换别名）。 */
  modelTiers?: Record<string, string>
  /** 有配置的引擎列表（来自 /models/available）；undefined = 未加载/旧行为。 */
  availableProviders?: Array<'claude' | 'pi'>
  /** 重新拉实时模型目录（打开模型弹层时调用）。 */
  reloadModels?: () => void
  /** 当前 provider 的真实可选模型（对话里不再用 pro-max/pro/se 档位）。 */
  modelOptions?: Array<{
    id: string
    label: string
    provider?: string
    reasoning?: boolean
    efforts?: string[]
    contextWindow?: number
  }>
  /** 选中模型是否接受思考强度（pi reasoning=false → 不给选择）。 */
  modelSupportsEffort?: boolean
  /** 该模型支持的思考强度档位（如 DeepSeek = low/high/max）；缺省四档全给。 */
  modelEfforts?: string[]
  /** 模型自己的上下文窗口（pi 走 models.yaml，不提供 200K/1M 选择）。 */
  modelContextWindow?: number
  effort: ComposerEffort
  contextWindow: ComposerContext
  /** Claude：自动压缩点绝对值；null/undefined = 跟随默认（不传 env）。 */
  autoCompactWindow?: number | null
  /** Pi：自动压缩点窗口百分比；null/undefined = 跟随默认（不覆盖 reserveTokens）。 */
  autoCompactPercent?: number | null
  /** 本会话当前引擎（claude / pi）。缺省视为 claude。 */
  provider?: 'claude' | 'pi'
  /** 已选、但还没随发送生效的引擎；null = 无待切。 */
  pendingProvider?: 'claude' | 'pi' | null
  /** 选引擎：只记 pending，发送后才真正交接切换。 */
  setProvider?: (provider: 'claude' | 'pi') => void
  /** 每个模型各自保存的预设（切模型不重置用户的思考强度 / 上下文）。 */
  presets?: Record<string, ModelPreset>
  streaming: boolean
  queueDepth: number
  /** 无主会话 → false（输入框禁用、发送无效）。 */
  canSend: boolean
  contextUsage: ContextUsageData | null
  usage: LlmUsageAggregates | null
  /** 走真正的 composer 管线（含队列 / steer / 流式保护）。meta = 事项投递来源。 */
  submit(text: string, meta?: ChatSendMeta): void
  /** 预填输入框（事项「带到输入框」）；发出去才算交付。 */
  seed(text: string, meta?: ChatSeedMeta): void
  /**
   * 当前会话的主身份（2026-12-06 用户）：舰桥 `rig-who` 显示它。
   * 以前舰桥写死「汐音舰长 · 不可切换」—— 舱内新建对话时，人被同一句谎话
   * 卡住（其实那是普通会话，默认主 Agent、可切分身）。
   *   · fixed=true  → 舱主对话，身份固定，不可切（title 写「不可切换」）；
   *   · fixed=false → 普通会话 / 新建草稿：缺省或分身名，切换入口在 composer。
   */
  identity?: {
    label: string
    fixed: boolean
  }
  /** 把焦点落到输入框（classic 舱没有浮窗可开时用；全舱走 chatWindow）。 */
  focus?(): void
  stop(): void
  setModel(id: string): void
  setEffort(effort: ComposerEffort): void
  setContext(window: ComposerContext): void
  /** 自动压缩点（与 classic 同一份进程级 composer 设置）。 */
  setAutoCompactWindow?(value: number | null): void
  setAutoCompactPercent?(value: number | null): void
}

export interface CockpitRect {
  x: number
  y: number
  w: number
  h: number
}

export interface CockpitChatWindowState {
  open: boolean
  mini: boolean
  pinned: boolean
  /** 0–1，写进浮窗的 --oa。 */
  alpha: number
  /** null = 还没量过，由 S5 按 arena 计算默认几何。 */
  rect: CockpitRect | null
  /** v20（design 29 §5）：整台收起成停靠 pill（比 mini 更彻底：DOM 隐藏）。 */
  docked: boolean
}

export type CockpitChatWindowPatch = Partial<CockpitChatWindowState>

export interface CockpitChatWindow extends CockpitChatWindowState {
  set(patch: CockpitChatWindowPatch): void
  /** 点输入框 / ⌘K：开窗并取消 mini。 */
  openWithFocus(): void
}

export interface CockpitSaid {
  nonce: number
  line: string
  mood?: MoodKey
}

/** 反馈背景特效强度（v13）：full = 背景层 + 内容之上层；lite = 只光晕 + 环；off = 只边缘。 */
export type CockpitFxLevel = 'full' | 'lite' | 'off'

/** 特效信号量：谁都能触发，S1 星野 / S8 光效各自订阅。 */
export interface CockpitFx {
  pulseNonce: number
  pulseColor: string
  edgeNonce: number
  edgeColor: string
  jumpNonce: number
  /** v13 反馈特效：背景扫描/网格 + 内容之上的光晕/环，绝不遮挡、不接收点击。 */
  feedbackNonce: number
  feedbackColor: string
  feedbackLevel: CockpitFxLevel
  pulse(color?: string): void
  edge(color?: string): void
  jump(): void
  feedback(color?: string, level?: CockpitFxLevel): void
  say(line: string, mood?: MoodKey): void
  lastSaid: CockpitSaid | null
}

export interface CockpitLayerApi {
  /** 返回注销函数；同一 id 重复注册以最后一次为准。 */
  register(id: string, priority: number, close: () => void): () => void
  /** 关掉栈顶（priority 大者优先，同 priority 后注册者优先）；栈空返回 false。 */
  closeTop(): boolean
  /**
   * 只读栈顶 id，**不摘层**（2026-12-11）。
   * 用于「Esc 要不要拦」的判断：并排态下 Esc 不能把窗口 minimize 掉把版式拆了，
   * 但上层真开着菜单/弹窗时必须让行 —— 光靠 closeTop 做不到，它会顺手摘层。
   */
  peekTop(): string | null
}

// ── v20（design 29）：多作战线程 / 弹出窗 / 面板 / 回传 flash ─────────────

/** 模态面板六 kind（编队/详情沿用左栏与作业面，不另起模态）。 */
export type CockpitPanelKind = 'ops' | 'ledger' | 'ws' | 'poses' | 'debug' | 'log'

/** 用户自开的作战弹出窗（design 29 §4）：上限 5，最小化进 WINDOWS 条。
 *  v23（2026-11-27 用户）：「新会话」窗 —— 编队里人工开一条会话（登记为
 *  cabin_delegations origin=user，与汐音委派同一本账），发第一条消息才真正创建。
 *  这种窗绑定会话时没有编队线程 key，所以 threadKey 为 null，靠 sessionId 承载（草稿阶段也为 null）。 */
export interface CockpitPopWin {
  id: string
  /** 编队线程 key；新会话窗（草稿 / 自建会话）为 null —— 见 sessionId。 */
  threadKey: string | null
  /** 新会话窗绑定的会话 id；草稿阶段 null（发第一条消息后填入）。 */
  sessionId: string | null
  /** 窗头标题（草稿 = 新会话；正式会话跟着 server 自动标题走）。 */
  title: string
  rect: CockpitRect
  min: boolean
  /**
   * v27（2026-12-17 事项 #11）：开窗时绑定的船员 —— 关掉别的窗不会重排；
   * 缺省（老窗口对象 / 单测夹具）按汐音处理。
   */
  crew?: CrewId
}

/** 回传入场动画锚点：渲染侧按 Date.now()-at < 1400 命中行/卡。 */
export interface CockpitFlash {
  key: string | null
  at: number
  nonce: number
}

export interface CockpitThreadsApi {
  unread: Record<string, number>
  /** 只消未读（v22 #5：打开 / 聚焦编队 chat 窗时用）。 */
  clearUnread(key: string): void
  bumpUnread(key: string, n?: number): void
}

export interface CockpitWindowsApi {
  windows: CockpitPopWin[]
  /** 已存在同线程窗 → 聚焦不新建（带 sessionId 时同会话窗也算命中）；超上限返回 false（调用方 toast）。 */
  openWindow(threadKey: string, rect: CockpitRect, sessionId?: string | null): boolean
  /** 新会话窗（草稿）：已有一扇没发消息的草稿窗 → 聚焦它；超上限返回 false。 */
  openDraftWindow(rect: CockpitRect): boolean
  /** 草稿 → 正式会话：窗口原地绑定会话（不重开、不换 DOM 节点）。 */
  bindSession(winId: string, sessionId: string, title: string): void
  /** 会话自动起标题后同步窗头。 */
  renameWindow(winId: string, title: string): void
  /** 正在改名的会话 id（2026-11-30 用户）：全舱只渲染一个输入框 —— 窗口开着就在
   *  窗头改，没开就在编队行改；提交 / 取消后清空。 */
  renaming: string | null
  /** 开始就地改名：编队行 / 窗头的 ✎ 统一走这里。 */
  beginRename(sessionId: string): void
  /** 提交或取消后退出编辑态。 */
  cancelRename(): void
  closeWindow(id: string): void
  setWindowMin(id: string, min: boolean): void
  patchWindowRect(id: string, rect: CockpitRect): void
}

// ── v22-split（2026-12-09 用户）：会话分屏坞 ───────────────────────────────
//
// 用户在「全仓模式」下会同时开好几扇会话；原来只是级联叠窗，三扇以后互相盖住。
// 分屏坞把作战面切成 2 / 3 / 4 格，一屏看多条，且：
//   · 格位是**算出来的**，绝不写回 CockpitPopWin.rect —— 退出分屏即回原浮窗位置；
//   · 单格放映（full）吃满坞，还原回到自己那一格（slots 下标不变）；
//   · 入口在 WINDOWS 条：点窗口 chip 就进坞（不再另放「分屏」按钮），
//     原来的「收起 / 展开」语义作废（2026-12-09 用户）。

export interface CockpitSplitState {
  on: boolean
  /**
   * 版式是不是用户手选的。
   * false = 跟随窗数自动切（2 窗→2v / 3 窗→3l / 4 窗→4g），这正是 2026-12-09
   * 第 5 轮用户要的「智能」：有几扇窗就分几格，不要死板地永远 2 格。
   */
  pinned: boolean
  layout: SplitLayoutId
  /** 坞内窗 id，下标 = 格号 - 1（≤ SPLIT_MAX）。 */
  slots: string[]
  /** 单格放映的窗 id；null = 正常分屏。 */
  full: string | null
  /** 主分割线比例（可拖）。 */
  rx: number
  ry: number
  /**
   * 第 4 格卡片堆里「当前居中」的那扇（2026-12-09 第 13 轮：手机式 pager）。
   * null = 取卡片堆第一扇。
   */
  stackCur?: string | null
  /** 卡片堆里「展开成完整会话」（= 激活）的那扇；null = 还停在卡片层。 */
  stackOpen?: string | null
}

export interface CockpitSplitApi extends CockpitSplitState {
  /** 进坞；已在坞则只聚焦。`layout` 缺省按窗数自动挑版式。 */
  enter(layout?: SplitLayoutId): void
  /** 退坞：每扇窗回自己的 rect（几何本来就没改，只是关掉这层算法）。 */
  exit(): void
  toggle(): void
  /** 换版式：放不下就降级并返回实际版式；被挤出的窗进 WINDOWS 条（不关窗）。 */
  setLayout(layout: SplitLayoutId): SplitLayoutId
  /** 放一扇窗进坞（WINDOWS 条 chip 点击 / 新开窗）：已在坞 = 聚焦；坞满换下最久没碰的格。 */
  place(winId: string): void
  /** 把一扇窗移出坞（窗头 ⌄）：后面的格补位前移。 */
  park(winId: string): void
  /** 单格放映 / 还原（full = null 还原）。 */
  setFull(winId: string | null): void
  /** 两格换位（拖窗头到另一格）。 */
  swap(a: string, b: string): void
  /** 拖格线改比例。 */
  setRatio(axis: 'rx' | 'ry', value: number): void
  /** 卡片堆：把某一扇滑到中间（点邻居卡 / 拖 / 箭头都走这里）。 */
  setStackCur(winId: string): void
  /** 卡片堆：展开成完整会话（= 激活，这时才渲染整条会话）。 */
  openStackWin(winId: string): void
  /** 卡片堆：收起回卡片层。 */
  backToCards(): void
  /** 卡片堆：左右切一格（dir = -1 / +1）。 */
  stepStack(dir: -1 | 1): void
}

export const COCKPIT_WIN_LIMIT = 5

/** 分屏时顶部 SCENE 条上那个「展开编队」浮层开着吗（2026-12-09 第 10 轮）。 */
export interface CockpitSceneState {
  open: boolean
}

// ── v25-duo（2026-12-11 用户）：双窗并排 ─────────────────────────────────
//
//   用户原文：「我点开了一个新的窗口……默认就会将我的那个窗口左右排列。但这跟分屏
//   那个是不一样的 —— 我左边还是有人物的、有编队，只是在中间+右边这一块区域，让它
//   左右分成了两个屏。如果是超过了两个对话窗，那我右边的那一个窗口就是像现在分屏
//   模式一样的一个后台切换。这个模式我只给他显示两个就可以了。」
//
//   与 split 互斥：进 duo 就退坞，进坞就退 duo（两套几何都在抢「对话区」这块地）。

export interface CockpitDuoApi {
  /** 右栏是哪扇窗；null = 单窗（现状）。 */
  withWin: string | null
  /** 后台（这些窗现在不在右栏）。 */
  stack: string[]
  /**
   * 进 duo 的全部窗按**打开顺序**排（含现在占着右栏的那扇）。
   * tab 条就照这个排 —— 用户纪律：「谁先打开的就谁在前，点击激活不要改变顺序」。
   */
  order: string[]
  /** 是否处于并排态。 */
  on: boolean
  /** 主通讯台此刻可见（2026-12-16：收起 / 停靠后两栏让给非主对话）。 */
  mainVisible: boolean
  /** 此刻占着两栏的窗（主对话默认在左；只剩一扇时 single 吃满）。 */
  panes: DuoPanes
  /** 主通讯台在左栏（默认）还是右栏。 */
  mainSide: 'left' | 'right'
  /** 两栏左右互换（主台换边，会话窗跟着到对面）。 */
  flipSides(): void
  /** 放一扇窗进右栏：原来的退到后台。已在右栏 / 在后台 → 换上来。 */
  place(winId: string): void
  /** 从后台换一张上来：当前右栏退后台，其余卡片顺序不变。 */
  swap(winId: string): void
  /** 退出并排 → 回自由浮窗。 */
  exit(): void
  /** 把一扇窗从 duo 里摘掉（关窗 / 收起时调用），右栏空了就从后台补位。 */
  drop(winId: string): void
}

export interface CockpitState {
  entryCabinId: string

  selection: CockpitRef | null
  tab: CockpitTab
  /** 面来源：决定详情落位（inbox 左侧 aside / 其余居中）。 */
  detailSource: CockpitSelectSource
  select(ref: CockpitRef | null, tab?: CockpitTab, source?: CockpitSelectSource): void
  setTab(tab: CockpitTab): void

  /** 左栏「只看这个项目」：只筛编队，不换面。null = 不筛。 */
  projectFilter: string | null
  setProjectFilter(next: string | null): void

  chat: CockpitChatApi | null
  reportChat(api: CockpitChatApi | null): void

  chatWindow: CockpitChatWindow

  railOpen: boolean
  setRailOpen(open: boolean): void

  /** v20：多作战线程 tab / 未读 / 本地同步回执。 */
  threads: CockpitThreadsApi

  /** v20：用户自开的弹出窗集合 + WINDOWS 条数据源。 */
  wins: CockpitWindowsApi

  /** v22-split：会话分屏坞（2 / 3 / 4 格并排 · 单格放映 · 回格位）。 */
  split: CockpitSplitApi
  /** v25-duo（2026-12-11 用户）：双窗并排 —— 左舷不动，对话区一分为二，第 3 扇起进后台。 */
  duo: CockpitDuoApi

  /**
   * 分屏时顶部 SCENE 条上「展开编队」浮层开着吗（2026-12-09 第 10 轮）。
   * 分屏时左侧编队栏整条收起、让宽度给坞；编队列表从这个浮层进（内容与左栏同源）。
   */
  sceneOpen: boolean
  setSceneOpen(open: boolean): void

  /** v20：模态面板（ops / ledger / ws / poses / debug），null = 无。 */
  panel: CockpitPanelKind | null
  /** 面板入参（ws = 项目 name；其余 null）。 */
  panelArg: string | null
  openPanel(kind: CockpitPanelKind, arg?: string | null): void
  closePanel(): void

  /** v20：回传入场 flash（编队行 / 决断卡 arrived 动画锚点）。 */
  flash: CockpitFlash
  markArrival(key: string): void

  /** v21（design 31 §3.2）：右栏「要我处理」浮层状态。 */
  inboxOpen: boolean
  /** 回复卡当前那条 attention item id；null = 只看列表。 */
  inboxSel: string | null
  /** 打开浮层；带 id 时直接进那条的回复卡（banner / 回传点击）。 */
  openInbox(attentionId?: string | null): void
  closeInbox(): void
  selectInbox(attentionId: string | null): void

  /** v22 十四轮：右栏「活动」浮层（汐音主会话的子代理 + 后台作业，只读）。
   *  与 inbox 互斥；没有运行中的活动时按钮不出现。 */
  activityOpen: boolean
  /** 详情窗当前那条活动 id（`subagent:<id>` / `background:<id>`）；null = 只看列表。 */
  activitySel: string | null
  openActivity(): void
  closeActivity(): void
  selectActivity(activityId: string | null): void

  /** v20：汐音当前姿态（图鉴金边 / 验收锚点），由 CockpitCrew 上报。
   *  v22：clip = 当前视频片段下标（13 支；同一 pose 可能有多支）。 */
  pose: string
  clip: number
  reportPose(pose: string, clip?: number): void

  /** v20（design 29 §7.4）：随机跃迁开关（15–45s），默认开。 */
  autoWarp: boolean
  setAutoWarp(on: boolean): void

  /** v21（design 31 §3.4.7）：舱景（SCENES 12 幕）。sceneIndex = 当前幕下标。 */
  sceneIndex: number
  /** 直接点名某一幕（场景点）。 */
  setScene(index: number): void
  /** 跃迁：切下一幕 + 星流/闪光（⌥W、右栏「跃迁」、HUD 场景名共用）。 */
  travel(): void
  /** 自动轮换（v21 八轮）：切到**随机另一幕** + 星流/闪光（15–45s 随机计时）。 */
  travelRandom(): void

  fx: CockpitFx

  layer: CockpitLayerApi
}
