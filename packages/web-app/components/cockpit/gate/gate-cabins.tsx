'use client'

// 时空隧道（design 37 · 2026-12-01 用户）—— 异地作战舱目录。
//
// 数据真源：`GET /api/cabins` 拿舱籍，`GET /api/cabins/:id` 拿服务端派生的
// attention / health（K3：前端不自己猜「哪个舱有活」）。入口舱排除在外 ——
// 时空隧道回答的是「别的舱」，不是本舱的第二个视图。
//
// 一份 provider 同时喂 HUD 徽标 / 星门选择器 / 通道窗路由行，避免三处各拉一遍。

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import type { CabinView } from '@octopus/shared'
import { getCabin, listCabins, type CabinDetail } from '@/lib/cabin-api'
import { accentOfAnchor } from '../fleet/project-accent'
import { closeAllGates, setGatePickerOpen } from './gate-store'
import {
  cabinCodeOf, gateHeadline, gateNeedCount, gateStateOf, gateStateText,
  pathTail, type GateCabinInfo,
} from './gate-model'

interface GateCabinsValue {
  /** 除入口舱外的其它作战舱；按「待你处理 → 最近活跃」排序。 */
  cabins: GateCabinInfo[]
  byId: Map<string, GateCabinInfo>
  loading: boolean
  /** 上次拉取失败；cabins 保留上一份（stale），不写 0 冒充。 */
  error: string | null
  refresh: () => void
}

const EMPTY: GateCabinsValue = {
  cabins: [],
  byId: new Map(),
  loading: true,
  error: null,
  refresh: () => {},
}

const GateCabinsContext = createContext<GateCabinsValue | null>(null)

function toInfo(cabin: CabinDetail, view: CabinView | null): GateCabinInfo {
  const state = gateStateOf(view, cabin.status)
  const meta = [cabin.org, pathTail(cabin.path)].filter(Boolean).join(' · ')
  return {
    cabin,
    code: cabinCodeOf(cabin),
    color: accentOfAnchor(`cabin:${cabin.id}`),
    state,
    stateText: gateStateText(state, view, cabin.status),
    attention: view?.attention ?? [],
    needCount: gateNeedCount(view),
    running: view?.health.running ?? 0,
    headline: gateHeadline(view, cabin.status),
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
  const [cabins, setCabins] = useState<GateCabinInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const refresh = useCallback(() => {
    const seq = ++seqRef.current
    void (async () => {
      try {
        const all = await listCabins()
        const others = all.filter((cabin) => cabin.id !== entryCabinId && cabin.status !== 'archived')
        const settled = await Promise.allSettled(others.map((cabin) => getCabin(cabin.id)))
        if (seq !== seqRef.current) return
        const next = others.map((cabin, index) => {
          const result = settled[index]
          const view = result?.status === 'fulfilled' ? result.value.view : null
          return toInfo(cabin, view)
        })
        next.sort(sortInfo)
        setCabins(next)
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
  }, [entryCabinId])

  useEffect(() => {
    // 换入口舱 = 换一张桌面：上一舱开着的通道窗 / 选择器不跟过去。
    closeAllGates()
    setGatePickerOpen(false)
    setLoading(true)
    setCabins([])
    setError(null)
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    return () => {
      seqRef.current += 1
      window.clearInterval(timer)
    }
  }, [refresh])

  const byId = useMemo(() => new Map(cabins.map((info) => [info.cabin.id, info])), [cabins])

  const value = useMemo<GateCabinsValue>(
    () => ({ cabins, byId, loading, error, refresh }),
    [cabins, byId, loading, error, refresh],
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
export function gateCabinInfo(cabin: CabinDetail, view: CabinView | null = null): GateCabinInfo {
  return toInfo(cabin, view)
}
