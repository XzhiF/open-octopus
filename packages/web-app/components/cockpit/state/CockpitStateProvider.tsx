'use client'

// 全域座舱的唯一可变状态（plans/cabin-cockpit-v12.md §2.1）。
// S1 先把接口落死：selection / tab / chat / chatWindow / railOpen / fx / layer。
// 后续 Step 只读它，不在组件里另起真源。

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { MoodKey } from '@/components/cabin/cockpit'
import {
  sameCockpitRef,
  COCKPIT_DEFAULT_TAB,
  COCKPIT_WIN_LIMIT,
  defaultTabForRef,
  type CockpitChatApi,
  type CockpitChatWindow,
  type CockpitChatWindowPatch,
  type CockpitChatWindowState,
  type CockpitFlash,
  type CockpitFx,
  type CockpitLayerApi,
  type CockpitPanelKind,
  type CockpitPopWin,
  type CockpitRef,
  type CockpitSaid,
  type CockpitSelectSource,
  type CockpitDuoApi,
  type CockpitSplitApi,
  type CockpitSplitState,
  type CockpitState,
  type CockpitTab,
  type CockpitThreadsApi,
  type CockpitWindowsApi,
} from './cockpit-state'
import { SCENE_COUNT } from '../scene/scene-model'
import {
  SPLIT_MAX,
  SPLIT_LAYOUT_BY_ID,
  SPLIT_LAYOUTS,
  clampSplitRatio,
  readSplitFrame,
  splitAvail,
  splitDefaultLayout,
  pickSplitLayout,
  mergeSplitSlots,
  SPLIT_STACK_SLOT,
  splitIsStack,
  splitCapacity,
  splitRects,
  SPLIT_MAIN_ID,
  type SplitLayoutId,
} from '../chat/split-layout'
import { refreshSplitFrame, useSplitFrame } from '../chat/split-frame'
import { duoPanes } from '../chat/duo-layout'
import { GATE_SLOT_PREFIX, isGateSlot } from '../chat/split-layout'
import { pickFloatingCrew } from '../crew/crew-roster'
import { gateWinsSnapshot, setGateMin } from '../gate/gate-store'

const CockpitStateContext = createContext<CockpitState | null>(null)

export function useCockpitState(): CockpitState {
  const ctx = useContext(CockpitStateContext)
  if (!ctx) throw new Error('useCockpitState must be used inside CockpitStateProvider')
  return ctx
}

interface LayerEntry {
  id: string
  priority: number
  seq: number
  close: () => void
}

interface FxState {
  pulseNonce: number
  pulseColor: string
  edgeNonce: number
  edgeColor: string
  jumpNonce: number
  feedbackNonce: number
  feedbackColor: string
  feedbackLevel: 'full' | 'lite' | 'off'
  lastSaid: CockpitSaid | null
}

const INITIAL_CHAT_WINDOW: CockpitChatWindowState = {
  // v21 三轮：输入框住进通讯台，通讯台就是原型里常驻的 TUI 面板 —— 默认展开。
  open: true,
  mini: false,
  pinned: false,
  alpha: 0.94,
  rect: null,
  docked: false,
}

const INITIAL_FX: FxState = {
  pulseNonce: 0,
  pulseColor: 'var(--ck-a)',
  edgeNonce: 0,
  edgeColor: 'var(--pop-amber)',
  jumpNonce: 0,
  feedbackNonce: 0,
  feedbackColor: 'var(--ck-a)',
  feedbackLevel: 'full',
  lastSaid: null,
}

export interface CockpitStateProviderProps {
  entryCabinId: string
  children: ReactNode
}

export function CockpitStateProvider({ entryCabinId, children }: CockpitStateProviderProps) {
  const [selection, setSelection] = useState<CockpitRef | null>(null)
  const [projectFilter, setProjectFilterState] = useState<string | null>(null)
  // v22 #5：默认页签 = 运行（对话页签已删除；旧 ?tab=dialog 由 isCockpitTab 丢掉）。
  const [tab, setTabState] = useState<CockpitTab>(COCKPIT_DEFAULT_TAB)
  /** v22.3：面来源 —— 从「要我处理」打开的面让到浮层左侧，其余居中。 */
  const [detailSource, setDetailSource] = useState<CockpitSelectSource>('fleet')
  const [chat, setChat] = useState<CockpitChatApi | null>(null)
  const [chatWindowState, setChatWindowState] = useState<CockpitChatWindowState>(INITIAL_CHAT_WINDOW)
  /** 进坞时要知道主通讯台开着没有（它是坞里最核心那一格）——不把 state 挂进依赖。 */
  const chatWinRef = useRef<CockpitChatWindowState>(chatWindowState)
  chatWinRef.current = chatWindowState
  const [railOpen, setRailOpenState] = useState(false)
  const [fxState, setFxState] = useState<FxState>(INITIAL_FX)

  // ── v20 线程未读 ────────────────────────────────────────────────────
  // v22 #5：主通讯台固定主对话，线程切换整套撤掉 —— 这里只剩未读。
  // 2026-12-08 用户：本地回执（⌁ sys 行 overlay）整块摈除 —— 它常驻在输入框
  // 上方挡视线，而转达/委派信息在转录里本来就有。不要加回来。
  const [unread, setUnread] = useState<Record<string, number>>({})
  const [windows, setWindows] = useState<CockpitPopWin[]>([])
  /** 分屏坞读最新窗列表用（不把 windows 挂进 split 回调依赖，避免每次开↔关窗重建整包 API）。 */
  const windowsRef = useRef<CockpitPopWin[]>([])
  windowsRef.current = windows
  // 2026-11-30 用户：全舱同时只改名一条会话 —— 窗口开着输入框落窗头，没开落编队行。
  const [renaming, setRenaming] = useState<string | null>(null)
  const [panel, setPanel] = useState<CockpitPanelKind | null>(null)
  const [panelArg, setPanelArg] = useState<string | null>(null)
  const [flash, setFlash] = useState<CockpitFlash>({ key: null, at: 0, nonce: 0 })
  const [inboxOpen, setInboxOpen] = useState(false)
  const [inboxSel, setInboxSel] = useState<string | null>(null)
  const [activityOpen, setActivityOpen] = useState(false)
  const [activitySel, setActivitySel] = useState<string | null>(null)
  const [pose, setPose] = useState('idle')
  const [clip, setClip] = useState(0)
  const [autoWarp, setAutoWarp] = useState(true)
  // v21：舱景三幕。跃迁与换色共用 fx.jump 的星流闪光，但只有 travel() 会切幕
  // —— 换色 / 回传入场不该把船开走。
  const [sceneIndex, setSceneIndex] = useState(0)
  const winSeqRef = useRef(0)

  // ── v22-split（2026-12-09 用户）：会话分屏坞 ──────────────────────────
  // 格位是算出来的（splitRects），**绝不写回 win.rect** —— 退出分屏就是关掉
  // 这层算法，每扇窗自然回到自己原来的浮窗位置。
  const [splitState, setSplitState] = useState<CockpitSplitState>({
    // 2026-12-09 用户第 7 轮：分屏默认**等比例**（rx/ry 都是 0.5，四等分 / 左右对半），
    // 想改比例拖格线，想换版式点底部选择器。
    on: false, pinned: false, layout: '3c', slots: [], full: null, rx: 0.5, ry: 0.5,
    stackCur: null, stackOpen: null,
  })
  /** 分屏时顶部 SCENE 条的「展开编队」浮层（2026-12-09 第 10 轮）。 */
  const [sceneOpen, setSceneOpenState] = useState(false)
  const setSceneOpen = useCallback((open: boolean) => setSceneOpenState(open), [])
  /** 每扇窗最后一次被「碰」的时间：坞满时要换下最久没碰的那格。 */
  const splitTouchedRef = useRef<Map<string, number>>(new Map())
  /** 开窗回调里要知道「坞此刻开着吗」——不把 splitState 挂进 wins 的依赖。 */
  const splitOnRef = useRef(false)
  splitOnRef.current = splitState.on
  const touchSplitWin = useCallback((id: string) => {
    splitTouchedRef.current.set(id, Date.now())
  }, [])
  const focusSplitWin = useCallback((id: string) => {
    setWindows((prev) => prev.map((w) => (w.id === id && w.min ? { ...w, min: false } : w)))
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('octopus:cockpit-win-focus', { detail: { id } }))
      // 隧道窗自己监听的是 octopus:gate-focus（带原始 gate id）—— 进坞时同样要它置顶。
      if (isGateSlot(id)) {
        window.dispatchEvent(new CustomEvent('octopus:gate-focus', {
          detail: { id: id.slice(GATE_SLOT_PREFIX.length) },
        }))
      }
    }
  }, [])

  /** 一把窗放进坞；已在坞 = 聚焦（放映中则先还原）；坞满 = 换下最久没碰的那格。 */
  const splitPlace = useCallback((winId: string) => {
    touchSplitWin(winId)
    if (isGateSlot(winId)) {
      // 隧道窗有自己的 store：恢复最小化只能走它，不能去动 wins。
      setGateMin(winId.slice(GATE_SLOT_PREFIX.length), false)
    }
    setWindows((prev) => prev.map((w) => (w.id === winId ? { ...w, min: false } : w)))
    setSplitState((prev) => {
      if (prev.slots.includes(winId)) {
        const idx = prev.slots.indexOf(winId)
        const cap = splitRects(prev.layout, readSplitFrame().area).length
        if (idx >= cap) {
          // 它被版式挤到坞条里了：和最后一格换位，让用户点得到。
          const slots = prev.slots.slice()
          const last = Math.max(0, cap - 1)
          slots[idx] = slots[last]
          slots[last] = winId
          return { ...prev, slots, full: null, stackCur: winId, stackOpen: null }
        }
        // 2026-12-09 第 18 轮（用户：「点击开一个已有的会话，第 4 个被激活当前，
        // 原来的第 4 个变成后台」）：它在后台卡片栈里 → 点它就是把它翻到第 4 格前台。
        const stack = splitIsStack(prev.layout, prev.slots.length)
        if (stack && idx >= SPLIT_STACK_SLOT) {
          return { ...prev, stackCur: winId, stackOpen: winId, full: null }
        }
        return prev.full === winId ? { ...prev, full: null } : prev
      }
      const area = readSplitFrame().area
      const slots = [...prev.slots, winId]
      // 智能版式：用户手选过就听他的 —— 但**装不下就不听**（第 15 轮修）。
      const layout = pickSplitLayout(prev, slots.length, area)

      // 2026-12-09 第 18 轮修：淘汰判定原来用的是**当前**版式的容量（`prev.layout`）。
      // 3 格状态下开第 4 扇时 prev.layout 还是 3c（容量 3 → cap 落到 SPLIT_MAX=4），
      // 于是「刚满 4」就先把别的窗淘汰掉一个，随后版式才升到 4v —— 结果第 4 扇进来、
      // 另一扇凭空消失。现在按**目标版式**判断：4 格版式下第 5 扇起进卡片栈，不淘汰；
      // 只有「版式容量确实装不下、又不是卡片栈形态」才换下最久没碰的那格。
      let final = [...slots]
      const stackedNow = splitIsStack(layout, final.length)
      if (!stackedNow && splitCapacity(layout) < final.length) {
        while (final.length > splitCapacity(layout)) {
          let victim = final[0]
          let oldest = Number.POSITIVE_INFINITY
          for (const id of final) {
            if (id === winId) continue
            const at = splitTouchedRef.current.get(id) ?? 0
            if (at < oldest) { oldest = at; victim = id }
          }
          if (victim === winId) break
          final = final.filter((id) => id !== victim)
        }
      }
      slots.length = 0
      slots.push(...final)
      // 2026-12-09 第 18 轮：坞里已经有 4 格（第 4 格是卡片栈）时新开一扇，
      // 用户期望「新的顶到第 4 格当前，原来第 4 格那颗退到后台」——
      // 不是新窗默默躺在栈里当第 2 张卡。
      //
      // 2026-12-11 用户改口（定案 A）：**新窗只成为当前卡，不自动展开**。
      // 自动展开会让第 4 格立刻变成那扇真窗、卡片堆整片消失，用户以为
      // 「后台卡片切换没了」；停在卡片堆里才看得出这一格是手机式 pager。
      // 想进第 4 格前台 = 点中间那张（openStackWin，见上面 idx >= SPLIT_STACK_SLOT 分支）。
      const idx = slots.indexOf(winId)
      const inStack = stackedNow && idx >= SPLIT_STACK_SLOT
      return {
        ...prev,
        on: true,
        layout,
        slots,
        full: null,
        stackCur: inStack
          ? winId
          : (prev.stackCur && slots.includes(prev.stackCur) ? prev.stackCur : null),
        // 新窗进栈：收回卡片堆看清楚（否则原先展开的那扇会把这一格占着）。
        stackOpen: inStack ? null : prev.stackOpen,
      }
    })
    focusSplitWin(winId)
  }, [focusSplitWin, touchSplitWin])

  /** 出一格：后面的格补位前移；坞本身不自动关（开关权归用户点 WINDOWS）。 */
  const splitPark = useCallback((winId: string) => {
    setSplitState((prev) => {
      if (!prev.slots.includes(winId)) return prev
      const slots = prev.slots.filter((id) => id !== winId)
      const layout = pickSplitLayout(prev, slots.length, readSplitFrame().area)
      return {
        ...prev,
        slots,
        layout,
        full: prev.full === winId ? null : prev.full,
        on: slots.length > 0 ? prev.on : false,
      }
    })
  }, [])

  /**
   * 退坞：**保留 slots 顺序**（2026-12-09 第 5 轮：再点 WINDOWS 要还原之前那个布局），
   * 只把分屏这一层关掉 —— 几何本来就是现算的，所以每扇窗立刻回到自己的 rect。
   */
  const splitExit = useCallback(() => {
    setSplitState((prev) => ({ ...prev, on: false, full: null, stackCur: null, stackOpen: null }))
    setSceneOpenState(false)
    // 左栏要回来 → 坞区右移；等 React 提交完再量一次，窗下一帧就归位。
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(refreshSplitFrame)
  }, [])

  const splitEnter = useCallback((layout?: SplitLayoutId) => {
    const area = readSplitFrame().area
    setSplitState((prev) => {
      const gates = gateWinsSnapshot()
      const gateIds = new Set(gates.map((gate) => `${GATE_SLOT_PREFIX}${gate.id}`))
      /* v23-split-gate（2026-12-11 用户 IT-6：「时空隧道来的窗口现在并不能进行分屏」）：
         坞位从「只认本舱弹窗 + 主通讯台」放开到**也认隧道窗**（id 用 gate:g1 前缀，
         与本舱窗 w1 不撞）。隧道窗的几何 / 拖动 / 放映全走同一套 useSplitSlot。 */
      const alive = prev.slots.filter(
        (id) => id === SPLIT_MAIN_ID
          || windowsRef.current.some((w) => w.id === id)
          || gateIds.has(id),
      )
      // 没指定格位时，把当前没收起的窗按顺序带进坞。
      // 2026-12-09 第 10 轮：4 格版式的第 4 格是卡片堆 → 全部进坞（不再砍到 4 扇）。
      //
      // 2026-12-09 第 16 轮修（用户：「一开始我 3 个，分屏之后关闭分屏，再从编队里
      // 打开一个，再分屏还是 3 个」）：退坞时故意**保留 slots 顺序**（再点 WINDOWS
      // 要还原之前那个布局），但那时 slots 是上一次的快照 —— 退坞期间新开的窗不在
      // 里面，再进分屏就只按旧快照排，新开的第 4、5 扇根本进不了坞。
      // 现在：旧顺序当基序，**把「活着但不在快照里」的窗按窗口序补到末尾**。
      const open = [
        ...windowsRef.current.filter((w) => !w.min).map((w) => w.id),
        // 还没收起的隧道窗一起带进坞（顺序与窗口条一致：本舱窗在前，隧道窗在后）。
        ...gates.filter((gate) => !gate.min).map((gate) => `${GATE_SLOT_PREFIX}${gate.id}`),
      ]
      let slots = mergeSplitSlots(alive, open)
      // 主通讯台永远在最核心那一格（第 1 格 = 大格）；用户拖窗头仍然能把它换走。
      const cw = chatWinRef.current
      if (cw.open && !cw.mini && !cw.docked) {
        slots = [SPLIT_MAIN_ID, ...slots.filter((id) => id !== SPLIT_MAIN_ID)]
      } else {
        slots = slots.filter((id) => id !== SPLIT_MAIN_ID)
      }
      for (const id of slots) touchSplitWin(id)
      // 有参 = 用户点了某个版式；无参 = 点 WINDOWS 开关：
      // 手选过的版式优先（还原「之前那个布局」），否则按窗数智能挑。
      // 2026-12-09 第 15 轮：手选版式只在容量够时保留（2 格 pinned + 3 扇 → 必须升到 3c，
      // 否则第 3 扇被甩到坞条）。带参进入（用户点了某个版式）才无条件听他的。
      const next = layout
        ? (splitAvail(layout, area) ? layout : splitDefaultLayout(slots.length, area))
        : pickSplitLayout(prev, slots.length, area)
      return {
        on: true,
        pinned: layout ? true : prev.pinned,
        layout: next,
        slots,
        full: null,
        rx: prev.rx,
        ry: prev.ry,
        stackCur: prev.stackCur && slots.includes(prev.stackCur) ? prev.stackCur : null,
        stackOpen: null,
      }
    })
    // 分屏一开，左栏立刻收起 → 坞区左边界要提前到 12：等 React 提交完再量一次。
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(refreshSplitFrame)
  }, [touchSplitWin])

  // ── 第 4 格卡片堆（2026-12-09 第 13 轮：手机式 pager）────────────────
  const setStackCur = useCallback((winId: string) => {
    setSplitState((prev) => {
      if (!prev.slots.includes(winId)) return prev
      return { ...prev, stackCur: winId }
    })
  }, [])
  const openStackWin = useCallback((winId: string) => {
    touchSplitWin(winId)
    setSplitState((prev) => {
      if (!prev.slots.includes(winId)) return prev
      return { ...prev, stackCur: winId, stackOpen: winId }
    })
  }, [touchSplitWin])
  const backToCards = useCallback(() => {
    setSplitState((prev) => (prev.stackOpen ? { ...prev, stackOpen: null } : prev))
  }, [])
  const stepStack = useCallback((dir: -1 | 1) => {
    setSplitState((prev) => {
      const ids = prev.slots.slice(SPLIT_STACK_SLOT)
      if (ids.length < 2) return prev
      const cur = prev.stackCur && ids.includes(prev.stackCur) ? prev.stackCur : ids[0]
      const i = Math.max(0, Math.min(ids.length - 1, ids.indexOf(cur) + dir))
      if (ids[i] === cur) return prev
      return { ...prev, stackCur: ids[i] }
    })
  }, [])

  const splitToggle = useCallback(() => {
    if (splitState.on) splitExit()
    else splitEnter()
  }, [splitState.on, splitEnter, splitExit])

  /** 换版式：放不下就降级到「格数最接近且能用」的版式，返回实际版式。 */
  const splitSetLayout = useCallback((want: SplitLayoutId): SplitLayoutId => {
    const area = readSplitFrame().area
    const wantN = SPLIT_LAYOUT_BY_ID[want]?.n ?? 2
    const usable = splitAvail(want, area)
      ? want
      : SPLIT_LAYOUTS
        .filter((l) => splitAvail(l.id, area))
        .sort((a, b) => Math.abs(a.n - wantN) - Math.abs(b.n - wantN) || b.n - a.n)[0]?.id ?? '2v'
    // 不踢窗出坞：版式格数不够时，多出来的窗收进坞条 chip（hidden），
    // 切回大版式就原地回来 —— 否则从 3 格切到 2 格再切回 3 格，第 3 扇就没了。
    setSplitState((prev) => ({
      ...prev,
      pinned: true,
      layout: usable,
      full: prev.full && prev.slots.includes(prev.full) ? prev.full : null,
    }))
    return usable
  }, [])

  /**
   * 坞区面积变了（左栏收起 / 视口 resize / WINDOWS 条增高）就重挑一次版式。
   *
   * 2026-12-09 第 15 轮（用户：「打开 2 个窗口…再打开 1 个，还是按 2 个去分屏」）：
   * 版式是在**那一刻**用 `readSplitFrame()` 量的面积算出来的 —— 刚进分屏时左栏
   * 还没收起，面积窄，3c / 4v 判为放不下，于是降级成 2v；等左栏真收起了，没人再算。
   * 这里订阅面积，变了就按当前扇数重挑（手选版式装得下就不动）。
   */
  const splitFrame = useSplitFrame()
  useEffect(() => {
    setSplitState((prev) => {
      if (!prev.on) return prev
      const next = pickSplitLayout(prev, prev.slots.length, splitFrame.area)
      return next === prev.layout ? prev : { ...prev, layout: next }
    })
  }, [splitFrame])

  const splitSetFull = useCallback((winId: string | null) => {
    if (winId) touchSplitWin(winId)
    setSplitState((prev) => {
      if (winId && !prev.slots.includes(winId)) return prev
      return { ...prev, full: winId }
    })
    if (winId) focusSplitWin(winId)
  }, [focusSplitWin, touchSplitWin])

  const splitSwap = useCallback((a: string, b: string) => {
    setSplitState((prev) => {
      const i = prev.slots.indexOf(a)
      const j = prev.slots.indexOf(b)
      if (i < 0 || j < 0 || i === j) return prev
      const slots = prev.slots.slice()
      slots[i] = b
      slots[j] = a
      return { ...prev, slots }
    })
  }, [])

  const splitSetRatio = useCallback((axis: 'rx' | 'ry', value: number) => {
    setSplitState((prev) => ({ ...prev, [axis]: clampSplitRatio(axis, value) }))
  }, [])

  // ── selection / tab ────────────────────────────────────────────────
  const select = useCallback((ref: CockpitRef | null, nextTab?: CockpitTab, source: CockpitSelectSource = 'fleet') => {
    setSelection((current) => (sameCockpitRef(current, ref) ? current : ref))
    // 2026-11-25：会话（delegation，含人自开会话）没指定页签时落「对接」——
    // 它没有「运行」首签，留在上一个任务的页签会出现「选中签不在页签栏里」的空白面。
    if (nextTab) setTabState(nextTab)
    else if (ref?.kind === 'delegation') setTabState(defaultTabForRef(ref))
    // 收面回默认页签：?tab=relay 这类非默认签不跟到下一件作业 / URL 里。
    else if (!ref) setTabState(COCKPIT_DEFAULT_TAB)
    // 来源跟着这次选中走：同一条作业从编队点（居中）后再从 inbox 点「去处理」，
    // 也要切成左侧 aside。
    setDetailSource(ref ? source : 'fleet')
    // v21 三轮：详情是覆盖在舱面上的玻璃面板（原型 .panel），不再需要为了
    // 看见作业面而把通讯台收起来 —— 选面不再动 chatWindow（连输入框一起消失
    // 是原型的反直觉点）。
  }, [])

  const setTab = useCallback((next: CockpitTab) => setTabState(next), [])
  const setProjectFilter = useCallback((next: string | null) => setProjectFilterState(next), [])

  // ── chat telemetry（S5 写，S6/S1 读；未接上恒 null）─────────────────
  const reportChat = useCallback((api: CockpitChatApi | null) => setChat(api), [])

  // ── 聊天浮窗 ───────────────────────────────────────────────────────
  const setChatWindow = useCallback((patch: CockpitChatWindowPatch) => {
    setChatWindowState((prev) => ({ ...prev, ...patch }))
  }, [])

  const openWithFocus = useCallback(() => {
    setChatWindowState((prev) => (
      prev.open && !prev.mini && !prev.docked
        ? prev
        : { ...prev, open: true, mini: false, docked: false }
    ))
    // 共享 z 栈（design 26 §5.3）：主 chat 从任意入口打开 / 聚焦都要压住问答窗。
    // 用事件而不是改状态契约 —— 浮窗自己持有 DOM z，状态保持纯数据。
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('octopus:chat-focus'))
    }
  }, [])

  const chatWindow = useMemo<CockpitChatWindow>(
    () => ({ ...chatWindowState, set: setChatWindow, openWithFocus }),
    [chatWindowState, setChatWindow, openWithFocus],
  )

  // ── 编队抽屉（≤1120 由 S3 消费）─────────────────────────────────────
  const setRailOpen = useCallback((open: boolean) => setRailOpenState(open), [])

  // ── v20 线程未读 / 本地回执（v22 #5：无线程切换） ─────────────────────
  const clearUnread = useCallback((key: string) => {
    setUnread((prev) => (prev[key] ? { ...prev, [key]: 0 } : prev))
  }, [])

  const bumpUnread = useCallback((key: string, n = 1) => {
    setUnread((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + n }))
  }, [])

  const threads = useMemo<CockpitThreadsApi>(
    () => ({ unread, clearUnread, bumpUnread }),
    [unread, clearUnread, bumpUnread],
  )

  // ── v25-duo（2026-12-11 用户）：双窗并排 ──────────────────────────────
  //
  //   用户口径：「点开一个新窗口（编队 / 时空隧道 / 右栏）默认就左右排列。这跟分屏
  //   不一样 —— 左边人物和编队还在，只是对话区左右分成两个屏。超过两个对话窗，右边
  //   那一个就像分屏模式一样做后台切换。只显示两个就够。」
  //
  //   duo 只管「哪扇在右栏、哪些在后台」，几何由 duo-layout 算（左右各半，固定不可拖）。
  /* 一个状态对象，不用两个 useState —— 两个 state 互相依赖时很容易写成
     「在 setX 的 updater 里调 setY」，updater 必须是纯函数（StrictMode 会双调，
     实测真机表现为「换栏后两扇窗同时可见」）。 */
  const [duoState, setDuoState] = useState<{
    withWin: string | null
    stack: string[]
    /**
     * 进 duo 的**原始顺序**（2026-12-11 tab 改版）。
     * 用户同一条纪律还管 tab：「谁先打开的就谁在前，点击激活不要改变顺序」——
     * withWin 只是「谁现在在右栏」，不参与排序；order 只在 place 时追加、drop 时移除。
     */
    order: string[]
    /** 主通讯台在哪一侧（用户 2026-12-11：「左右换位置，这个能行」）。 */
    mainSide: 'left' | 'right'
  }>({
    withWin: null,
    stack: [],
    order: [],
    mainSide: 'left',
  })

  /** 放一扇窗进右栏。原来的退后台（保留它在后台里的打开顺序位置）。 */
  const duoPlace = useCallback((winId: string) => {
    setDuoState((prev) => {
      if (prev.withWin === winId) return prev
      const stack = prev.stack.filter((x) => x !== winId)
      if (prev.withWin && !stack.includes(prev.withWin)) stack.push(prev.withWin)
      const order = prev.order.includes(winId) ? prev.order : [...prev.order, winId]
      return { ...prev, withWin: winId, stack, order }
    })
  }, [])

  /** 从后台换一张上来：当前右栏退后台、被点的从后台摘下 —— 其余卡片顺序不动。 */
  const duoSwap = useCallback((winId: string) => {
    setDuoState((prev) => {
      if (prev.withWin === winId || !prev.stack.includes(winId)) return prev
      const stack = prev.stack.filter((x) => x !== winId)
      if (prev.withWin && !stack.includes(prev.withWin)) stack.push(prev.withWin)
      return { ...prev, withWin: winId, stack }
    })
  }, [])

  /** 两栏左右互换：主台换边，会话窗到对面。内容不变、后台顺序不变。 */
  const duoFlipSides = useCallback(() => {
    setDuoState((prev) => ({ ...prev, mainSide: prev.mainSide === 'left' ? 'right' : 'left' }))
  }, [])

  const duoExit = useCallback(
    () => setDuoState({ withWin: null, stack: [], order: [], mainSide: 'left' }),
    [],
  )

  /** 关窗 / 收起时摘掉；右栏空了从后台补位（后台为空 → 回单窗）。 */
  const duoDrop = useCallback((winId: string) => {
    setDuoState((prev) => {
      const inStack = prev.stack.includes(winId)
      if (prev.withWin !== winId && !inStack) return prev
      const stack = prev.stack.filter((x) => x !== winId)
      const order = prev.order.filter((x) => x !== winId)
      if (prev.withWin !== winId) return { ...prev, stack, order }
      const next = stack.length ? stack[stack.length - 1] : null
      return { ...prev, withWin: next, stack: next ? stack.slice(0, -1) : stack, order }
    })
  }, [])

  const duo = useMemo<CockpitDuoApi>(() => {
    const mainVisible = chatWindowState.open && !chatWindowState.mini && !chatWindowState.docked
    const panes = duoPanes({
      mainVisible,
      mainSide: duoState.mainSide,
      withWin: duoState.withWin,
      stack: duoState.stack,
    })
    return {
      withWin: duoState.withWin,
      stack: duoState.stack,
      order: duoState.order,
      on: duoState.withWin !== null,
      mainVisible,
      panes,
      mainSide: duoState.mainSide,
      place: duoPlace,
      swap: duoSwap,
      exit: duoExit,
      drop: duoDrop,
      flipSides: duoFlipSides,
    }
  }, [duoState, chatWindowState.open, chatWindowState.mini, chatWindowState.docked, duoPlace, duoSwap, duoExit, duoDrop, duoFlipSides])

  // ── v20 弹出窗（design 29 §4）────────────────────────────────────────
  /** 聚焦一扇已有的窗：恢复最小化 + 广播置顶（z 由窗自己 bump）。 */
  const focusWindow = useCallback((id: string) => {
    setWindows((prev) => prev.map((w) => (w.id === id && w.min ? { ...w, min: false } : w)))
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('octopus:cockpit-win-focus', { detail: { id } }))
    }
  }, [])

  const openWindow = useCallback((threadKey: string, rect: CockpitPopWin['rect'], sessionId?: string | null): boolean => {
    // 同线程窗命中；「新会话」草稿窗绑定的正式会话（threadKey 仍为 null）按会话 id 命中。
    const hit = windows.find((w) => w.threadKey === threadKey
      || (!!sessionId && w.sessionId === sessionId))
    if (hit) {
      // 已存在：恢复 + 聚焦事件（z 由窗自己 bump），不新建。
      focusWindow(hit.id)
      // 分屏开着：坞外的窗会被压到坞下面 —— 点开会话就把它换进坞。
      if (splitOnRef.current) splitPlace(hit.id)
      return true
    }
    if (windows.length >= COCKPIT_WIN_LIMIT) return false
    const id = `w${++winSeqRef.current}`
    setWindows((prev) => (prev.length >= COCKPIT_WIN_LIMIT
      ? prev
      : [...prev, {
        id,
        threadKey,
        sessionId: null,
        title: '',
        rect,
        min: false,
        crew: pickFloatingCrew(prev.map((win) => win.crew)),
      }]))
    if (splitOnRef.current) splitPlace(id)
    // v25-duo：不分屏时新窗默认进右栏并排（第 3 扇起把原右栏挤进后台）。
    else duoPlace(id)
    return true
  }, [windows, focusWindow, splitPlace, duoPlace])

  /** v23：新会话草稿窗 —— 同时只留一扇没发消息的草稿（再点「新会话」= 聚焦它）。 */
  const openDraftWindow = useCallback((rect: CockpitPopWin['rect']): boolean => {
    const hit = windows.find((w) => w.threadKey === null && w.sessionId === null)
    if (hit) {
      focusWindow(hit.id)
      if (splitOnRef.current) splitPlace(hit.id)
      return true
    }
    if (windows.length >= COCKPIT_WIN_LIMIT) return false
    const id = `w${++winSeqRef.current}`
    setWindows((prev) => (prev.length >= COCKPIT_WIN_LIMIT
      ? prev
      : [...prev, {
        id,
        threadKey: null,
        sessionId: null,
        title: '新会话',
        rect,
        min: false,
        crew: pickFloatingCrew(prev.map((win) => win.crew)),
      }]))
    if (splitOnRef.current) splitPlace(id)
    else duoPlace(id)
    return true
  }, [windows, focusWindow, splitPlace, duoPlace])

  /** 草稿 → 正式会话：只改数据，不动窗口 id / DOM（ChatPane 原样留在原地）。
   *  编队行由服务端委派账本提供（POST /cabins/:id/delegations/register）。 */
  const bindSession = useCallback((winId: string, sessionId: string, title: string) => {
    setWindows((prev) => prev.map((w) => (
      w.id === winId
        ? { ...w, sessionId, title: w.title && w.title !== '新会话' ? w.title : title }
        : w
    )))
  }, [])

  const renameWindow = useCallback((winId: string, title: string) => {
    setWindows((prev) => prev.map((w) => (w.id === winId ? { ...w, title } : w)))
  }, [])

  const closeWindow = useCallback((id: string) => {
    setWindows((prev) => prev.filter((w) => w.id !== id))
    // 关窗顺手把格位让出来（后面的格补位前移）。
    splitPark(id)
    duoDrop(id)
  }, [splitPark, duoDrop])

  const setWindowMin = useCallback((id: string, min: boolean) => {
    setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, min } : w)))
    // 分屏时「收起」= 出坞（坞位给后面的格），进 WINDOWS 条可再点回来。
    if (min) splitPark(id)
    // 并排时「收起」= 让出右栏，后台补位。
    if (min) duoDrop(id)
    if (!min && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('octopus:cockpit-win-focus', { detail: { id } }))
    }
  }, [splitPark, duoDrop])

  const patchWindowRect = useCallback((id: string, rect: CockpitPopWin['rect']) => {
    setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, rect } : w)))
  }, [])

  const beginRename = useCallback((sessionId: string) => {
    if (!sessionId) return
    setRenaming(sessionId)
  }, [])
  const cancelRename = useCallback(() => setRenaming(null), [])

  const wins = useMemo<CockpitWindowsApi>(
    () => ({
      windows,
      openWindow,
      openDraftWindow,
      bindSession,
      renameWindow,
      renaming,
      beginRename,
      cancelRename,
      closeWindow,
      setWindowMin,
      patchWindowRect,
    }),
    [
      windows, openWindow, openDraftWindow, bindSession, renameWindow,
      renaming, beginRename, cancelRename,
      closeWindow, setWindowMin, patchWindowRect,
    ],
  )

  // ── v22-split：坞的对外 API ───────────────────────────────────────────
  const split = useMemo<CockpitSplitApi>(
    () => ({
      ...splitState,
      setStackCur,
      openStackWin,
      backToCards,
      stepStack,
      enter: splitEnter,
      exit: splitExit,
      toggle: splitToggle,
      setLayout: splitSetLayout,
      place: splitPlace,
      park: splitPark,
      setFull: splitSetFull,
      swap: splitSwap,
      setRatio: splitSetRatio,
    }),
    [
      splitState, splitEnter, splitExit, splitToggle, splitSetLayout,
      splitPlace, splitPark, splitSetFull, splitSwap, splitSetRatio,
    ],
  )

  // ── v20 模态面板 / 回传 flash ────────────────────────────────────────
  const openPanel = useCallback((kind: CockpitPanelKind, arg: string | null = null) => {
    setPanelArg(arg)
    setPanel(kind)
    // v21（design 31 §3.2.2）：打开面板时自动收起 inbox。
    setInboxOpen(false)
    setInboxSel(null)
    // v22 十四轮：活动浮层同样让位。
    setActivityOpen(false)
    setActivitySel(null)
  }, [])
  const closePanel = useCallback(() => setPanel(null), [])
  const markArrival = useCallback((key: string) => {
    setFlash((prev) => ({ key, at: Date.now(), nonce: prev.nonce + 1 }))
  }, [])

  // ── v21 右栏 inbox 浮层 ──────────────────────────────────────────────
  const openInbox = useCallback((attentionId: string | null = null) => {
    setInboxOpen(true)
    setInboxSel(attentionId ?? null)
    // v22 十四轮：两个右栏浮层互斥，同一时间只开一个。
    setActivityOpen(false)
    setActivitySel(null)
  }, [])
  const closeInbox = useCallback(() => {
    setInboxOpen(false)
    setInboxSel(null)
  }, [])
  const selectInbox = useCallback((attentionId: string | null) => {
    setInboxSel(attentionId)
    setInboxOpen(true)
    setActivityOpen(false)
    setActivitySel(null)
  }, [])

  // ── v22 十四轮 右栏 activity 浮层 ─────────────────────────────────────
  const openActivity = useCallback(() => {
    setActivityOpen(true)
    setInboxOpen(false)
    setInboxSel(null)
  }, [])
  const closeActivity = useCallback(() => {
    setActivityOpen(false)
    setActivitySel(null)
  }, [])
  const selectActivity = useCallback((activityId: string | null) => {
    setActivitySel(activityId)
    setActivityOpen(true)
    // 详情窗开着时不能同时开 inbox。
    setInboxOpen(false)
    setInboxSel(null)
  }, [])
  const reportPose = useCallback((next: string, clipIndex?: number) => {
    setPose(next)
    if (typeof clipIndex === 'number' && Number.isFinite(clipIndex)) setClip(clipIndex)
  }, [])

  // ── 特效：只递增 nonce（useState，不用 ref 绕过渲染）─────────────────
  const pulse = useCallback((color?: string) => {
    setFxState((prev) => ({
      ...prev,
      pulseNonce: prev.pulseNonce + 1,
      pulseColor: color ?? prev.pulseColor,
    }))
  }, [])

  const edge = useCallback((color?: string) => {
    setFxState((prev) => ({
      ...prev,
      edgeNonce: prev.edgeNonce + 1,
      edgeColor: color ?? prev.edgeColor,
    }))
  }, [])

  const jump = useCallback(() => {
    setFxState((prev) => ({ ...prev, jumpNonce: prev.jumpNonce + 1 }))
  }, [])

  // ── v21 舱景：点某一幕 / 跃迁到下一幕 ────────────────────────────────
  const setScene = useCallback((index: number) => {
    setSceneIndex(((index % SCENE_COUNT) + SCENE_COUNT) % SCENE_COUNT)
  }, [])

  const travel = useCallback(() => {
    setSceneIndex((prev) => (prev + 1) % SCENE_COUNT)
    jump()
  }, [jump])

  // v21 八轮：自动轮换 = 随机计时 + 随机另一幕（保证不原地重切；手动跃迁仍顺序，
  // 方便人把 12 幕挨个看完）。
  const travelRandom = useCallback(() => {
    setSceneIndex((prev) => (prev + 1 + Math.floor(Math.random() * (SCENE_COUNT - 1))) % SCENE_COUNT)
    jump()
  }, [jump])

  const feedback = useCallback((color?: string, level: 'full' | 'lite' | 'off' = 'full') => {
    setFxState((prev) => ({
      ...prev,
      feedbackNonce: prev.feedbackNonce + 1,
      feedbackColor: color ?? prev.feedbackColor,
      feedbackLevel: level,
    }))
  }, [])

  const say = useCallback((line: string, mood?: MoodKey) => {
    setFxState((prev) => ({
      ...prev,
      lastSaid: { nonce: (prev.lastSaid?.nonce ?? 0) + 1, line, mood },
    }))
  }, [])

  const fx = useMemo<CockpitFx>(
    () => ({
      pulseNonce: fxState.pulseNonce,
      pulseColor: fxState.pulseColor,
      edgeNonce: fxState.edgeNonce,
      edgeColor: fxState.edgeColor,
      jumpNonce: fxState.jumpNonce,
      feedbackNonce: fxState.feedbackNonce,
      feedbackColor: fxState.feedbackColor,
      feedbackLevel: fxState.feedbackLevel,
      pulse,
      edge,
      jump,
      feedback,
      say,
      lastSaid: fxState.lastSaid,
    }),
    [fxState, pulse, edge, jump, feedback, say],
  )

  // ── Esc 层栈 ───────────────────────────────────────────────────────
  // 注册表放 ref（不是渲染数据）；closeTop 每次读最新表，不触发渲染。
  const layersRef = useRef<Map<string, LayerEntry>>(new Map())
  const layerSeqRef = useRef(0)

  const register = useCallback((id: string, priority: number, close: () => void) => {
    const seq = ++layerSeqRef.current
    layersRef.current.set(id, { id, priority, seq, close })
    return () => {
      const current = layersRef.current.get(id)
      if (current && current.seq === seq) layersRef.current.delete(id)
    }
  }, [])

  const closeTop = useCallback(() => {
    let top: LayerEntry | null = null
    for (const entry of layersRef.current.values()) {
      if (
        !top ||
        entry.priority > top.priority ||
        (entry.priority === top.priority && entry.seq > top.seq)
      ) {
        top = entry
      }
    }
    if (!top) return false
    // 先摘再关：close() 即使同步卸载组件，其 cleanup 也只会碰到已删除的 id。
    layersRef.current.delete(top.id)
    top.close()
    return true
  }, [])

  const peekTop = useCallback(() => {
    let top: LayerEntry | null = null
    for (const entry of layersRef.current.values()) {
      if (
        !top ||
        entry.priority > top.priority ||
        (entry.priority === top.priority && entry.seq > top.seq)
      ) {
        top = entry
      }
    }
    return top ? top.id : null
  }, [])

  const layer = useMemo<CockpitLayerApi>(
    () => ({ register, closeTop, peekTop }),
    [register, closeTop, peekTop],
  )

  // 2026-11-30 用户：改名输入框在窗头 / 编队行都可能出现。Esc 在这一栈里是
  // capture 阶段唯一的监听 —— 不压过窗的关闭层，Esc 会顺手把窗关掉。编队
  // （71）/ 浮窗（62）之上挂一层：编辑期间 Esc 只取消改名。
  useEffect(() => {
    if (!renaming) return
    return layer.register('cockpit-session-rename', 80, () => setRenaming(null))
  }, [renaming, layer])

  const value = useMemo<CockpitState>(
    () => ({
      entryCabinId,
      selection,
      tab,
      detailSource,
      select,
      setTab,
      projectFilter,
      setProjectFilter,
      chat,
      reportChat,
      chatWindow,
      railOpen,
      setRailOpen,
      threads,
      wins,
      split,
      duo,
      sceneOpen,
      setSceneOpen,
      panel,
      panelArg,
      openPanel,
      closePanel,
      flash,
      markArrival,
      inboxOpen,
      inboxSel,
      openInbox,
      closeInbox,
      selectInbox,
      activityOpen,
      activitySel,
      openActivity,
      closeActivity,
      selectActivity,
      pose,
      clip,
      reportPose,
      autoWarp,
      setAutoWarp,
      sceneIndex,
      setScene,
      travel,
      travelRandom,
      fx,
      layer,
    }),
    [
      entryCabinId, selection, tab, detailSource, select, setTab, projectFilter, setProjectFilter,
      chat, reportChat, chatWindow,
      railOpen, setRailOpen,
      threads, wins, split, duo, sceneOpen, setSceneOpen,
      panel, panelArg, openPanel, closePanel, flash, markArrival,
      inboxOpen, inboxSel, openInbox, closeInbox, selectInbox,
      activityOpen, activitySel, openActivity, closeActivity, selectActivity,
      pose, clip, reportPose, autoWarp,
      sceneIndex, setScene, travel, travelRandom,
      fx, layer,
    ],
  )

  return <CockpitStateContext.Provider value={value}>{children}</CockpitStateContext.Provider>
}
