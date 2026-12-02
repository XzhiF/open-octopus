'use client'

// 单舱状态上下文：DTO + 派生视图 + 门禁快照（use-cabin 的 SSE 折叠）+ 舱浮窗
// 全几何态（P3：原型 openWin/focusWin/closeWin/min/max + drag/resize 由
// CabinModulesLayer 驱动）。数据只取一遍；开合/最小化/焦点序 API 与 P2 兼容。

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import type { CabinAttentionItem, CabinInitState, CabinView } from '@octopus/shared'
import { useCabin } from '@/hooks/use-cabin'
import { pingCabinActivity, type CabinDetail } from '@/lib/cabin-api'
import { CABIN_WIN_SIZE } from './cabin-meta'

export interface CabinWinGeo {
  x: number
  y: number
  w: number
  h: number
  min: boolean
  max: boolean
  /** 首帧由层按容器居中+级联落位（原型 openWin）。 */
  placed: boolean
}

/** classic-v7 对话窗目标（一扇窗换目标，不叠窗）。编队行直接带会话；
 *  要我处理的提问优先作者线程，其次按 job / task / 委派会话兜底。 */
export interface CabinTalkTarget {
  kind: 'job' | 'attention'
  title: string
  jobId?: string | null
  attentionId?: string | null
  taskId?: string | null
  sessionId?: string | null
  identity?: string | null
  item?: CabinAttentionItem | null
}

export interface CabinContextValue {
  cabinId: string
  cabin: CabinDetail | null
  view: CabinView | null
  initState: CabinInitState | null
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  /** 打开的舱模块窗（bottom → top 焦点序）。 */
  openWindows: string[]
  minimizedWindows: string[]
  focusedWindow: string | null
  windows: Record<string, CabinWinGeo>
  openModule: (id: string) => void
  closeModule: (id: string) => void
  minimizeModule: (id: string) => void
  focusModule: (id: string) => void
  placeModule: (id: string, x: number, y: number) => void
  moveModule: (id: string, x: number, y: number) => void
  resizeModule: (id: string, w: number, h: number) => void
  toggleMaxModule: (id: string) => void
  /** trace 窗下钻过滤（job-trace 按钮带入）。 */
  traceJobId: string | null
  setTraceJob: (id: string | null) => void
  /** classic-v3：概览/编队选中的作业（作业详情窗的数据源）。 */
  selectedJobId: string | null
  /** 打开作业详情窗并选中该作业。 */
  openJobDetail: (jobId: string) => void
  /** classic-v7：对话窗目标（编队 💬 / 要我处理点行）；纯 chat，不开详情。 */
  talkTarget: CabinTalkTarget | null
  openTalk: (target: CabinTalkTarget) => void
}

const CabinContext = createContext<CabinContextValue | null>(null)

export function CabinProvider({ cabinId, children }: { cabinId: string; children: ReactNode }) {
  const { cabin, view, initState, loading, error, refresh } = useCabin(cabinId)
  const [openWindows, setOpenWindows] = useState<string[]>([])
  const [windows, setWindows] = useState<Record<string, CabinWinGeo>>({})
  const [traceJobId, setTraceJob] = useState<string | null>(null)
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null)
  const [talkTarget, setTalkTarget] = useState<CabinTalkTarget | null>(null)

  const focusModule = useCallback((id: string) => {
    setOpenWindows((prev) => [...prev.filter((w) => w !== id), id])
    setWindows((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], min: false } } : prev))
  }, [])

  const openModule = useCallback((id: string) => {
    setOpenWindows((prev) => (prev.includes(id) ? [...prev.filter((w) => w !== id), id] : [...prev, id]))
    setWindows((prev) => {
      const cur = prev[id]
      if (cur) return { ...prev, [id]: { ...cur, min: false } }
      const [w, h] = CABIN_WIN_SIZE[id] ?? [820, 620]
      return { ...prev, [id]: { x: 0, y: 0, w, h, min: false, max: false, placed: false } }
    })
  }, [])

  const closeModule = useCallback((id: string) => {
    setOpenWindows((prev) => prev.filter((w) => w !== id))
    setWindows((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }, [])

  /** classic-v3：编队点一行 → 作业详情窗（同一扇窗换目标，不叠窗）。 */
  const openJobDetail = useCallback((jobId: string) => {
    setSelectedJobId(jobId)
    openModule('job')
  }, [openModule])

  /** classic-v7：编队 / 要我处理的「对话」—— 同一扇 talk 窗换目标。 */
  const openTalk = useCallback((target: CabinTalkTarget) => {
    setTalkTarget(target)
    openModule('talk')
  }, [openModule])

  const minimizeModule = useCallback((id: string) => {
    setWindows((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], min: true } } : prev))
  }, [])

  const placeModule = useCallback((id: string, x: number, y: number) => {
    setWindows((prev) => (prev[id] && !prev[id].placed ? { ...prev, [id]: { ...prev[id], x, y, placed: true } } : prev))
  }, [])

  const moveModule = useCallback((id: string, x: number, y: number) => {
    setWindows((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], x, y } } : prev))
  }, [])

  const resizeModule = useCallback((id: string, w: number, h: number) => {
    setWindows((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], w: Math.max(360, w), h: Math.max(240, h) } } : prev))
  }, [])

  const toggleMaxModule = useCallback((id: string) => {
    setWindows((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], max: !prev[id].max } } : prev))
    setOpenWindows((prev) => [...prev.filter((w) => w !== id), id])
  }, [])

  // 初始化完成不再自动开概览窗（2026-11-16 用户要求）：门禁卡留在对话里，
  // 概览由人自己从作业坞点开；有 attention 时坞上的红点照常提示。

  // 人来了就算互动（C11 重做）：进舱 / 切回标签页 / 舱内任意键鼠都会打一枪
  // activity —— 打盹中的舱被静默叫醒，醒着的刷新空闲计时。5 分钟节流，
  // 鼠标移动不会变成请求风暴；人真走了（无事件）就不再打枪，30 分钟后自然打盹。
  const cabinStatusRef = useRef<string | null>(null)
  const pingAtRef = useRef(0)
  const pingBusyRef = useRef(false)
  useEffect(() => { cabinStatusRef.current = cabin?.status ?? null }, [cabin?.status])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const PING_GAP = 5 * 60_000
    const ping = (force: boolean) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (pingBusyRef.current) return
      if (cabinStatusRef.current === 'archived') return
      const now = Date.now()
      // 打盹中：任何互动都立即叫醒（不受 5 分钟节流管）；醒着：节流刷新计时。
      const wasDormant = cabinStatusRef.current === 'dormant'
      if (!force && !wasDormant && now - pingAtRef.current < PING_GAP) return
      pingAtRef.current = now
      pingBusyRef.current = true
      void pingCabinActivity(cabinId, now)
        .then((next) => {
          // SSE 也会广播状态；这条兜底：真从打盹叫醒时立即刷新派生视图。
          if (wasDormant && next.status === 'active') void refresh()
        })
        .catch(() => { /* 活性信号尽力而为，不影响舱内操作 */ })
        .finally(() => { pingBusyRef.current = false })
    }
    // 进舱即报到；离开后切回来也算。
    ping(true)
    const mark = () => ping(false)
    const events = ['pointerdown', 'keydown', 'input', 'wheel', 'pointermove'] as const
    for (const e of events) window.addEventListener(e, mark, true)
    const onVisible = () => { if (document.visibilityState === 'visible') ping(true) }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      for (const e of events) window.removeEventListener(e, mark, true)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [cabinId, refresh])

  // 切舱时浮窗态清零（窗属于舱，不跨舱串）。
  useEffect(() => {
    setOpenWindows([])
    setWindows({})
    setTraceJob(null)
    setSelectedJobId(null)
    setTalkTarget(null)
  }, [cabinId])

  const minimizedWindows = useMemo(
    () => openWindows.filter((id) => windows[id]?.min),
    [openWindows, windows],
  )
  const focusedWindow = useMemo(
    () => [...openWindows].reverse().find((id) => !windows[id]?.min) ?? null,
    [openWindows, windows],
  )

  const value = useMemo<CabinContextValue>(() => ({
    cabinId, cabin, view, initState, loading, error, refresh,
    openWindows, minimizedWindows, focusedWindow, windows,
    openModule, closeModule, minimizeModule, focusModule,
    placeModule, moveModule, resizeModule, toggleMaxModule,
    traceJobId, setTraceJob,
    selectedJobId, openJobDetail,
    talkTarget, openTalk,
  }), [
    cabinId, cabin, view, initState, loading, error, refresh,
    openWindows, minimizedWindows, focusedWindow, windows,
    openModule, closeModule, minimizeModule, focusModule,
    placeModule, moveModule, resizeModule, toggleMaxModule,
    traceJobId,
    selectedJobId, openJobDetail,
    talkTarget, openTalk,
  ])

  return <CabinContext.Provider value={value}>{children}</CabinContext.Provider>
}

export function useCabinContext(): CabinContextValue {
  const context = useContext(CabinContext)
  if (!context) throw new Error('useCabinContext must be used inside CabinProvider')
  return context
}

/** 舱外组件（如通用 transcript 里的门禁卡）可选消费：不在舱壳里时返回 null。 */
export function useCabinOptional(): CabinContextValue | null {
  return useContext(CabinContext)
}
