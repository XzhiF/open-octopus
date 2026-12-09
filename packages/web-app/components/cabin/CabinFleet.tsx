'use client'

// classic-v3 编队面板（原型 .v3-fleet → v6 → v7）：右侧悬浮列表，≥1321px 显示。
// 行 = cabin_jobs（派发事实 + 派生 status）。
// v7（2026-12-02 用户）：行最左两枚快捷按钮 —— 💬 对话（与主 chat 同实现的
// 对话浮窗，纯 chat）/ ▦ 详情；**行体单击默认也是对话**，详情走 ▦。
// v6（2026-11-17）：「要我处理」（待你定 / 待验收 / 受阻）拆到编队上方的独立
// inbox（CabinInbox），这里只放作战实体。
// 历史舱没有 job 时回退为「运行中 / 待验收的任务」合成行。
// design 41（2026-12-09 用户）：行尾再加一枚 ⋯ —— 归档（归档 ≠ 结束，可撤销）；
// 底栏下方一栏「已归档 N」，点开是归档后的作业，行内可撤销归档。

import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Archive, Bot, GitBranch, LayoutGrid, ListTodo, MessageSquare, MoreHorizontal, Undo2 } from 'lucide-react'
import {
  archiveCabinEntity, archiveCabinJob, listCabinArchivedJobs, listCabinJobs,
  unarchiveCabinEntity, type CabinJobView,
} from '@/lib/cabin-api'
import { cn } from '@/lib/utils'
import { useCabinContext } from './cabin-provider'
import { isEndedJob, jobStatusLabel, jobTone } from './job-status'
import { openTaskInChat, taskDisplayStatus, useCabinTasks, type CabinTaskRow } from './modules/ui'

const JOB_ICON = { task: ListTodo, workflow: GitBranch, subagent: Bot } as const

interface FleetRow {
  id: string
  kind: 'task' | 'workflow' | 'subagent'
  title: string
  status: string
  pct: number
  meta: string
  /** 任务主线程 agent 在跑（生命周期可能仍是「待执行」）。 */
  live: boolean
  job?: CabinJobView
  task?: CabinTaskRow
}

function taskPct(task: CabinTaskRow | undefined): number {
  if (!task) return 0
  const phases = task.derived?.phaseViews ?? []
  if (phases.length === 0) {
    const s = taskDisplayStatus(task)
    return s === 'done' ? 100 : s === 'running' ? 50 : 0
  }
  const accepted = phases.filter((p) => p.status === 'accepted').length
  const current = phases.find((p) => p.status !== 'accepted')
  if (!current) return 100
  const rounds = current.rounds?.length ?? 0
  const doneRounds = Math.max(0, (current.currentRound ?? 1) - 1)
  const frac = rounds > 0 ? Math.min(1, doneRounds / rounds) : 0
  return Math.round(((accepted + frac) / phases.length) * 100)
}

export function CabinFleet() {
  const { cabinId, cabin, openJobDetail, openTalk } = useCabinContext()
  const { tasks } = useCabinTasks(cabinId)
  const [jobs, setJobs] = useState<CabinJobView[]>([])
  const prevIdsRef = useRef<Set<string> | null>(null)
  const [popped, setPopped] = useState<Set<string>>(new Set())
  // design 41：行尾 ⋯ 菜单（一次只开一个）+ 已归档抽屉。
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [archived, setArchived] = useState<CabinJobView[]>([])
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const load = () => {
      listCabinJobs(cabinId)
        .then((list) => { if (alive) setJobs(list) })
        .catch(() => { /* keep last snapshot */ })
      listCabinArchivedJobs(cabinId)
        .then((list) => { if (alive) setArchived(list) })
        .catch(() => { /* 没有已归档就是空 */ })
    }
    load()
    const timer = window.setInterval(load, 10_000)
    // 答完决策 1.2s 补一拍：主线程流启动后立刻显示「作者在推进」。
    const answerTimers = new Set<number>()
    const onAnswered = () => {
      const id = window.setTimeout(() => {
        answerTimers.delete(id)
        load()
      }, 1_200)
      answerTimers.add(id)
    }
    window.addEventListener('octopus:author-ask-answered', onAnswered)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener('octopus:author-ask-answered', onAnswered)
      for (const id of answerTimers) window.clearTimeout(id)
    }
  }, [cabinId])

  const rows = useMemo<FleetRow[]>(() => {
    const taskOf = (id: string | null | undefined) =>
      (id ? tasks.find((t) => t.id === id) : undefined)
    if (jobs.length > 0) {
      const rank = (j: CabinJobView) => {
        // 作者 agent 在跑（刚答完决策、答案已转达）优先于一切待执行作业。
        if (j.agent_running) return 0
        const tone = jobTone(j.status)
        return tone === 'run' ? 0 : tone === 'blocked' ? 1 : tone === 'wait' ? 2 : 3
      }
      const live = jobs
        .filter((j) => !isEndedJob(j.status))
        .sort((a, b) => rank(a) - rank(b))
      const ended = jobs
        .filter((j) => isEndedJob(j.status))
        .sort((a, b) => (b.ended_at ?? '').localeCompare(a.ended_at ?? ''))
        .slice(0, 3)
      return [...live, ...ended].map((j) => {
        const task = j.kind === 'task' ? taskOf(j.ref_id) : undefined
        return {
          id: j.id,
          kind: j.kind,
          title: j.title,
          status: j.status,
          pct: j.kind === 'task' ? taskPct(task) : isEndedJob(j.status) ? 100 : 45,
          meta: j.transport,
          live: !!j.agent_running,
          job: j,
          task,
        }
      })
    }
    // 回退：没有 job 账本的历史舱，用活态任务合成编队。
    return tasks
      .filter((t) => ['running', 'paused', 'awaiting_review', 'awaiting_archive'].includes(taskDisplayStatus(t)))
      .map((t) => ({
        id: `task:${t.id}`,
        kind: 'task' as const,
        title: t.name,
        status: taskDisplayStatus(t),
        pct: taskPct(t),
        meta: t.repo_group ?? '',
        live: false,
        task: t,
      }))
  }, [jobs, tasks])

  // 新作业飞入（轮询发现新 id 时播放一次）。
  useEffect(() => {
    const ids = new Set(rows.map((r) => r.id))
    const prev = prevIdsRef.current
    prevIdsRef.current = ids
    if (!prev) return
    const fresh = [...ids].filter((id) => !prev.has(id))
    if (fresh.length === 0) return
    setPopped(new Set(fresh))
    const timer = window.setTimeout(() => setPopped(new Set()), 900)
    return () => window.clearTimeout(timer)
  }, [rows])

  if (!cabin || rows.length === 0) return null

  const runningCount = rows.filter((r) => r.live || (!isEndedJob(r.status) && jobTone(r.status) === 'run')).length

  const openDetail = (row: FleetRow) => {
    if (row.job) openJobDetail(row.job.id)
    else if (row.task) openTaskInChat(row.task.id)
  }
  // classic-v7：💬 = 这行的对话浮窗（主 chat 同款，纯 chat）；行体仍是详情。
  const openChat = (row: FleetRow) => {
    const status = row.task ? taskDisplayStatus(row.task) : row.status
    openTalk({
      kind: 'job',
      title: row.title,
      jobId: row.job?.id ?? null,
      taskId: row.task?.id ?? null,
      sessionId: row.job?.session_id ?? row.task?.doer_session_id ?? null,
      identity: status === 'draft'
        ? '作者 · task-author'
        : isEndedJob(status) ? '主 Agent' : '执行者 · task-doer',
    })
  }

  /** design 41：归档（归档 ≠ 结束；不删数据，可撤销）。 */
  const doArchive = async (row: FleetRow) => {
    setMenuFor(null)
    if (!row.job) {
      toast.error('这条作业没有实体 id，无法归档')
      return
    }
    const job = row.job
    setBusy(row.id)
    try {
      await archiveCabinJob(cabinId, { kind: job.kind, ref_id: job.ref_id })
      setJobs((prev) => prev.filter((j) => j.id !== job.id))
      setArchived((prev) => [job, ...prev])
      toast.success(`已归档：${row.title}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '归档失败')
    } finally {
      setBusy(null)
    }
  }

  /** 撤销归档：任务 / 工作流执行清 is_archived；委派的归档是既有语义，暂无撤销。 */
  const doUnarchive = async (job: CabinJobView) => {
    if (job.kind === 'subagent') {
      toast.error('委派归档暂不支持撤销（它有自己的归档闸）')
      return
    }
    if (!job.ref_id) return
    setBusy(job.id)
    try {
      await unarchiveCabinEntity(cabinId, job.kind === 'workflow' ? 'execution' : 'task', job.ref_id)
      setArchived((prev) => prev.filter((j) => j.id !== job.id))
      setJobs((prev) => [job, ...prev])
      toast.success(`已撤销归档：${job.title}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '撤销失败')
    } finally {
      setBusy(null)
    }
  }

  return (
    <aside className="ck-fleet" data-testid="cabin-fleet" aria-label="编队">
      <div className="ck-fleet-h">
        <span className="lh">
          {runningCount > 0 && <i className="live" />}
          编队
        </span>
        <b>{rows.length}</b>
      </div>
      <div className="ck-fleet-list">
        {rows.map((row) => {
          const Icon = JOB_ICON[row.kind]
          const isLive = row.live && row.status !== 'running'
          const isDone = ['done', 'completed', 'completed_with_failures'].includes(row.status)
          const statusText = isLive ? '作者在推进' : jobStatusLabel(row.status)
          const tone = row.live ? 'run' : isDone ? 'done' : jobTone(row.status)
          // 作者在写方案 / 澄清时，执行进度还没开始：不画 0% 的假进度。
          const showPct = !isLive
          return (
            <div
              key={row.id}
              role="button"
              tabIndex={0}
              data-testid={`cabin-fleet-row-${row.id}`}
              data-tone={tone}
              data-live={row.live ? 'true' : undefined}
              title={`${row.title} · ${statusText}${showPct ? ` · ${row.pct}%` : ''} · 点行 = 对话`}
              onClick={() => openChat(row)}
              onKeyDown={(event) => {
                if ((event.target as HTMLElement).closest('button')) return
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                openChat(row)
              }}
              className={cn('ck-frow', tone, popped.has(row.id) && 'pop')}
            >
              <span className="ck-facts">
                <button
                  type="button"
                  className="ck-fb chat"
                  data-testid={`cabin-fleet-chat-${row.id}`}
                  title="对话 · 弹窗，不切主线程"
                  onClick={(event) => { event.stopPropagation(); openChat(row) }}
                >
                  <MessageSquare className="size-[11px]" strokeWidth={1.9} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="ck-fb"
                  data-testid={`cabin-fleet-detail-${row.id}`}
                  title="详情"
                  onClick={(event) => { event.stopPropagation(); openDetail(row) }}
                >
                  <LayoutGrid className="size-[11px]" strokeWidth={1.9} aria-hidden="true" />
                </button>
              </span>
              <span className="g"><Icon className="size-[13px]" strokeWidth={1.8} /></span>
              <span className="n">{row.title}</span>
              <span className="s">
                <i className="d" />
                {statusText}{showPct ? ` · ${row.pct}%` : ''}
              </span>
              {showPct && <span className="bar"><i style={{ width: `${row.pct}%` }} /></span>}
              <span className="ck-fmore">
                <button
                  type="button"
                  className="ck-fb"
                  data-testid={`cabin-fleet-more-${row.id}`}
                  aria-haspopup="menu"
                  aria-expanded={menuFor === row.id}
                  title="更多"
                  disabled={busy === row.id}
                  onClick={(event) => {
                    event.stopPropagation()
                    setMenuFor((prev) => (prev === row.id ? null : row.id))
                  }}
                >
                  <MoreHorizontal className="size-[12px]" strokeWidth={2} aria-hidden="true" />
                </button>
                {menuFor === row.id && (
                  <span className="ck-fmenu" role="menu" data-testid={`cabin-fleet-menu-${row.id}`}>
                    <button
                      type="button"
                      role="menuitem"
                      data-testid={`cabin-fleet-archive-${row.id}`}
                      onClick={(event) => { event.stopPropagation(); void doArchive(row) }}
                    >
                      <Archive className="size-[11px]" strokeWidth={1.9} aria-hidden="true" />
                      归档
                    </button>
                  </span>
                )}
              </span>
            </div>
          )
        })}
      </div>
      {archived.length > 0 && (
        <div className="ck-fleet-archived" data-testid="cabin-fleet-archived">
          <button
            type="button"
            className="ck-farch-h"
            aria-expanded={archivedOpen}
            onClick={() => setArchivedOpen((v) => !v)}
          >
            <Archive className="size-[11px]" strokeWidth={1.9} aria-hidden="true" />
            已归档 <b>{archived.length}</b>
            <span className="ck-farch-caret" aria-hidden="true">{archivedOpen ? '⌃' : '⌄'}</span>
          </button>
          {archivedOpen && (
            <div className="ck-farch-list">
              {archived.map((job) => (
                <div
                  key={job.id}
                  className="ck-farch-row"
                  data-testid={`cabin-archived-row-${job.id}`}
                  title={job.kind === 'subagent' ? '委派归档暂不支持撤销' : '已归档：不再出现在编队，数据还在'}
                >
                  <span className="n">{job.title}</span>
                  <span className="s">{jobStatusLabel(job.status)}</span>
                  {job.kind !== 'subagent' && (
                    <button
                      type="button"
                      className="ck-farch-undo"
                      data-testid={`cabin-archived-undo-${job.id}`}
                      disabled={busy === job.id}
                      onClick={() => void doUnarchive(job)}
                    >
                      <Undo2 className="size-[11px]" strokeWidth={1.9} aria-hidden="true" />
                      撤销
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="ck-fleet-foot">点行 = 对话（弹窗）· ▦ = 详情 · ⋯ = 归档</div>
    </aside>
  )
}
