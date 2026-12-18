'use client'

// v22 十四轮 · 右栏「活动」的数据源（v27 2026-12-17 事项 #10：多窗口全舱聚合）。
//
// 作用域 = 主会话（汐音）+ 所有已打开浮窗的会话，按 sessionId 去重：
//   · GET /api/agent/sessions/:id/subagents   —— 子代理运行中 / 已结束都返回（MoA 专家也在这张表）
//   · GET /api/agent/sessions/:id/running      —— background_tasks（run_in_background）
//   · GET /api/agent/sessions/:id/background-runs —— 后台作业留档（运行中 + 已结束）
// 4s 一轮，逐会话并行；每个会话独立比对签名，内容没变不换引用，避免右栏每轮重渲染。
// 关窗即停该会话轮询并清掉它贡献的条目；请求失败沿用该会话上一帧（不让一次抖动把按钮闪没）。
//
// Provider 挂在 CockpitSurface（右栏与详情窗同一个数据源）。

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useCabinOptional } from '@/components/cabin/cabin-provider'
import {
  getSessionRunning,
  listSessionBackgroundRuns,
  listSessionSubagents,
  type BackgroundRunInfo,
  type BackgroundTaskInfo,
  type SubagentRunSummary,
} from '@/lib/agent/api'
import { isSubagentLive } from '@/lib/subagent-format'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCockpitThreads } from '../chat/use-cockpit-threads'
import {
  backgroundRunsSignature,
  backgroundTasksSignature,
  subagentRunsSignature,
  trimSubagentRuns,
  type ActivityScope,
} from './activity-model'

const POLL_MS = 4_000

/** 主会话来源显示名（左舷固定汐音）。 */
const MAIN_SOURCE_LABEL = '汐音'

export interface CockpitActivityFeed {
  /** 本舱主会话 id（兼容旧调用方）；null = 还没接上。 */
  sessionId: string | null
  /** 当前轮询的会话作用域（主会话在前），每个带各自的 runs/backgrounds/backgroundRuns。 */
  scopes: ActivityScope[]
  /** 已裁剪：运行中全留，已结束留最近 12 条（全舱聚合）。 */
  runs: SubagentRunSummary[]
  /** 服务端只给运行中的后台作业（全舱聚合）。 */
  backgrounds: BackgroundTaskInfo[]
  /** 后台作业留档（运行中 + 已结束），活动日志的历史来源（全舱聚合）。 */
  backgroundRuns: BackgroundRunInfo[]
  /** 按钮徽标 = 运行中总数（子代理 + 后台作业，全舱）。 */
  liveCount: number
  loading: boolean
  error: string | null
}

const EMPTY: CockpitActivityFeed = {
  sessionId: null,
  scopes: [],
  runs: [],
  backgrounds: [],
  backgroundRuns: [],
  liveCount: 0,
  loading: false,
  error: null,
}

const CockpitActivityContext = createContext<CockpitActivityFeed>(EMPTY)

export function useCockpitActivityFeed(): CockpitActivityFeed {
  return useContext(CockpitActivityContext)
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

interface ScopeBucket {
  runs: SubagentRunSummary[]
  backgrounds: BackgroundTaskInfo[]
  backgroundRuns: BackgroundRunInfo[]
}

const EMPTY_BUCKET: ScopeBucket = { runs: [], backgrounds: [], backgroundRuns: [] }

interface ScopeSig {
  runs: string
  bg: string
  bgRuns: string
}

export function CockpitActivityProvider({ children }: { children: ReactNode }) {
  const mainSessionId = useCabinOptional()?.cabin?.main_session_id ?? null
  const wins = useCockpitState().wins.windows
  // 编队线程窗（job: / task: / delegation:）的 sessionId 不写在 win.sessionId 上，
  // 而是从线程表按 threadKey 解（v23 起只有草稿窗转正时才 bindSession）。
  const { byKey } = useCockpitThreads()

  // 作用域会话：主会话 + 已开窗口会话（去重；草稿窗 / 未绑会话跳过）。
  const sessions = useMemo(() => {
    const out: Array<{ sessionId: string; label: string; isMain: boolean }> = []
    const seen = new Set<string>()
    if (mainSessionId) {
      out.push({ sessionId: mainSessionId, label: MAIN_SOURCE_LABEL, isMain: true })
      seen.add(mainSessionId)
    }
    for (const win of wins) {
      const thread = win.threadKey ? byKey.get(win.threadKey) : null
      const id = win.sessionId ?? thread?.sessionId ?? null
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({
        sessionId: id,
        label: win.title?.trim() || thread?.short?.trim() || '会话',
        isMain: false,
      })
    }
    return out
  }, [mainSessionId, wins, byKey])
  // 只以会话 id 集合驱动轮询；窗头改名不重起轮询（label 走 sessions memo 更新）。
  const sessionKey = sessions.map((scope) => scope.sessionId).join('\u0001')

  const [buckets, setBuckets] = useState<Record<string, ScopeBucket>>({})
  const bucketsRef = useRef<Record<string, ScopeBucket>>({})
  const sigsRef = useRef<Record<string, ScopeSig>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const ids = sessionKey ? sessionKey.split('\u0001') : []
    // 只保留仍打开会话的桶：关掉的会话立即从界面上掉（贡献的条目清掉），
    // 仍打开的会话保留旧帧、下一拍补齐，避免开关一扇窗时右栏整体闪空。
    const keptBuckets: Record<string, ScopeBucket> = {}
    const keptSigs: Record<string, ScopeSig> = {}
    for (const id of ids) {
      if (bucketsRef.current[id]) keptBuckets[id] = bucketsRef.current[id]
      if (sigsRef.current[id]) keptSigs[id] = sigsRef.current[id]
    }
    bucketsRef.current = keptBuckets
    sigsRef.current = keptSigs
    setBuckets((prev) => (
      Object.keys(prev).length === Object.keys(keptBuckets).length ? prev : keptBuckets
    ))
    setError(null)
    if (!ids.length) {
      setLoading(false)
      return
    }

    let alive = true
    let timer: number | undefined
    setLoading(true)

    const tick = async () => {
      const results = await Promise.all(ids.map(async (sessionId) => {
        const [subRes, runningRes, bgRunsRes] = await Promise.allSettled([
          listSessionSubagents(sessionId),
          getSessionRunning(sessionId),
          listSessionBackgroundRuns(sessionId),
        ])
        return { sessionId, subRes, runningRes, bgRunsRes }
      }))
      if (!alive) return

      const prevBuckets = bucketsRef.current
      const nextBuckets: Record<string, ScopeBucket> = {}
      let changed = false
      let firstError: string | null = null

      for (const { sessionId, subRes, runningRes, bgRunsRes } of results) {
        const prev = prevBuckets[sessionId] ?? EMPTY_BUCKET
        const sigs = sigsRef.current[sessionId] ?? { runs: '', bg: '', bgRuns: '' }
        let next = prev

        if (subRes.status === 'fulfilled') {
          const runs = trimSubagentRuns(subRes.value.runs)
          const sig = subagentRunsSignature(runs)
          if (sig !== sigs.runs) {
            sigs.runs = sig
            next = { ...next, runs }
            changed = true
          }
        } else if (!firstError) {
          // 沿用该会话上一帧：一次超时 / 连接抖动不该让活动按钮闪没。
          firstError = errorText(subRes.reason)
        }

        if (runningRes.status === 'fulfilled') {
          const backgrounds = runningRes.value.background_tasks ?? []
          const sig = backgroundTasksSignature(backgrounds)
          if (sig !== sigs.bg) {
            sigs.bg = sig
            next = { ...next, backgrounds }
            changed = true
          }
        }

        if (bgRunsRes.status === 'fulfilled') {
          const backgroundRuns = bgRunsRes.value.runs ?? []
          const sig = backgroundRunsSignature(backgroundRuns)
          if (sig !== sigs.bgRuns) {
            sigs.bgRuns = sig
            next = { ...next, backgroundRuns }
            changed = true
          }
        }

        sigsRef.current[sessionId] = sigs
        nextBuckets[sessionId] = next
      }

      // 会话集合变了（关窗 / 新窗）：桶数量对不上也算变化。
      const prevIds = Object.keys(prevBuckets)
      if (prevIds.length !== ids.length) changed = true

      if (changed) {
        bucketsRef.current = nextBuckets
        setBuckets(nextBuckets)
      }
      setError(firstError)
      setLoading(false)
      timer = window.setTimeout(() => { void tick() }, POLL_MS)
    }

    void tick()
    return () => {
      alive = false
      if (timer) window.clearTimeout(timer)
    }
  }, [sessionKey])

  const scopes = useMemo<ActivityScope[]>(
    () => sessions.map((scope) => {
      const bucket = buckets[scope.sessionId] ?? EMPTY_BUCKET
      return {
        ...scope,
        runs: bucket.runs,
        backgrounds: bucket.backgrounds,
        backgroundRuns: bucket.backgroundRuns,
      }
    }),
    [sessions, buckets],
  )

  const runs = useMemo(() => scopes.flatMap((scope) => scope.runs), [scopes])
  const backgrounds = useMemo(() => scopes.flatMap((scope) => scope.backgrounds), [scopes])
  const backgroundRuns = useMemo(() => scopes.flatMap((scope) => scope.backgroundRuns), [scopes])

  const value = useMemo<CockpitActivityFeed>(() => ({
    sessionId: mainSessionId,
    scopes,
    runs,
    backgrounds,
    backgroundRuns,
    liveCount: runs.filter(isSubagentLive).length + backgrounds.length,
    loading,
    error,
  }), [mainSessionId, scopes, runs, backgrounds, backgroundRuns, loading, error])

  return (
    <CockpitActivityContext.Provider value={value}>
      {children}
    </CockpitActivityContext.Provider>
  )
}
