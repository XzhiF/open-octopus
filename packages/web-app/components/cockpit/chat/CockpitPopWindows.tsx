'use client'

// v20（design 29 §4）：用户自开的作战弹出窗（上限 5，入口只有通讯台 ⧉）。
//
// 每扇窗 = 一个真 ChatPane（绑该线程会话，composer 内联在窗底），不是转录快照：
// 窗内能直接回话，走与主通讯台同一套服务端管线。共享 z 栈（cabin/z-order），
// 聚焦只改 inline z / class，不重建 DOM（重建会吞掉本次 click —— 原型五轮根因）。
// 最小化 → WINDOWS 条 chip 虚线态；关闭 → 线程历史仍在 tab / 面板可回。
//
// v22 #5（2026-11-23 用户）：这扇窗就是跟该编队 agent 的直聊 —— 直接回复、
// 流式输出与主 chat 同管线；身份用线程身份（执行者 / 作者 / 委派执行者），
// 不再有「回主对话」条，也不再把任务线程锁成只读兜底。

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { ChatPane } from '@/components/agent/chat/ChatPane'
import type { CwdChoice } from '@/components/agent/chat/cwd-picker'
import { registerCabinUserSession } from '@/lib/cabin-api'
import { useCabinContext } from '@/components/cabin/cabin-provider'
import { useCabinChatWiring } from '@/components/cabin/use-cabin-chat-wiring'
import { useCockpitFleet } from '../fleet/CockpitFleetProvider'
import { useFocusLayer } from '@/components/cabin/focus-stack-provider'
import { moveCockpitRect, resizeCockpitRect, type Viewport } from './geometry'
import { useCockpitState } from '../state/CockpitStateProvider'
import { defaultTabForRef, type CockpitChatApi, type CockpitPopWin, type CockpitRect } from '../state/cockpit-state'
import { deriveSessionTitle } from '@/lib/session-title'
import { THREAD_EMO, THREAD_STATE_LABEL } from '../fleet/threads-model'
import { accentOfAnchor } from '../fleet/project-accent'
import { CockpitConsoleTelemetry, TELEMETRY_FIT } from './CockpitConsoleTelemetry'
import { useCockpitThreads } from './use-cockpit-threads'
import { useWindowMaximize } from './use-window-maximize'
import { useSplitSlot } from './use-split-slot'
import { useDockDrag } from './use-dock-drag'
import { useDockDragState } from './split-drag'
import { setActiveWin, useActiveWin } from './active-win'
import { setWinStreaming } from './win-streaming'
import { RenameInput } from './RenameInput'
import { useSessionRename } from './use-session-rename'
import { FIT_PRIORITY, fitAttrs, useHeadFit } from './head-fit'
import { CockpitHeadMore } from './CockpitHeadMore'
import { CockpitGateWindow } from '../gate/CockpitGateWindow'
import { useGateWins } from '../gate/gate-store'
import { useAgentClones } from '@/hooks/useAgentClones'

const WIN_LAYER_PRIORITY = 62

/** 分身 slug → 展示名（窗头 chip 用；无分身时走下面的角色回退）。 */
type CloneLabelMap = ReadonlyMap<string, string>
const BASE_IDENTITY_LABEL = '基础身份'
const LEGACY_IDENTITY_LABELS: Record<string, string> = {
  '本人 · 直接对话': BASE_IDENTITY_LABEL,
  '主 Agent': BASE_IDENTITY_LABEL,
  '执行者 · task-doer': '任务执行者',
  '作者 · task-author': '任务规格作者',
}

function cloneLabelOf(slug: string | null | undefined, labels: CloneLabelMap): string | null {
  if (!slug) return null
  return labels.get(slug) ?? slug
}

/** 窗头只显示「当前是什么分身」；不再显示「本人 · 直接对话」这类角色话术。 */
function threadIdentityLabel(raw: string | null | undefined): string {
  if (!raw) return BASE_IDENTITY_LABEL
  return LEGACY_IDENTITY_LABELS[raw] ?? raw
}

// v22-split（2026-12-09 用户「为什么卡住了」）：分屏后窗会频繁重渲染
// （格位/比例/放映都改几何），而 ChatPane 是舱里最重的子树。
//   · memo 让窗重渲染时 ChatPane 直接 bail out；
//   · 前提是 props 引用稳定 —— 所以下面这些空回调必须是模块级常量，
//     不能写 `onFocus={() => {}}`（每次 render 新函数，memo 形同虚设）。
const NOOP = () => {}
const MemoChatPane = memo(ChatPane)

/** 坞内格号（① 起）—— 抬头就知道自己在第几格。 */
const SLOT_MARK = ['', '①', '②', '③', '④']

function viewportSize(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight }
}

interface WinDrag {
  mode: 'move' | 'resize'
  pointerId: number
  startX: number
  startY: number
  rect: CockpitRect
}

function CockpitPopWinView({
  win,
  shared,
  cloneLabels,
}: {
  win: CockpitPopWin
  shared: ReturnType<typeof useCabinChatWiring>['shared']
  cloneLabels: CloneLabelMap
}) {
  const { wins, layer, threads: threadApi, select, split, duo } = useCockpitState()
  const { cabinId, cabin } = useCabinContext()
  const { byKey } = useCockpitThreads()
  // 2026-11-30 用户：会话窗头就地改名（委派线程窗口 / 人自开会话窗口共用同一套）。
  const commitRename = useSessionRename(shared.refreshSessions)
  // v23：本视图只接编队线程窗（threadKey 恒有；新会话窗走 CockpitSessionWinView）。
  const threadKey = win.threadKey ?? ''
  const thread = byKey.get(threadKey)

  /** 焦点栈（focus-stack.ts）：z 由栈位置派生，挂载即入栈顶，点它 = 移到栈顶。 */
  const { z, raise: raiseLayer } = useFocusLayer(win.id)
  const bumpZ = raiseLayer
  // v22-split：坞内几何按版式现算（不写回 win.rect），坞外就是窗自己的 rect。
  const slot = useSplitSlot(win.id, win.rect)
  // 2026-12-17 用户：只剩一扇、吃满对话区（duo 单栏）时按普通单窗排版；
  // 只有真两栏并排才用固定槽、把分身与星环收进 ⋯。
  const duoPair = slot.slotNo > 0 && !slot.inDock
  const duoSolo = duoPair && duo.panes.single
  const duoPaired = duoPair && !duoSolo
  /** 坞内拖窗头 = 换格位（坞外仍是自由移动）。 */
  const dockDrag = useDockDrag(win.id, slot)
  const dragState = useDockDragState()
  const { maxed, toggleMax } = useWindowMaximize(win.id, wins, win.rect, bumpZ, !win.min && !slot.inDock)
  // 2026-12-17 用户：多窗口（分屏 / 并排 / 同时开着多扇）时不提供最大化按钮，
  // 只留「⋯ 收纳」与「⌄ 收起」；单窗时才给 ⛶ 图标最大化。
  const multiWindow = split.on || duo.on || wins.windows.filter((w) => !w.min).length > 1
  // 2026-12-06 用户：窗内正文是 portal 进来的独立 React 子树，React 的
  // onPointerDownCapture 收不到；原生捕获监听保证点窗内任意位置都置顶。
  const rootRef = useRef<HTMLDivElement | null>(null)
  const raiseWin = useCallback(() => { bumpZ(); setActiveWin(win.id) }, [bumpZ, win.id])
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    el.addEventListener('pointerdown', raiseWin, true)
    return () => el.removeEventListener('pointerdown', raiseWin, true)
  }, [raiseWin, thread])
  // v22（2026-11-27）：置顶窗的加粗光晕（原型 .cwin.focus）。共享焦点态只做
  // 视觉，真正的层级仍由 nextZ 决定。
  const activeWin = useActiveWin()
  const isFocus = activeWin === win.id
  /* v23-headfit：窗头实测溢出 → 收进 ⋯（不分屏、被拖窄也一样）。 */
  const { headRef, hidden: headHidden } = useHeadFit()
  useEffect(() => {
    if (!win.min) setActiveWin(win.id)
  }, [win.id, win.min])
  const [sessionId, setSessionId] = useState<string | null>(thread?.sessionId ?? null)
  // v22 #5：这扇窗自己的遥测（模型 / CTX / token·费用）—— ChatPane 按窗上报，
  // 与主通讯台同一形状，但绝不串台。
  const [telemetry, setTelemetry] = useState<CockpitChatApi | null>(null)
  // 分屏瓦片要按本窗 streaming 换动作：上报到 win-streaming（不影响全局状态树）。
  const onStreamingChange = useCallback((sid: string | null) => {
    setWinStreaming(win.id, sid !== null)
  }, [win.id])
  useEffect(() => () => setWinStreaming(win.id, false), [win.id])
  // 窗头「≡ N 轮」索引槽：ChatTimeline（compact）portal 进来，跳转只滚本窗转录。
  const [indexSlot, setIndexSlot] = useState<HTMLSpanElement | null>(null)
  // 窗头「星环」挂载槽（2026-12-17 用户：和分身 chip / 会话名一起靠右，
  // 多个窗口左右并排也不抢左侧）—— ComposerAttachPopover portal 进这里。
  const [attachSlot, setAttachSlot] = useState<HTMLSpanElement | null>(null)
  // ChatPane 上报当前身份（含在星环面板切换分身后的真值）——窗头 chip 跟着变。
  const [headerIdentity, setHeaderIdentity] = useState<{ activeName: string | null; label: string | null } | null>(null)
  useEffect(() => { setHeaderIdentity(null) }, [sessionId])
  const dragRef = useRef<WinDrag | null>(null)
  const rectRef = useRef(win.rect)
  useEffect(() => { rectRef.current = win.rect }, [win.rect])
  useEffect(() => { setSessionId(thread?.sessionId ?? null) }, [thread?.sessionId])

  useEffect(() => {
    const onFocus = (event: Event) => {
      if ((event as CustomEvent<{ id?: string }>).detail?.id === win.id) {
        bumpZ()
        setActiveWin(win.id)
      }
    }
    window.addEventListener('octopus:cockpit-win-focus', onFocus)
    return () => window.removeEventListener('octopus:cockpit-win-focus', onFocus)
  }, [win.id, bumpZ])

  const close = useCallback(() => {
    if (activeWin === win.id) setActiveWin(null)
    wins.closeWindow(win.id)
  }, [wins, win.id, activeWin])
  // Esc = 收起（进 WINDOWS 条可再展开），只有 ✕ 才关窗（2026-12-07 用户）。
  const minimize = useCallback(() => {
    if (activeWin === win.id) setActiveWin(null)
    wins.setWindowMin(win.id, true)
  }, [activeWin, win.id, wins])
  useEffect(() => {
    if (win.min) return
    return layer.register(`cockpit-win-${win.id}`, WIN_LAYER_PRIORITY, minimize)
  }, [win.min, win.id, layer, minimize])

  const beginDrag = useCallback((event: React.PointerEvent<HTMLElement>, mode: WinDrag['mode']) => {
    // 坞内由版式排位：自由拖拽 / 缩放关闭（拖窗头换格位另行处理）。
    if (maxed || slot.inDock) return
    if ((event.target as HTMLElement).closest('button, input, textarea')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = {
      mode, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, rect: rectRef.current,
    }
  }, [maxed, slot.inDock])
  const onPointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const delta = { dx: event.clientX - drag.startX, dy: event.clientY - drag.startY }
    const next = drag.mode === 'move'
      ? moveCockpitRect(drag.rect, delta, viewportSize())
      : resizeCockpitRect(drag.rect, delta, viewportSize())
    wins.patchWindowRect(win.id, next)
  }, [wins, win.id])
  const endDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
  }, [])

  if (!thread) return null
  /* 2026-12-09 第 11 轮：坞里 >4 扇时，第 4 格起先「挂在卡片上」—— 整扇不挂载，
     连 ChatPane 都不建；点卡片 activate 后才真正渲染（stackParked 变 false）。 */
  if (slot.stackParked) return null
  const unread = threadApi.unread[threadKey] ?? 0
  const ref = thread.ref
  // 2026-11-30 用户：只有「会话」（delegation）可改名 —— 任务窗的标题是任务名，
  // 不是会话名。全舱同时只渲染一个改名输入框（wins.renaming）。
  const renameable = thread.kind === 'delegation' && !!thread.sessionId
  const renamingThis = renameable && wins.renaming === thread.sessionId
  const openDetail = () => { if (ref) select(ref, defaultTabForRef(ref)) }
  const threadSession = thread.sessionId
    ? shared.sessions.find((session) => session.id === thread.sessionId)
    : undefined
  const liveIdentity = headerIdentity?.label ?? cloneLabelOf(headerIdentity?.activeName, cloneLabels)
  const identity = liveIdentity
    ?? cloneLabelOf(threadSession?.clone_name, cloneLabels)
    ?? threadIdentityLabel(thread.identity)
  const identityIsBase = identity === BASE_IDENTITY_LABEL
  // 任务线程的 workspace 由任务行兜底：session_updated（尾随流 / 服务端卡片）
  // 按 workspace 分发，窗口不持 activeTask 时不能只退到舱工作区。
  const taskWorkspaceId = thread.taskId
    ? shared.chatTasks.find((task) => task.id === thread.taskId)?.workspace_id ?? null
    : null
  const layerRoot = typeof document !== 'undefined'
    ? document.getElementById('ck12-layer-root')
    : null

  return (
    <div
      ref={rootRef}
      className={`ck12-cwin${win.min ? ' is-min' : ''}${isFocus ? ' is-focus' : ''}${duoPair ? ' is-duo-pair' : ''}${duoSolo ? ' is-duo-solo' : ''}`
        + `${maxed && !slot.inDock ? ' is-max' : ''}${slot.inDock ? ' is-slot' : ''}${slot.reel ? ' is-reel' : ''}`
        + `${dragState.from === win.id ? ' is-dragging' : ''}`
        + `${slot.stackActive ? ' is-stack-active' : ''}`
        + ` split-h-${slot.tier.head} split-v-${slot.tier.body}`}
      data-testid={`cockpit-win-${win.id}`}
      data-thread={threadKey}
      data-focus={isFocus ? 'true' : undefined}
      data-max={maxed && !slot.inDock ? 'true' : 'false'}
      data-slot={slot.inDock ? slot.slotNo : undefined}
      data-reel={slot.reel ? 'true' : undefined}
      style={{
        // 坞内固定 131–134（坞条 140 / 右栏 160 / 面板 201 在其上）；
        // 坞外：分屏中压到 30（不盖住格子），退出分屏走焦点栈（谁最后点谁最上）。
        zIndex: slot.inDock ? 130 + slot.slotNo : (split.on ? 30 : z),
        left: slot.rect.x,
        top: slot.rect.y,
        width: slot.rect.w,
        height: slot.rect.h,
        display: win.min || slot.hidden ? 'none' : undefined,
        // v22（2026-11-27）：每扇窗一个项目色 —— 边框 / 顶条 / 头带 / 输入焦点 /
        // 光晕共用；主通讯台的薄荷青保持不变，形成明显对比。
        ['--waccent' as string]: thread.accent,
      }}
    >
      <header
        ref={headRef}
        className="ck12-cwin-head"
        onPointerDown={(event) => (slot.inDock ? dockDrag.onPointerDown(event) : beginDrag(event, 'move'))}
        onPointerMove={(event) => (slot.inDock ? dockDrag.onPointerMove(event) : onPointerMove(event))}
        onPointerUp={(event) => (slot.inDock ? dockDrag.onPointerUp(event) : endDrag(event))}
        onPointerCancel={(event) => (slot.inDock ? dockDrag.onPointerCancel(event) : endDrag(event))}
      >
        {/* 舱系口径：✕ 一律在容器最左。 */}
        <button
          type="button"
          className="ck12-cwin-btn ck12-cwin-close"
          aria-label="关闭弹出窗"
          title="关闭（历史保留在 tab）"
          onClick={close}
        >
          <X className="ck12-cwin-ico" aria-hidden="true" />
        </button>
        {duo.mainVisible && slot.slotNo > 0 && !slot.inDock && (
          <button
            type="button"
            className="ck12-cwin-btn ck12-cwin-swap"
            aria-label="左右两栏互换"
            title="左右两栏互换（主通讯台换到这边）"
            data-testid={`cockpit-duo-flip-${win.id}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => duo.flipSides()}
          >
            ⇄
          </button>
        )}
        {/* 星环（技能 / 分身 / MCP）—— 与汐音窗头同位置（✕ 右边）；真并排两栏时收进 ⋯。 */}
        <span
          ref={setAttachSlot}
          className="ck12-cwin-attach"
          data-testid={`cockpit-win-attach-${win.id}`}
          {...fitAttrs('attach', FIT_PRIORITY.attach, '星环', { glyph: '✦', hint: '技能 / 分身 / MCP', ghost: true, force: duoPaired })}
        />
        {/* 遥测：与主通讯台同一套芯片 + 同一份真源（本窗自己的会话）。
            v23-headfit：不再按 740px 断点「不画」，交给实测收纳（放不下就进 ⋯）。 */}
        <CockpitConsoleTelemetry
          chat={telemetry}
          hostSelector=".ck12-cwin"
          scope={`win-${win.id}`}
          fit={TELEMETRY_FIT}
        />
        {/* ≡ N 轮：ChatTimeline（compact）portal 进这个槽，点开可跳本窗的某一轮。 */}
        <span
          ref={setIndexSlot}
          className="ck12-cwin-idx"
          data-testid={`cockpit-win-index-${win.id}`}
          {...fitAttrs('index', FIT_PRIORITY.index, '对话索引', { glyph: '≡', hint: '跳到某一轮', ghost: true })}
        />
        {/* 遥测 / 轮次贴左侧排（与主通讯台同序），余量在中间；窗自己的东西在右侧。 */}
        <span className="ck12-cwin-sp" aria-hidden="true" />
        {/* v22-split：坞内第几格（① – ④），放映时也带着，抬头就知道自己在哪。 */}
        {slot.inDock && (
          <i
            className="ck12-cwin-slotno"
            title={`第 ${slot.slotNo} 格`}
            data-testid={`cockpit-win-slot-${win.id}`}
            {...fitAttrs('slotNo', FIT_PRIORITY.slotNo, `分屏第 ${slot.slotNo} 格`, {
              glyph: SLOT_MARK[slot.slotNo], hint: '拖窗头可换格',
            })}
          >
            {SLOT_MARK[slot.slotNo]}
          </i>
        )}
        {/* 2026-12-09 第 15 轮用户：「激活了一个之后，没有选项能回去那个后台」——
            从卡片栈点开的那一扇，窗头给一个明确回程。 */}
        {slot.stackActive && (
          <button
            type="button"
            className="ck12-cwin-back"
            title={`收回第 4 格的卡片堆 —— 后台还有 ${Math.max(0, split.slots.length - 4)} 扇，左右箭头 / 拖动切换`}
            data-testid={`cockpit-win-back-${win.id}`}
            {...fitAttrs('back', FIT_PRIORITY.back, '回后台卡片堆', { glyph: '⤺', hint: '第 4 格 · 手机式卡片' })}
            onClick={() => split.backToCards()}
          >
            ⤺ 后台
            {split.slots.length > 4 && <b>{split.slots.length - 4}</b>}
          </button>
        )}
        <span
          className="ck12-cwin-emo"
          aria-hidden="true"
          {...fitAttrs('emo', FIT_PRIORITY.emo, '线程状态', { glyph: '◉', hint: THREAD_STATE_LABEL[thread.state] })}
        >
          {THREAD_EMO[thread.state]}
        </span>
        {/* 2026-12-17 用户：会话名占汐音 logo 位；分身 chip 与星环移到各自该在的位置
            （星环在左侧，分身 chip 在收起左边）。 */}
        {/* 会话名（汐音 logo 的位置）：点名称仍可看详情。 */}
        {renamingThis ? (
          <RenameInput
            className="ck12-cwin-title-in"
            value={thread.title}
            testId={`cockpit-win-rename-input-${win.id}`}
            onCommit={(next) => {
              void commitRename(thread.sessionId!, win.id, thread.title, next)
            }}
            onCancel={() => wins.cancelRename()}
          />
        ) : ref ? (
          <button
            type="button"
            className="ck12-cwin-title"
            title={`点击看详情 · ${thread.title}`}
            data-testid={`cockpit-win-title-${win.id}`}
            onClick={openDetail}
          >
            {thread.title}
          </button>
        ) : (
          <span className="ck12-cwin-title">{thread.title}</span>
        )}
        {/* 2026-12-17 用户：改名按钮紧贴会话名；不能改名的窗口不显示按钮。 */}
        {renameable && !renamingThis && (
          <button
            type="button"
            className="ck12-cwin-act ck12-cwin-rename"
            aria-label="改名"
            title="改名 · 重命名这条会话"
            data-testid={`cockpit-win-rename-${win.id}`}
            onClick={() => wins.beginRename(thread.sessionId!)}
          >
            ✎
          </button>
        )}
        {unread > 0 && (
          <i
            className="ck12-cwin-unread"
            {...fitAttrs('unread', FIT_PRIORITY.unread, `未读 ${unread} 条`, { glyph: '●', hint: '点开会清掉' })}
          >
            {unread > 9 ? '9+' : unread}
          </i>
        )}
        {/* 2026-12-17 用户：多窗口时不提供最大化；⋯ 放到右侧（同主会话），收起与汐音同形。 */}
        {slot.inDock ? (
          <>
          {!multiWindow && (
            <button
              type="button"
              className="ck12-cwin-act"
              aria-label={slot.reel ? '回到分屏' : '这一格全屏'}
              title={slot.reel ? '⤡ 回分屏 · 其余格回到坞条' : '⛶ 放映 · 这一格吃满分屏坞'}
              data-testid={`cockpit-win-reel-${win.id}`}
              onClick={() => split.setFull(slot.reel ? null : win.id)}
            >
              {slot.reel ? '⤡' : '⛶'}
            </button>
          )}
          {/* 2026-12-09 第 5 轮：坞内也能出一格 —— 它进窗口条，剩下的格自动前移，
              版式跟着窗数降级（3 格 → 2 格）。 */}
          <button
            type="button"
            className="ck12-comms-act"
            aria-label="移出分屏（进窗口条）"
            title="⌄ 出坞 · 移出分屏，进底部窗口条；剩下的格自动前移"
            data-testid={`cockpit-win-park-${win.id}`}
            onClick={() => wins.setWindowMin(win.id, true)}
            {...fitAttrs('park', FIT_PRIORITY.park, '出坞', { glyph: '⌄', hint: '移出分屏，进窗口条' })}
          >
            ⌄ 出坞
          </button>
          </>
        ) : !multiWindow ? (
          <button
            type="button"
            className="ck12-cwin-act"
            aria-label={maxed ? '还原窗口' : '最大化窗口'}
            title={maxed ? '⤡ 还原窗口' : '⛶ 最大化窗口'}
            data-testid={`cockpit-win-max-${win.id}`}
            onClick={toggleMax}
          >
            {maxed ? '⤡' : '⛶'}
          </button>
        ) : null}
        {/* 2026-12-17 用户：分身身份在收起左边；真并排两栏时让位进 ⋯（只留名字）。 */}
        <span
          className={`ck12-cwin-idchip${identityIsBase ? ' is-base' : ''}`}
          data-testid={`cockpit-win-identity-${win.id}`}
          title={`当前分身 · ${identity}`}
          {...fitAttrs('identity', FIT_PRIORITY.identity, '当前分身', { glyph: '◈', hint: identity, force: duoPaired })}
        >
          <span className="ck12-cwin-idchip-glyph" aria-hidden="true">◈</span>
          <span className="ck12-cwin-idchip-name">{identity}</span>
        </span>
        <CockpitHeadMore hidden={headHidden} headRef={headRef} scope={`win-${win.id}`} />
        <button
          type="button"
          className="ck12-comms-act"
          aria-label="收起窗口（最小化到 WINDOWS 条）"
          title="⌄ 收起 · WINDOWS 条可恢复"
          data-testid={`cockpit-win-min-${win.id}`}
          onClick={minimize}
        >
          ⌄ 收起
        </button>
      </header>

      <div className="ck12-cwin-body">
        <MemoChatPane
          pane="left"
          split={false}
          focused
          secondary={false}
          sessionId={sessionId}
          setSessionId={setSessionId}
          activeTask={null}
          setActiveTask={NOOP}
          pendingTaskSession={null}
          setPendingTaskSession={NOOP}
          command={null}
          layerRoot={layerRoot}
          otherSessionId={null}
          otherTaskId={null}
          onOpenSession={setSessionId}
          shared={shared}
          onFocus={NOOP}
          onStreamingChange={onStreamingChange}
          onOpenSidebar={NOOP}
          onExitSplit={NOOP}
          onSwapPanes={NOOP}
          canSwap={false}
          cabinId={cabinId}
          cabinWorkspaceId={cabin?.workspace_id ?? null}
          directThreadIdentity={thread.identity}
          chromeInline
          workspaceIdOverride={taskWorkspaceId}
          indexSlot={indexSlot}
          attachSlot={attachSlot}
          chromeHostSelector=".ck12-cwin"
          onTelemetry={setTelemetry}
          onIdentityChange={setHeaderIdentity}
          composerVariant="cockpit"
          hideDock
        />
      </div>

      <div
        className="ck12-cwin-resize"
        role="separator"
        aria-label="缩放弹出窗"
        onPointerDown={(event) => beginDrag(event, 'resize')}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  )
}

// v23（2026-11-27 用户）：编队「新会话」窗 —— 人工开一条会话，不经过汐音，
// 也不会占她的回合。空窗阶段不落库：发第一条消息才创建会话；创建后窗口原地
// 变成正式会话（不重开、不换 DOM），并在服务端登记成 origin=user 的委派 ——
// 与汐音委派同一本账、同一套状态机，编队 / 会话详情 / 汐音派活都是同一套。
// 它绑定的会话还没有编队线程 key，所以 threadKey 恒 null、靠 sessionId 承载。
function CockpitSessionWinView({
  win,
  shared,
  cloneLabels,
}: {
  win: CockpitPopWin
  shared: ReturnType<typeof useCabinChatWiring>['shared']
  cloneLabels: CloneLabelMap
}) {
  const { wins, layer, select, entryCabinId, split, duo } = useCockpitState()
  const { cabin } = useCabinContext()
  // 登记委派后立刻刷一次编队，不用等 10s 轮询。
  const { rows: fleetRows, refetch: refetchFleet } = useCockpitFleet()
  // 2026-11-30 用户：会话窗头就地改名。
  const commitRename = useSessionRename(shared.refreshSessions)
  const [sessionId, setSessionId] = useState<string | null>(win.sessionId)
  // 服务端委派 id（详情面的 ref）；登记回来后填，窗重开时也可从编队行反查。
  const [delegationId, setDelegationId] = useState<string | null>(null)
  const [identityLabel, setIdentityLabel] = useState<string | null>(null)
  /** 焦点栈（focus-stack.ts）：z 由栈位置派生，挂载即入栈顶，点它 = 移到栈顶。 */
  const { z, raise: raiseLayer } = useFocusLayer(win.id)
  const bumpZ = raiseLayer
  // v22-split：坞内几何按版式现算（不写回 win.rect），坞外就是窗自己的 rect。
  const slot = useSplitSlot(win.id, win.rect)
  // 同 CockpitPopWinView：duo 单栏（吃满对话区）按普通单窗排版，真并排才收分身 / 星环。
  const duoPair = slot.slotNo > 0 && !slot.inDock
  const duoSolo = duoPair && duo.panes.single
  const duoPaired = duoPair && !duoSolo
  /** 坞内拖窗头 = 换格位（坞外仍是自由移动）。 */
  const dockDrag = useDockDrag(win.id, slot)
  const dragState = useDockDragState()
  const { maxed, toggleMax } = useWindowMaximize(win.id, wins, win.rect, bumpZ, !win.min && !slot.inDock)
  // 2026-12-17 用户：多窗口（分屏 / 并排 / 同时开着多扇）时不提供最大化按钮。
  const multiWindow = split.on || duo.on || wins.windows.filter((w) => !w.min).length > 1
  // 2026-12-06 用户：窗内正文是 portal 进来的独立 React 子树，React 的
  // onPointerDownCapture 收不到；原生捕获监听保证点窗内任意位置都置顶。
  const raiseWin = useCallback(() => { bumpZ(); setActiveWin(win.id) }, [bumpZ, win.id])
  const activeWin = useActiveWin()
  const isFocus = activeWin === win.id
  /* v23-headfit：窗头实测溢出 → 收进 ⋯（不分屏、被拖窄也一样）。 */
  const { headRef, hidden: headHidden } = useHeadFit()
  useEffect(() => {
    if (!win.min) setActiveWin(win.id)
  }, [win.id, win.min])
  // 宿主侧绑定（发第一条消息）后，win.sessionId 落地；本地状态跟着走。
  useEffect(() => { setSessionId(win.sessionId) }, [win.sessionId])

  const [telemetry, setTelemetry] = useState<CockpitChatApi | null>(null)
  const [headerIdentity, setHeaderIdentity] = useState<{ activeName: string | null; label: string | null } | null>(null)
  useEffect(() => { setHeaderIdentity(null) }, [sessionId])
  const [indexSlot, setIndexSlot] = useState<HTMLSpanElement | null>(null)
  const [attachSlot, setAttachSlot] = useState<HTMLSpanElement | null>(null)
  const onStreamingChange = useCallback((sid: string | null) => {
    setWinStreaming(win.id, sid !== null)
  }, [win.id])
  useEffect(() => () => setWinStreaming(win.id, false), [win.id])
  const rootRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<WinDrag | null>(null)
  const rectRef = useRef(win.rect)
  useEffect(() => { rectRef.current = win.rect }, [win.rect])

  // portal 正文（ChatPane）在 React 树外：原生捕获保证窗内点击置顶。
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    el.addEventListener('pointerdown', raiseWin, true)
    return () => el.removeEventListener('pointerdown', raiseWin, true)
  }, [raiseWin])

  // 草稿窗打开即聚焦输入框（点「新会话」就该能直接打；创建后不再抢焦点）。
  useEffect(() => {
    if (sessionId) return
    const raf = requestAnimationFrame(() => {
      rootRef.current?.querySelector('textarea')?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [sessionId])

  useEffect(() => {
    const onFocus = (event: Event) => {
      if ((event as CustomEvent<{ id?: string }>).detail?.id === win.id) {
        bumpZ()
        setActiveWin(win.id)
      }
    }
    window.addEventListener('octopus:cockpit-win-focus', onFocus)
    return () => window.removeEventListener('octopus:cockpit-win-focus', onFocus)
  }, [win.id, bumpZ])

  const close = useCallback(() => {
    if (activeWin === win.id) setActiveWin(null)
    wins.closeWindow(win.id)
  }, [wins, win.id, activeWin])
  // Esc = 收起（进 WINDOWS 条可再展开），只有 ✕ 才关窗（2026-12-07 用户）。
  const minimize = useCallback(() => {
    if (activeWin === win.id) setActiveWin(null)
    wins.setWindowMin(win.id, true)
  }, [activeWin, win.id, wins])
  useEffect(() => {
    if (win.min) return
    return layer.register(`cockpit-win-${win.id}`, WIN_LAYER_PRIORITY, minimize)
  }, [win.min, win.id, layer, minimize])

  const beginDrag = useCallback((event: React.PointerEvent<HTMLElement>, mode: WinDrag['mode']) => {
    // 坞内由版式排位：自由拖拽 / 缩放关闭（拖窗头换格位另行处理）。
    if (maxed || slot.inDock) return
    if ((event.target as HTMLElement).closest('button, input, textarea')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = {
      mode, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, rect: rectRef.current,
    }
  }, [maxed, slot.inDock])
  const onPointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const delta = { dx: event.clientX - drag.startX, dy: event.clientY - drag.startY }
    const next = drag.mode === 'move'
      ? moveCockpitRect(drag.rect, delta, viewportSize())
      : resizeCockpitRect(drag.rect, delta, viewportSize())
    wins.patchWindowRect(win.id, next)
  }, [wins, win.id])
  const endDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
  }, [])

  const isDraft = !sessionId
  const renamingThis = !!sessionId && wins.renaming === sessionId
  const activeSession = sessionId ? shared.sessions.find((session) => session.id === sessionId) : undefined
  // 服务端默认标题就是「新会话」—— 那不算真标题：先用第一句话当抬头，
  // 等自动起好标题（≠ 新会话）再同步窗头 + 编队台账行。
  const serverTitle = activeSession?.title && activeSession.title !== '新会话'
    ? activeSession.title
    : null
  const liveTitle = serverTitle || win.title || '新会话'
  // 标题定稿（服务端自动标题 / LLM 精炼）后：窗头 + 编队行一起换 —— 服务端
  // 已同步 cabin_delegations，这里立刻重拉一次，不用等 10s 轮询。
  useEffect(() => {
    if (!sessionId || !serverTitle || serverTitle === win.title) return
    wins.renameWindow(win.id, serverTitle)
    refetchFleet()
  }, [sessionId, serverTitle, win.title, wins, win.id, refetchFleet])

  // v23（2026-11-27 用户）：在作战舱里新建的会话，默认工作区就是舱自己的
  // 工作空间（舱目录），与舱内其它工作面同源；三件套里仍可改。
  const defaultCwd = useMemo<CwdChoice | undefined>(() => {
    if (!cabin?.workspace_id) return undefined
    const workspace = shared.workspaces.find((item) => item.id === cabin.workspace_id)
    return {
      kind: 'workspace',
      workspaceId: cabin.workspace_id,
      path: cabin.path,
      label: workspace?.name ?? cabin.name,
    }
  }, [cabin?.workspace_id, cabin?.path, cabin?.name, shared.workspaces])

  // 登记结果回来后直接用；窗口重开（同会话）时从编队行反查 —— doer_session_id 命中。
  const resolvedDelegationId = useMemo(() => {
    if (delegationId) return delegationId
    if (!sessionId) return null
    const row = fleetRows.find((item) => (
      item.kind === 'delegation' && item.delegation.doer_session_id === sessionId
    ))
    return row?.kind === 'delegation' ? row.delegation.id : null
  }, [delegationId, sessionId, fleetRows])

  // v23（2026-11-27 用户）：会话也有自己的详情 —— 打开它的六页签详情面（窗留着）。
  const openDetail = () => {
    if (!resolvedDelegationId) return
    select({ kind: 'delegation', cabinId: entryCabinId, id: resolvedDelegationId }, 'relay')
  }
  const liveIdentity = headerIdentity?.label ?? cloneLabelOf(headerIdentity?.activeName, cloneLabels)
  const identity = isDraft
    ? BASE_IDENTITY_LABEL
    : (liveIdentity
      ?? identityLabel
      ?? cloneLabelOf(activeSession?.clone_name, cloneLabels)
      ?? BASE_IDENTITY_LABEL)
  const identityIsBase = identity === BASE_IDENTITY_LABEL
  // 草稿保留通讯台的薄荷青；创建后按会话 id 锚一个项目色（与编队行同算法）。
  const accent = sessionId ? accentOfAnchor(`session:${sessionId}`) : 'var(--ck12-sky)'
  const layerRoot = typeof document !== 'undefined'
    ? document.getElementById('ck12-layer-root')
    : null

  const onSessionCreated = (session: { id: string; title?: string | null }, info: {
    clone: string | null
    cloneLabel: string | null
    firstMessage: string
  }) => {
    // 服务端默认标题就是「新会话」—— 那不算真标题：先按服务端同口径派生一个
    // 可读抬头（去客套 + 切在第一个句读），自动标题定稿后由上面的 effect 换成
    // 真标题。2026-11-30 用户：裸 slice(0,24) 的截断串不是名字。
    const title = session.title && session.title !== '新会话'
      ? session.title
      : deriveSessionTitle(info.firstMessage)
    if (info.cloneLabel) setIdentityLabel(info.cloneLabel)
    else if (info.clone) setIdentityLabel(info.clone)
    setSessionId(session.id)
    // 窗口原地转正（不重开、不换 DOM）。
    wins.bindSession(win.id, session.id, title)
    // 2026-11-27 用户：这条会话跟汐音开的会话是同一本账 —— 登记成
    // origin=user 的委派；编队 / 会话详情 / 汐音派活（cabin_send_to_session）共用一套。
    // 登记失败只影响「进编队」，不影响会话本身。
    void registerCabinUserSession(entryCabinId, {
      session_id: session.id,
      title,
      intent: info.firstMessage,
    }).then((delegation) => {
      setDelegationId(delegation.id)
      refetchFleet()
    }).catch(() => {
      toast.error('会话已创建，但没登记进编队（服务端登记失败）')
    })
  }

  /* 2026-12-09 第 11 轮：被第 4 格卡片堆收着的新会话窗整扇不渲染（点卡激活才挂载）。 */
  if (slot.stackParked) return null

  return (
    <div
      ref={rootRef}
      className={`ck12-cwin${win.min ? ' is-min' : ''}${isFocus ? ' is-focus' : ''}${duoPair ? ' is-duo-pair' : ''}${duoSolo ? ' is-duo-solo' : ''}`
        + `${maxed && !slot.inDock ? ' is-max' : ''}${slot.inDock ? ' is-slot' : ''}${slot.reel ? ' is-reel' : ''}`
        + `${dragState.from === win.id ? ' is-dragging' : ''}`
        + `${slot.stackActive ? ' is-stack-active' : ''}`
        + ` split-h-${slot.tier.head} split-v-${slot.tier.body}`}
      data-testid={`cockpit-win-${win.id}`}
      data-session={sessionId ?? undefined}
      data-draft={isDraft ? 'true' : undefined}
      data-focus={isFocus ? 'true' : undefined}
      data-max={maxed && !slot.inDock ? 'true' : 'false'}
      data-slot={slot.inDock ? slot.slotNo : undefined}
      data-reel={slot.reel ? 'true' : undefined}
      style={{
        // 坞内固定 131–134（坞条 140 / 右栏 160 / 面板 201 在其上）；
        // 坞外：分屏中压到 30（不盖住格子），退出分屏走焦点栈（谁最后点谁最上）。
        zIndex: slot.inDock ? 130 + slot.slotNo : (split.on ? 30 : z),
        left: slot.rect.x,
        top: slot.rect.y,
        width: slot.rect.w,
        height: slot.rect.h,
        display: win.min || slot.hidden ? 'none' : undefined,
        ['--waccent' as string]: accent,
      }}
    >
      <header
        ref={headRef}
        className="ck12-cwin-head"
        onPointerDown={(event) => (slot.inDock ? dockDrag.onPointerDown(event) : beginDrag(event, 'move'))}
        onPointerMove={(event) => (slot.inDock ? dockDrag.onPointerMove(event) : onPointerMove(event))}
        onPointerUp={(event) => (slot.inDock ? dockDrag.onPointerUp(event) : endDrag(event))}
        onPointerCancel={(event) => (slot.inDock ? dockDrag.onPointerCancel(event) : endDrag(event))}
      >
        {/* 舱系口径：✕ 一律在容器最左。 */}
        <button
          type="button"
          className="ck12-cwin-btn ck12-cwin-close"
          aria-label="关闭窗口"
          title={isDraft ? '关闭（没发消息就不会创建会话）' : '关闭（会话仍保留在编队）'}
          onClick={close}
        >
          <X className="ck12-cwin-ico" aria-hidden="true" />
        </button>
        {duo.mainVisible && slot.slotNo > 0 && !slot.inDock && (
          <button
            type="button"
            className="ck12-cwin-btn ck12-cwin-swap"
            aria-label="左右两栏互换"
            title="左右两栏互换（主通讯台换到这边）"
            data-testid={`cockpit-duo-flip-${win.id}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => duo.flipSides()}
          >
            ⇄
          </button>
        )}
        {/* 星环（技能 / 分身 / MCP）—— 与汐音窗头同位置（✕ 右边）；真并排两栏时收进 ⋯。 */}
        <span
          ref={setAttachSlot}
          className="ck12-cwin-attach"
          data-testid={`cockpit-win-attach-${win.id}`}
          {...fitAttrs('attach', FIT_PRIORITY.attach, '星环', { glyph: '✦', hint: '技能 / 分身 / MCP', ghost: true, force: duoPaired })}
        />
        {sessionId && (
          <CockpitConsoleTelemetry
            chat={telemetry}
            hostSelector=".ck12-cwin"
            scope={`win-${win.id}`}
            fit={TELEMETRY_FIT}
          />
        )}
        {sessionId && (
          <span
            ref={setIndexSlot}
            className="ck12-cwin-idx"
            data-testid={`cockpit-win-index-${win.id}`}
            {...fitAttrs('index', FIT_PRIORITY.index, '对话索引', { glyph: '≡', hint: '跳到某一轮', ghost: true })}
          />
        )}
        <span className="ck12-cwin-sp" aria-hidden="true" />
        {/* v22-split：坞内第几格（① – ④），放映时也带着，抬头就知道自己在哪。 */}
        {slot.inDock && (
          <i
            className="ck12-cwin-slotno"
            title={`第 ${slot.slotNo} 格`}
            data-testid={`cockpit-win-slot-${win.id}`}
            {...fitAttrs('slotNo', FIT_PRIORITY.slotNo, `分屏第 ${slot.slotNo} 格`, {
              glyph: SLOT_MARK[slot.slotNo], hint: '拖窗头可换格',
            })}
          >
            {SLOT_MARK[slot.slotNo]}
          </i>
        )}
        {/* 2026-12-09 第 15 轮用户：「激活了一个之后，没有选项能回去那个后台」——
            从卡片栈点开的那一扇，窗头给一个明确回程。 */}
        {slot.stackActive && (
          <button
            type="button"
            className="ck12-cwin-back"
            title={`收回第 4 格的卡片堆 —— 后台还有 ${Math.max(0, split.slots.length - 4)} 扇，左右箭头 / 拖动切换`}
            data-testid={`cockpit-win-back-${win.id}`}
            {...fitAttrs('back', FIT_PRIORITY.back, '回后台卡片堆', { glyph: '⤺', hint: '第 4 格 · 手机式卡片' })}
            onClick={() => split.backToCards()}
          >
            ⤺ 后台
            {split.slots.length > 4 && <b>{split.slots.length - 4}</b>}
          </button>
        )}
        <span
          className="ck12-cwin-emo"
          aria-hidden="true"
          {...fitAttrs('emo', FIT_PRIORITY.emo, '窗口状态', { glyph: '●', hint: isDraft ? '草稿 · 还没发第一条' : '会话进行中' })}
        >
          {isDraft ? '✚' : '💬'}
        </span>
        {/* 2026-12-17 用户：会话名占汐音 logo 位；分身 chip 与星环移到各自该在的位置
            （星环在左侧，分身 chip 在收起左边）。草稿没有真标题，也不给改名。 */}
        {sessionId && renamingThis ? (
          <RenameInput
            className="ck12-cwin-title-in"
            value={liveTitle}
            testId={`cockpit-win-rename-input-${win.id}`}
            onCommit={(next) => {
              // 先本地改（liveTitle 优先读会话列表），服务端与编队由 hook 负责；
              // 失败时 hook 重拉一次把标题拉回真值。
              const title = next.replace(/\s+/g, ' ').trim().slice(0, 60)
              if (title && title !== liveTitle) shared.updateSessionTitle(sessionId, title)
              void commitRename(sessionId, win.id, liveTitle, next)
            }}
            onCancel={() => wins.cancelRename()}
          />
        ) : sessionId ? (
          <button
            type="button"
            className="ck12-cwin-title"
            title={`点击看详情 · ${liveTitle}`}
            data-testid={`cockpit-win-title-${win.id}`}
            onClick={openDetail}
          >
            {liveTitle}
          </button>
        ) : (
          <span
            className="ck12-cwin-title"
            title="发第一条消息才创建会话"
            data-testid={`cockpit-win-title-${win.id}`}
          >
            新会话
          </span>
        )}
        {/* 2026-12-17 用户：改名按钮紧贴会话名；草稿（还没发第一条消息）没有改名。 */}
        {sessionId && !renamingThis && (
          <button
            type="button"
            className="ck12-cwin-act ck12-cwin-rename"
            aria-label="改名"
            title="改名 · 重命名这条会话"
            data-testid={`cockpit-win-rename-${win.id}`}
            onClick={() => wins.beginRename(sessionId)}
          >
            ✎
          </button>
        )}
        {/* 2026-12-17 用户：多窗口时不提供最大化；⋯ 放到右侧（同主会话），收起与汐音同形。 */}
        {slot.inDock ? (
          <>
          {!multiWindow && (
            <button
              type="button"
              className="ck12-cwin-act"
              aria-label={slot.reel ? '回到分屏' : '这一格全屏'}
              title={slot.reel ? '⤡ 回分屏 · 其余格回到坞条' : '⛶ 放映 · 这一格吃满分屏坞'}
              data-testid={`cockpit-win-reel-${win.id}`}
              onClick={() => split.setFull(slot.reel ? null : win.id)}
            >
              {slot.reel ? '⤡' : '⛶'}
            </button>
          )}
          {/* 2026-12-09 第 5 轮：坞内也能出一格 —— 它进窗口条，剩下的格自动前移，
              版式跟着窗数降级（3 格 → 2 格）。 */}
          <button
            type="button"
            className="ck12-comms-act"
            aria-label="移出分屏（进窗口条）"
            title="⌄ 出坞 · 移出分屏，进底部窗口条；剩下的格自动前移"
            data-testid={`cockpit-win-park-${win.id}`}
            onClick={() => wins.setWindowMin(win.id, true)}
            {...fitAttrs('park', FIT_PRIORITY.park, '出坞', { glyph: '⌄', hint: '移出分屏，进窗口条' })}
          >
            ⌄ 出坞
          </button>
          </>
        ) : !multiWindow ? (
          <button
            type="button"
            className="ck12-cwin-act"
            aria-label={maxed ? '还原窗口' : '最大化窗口'}
            title={maxed ? '⤡ 还原窗口' : '⛶ 最大化窗口'}
            data-testid={`cockpit-win-max-${win.id}`}
            onClick={toggleMax}
          >
            {maxed ? '⤡' : '⛶'}
          </button>
        ) : null}
        {/* 2026-12-17 用户：分身身份在收起左边；真并排两栏时让位进 ⋯（只留名字）。 */}
        <span
          className={`ck12-cwin-idchip${identityIsBase ? ' is-base' : ''}`}
          data-testid={`cockpit-win-identity-${win.id}`}
          title={`当前分身 · ${identity}`}
          {...fitAttrs('identity', FIT_PRIORITY.identity, '当前分身', { glyph: '◈', hint: identity, force: duoPaired })}
        >
          <span className="ck12-cwin-idchip-glyph" aria-hidden="true">◈</span>
          <span className="ck12-cwin-idchip-name">{identity}</span>
        </span>
        <CockpitHeadMore hidden={headHidden} headRef={headRef} scope={`win-${win.id}`} />
        <button
          type="button"
          className="ck12-comms-act"
          aria-label="收起窗口（最小化到 WINDOWS 条）"
          title="⌄ 收起 · WINDOWS 条可恢复"
          data-testid={`cockpit-win-min-${win.id}`}
          onClick={minimize}
        >
          ⌄ 收起
        </button>
      </header>

      <div className="ck12-cwin-body">
        <MemoChatPane
          pane="left"
          split={false}
          focused
          secondary={false}
          sessionId={sessionId}
          setSessionId={setSessionId}
          activeTask={null}
          setActiveTask={NOOP}
          pendingTaskSession={null}
          setPendingTaskSession={NOOP}
          command={null}
          layerRoot={layerRoot}
          otherSessionId={null}
          otherTaskId={null}
          onOpenSession={setSessionId}
          shared={shared}
          onFocus={NOOP}
          onStreamingChange={onStreamingChange}
          onOpenSidebar={NOOP}
          onExitSplit={NOOP}
          onSwapPanes={NOOP}
          canSwap={false}
          // 纯会话不属于舱线程：身份跟随会话自己的角色卡（分身选择器在 hero 行里）。
          cabinId={null}
          cabinWorkspaceId={null}
          chromeInline
          workspaceIdOverride={activeSession?.workspace_id ?? null}
          indexSlot={indexSlot}
          attachSlot={attachSlot}
          chromeHostSelector=".ck12-cwin"
          onTelemetry={setTelemetry}
          onIdentityChange={setHeaderIdentity}
          composerVariant="cockpit"
          hideDock
          newSessionOptions={isDraft}
          onSessionCreated={onSessionCreated}
          defaultCwd={defaultCwd}
        />
      </div>

      <div
        className="ck12-cwin-resize"
        role="separator"
        aria-label="缩放窗口"
        onPointerDown={(event) => beginDrag(event, 'resize')}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  )
}

export function CockpitPopWindows() {
  const { wins } = useCockpitState()
  const gates = useGateWins()
  // 无窗不挂接线：useCabinChatWiring 会拉会话/任务/运行态，别为了空列表白轮询。
  // 2026-12-01：时空隧道的异地舱窗也复用这一份接线（同一套 ChatPane 管线）。
  if (!wins.windows.length && !gates.length) return null
  return <CockpitPopWindowsBody />
}

function CockpitPopWindowsBody() {
  const { wins } = useCockpitState()
  const gates = useGateWins()
  // 接线（会话 / 任务 / 运行态 / 共享 shared）只跑一份：每扇窗各自调
  // useCabinChatWiring 会按窗数重复轮询并重复注册事件监听。
  const { shared } = useCabinChatWiring({ sidebarWidth: 0 })
  const { clones } = useAgentClones()
  const cloneLabels = useMemo<CloneLabelMap>(
    () => new Map(clones.map((clone) => [clone.name, clone.display_name] as const)),
    [clones],
  )
  return (
    <>
      {wins.windows.map((win) => (
        win.threadKey
          ? <CockpitPopWinView key={win.id} win={win} shared={shared} cloneLabels={cloneLabels} />
          : <CockpitSessionWinView key={win.id} win={win} shared={shared} cloneLabels={cloneLabels} />
      ))}
      {gates.map((gate) => (
        <CockpitGateWindow key={gate.id} gate={gate} shared={shared} />
      ))}
    </>
  )
}
