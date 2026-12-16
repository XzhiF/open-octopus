'use client'

// 异地舱主对话窗（design 37 · 2026-12-01 用户）。
//
// 就是主对话框的复刻：直接复用 .ck12-cwin 壳 + .ck12-cwin-head / body 与 ChatPane
// 管线，只多三样「跨舱身份」——
//   ① 目标舱主色（--waccent / --gc）；
//   ② 贴着边框持续流动的双光束（.ck12-gflow）；
//   ③ 窗头下一行路由 + 汇报标注（哪个舱 / 哪个编队 / 哪类汇报）。
//
// 窗里是目标舱的主会话（sessionId = cabin.main_session_id），发言直接写进那个舱；
// 「落地 ↗」才是真的切舱（离开本舱），与通道的用途相反，所以保留但放在右侧。

import {
  useCallback, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import { X } from 'lucide-react'
import { ChatPane } from '@/components/agent/chat/ChatPane'
import { useCabinOptional } from '@/components/cabin/cabin-provider'
import type { useCabinChatWiring } from '@/components/cabin/use-cabin-chat-wiring'
import { nextZ } from '@/components/cabin/z-order'
import { cockpitHref } from '../entry/use-cockpit-entry'
import { useOptionalAppNavigation } from '../entry/safe-navigation'
import { useCockpitState } from '../state/CockpitStateProvider'
import type { CockpitChatApi, CockpitRect } from '../state/cockpit-state'
import { cockpitMaxRect, moveCockpitRect, resizeCockpitRect, type Viewport } from '../chat/geometry'
import { setWindowMaxed } from '../chat/max-windows'
import { CockpitConsoleTelemetry, TELEMETRY_FIT } from '../chat/CockpitConsoleTelemetry'
import { setActiveWin, useActiveWin } from '../chat/active-win'
import { setWinStreaming } from '../chat/win-streaming'
import { useSplitSlot } from '../chat/use-split-slot'
import { useDockDrag } from '../chat/use-dock-drag'
import { SPLIT_SLOT_MARK } from '../chat/split-layout'
import { FIT_PRIORITY, fitAttrs, useHeadFit } from '../chat/head-fit'
import { CockpitHeadMore } from '../chat/CockpitHeadMore'
import { useGateCabins } from './gate-cabins'
import { GATE_MARKS, type GateCabinInfo } from './gate-model'
import {
  bumpGateUnread, clearGateFresh, clearGateUnread, closeGate, patchGateRect,
  setGateMark, setGateMin, type GateWin,
} from './gate-store'

const GATE_LAYER_PRIORITY = 62

function viewportSize(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight }
}

interface GateDrag {
  mode: 'move' | 'resize'
  pointerId: number
  startX: number
  startY: number
  rect: CockpitRect
}

/** 窗头 / 路由行里的状态小圆点（原型 ◉ / ◆ / ⚠ / ○）。 */
const STATE_DOT: Record<GateCabinInfo['state'], string> = {
  run: '◉',
  review: '◆',
  wait: '◆',
  blocked: '⚠',
  idle: '○',
}

export interface CockpitGateWindowProps {
  gate: GateWin
  shared: ReturnType<typeof useCabinChatWiring>['shared']
}

export function CockpitGateWindow({ gate, shared }: CockpitGateWindowProps) {
  const { byId, loading } = useGateCabins()
  const info = byId.get(gate.cabinId)
  const { layer, split, duo } = useCockpitState()
  const homeCabin = useCabinOptional()?.cabin ?? null
  const nav = useOptionalAppNavigation()
  const winKey = `gate:${gate.id}`
  const activeWin = useActiveWin()
  const isFocus = activeWin === winKey
  /* v23-headfit：窗头实测溢出 → 收进 ⋯（不分屏、被拖窄也一样）。 */
  const { headRef, hidden: headHidden } = useHeadFit()
  /* v22-split 补齐（2026-12-11 用户 IT-6：「时空隧道来的窗口现在并不能进行分屏」）：
     隧道窗现在和本舱会话窗一样占坞里的格位 —— 用同一个 winKey（gate:g1）作 slot id，
     格位 / 拖窗头换格 / 放映 / 出坞全走同一套数学，坞内的 rect 不写回 gate.rect。 */
  const slot = useSplitSlot(winKey, gate.rect)
  const dockDrag = useDockDrag(winKey, slot)

  const [z, setZ] = useState(() => nextZ())
  const bumpZ = useCallback(() => setZ(nextZ()), [])
  const [maxed, setMaxed] = useState(false)
  const maxRestoreRef = useRef<CockpitRect | null>(null)
  const [telemetry, setTelemetry] = useState<CockpitChatApi | null>(null)
  const [indexSlot, setIndexSlot] = useState<HTMLSpanElement | null>(null)
  const [attachSlot, setAttachSlot] = useState<HTMLSpanElement | null>(null)
  const dragRef = useRef<GateDrag | null>(null)
  const activeRef = useRef(activeWin)
  activeRef.current = activeWin

  // 开窗 = 一次聚焦；从 WINDOWS chip 恢复也算。
  useEffect(() => {
    if (!gate.min) setActiveWin(winKey)
  }, [gate.min, winKey])

  /* 2026-12-11 用户（第二轮反馈）：**已经分屏了之后再开一扇时空隧道窗**，
     它不能飘在坞上面 —— 坞开着就自动占一格。
     本舱会话窗是在 openWindow / openDraftWindow 里顺手 splitPlace 的，
     隧道窗在另一个 store、不在那条路径上，所以在这里补一次。
     只看「坞开着（splitOn）+ 我是谁（winKey）」两个信号：split 对象每次坞变动都换身份，
     把它挂进依赖会把「用户手动出坞」也变成「再进坞」（所以走 ref 拿最新的 API）。 */
  const splitRef = useRef(split)
  splitRef.current = split
  const splitOn = split.on
  const joinedSplitRef = useRef(false)
  useEffect(() => {
    const api = splitRef.current
    if (!splitOn) {
      joinedSplitRef.current = false
      return
    }
    if (joinedSplitRef.current) return
    joinedSplitRef.current = true
    if (!api.slots.includes(winKey)) api.place(winKey)
  }, [splitOn, winKey])

  useEffect(() => {
    const onFocus = (event: Event) => {
      if ((event as CustomEvent<{ id?: string }>).detail?.id !== gate.id) return
      bumpZ()
      setActiveWin(winKey)
      clearGateUnread(gate.id)
    }
    window.addEventListener('octopus:gate-focus', onFocus)
    return () => window.removeEventListener('octopus:gate-focus', onFocus)
  }, [gate.id, bumpZ, winKey])

  // 开窗动效 2.6s 后退役（之后只剩常驻的流动光线）。
  useEffect(() => {
    if (!gate.fresh) return
    const timer = window.setTimeout(() => clearGateFresh(gate.id), 2600)
    return () => window.clearTimeout(timer)
  }, [gate.fresh, gate.id])

  // 目标舱被删 / 归档：本地窗自动收掉，不留一扇打不开的窗。
  useEffect(() => {
    if (!loading && !info) closeGate(gate.id)
  }, [loading, info, gate.id])

  const close = useCallback(() => {
    if (activeRef.current === winKey) setActiveWin(null)
    // 坞内关窗顺手把格位让出来（后面的格补位前移），与 setWindowMin 同口径。
    split.park(winKey)
    // v25-duo：通道窗现在也占右栏 / 进 tab 后台，关掉必须同时从 duo 里摘掉，
    // 否则 tab 条上会留一张点不开的死 tab。
    duo.drop(winKey)
    closeGate(gate.id)
  }, [gate.id, winKey, split, duo])

  // Esc = 收起（WINDOWS 条可再展开），只有 ✕ 才关窗（2026-12-07 用户）。
  const minimize = useCallback(() => {
    if (activeRef.current === winKey) setActiveWin(null)
    // 分屏中「收起」= 出坞，坞位给后面的格；WINDOWS 条上的 chip 可以再点回来。
    split.park(winKey)
    setGateMin(gate.id, true)
  }, [gate.id, winKey, split])

  // Esc：只收聚焦 / 最上层的那扇（与本地编队窗同一优先级）。
  useEffect(() => {
    if (gate.min) return
    return layer.register(`cockpit-gate-${gate.id}`, GATE_LAYER_PRIORITY, minimize)
  }, [gate.min, gate.id, layer, minimize])

  const beginDrag = useCallback((event: React.PointerEvent<HTMLElement>, mode: GateDrag['mode']) => {
    // 坞内由版式排位：自由拖拽 / 缩放关闭（拖窗头换格位另行处理）。
    if (maxed || slot.inDock) return
    if ((event.target as HTMLElement).closest('button, input, textarea')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = {
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rect: gate.rect,
    }
  }, [gate.rect, maxed, slot.inDock])

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const delta = { dx: event.clientX - drag.startX, dy: event.clientY - drag.startY }
    const next = drag.mode === 'move'
      ? moveCockpitRect(drag.rect, delta, viewportSize())
      : resizeCockpitRect(drag.rect, delta, viewportSize())
    patchGateRect(gate.id, next)
  }, [gate.id])

  const endDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
  }, [])

  const toggleMax = useCallback(() => {
    if (!maxed) {
      maxRestoreRef.current = gate.rect
      setMaxed(true)
      patchGateRect(gate.id, cockpitMaxRect(viewportSize()))
    } else {
      const back = maxRestoreRef.current
      maxRestoreRef.current = null
      setMaxed(false)
      if (back) patchGateRect(gate.id, back)
    }
    bumpZ()
    setActiveWin(winKey)
  }, [maxed, gate.id, gate.rect, bumpZ, winKey])

  useEffect(() => {
    if (!maxed) return
    const onResize = () => patchGateRect(gate.id, cockpitMaxRect(viewportSize()))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [maxed, gate.id])

  // 最大化期间右栏（inbox / 下指令）让到通道窗下面 —— 与本地编队窗 / 主通讯台同一口径。
  useEffect(() => {
    setWindowMaxed(`gate:${gate.id}`, maxed && !gate.min)
    return () => setWindowMaxed(`gate:${gate.id}`, false)
  }, [gate.id, gate.min, maxed])

  // 目标舱汐音回话（流式开始）时，若人正在本舱别处，记一个未读。
  // 同时上报 win-streaming：分屏瓦片按本窗 streaming 换动作。
  const onStreamingChange = useCallback((sid: string | null) => {
    setWinStreaming(winKey, sid !== null)
    if (!sid) return
    if (activeRef.current === winKey) return
    bumpGateUnread(gate.id)
  }, [gate.id, winKey])
  useEffect(() => () => setWinStreaming(winKey, false), [winKey])

  const land = useCallback(() => {
    if (!info || !nav) return
    nav.router.push(cockpitHref({ cabinId: info.cabin.id }))
  }, [info, nav])

  const markTags = useMemo(() => GATE_MARKS.map((mark) => (
    <button
      key={mark}
      type="button"
      className={`ck12-gm-tag${gate.mark === mark ? ' on' : ''}`}
      title={`把这条通道标成：${mark}`}
      data-gmark-kind={mark}
      onClick={(event) => {
        event.stopPropagation()
        setGateMark(gate.id, mark)
      }}
    >
      {mark}
    </button>
  )), [gate.id, gate.mark])

  if (!info) return null

  const { cabin } = info
  const homeName = homeCabin?.name ?? '本舱'
  const body: ReactNode = (
    <ChatPane
      pane="left"
      split={false}
      focused
      secondary={false}
      sessionId={cabin.main_session_id}
      setSessionId={() => {}}
      activeTask={null}
      setActiveTask={() => {}}
      pendingTaskSession={null}
      setPendingTaskSession={() => {}}
      command={null}
      layerRoot={typeof document !== 'undefined' ? document.getElementById('ck12-layer-root') : null}
      otherSessionId={null}
      otherTaskId={null}
      onOpenSession={() => {}}
      shared={shared}
      onFocus={() => {}}
      onStreamingChange={onStreamingChange}
      onOpenSidebar={() => {}}
      onExitSplit={() => {}}
      onSwapPanes={() => {}}
      canSwap={false}
      cabinId={cabin.id}
      cabinWorkspaceId={cabin.workspace_id}
      directThreadIdentity={`汐音 · ${cabin.name}`}
      chromeInline
      workspaceIdOverride={cabin.workspace_id}
      indexSlot={indexSlot}
      attachSlot={attachSlot}
      chromeHostSelector=".ck12-gwin"
      onTelemetry={setTelemetry}
      composerVariant="cockpit"
      hideDock
    />
  )

  return (
    <div
      className={`ck12-cwin ck12-gwin${gate.min ? ' is-min' : ''}${isFocus ? ' is-focus' : ''}${maxed && !slot.inDock ? ' is-max' : ''}${gate.fresh ? ' is-opening' : ''}`
        + `${slot.inDock ? ' is-slot' : ''}${slot.reel ? ' is-reel' : ''}`}
      data-testid={`cockpit-gate-${gate.id}`}
      data-gate={gate.id}
      data-cabin={cabin.id}
      data-focus={isFocus ? 'true' : undefined}
      data-max={maxed && !slot.inDock ? 'true' : 'false'}
      data-slot={slot.inDock ? slot.slotNo : undefined}
      data-reel={slot.reel ? 'true' : undefined}
      style={{
        // 坞内固定 131–134（坞条 140 / 右栏 160 / 面板 201 在其上）；
        // 坞外：分屏中压到 30（不盖住格子），退出分屏走自己的 z。
        // v25-duo（2026-12-11）：并排时通道窗不占两栏、是盖在对话区上的自由窗 ——
        // 它的 z 原本是焦点栈（40 上下），会被右栏窗（130+2=132）整扇压住，
        // 表现为「从时空隧道点开一个对话没有反应」。这里抬到 136（高于两栏窗、
        // 低于坞条 140 / 菜单 160+）。
        // duo 右栏那一扇跟右栏窗同层（131）；不在右栏的都是后台 tab，hidden 挡着。
        // 并排的两栏（含主对话收起时的两条非主对话）跟右栏窗同层（131）；
        // 不在两栏里的都是后台 tab，hidden 挡着。
        zIndex: slot.inDock
          ? 130 + slot.slotNo
          : (split.on ? 30 : (duo.on ? (slot.slotNo > 0 ? 131 : 136) : z)),
        left: slot.rect.x,
        top: slot.rect.y,
        width: slot.rect.w,
        height: slot.rect.h,
        display: gate.min || slot.hidden ? 'none' : undefined,
        ['--waccent' as string]: info.color,
        ['--gc' as string]: info.color,
      }}
      onPointerDownCapture={() => {
        bumpZ()
        setActiveWin(winKey)
        clearGateUnread(gate.id)
      }}
    >
      {/* 周边流动的双光束：常驻的跨舱体征，不是一次性开窗动效。 */}
      <span className="ck12-gflow" aria-hidden="true" />
      {gate.fresh && (
        <span
          className="ck12-gfx"
          data-label={`⌁ 隧道建立 · ${cabin.name} / ${info.stateText}`}
          aria-hidden="true"
        >
          <i className="ck12-gsweep" />
        </span>
      )}

      <header
        ref={headRef}
        className="ck12-cwin-head ck12-gwin-head"
        data-gdrag={gate.id}
        onPointerDown={(event) => (slot.inDock ? dockDrag.onPointerDown(event) : beginDrag(event, 'move'))}
        onPointerMove={(event) => (slot.inDock ? dockDrag.onPointerMove(event) : onPointerMove(event))}
        onPointerUp={(event) => (slot.inDock ? dockDrag.onPointerUp(event) : endDrag(event))}
        onPointerCancel={(event) => (slot.inDock ? dockDrag.onPointerCancel(event) : endDrag(event))}
      >
        <button
          type="button"
          className="ck12-cwin-btn ck12-cwin-close"
          aria-label="关闭通道"
          title={`关闭通道（消息留在 ${cabin.name} 主对话）`}
          data-gclose={gate.id}
          onClick={close}
        >
          <X className="ck12-cwin-ico" aria-hidden="true" />
        </button>
        <span
          className="ck12-gtun"
          title="时空隧道 · 这扇窗接的是其他作战舱"
          aria-hidden="true"
          {...fitAttrs('glyph', FIT_PRIORITY.glyph, '时空隧道', { glyph: '⌁', hint: `接的是 ${cabin.name}` })}
        >
          ⌁
        </span>
        <span
          className={`ck12-gtele is-${info.state}`}
          title={`${cabin.name} 当前状态：${info.stateText}`}
          data-gstate={gate.id}
          {...fitAttrs('status', FIT_PRIORITY.status, `STATUS ${info.stateText}`, { glyph: '◉', hint: `${cabin.name} 当前状态` })}
        >
          <i>STATUS</i>
          <b>{info.stateText}</b>
        </span>
        <CockpitConsoleTelemetry
          chat={telemetry}
          hostSelector=".ck12-gwin"
          scope={`gate-${gate.id}`}
          cabinId={cabin.id}
          fit={TELEMETRY_FIT}
        />
        <span
          ref={setIndexSlot}
          className="ck12-cwin-idx"
          data-testid={`cockpit-gate-index-${gate.id}`}
          {...fitAttrs('index', FIT_PRIORITY.index, '对话索引', { glyph: '≡', hint: '跳到某一轮', ghost: true })}
        />
        <span className="ck12-cwin-sp" aria-hidden="true" />
        {slot.inDock && (
          <i
            className="ck12-cwin-slotno"
            title={`第 ${slot.slotNo} 格`}
            data-testid={`cockpit-gate-slot-${gate.id}`}
            {...fitAttrs('slotNo', FIT_PRIORITY.slotNo, `分屏第 ${slot.slotNo} 格`, {
              glyph: SPLIT_SLOT_MARK[slot.slotNo], hint: '拖窗头可换格',
            })}
          >
            {SPLIT_SLOT_MARK[slot.slotNo]}
          </i>
        )}
        {gate.unread > 0 && (
          <i
            className="ck12-cwin-unread"
            {...fitAttrs('unread', FIT_PRIORITY.unread, `未读 ${gate.unread} 条`, { glyph: '●', hint: '点开会清掉' })}
          >
            {gate.unread > 9 ? '9+' : gate.unread}
          </i>
        )}
        <span
          className="ck12-cwin-emo"
          aria-hidden="true"
          {...fitAttrs('emo', FIT_PRIORITY.emo, '目标舱状态', { glyph: '◉', hint: info.stateText })}
        >
          {STATE_DOT[info.state]}
        </span>
        <span
          className="ck12-cwin-id"
          title="对话对象 · 目标舱的汐音"
          {...fitAttrs('identity', FIT_PRIORITY.identity, '对话身份', { glyph: '◈', hint: `汐音 · ${info.code}` })}
        >
          汐音 · {info.code}
        </span>
        <span
          className="ck12-cwin-title ck12-gtitle"
          title={`${cabin.name} · ${info.metaLine} · ${gate.mark} · 这里的发言直接进 ${cabin.name} 主对话`}
        >
          {cabin.name} · {gate.mark}
        </span>
        <button
          type="button"
          className="ck12-comms-act"
          aria-label={`落地进入 ${cabin.name}`}
          title={`跃迁进入 ${cabin.name}（会离开本舱）`}
          data-gland={gate.id}
          onClick={land}
          {...fitAttrs('land', FIT_PRIORITY.detail, '落地进入', { glyph: '↗', hint: `跃迁到 ${cabin.name}（会离开本舱）` })}
        >
          落地 ↗
        </button>
        {/* v22-split 补齐：坞内给「放映 / 出坞」，坞外还是最大化 —— 与本舱会话窗同形。 */}
        {slot.inDock ? (
          <>
            <button
              type="button"
              className="ck12-comms-act"
              aria-label={slot.reel ? '回到分屏' : '这一格全屏'}
              title={slot.reel ? '⤡ 回分屏 · 其余格回到坞条' : '⛶ 放映 · 这一格吃满分屏坞'}
              data-greel={gate.id}
              onClick={() => split.setFull(slot.reel ? null : winKey)}
              {...fitAttrs('reel', FIT_PRIORITY.reel, slot.reel ? '回分屏' : '放映', {
                glyph: '⛶', hint: '这一格吃满分屏坞',
              })}
            >
              {slot.reel ? '⤡ 回分屏' : '⛶ 放映'}
            </button>
            <button
              type="button"
              className="ck12-comms-act"
              aria-label="移出分屏（进窗口条）"
              title="⌄ 出坞 · 移出分屏，进底部窗口条；剩下的格自动前移"
              data-gpark={gate.id}
              onClick={() => { split.park(winKey); setGateMin(gate.id, true) }}
              {...fitAttrs('park', FIT_PRIORITY.park, '出坞', { glyph: '⌄', hint: '移出分屏，进窗口条' })}
            >
              ⌄ 出坞
            </button>
          </>
        ) : (
          <button
            type="button"
            className="ck12-comms-act"
            aria-label={maxed ? '还原通道窗' : '最大化通道窗'}
            title={maxed ? '⤡ 还原窗口' : '⛶ 最大化窗口'}
            data-gmax={gate.id}
            onClick={toggleMax}
            {...fitAttrs('reel', FIT_PRIORITY.reel, maxed ? '还原窗口' : '最大化', {
              glyph: '⛶', hint: maxed ? '还原到原来的尺寸' : '铺满作战面',
            })}
          >
            {maxed ? '⤡ 还原' : '⛶ 最大化'}
          </button>
        )}
        {/* v23-headfit：窗头放不下的项都收进这颗 ⋯。 */}
        <CockpitHeadMore hidden={headHidden} headRef={headRef} scope={`gate-${gate.id}`} />
        <button
          type="button"
          className="ck12-comms-act"
          aria-label="收起通道窗到 WINDOWS 条"
          title="⌄ 收起 · WINDOWS 条可恢复"
          data-gmin={gate.id}
          onClick={minimize}
        >
          ⌄ 收起
        </button>
      </header>

      <div
        className="ck12-gmark"
        data-gmark={gate.id}
        title={`这里的发言直接进 ${cabin.name} 主对话 · 仅转写，不切舱`}
      >
        <span className={`ck12-gm-st ${info.state}`}>
          ● {info.stateText}
        </span>
        <span className="ck12-gm-route">
          <b>{homeName}</b>
          <i className="ck12-gw" aria-hidden="true" />
          <b>{cabin.name}</b>
        </span>
        <span className="ck12-gm-src">{info.metaLine}</span>
        <span className="ck12-cwin-sp" aria-hidden="true" />
        <span className="ck12-gm-lbl">汇报标注</span>
        {markTags}
      </div>

      <div className="ck12-cwin-body ck12-gwin-body">
        {body}
      </div>

      <div
        className="ck12-cwin-resize"
        role="separator"
        aria-label="缩放通道窗"
        data-dock-hidden={slot.inDock ? 'true' : undefined}
        onPointerDown={(event) => beginDrag(event, 'resize')}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  )
}
