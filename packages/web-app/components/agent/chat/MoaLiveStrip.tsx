'use client'

// 主对话里的 MoA 实时运行卡（2026-12-06 用户实测反馈）。
//
// 数据源与右侧「活动」同一个：GET /sessions/:id/subagents，过滤
// `agent_type === 'moa' && status === 'running'`。异步 moa_run 让主轮能立刻
// 收尾，这卡片负责回答「专家还在跑、跑到哪了、能不能停、现在能不能说话」。
//
// 完成后的收口不在这里画：服务端落一条 `displayType='moa_run'` 的系统行，
// 由 TuiTranscript 的 MoaRunCard 渲染（含全部产物绝对路径）。

import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Square, Sparkles } from 'lucide-react'
import {
  cancelMoaRun,
  listSessionSubagents,
  type SubagentRunSummary,
} from '@/lib/agent/api'
import {
  isMoaRun,
  isSubagentLive,
  moaRunIdOf,
  subagentElapsedMs,
  subagentTokenTotal,
} from '@/lib/subagent-format'
import { formatStopwatch, formatTokenCount } from '@/lib/format'

const POLL_MS = 3_000
/** 没有运行中专家时的兜底轮询（新 run 通常由本窗口触发，消息一换就会重新拉）。 */
const POLL_IDLE_MS = 20_000
/** 空闲轮询连续空 N 次后停掉；下一条消息把 watchKey 变掉会重新启动。 */
const IDLE_TICKS_BEFORE_STOP = 4

function expertIndex(run: SubagentRunSummary): number {
  const tail = Number(run.id.split(':').pop())
  return Number.isFinite(tail) ? tail : 0
}

function expertName(run: SubagentRunSummary): string {
  return run.description?.trim() || run.model || run.id
}

export function MoaLiveStrip({ sessionId, enabled = true, watchKey = '' }: {
  sessionId: string | null
  enabled?: boolean
  /** 转录变化（消息条数 / 末条 id）：新 /moa 一发出就重新拉，不等空闲轮询。 */
  watchKey?: string
}) {
  const [runs, setRuns] = useState<SubagentRunSummary[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [stopping, setStopping] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** 空闲时放慢轮询（没有运行中专家就不需要 3s 一跳）。 */
  const liveRef = useRef(0)

  useEffect(() => {
    // 切会话才清空；转录变化（watchKey）只触发重拉，不让卡片闪一下。
    setRuns([])
    liveRef.current = 0
    setError(null)
  }, [sessionId])

  useEffect(() => {
    if (!sessionId || !enabled) return
    let alive = true
    let timer: number | undefined
    /** 连续没有运行中专家 → 再拉几次确认收口后就停；下一条消息（watchKey）会重启。 */
    let idleTicks = 0

    const tick = async () => {
      try {
        const res = await listSessionSubagents(sessionId)
        if (!alive) return
        const live = res.runs.filter((run) => isMoaRun(run) && isSubagentLive(run))
        liveRef.current = live.length
        idleTicks = live.length > 0 ? 0 : idleTicks + 1
        setRuns(live)
        setError(null)
      } catch (err: unknown) {
        // 一次抖动不清空上一帧：卡片闪没比数字慢一拍更难受。
        if (alive) setError(err instanceof Error ? err.message : '刷新失败')
      }
      if (!alive) return
      if (idleTicks >= IDLE_TICKS_BEFORE_STOP) return
      timer = window.setTimeout(() => { void tick() }, liveRef.current > 0 ? POLL_MS : POLL_IDLE_MS)
    }
    void tick()
    return () => {
      alive = false
      if (timer) window.clearTimeout(timer)
    }
  }, [sessionId, enabled, watchKey])

  const live = runs.length > 0
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [live])

  const groups = useMemo(() => {
    const map = new Map<string, SubagentRunSummary[]>()
    for (const run of runs) {
      const runId = moaRunIdOf(run) ?? 'moa'
      const list = map.get(runId)
      if (list) list.push(run)
      else map.set(runId, [run])
    }
    return [...map.entries()]
      .map(([runId, experts]) => ({
        runId,
        experts: [...experts].sort((a, b) => expertIndex(a) - expertIndex(b)),
      }))
      .sort((a, b) => Date.parse(a.experts[0]?.started_at ?? '') - Date.parse(b.experts[0]?.started_at ?? ''))
  }, [runs])

  if (!sessionId || groups.length === 0) return null

  const stop = async (runId: string) => {
    if (!sessionId || stopping) return
    setStopping(runId)
    setError(null)
    try {
      await cancelMoaRun(sessionId, runId)
      // 立刻把本地状态标成 aborted，下一轮轮询会收到服务端终态。
      setRuns((prev) => prev.map((run) => (
        moaRunIdOf(run) === runId ? { ...run, status: 'aborted' } : run
      )))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '停止失败')
    } finally {
      setStopping(null)
    }
  }

  return (
    <div className="space-y-1.5" data-testid="moa-live-strip">
      {groups.map(({ runId, experts }) => {
        const startedAt = Date.parse(experts[0]?.started_at ?? '')
        const elapsed = Number.isFinite(startedAt) ? Math.max(0, now - startedAt) : null
        const totalTokens = experts.reduce((sum, run) => sum + subagentTokenTotal(run), 0)
        return (
          <div
            key={runId}
            className="overflow-hidden rounded-[12px] border border-pop-purple/35 bg-pop-purple-soft/15 shadow-pop-sm"
            data-testid="moa-live-card"
            data-run-id={runId}
          >
            <div className="flex items-center gap-2 border-b border-white/[0.06] px-2.5 py-1.5">
              <Sparkles className="size-3.5 shrink-0 text-pop-purple" />
              <span className="shrink-0 text-[11px] font-bold text-pop-purple">✸ MoA · 专家并行</span>
              <span className="shrink-0 rounded border border-pop-purple/30 px-1 py-[1px] text-[9px] tabular-nums text-pop-purple/80">
                {experts.length} 位
              </span>
              <span className="min-w-0 flex-1 truncate text-[9.5px] text-pop-dim/70" title={runId}>
                {runId}
              </span>
              {elapsed != null && (
                <span className="shrink-0 text-[10px] tabular-nums text-pop-dim">
                  <Loader2 className="mr-1 inline size-2.5 animate-spin text-pop-purple" />
                  {formatStopwatch(elapsed)}
                </span>
              )}
              <button
                type="button"
                onClick={() => void stop(runId)}
                disabled={stopping === runId}
                className="flex shrink-0 items-center gap-1 rounded border border-pop-red/30 bg-pop-red-soft/40 px-1.5 py-[1px] text-[9px] font-bold text-pop-red transition-colors hover:border-pop-red/55 disabled:opacity-60"
                title="只停本次 MoA 专家；主对话不受影响，已写产物保留"
                data-testid="moa-live-stop"
              >
                <Square className="size-2.5" /> {stopping === runId ? '停止中…' : '停止'}
              </button>
            </div>

            <div className="px-2.5 py-1">
              {experts.map((run) => {
                const ms = subagentElapsedMs(run, now)
                const tokens = subagentTokenTotal(run)
                const status = run.status === 'running' ? '运行' : '已停'
                return (
                  <div
                    key={run.id}
                    className="flex items-center gap-2 py-[2px] text-[10px] leading-[1.5]"
                    data-testid="moa-live-expert"
                  >
                    <span className="w-3 shrink-0 tabular-nums text-pop-dim/60">{expertIndex(run) || '·'}</span>
                    <span className="min-w-0 flex-1 truncate text-pop-ink/85" title={expertName(run)}>
                      {expertName(run)}
                    </span>
                    <span className="hidden min-w-0 max-w-[34%] shrink-0 truncate text-pop-dim/70 sm:inline" title={run.model ?? ''}>
                      {run.model ?? ''}
                    </span>
                    <span className="w-14 shrink-0 text-right tabular-nums text-pop-dim/80">
                      {run.step_count > 0 ? `${run.step_count} 步` : '—'}
                    </span>
                    <span className="w-14 shrink-0 text-right tabular-nums text-pop-dim/80">
                      {tokens > 0 ? `${formatTokenCount(tokens)} tok` : '—'}
                    </span>
                    <span className="w-20 shrink-0 text-right tabular-nums text-pop-purple/85">
                      {status}{ms != null ? ` · ${formatStopwatch(ms)}` : ''}
                    </span>
                  </div>
                )
              })}
            </div>

            <div className="flex items-center gap-2 border-t border-white/[0.06] px-2.5 py-1 text-[9.5px] text-pop-dim">
              <span className="text-pop-green/85">可以直接说话 · 不打断专家</span>
              <span className="text-pop-dim/40">·</span>
              <span>完成后会在对话里自动汇总</span>
              <span className="ml-auto tabular-nums">
                合计 {totalTokens > 0 ? `${formatTokenCount(totalTokens)} tok` : '—'}
              </span>
            </div>
          </div>
        )
      })}
      {error && <div className="px-1 text-[9.5px] text-pop-red/85">MoA 状态刷新失败：{error}</div>}
    </div>
  )
}
