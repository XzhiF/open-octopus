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
import { CockpitConsoleTelemetry } from '../chat/CockpitConsoleTelemetry'
import { setActiveWin, useActiveWin } from '../chat/active-win'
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
  const { layer } = useCockpitState()
  const homeCabin = useCabinOptional()?.cabin ?? null
  const nav = useOptionalAppNavigation()
  const winKey = `gate:${gate.id}`
  const activeWin = useActiveWin()
  const isFocus = activeWin === winKey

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
    closeGate(gate.id)
  }, [gate.id, winKey])

  // Esc = 收起（WINDOWS 条可再展开），只有 ✕ 才关窗（2026-12-07 用户）。
  const minimize = useCallback(() => {
    if (activeRef.current === winKey) setActiveWin(null)
    setGateMin(gate.id, true)
  }, [gate.id, winKey])

  // Esc：只收聚焦 / 最上层的那扇（与本地编队窗同一优先级）。
  useEffect(() => {
    if (gate.min) return
    return layer.register(`cockpit-gate-${gate.id}`, GATE_LAYER_PRIORITY, minimize)
  }, [gate.min, gate.id, layer, minimize])

  const beginDrag = useCallback((event: React.PointerEvent<HTMLElement>, mode: GateDrag['mode']) => {
    if (maxed) return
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
  }, [gate.rect, maxed])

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
  const onStreamingChange = useCallback((sid: string | null) => {
    if (!sid) return
    if (activeRef.current === winKey) return
    bumpGateUnread(gate.id)
  }, [gate.id, winKey])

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
  const wide = gate.rect.w >= 640
  const mid = gate.rect.w >= 480
  const roomy = gate.rect.w >= 430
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
      className={`ck12-cwin ck12-gwin${gate.min ? ' is-min' : ''}${isFocus ? ' is-focus' : ''}${maxed ? ' is-max' : ''}${gate.fresh ? ' is-opening' : ''}`}
      data-testid={`cockpit-gate-${gate.id}`}
      data-gate={gate.id}
      data-cabin={cabin.id}
      data-focus={isFocus ? 'true' : undefined}
      data-max={maxed ? 'true' : 'false'}
      style={{
        zIndex: z,
        left: gate.rect.x,
        top: gate.rect.y,
        width: gate.rect.w,
        height: gate.rect.h,
        display: gate.min ? 'none' : undefined,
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
        className="ck12-cwin-head ck12-gwin-head"
        data-gdrag={gate.id}
        onPointerDown={(event) => beginDrag(event, 'move')}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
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
        >
          ⌁
        </span>
        <span
          className={`ck12-gtele is-${info.state}`}
          title={`${cabin.name} 当前状态：${info.stateText}`}
          data-gstate={gate.id}
        >
          <i>STATUS</i>
          <b>{info.stateText}</b>
        </span>
        {wide && (
          <CockpitConsoleTelemetry
            chat={telemetry}
            hostSelector=".ck12-gwin"
            scope={`gate-${gate.id}`}
            cabinId={cabin.id}
          />
        )}
        <span
          ref={setIndexSlot}
          className="ck12-cwin-idx"
          data-testid={`cockpit-gate-index-${gate.id}`}
        />
        <span className="ck12-cwin-sp" aria-hidden="true" />
        {gate.unread > 0 && (
          <i className="ck12-cwin-unread">{gate.unread > 9 ? '9+' : gate.unread}</i>
        )}
        <span className="ck12-cwin-emo" aria-hidden="true">{STATE_DOT[info.state]}</span>
        {gate.rect.w >= 460 && (
          <span className="ck12-cwin-id" title="对话对象 · 目标舱的汐音">汐音 · {info.code}</span>
        )}
        {roomy && (
          <span
            className="ck12-cwin-title ck12-gtitle"
            title={`${cabin.name} · ${info.metaLine} · ${gate.mark} · 这里的发言直接进 ${cabin.name} 主对话`}
          >
            {cabin.name} · {gate.mark}
          </span>
        )}
        {mid && (
          <button
            type="button"
            className="ck12-comms-act"
            aria-label={`落地进入 ${cabin.name}`}
            title={`跃迁进入 ${cabin.name}（会离开本舱）`}
            data-gland={gate.id}
            onClick={land}
          >
            落地 ↗
          </button>
        )}
        <button
          type="button"
          className="ck12-comms-act"
          aria-label={maxed ? '还原通道窗' : '最大化通道窗'}
          title={maxed ? '⤡ 还原窗口' : '⛶ 最大化窗口'}
          data-gmax={gate.id}
          onClick={toggleMax}
        >
          {gate.rect.w >= 520 ? (maxed ? '⤡ 还原' : '⛶ 最大化') : (maxed ? '⤡' : '⛶')}
        </button>
        <button
          type="button"
          className="ck12-comms-act"
          aria-label="收起通道窗到 WINDOWS 条"
          title="⌄ 收起 · WINDOWS 条可恢复"
          data-gmin={gate.id}
          onClick={minimize}
        >
          {gate.rect.w >= 520 ? '⌄ 收起' : '⌄'}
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
        onPointerDown={(event) => beginDrag(event, 'resize')}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  )
}
