'use client'

// 时空隧道（design 37 · 2026-12-01 用户）—— 异地作战舱目录。
//
// 数据真源：`GET /api/cabins` 拿舱籍，`GET /api/cabins/:id` 拿服务端派生的
// attention / health（K3：前端不自己猜「哪个舱有活」）。入口舱排除在外 ——
// 时空隧道回答的是「别的舱」，不是本舱的第二个视图。
//
// 2026-12-03 用户：health.running 只数工作流执行，主对话在流式时隧道行仍写
// 「待命」。补一条 `/agent/sessions/running`（与编队 / 手机舱列表同一份数据）
// 按 cabin_id 归拢，行上才有「运行中 + 活秒表 + 转字」。
//
// 一份 provider 同时喂 HUD 徽标 / 星门选择器 / 通道窗路由行，避免三处各拉一遍。

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import type { CabinView } from '@octopus/shared'
import { getCabin, listCabins, type CabinDetail } from '@/lib/cabin-api'
import { listRunningSessions, type RunningAgentSession } from '@/lib/agent/api'
import { accentOfAnchor } from '../fleet/project-accent'
import { closeAllGates, setGatePickerOpen } from './gate-store'
import {
  cabinCodeOf, gateHeadline, gateNeedCount, gateStateOf, gateStateText,
  pathTail, type GateCabinInfo, type GateLiveInfo,
} from './gate-model'

interface GateCabinsValue {
  /** 除入口舱外的其它作战舱；按「待你处理 → 最近活跃」排序。 */
  cabins: GateCabinInfo[]
  byId: Map<string, GateCabinInfo>
  /** session_id → 本轮起点（ms；老会话没起点为 null）。WINDOWS 条按它标运行中。 */
  runningBySession: ReadonlyMap<string, number | null>
  loading: boolean
  /** 上次拉取失败；cabins 保留上一份（stale），不写 0 冒充。 */
  error: string | null
  refresh: () => void
}

const EMPTY: GateCabinsValue = {
  cabins: [],
  byId: new Map(),
  runningBySession: new Map(),
  loading: true,
  error: null,
  refresh: () => {},
}

const GateCabinsContext = createContext<GateCabinsValue | null>(null)

/** `/sessions/running` 的索引：按舱归拢，同时保留 session → 起点，给没写
 *  cabin_id 的老会话按 main_session_id 兜底。 */
interface RunningIndex {
  byCabin: Map<string, GateLiveInfo>
  bySession: Map<string, number | null>
}

function emptyRunning(): RunningIndex {
  return { byCabin: new Map(), bySession: new Map() }
}

function sinceOf(iso: string): number | null {
  const at = Date.parse(iso)
  return Number.isNaN(at) ? null : at
}

function indexRunning(items: readonly RunningAgentSession[]): RunningIndex {
  const byCabin = new Map<string, GateLiveInfo>()
  const bySession = new Map<string, number | null>()
  for (const item of items) {
    const since = sinceOf(item.started_at)
    bySession.set(item.id, since)
    if (!item.cabin_id) continue
    const prev = byCabin.get(item.cabin_id)
    // 同舱多会话并行：计数累加，计时取最早那一轮（显示最长作战时间）。
    const merged = prev?.since != null && since != null
      ? Math.min(prev.since, since)
      : prev?.since ?? since
    byCabin.set(item.cabin_id, { count: (prev?.count ?? 0) + 1, since: merged })
  }
  return { byCabin, bySession }
}

/** 状态指纹：流式集合没变就不 setState，避免每 5s 让整棵树重渲染。 */
function runningSignature(index: RunningIndex): string {
  const byCabin = [...index.byCabin.entries()]
    .map(([id, live]) => `${id}:${live.count}:${live.since ?? ''}`)
    .sort()
  // 老会话没写 cabin_id 时只靠 bySession 兜底，指纹也要带上。
  const bySession = [...index.bySession.entries()]
    .map(([id, since]) => `${id}:${since ?? ''}`)
    .sort()
  return `${byCabin.join('|')}#${bySession.join('|')}`
}

function liveOf(cabin: CabinDetail, index: RunningIndex): GateLiveInfo | null {
  const direct = index.byCabin.get(cabin.id)
  if (direct) return direct
  if (cabin.main_session_id && index.bySession.has(cabin.main_session_id)) {
    return { count: 1, since: index.bySession.get(cabin.main_session_id) ?? null }
  }
  return null
}

function toInfo(
  cabin: CabinDetail,
  view: CabinView | null,
  live: GateLiveInfo | null = null,
): GateCabinInfo {
  const liveCount = live?.count ?? 0
  const state = gateStateOf(view, cabin.status, liveCount)
  const meta = [cabin.org, pathTail(cabin.path)].filter(Boolean).join(' · ')
  return {
    cabin,
    code: cabinCodeOf(cabin),
    color: accentOfAnchor(`cabin:${cabin.id}`),
    state,
    stateText: gateStateText(state, view, cabin.status, liveCount),
    attention: view?.attention ?? [],
    needCount: gateNeedCount(view),
    running: view?.health.running ?? 0,
    live: liveCount,
    liveSince: live?.since ?? null,
    headline: gateHeadline(view, cabin.status, liveCount),
    metaLine: meta || pathTail(cabin.path) || cabin.name,
    lastActive: cabin.last_active_at,
  }
}

/** 有「待你」的舱先排，再按最近活跃；都缺时按创建时间新→旧。 */
function sortInfo(a: GateCabinInfo, b: GateCabinInfo): number {
  if (a.needCount !== b.needCount) return b.needCount - a.needCount
  const at = a.cabin.last_active_at ? Date.parse(a.cabin.last_active_at) : 0
  const bt = b.cabin.last_active_at ? Date.parse(b.cabin.last_active_at) : 0
  if (at !== bt) return bt - at
  return (b.cabin.created_at ?? '').localeCompare(a.cabin.created_at ?? '')
}

export function GateCabinProvider({
  entryCabinId,
  children,
}: {
  entryCabinId: string
  children: ReactNode
}) {
  const [snapshot, setSnapshot] = useState<Array<{ cabin: CabinDetail; view: CabinView | null }>>([])
  const [running, setRunning] = useState<RunningIndex>(emptyRunning)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)
  const liveSeqRef = useRef(0)
  const liveSigRef = useRef('')

  /** 轻量读数：只拉「正在流式的会话」，5s 一拍，不动舱籍 / 派生视图。 */
  const refreshRunning = useCallback(() => {
    const seq = ++liveSeqRef.current
    void (async () => {
      try {
        const payload = await listRunningSessions(200)
        if (seq !== liveSeqRef.current) return
        const next = indexRunning(payload.items)
        const sig = runningSignature(next)
        if (sig === liveSigRef.current) return
        liveSigRef.current = sig
        setRunning(next)
      } catch {
        // 拿不到就保留上一份：不把「在跑」瞬间清零冒充待命。
      }
    })()
  }, [])

  const refresh = useCallback(() => {
    const seq = ++seqRef.current
    void refreshRunning()
    void (async () => {
      try {
        const all = await listCabins()
        const others = all.filter((cabin) => cabin.id !== entryCabinId && cabin.status !== 'archived')
        const settled = await Promise.allSettled(others.map((cabin) => getCabin(cabin.id)))
        if (seq !== seqRef.current) return
        const next = others.map((cabin, index) => {
          const result = settled[index]
          const view = result?.status === 'fulfilled' ? result.value.view : null
          return { cabin, view }
        })
        setSnapshot(next)
        // 单个舱 view 拉失败不算整次失败：舱仍可点开（主对话端口自己会报错），
        // 只有列表本身失败才把 error 亮出来。
        setError(null)
      } catch (err) {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (seq === seqRef.current) setLoading(false)
      }
    })()
  }, [entryCabinId, refreshRunning])

  useEffect(() => {
    // 换入口舱 = 换一张桌面：上一舱开着的通道窗 / 选择器不跟过去。
    closeAllGates()
    setGatePickerOpen(false)
    setLoading(true)
    setSnapshot([])
    setRunning(emptyRunning())
    liveSigRef.current = ''
    setError(null)
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    // 会话流式起止比舱籍变得快：秒表 / 运行中要在一拍内跟上。
    const liveTimer = window.setInterval(refreshRunning, 5_000)
    return () => {
      seqRef.current += 1
      liveSeqRef.current += 1
      window.clearInterval(timer)
      window.clearInterval(liveTimer)
    }
  }, [refresh, refreshRunning])

  const cabins = useMemo(
    () => snapshot
      .map(({ cabin, view }) => toInfo(cabin, view, liveOf(cabin, running)))
      .sort(sortInfo),
    [snapshot, running],
  )
  const byId = useMemo(() => new Map(cabins.map((info) => [info.cabin.id, info])), [cabins])

  const value = useMemo<GateCabinsValue>(
    () => ({ cabins, byId, runningBySession: running.bySession, loading, error, refresh }),
    [cabins, byId, running, loading, error, refresh],
  )

  return (
    <GateCabinsContext.Provider value={value}>
      {children}
    </GateCabinsContext.Provider>
  )
}

export function useGateCabins(): GateCabinsValue {
  return useContext(GateCabinsContext) ?? EMPTY
}

/** 供纯展示 / 测试复用：把舱籍 + view 变成星门行。 */
export function gateCabinInfo(
  cabin: CabinDetail,
  view: CabinView | null = null,
  live: GateLiveInfo | null = null,
): GateCabinInfo {
  return toInfo(cabin, view, live)
}
