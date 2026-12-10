'use client'

// classic-v7 对话浮窗（2026-12-02 用户）：
//   编队 💬 / 要我处理点行 = 开这扇窗。窗体就是主 chat 的同一套实现
//   （ChatPane：转录 + ❯ 输入行 + 底栏导航），只是装在舱浮窗里；**纯 chat**，
//   不开详情 —— 详情仍从编队行体 / ▦ 进作战详情窗。
//
// 目标解析：编队行直接带 session；要我处理的提问优先作者线程（ask.author_session_id），
// 其次按 job / task / 委派找 doer 会话。都没有（待放行）只显示放行卡 + 执行，
// 执行成功与放行窗同一份乐观消项事件（octopus:cabin-start-decided）。

import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Zap } from 'lucide-react'
import { ChatPane, type ChatPaneShared } from '@/components/agent/chat/ChatPane'
import type { CabinAttentionItem } from '@octopus/shared'
import { getTask, readyTask, resumeTask, triggerTask } from '@/lib/tasks-api'
import { listCabinDelegations, listCabinJobs } from '@/lib/cabin-api'
import { cn } from '@/lib/utils'
import { useCabinContext } from './cabin-provider'
import {
  START_RECEIPT, START_SUMMARY, startDecisionKey, startErrorText, startItemName,
  startKindOf, startOptionsOf, type StartChoice,
} from './asks/start-window'

const ENDED_STATUSES = new Set(['done', 'aborted', 'failed', 'cancelled', 'completed', 'completed_with_failures'])

/** 与 ChatPane 的 identityDisplay 同口径：草稿=作者，终态回主 Agent，其余=执行者。 */
function identityOfStatus(status: string | null | undefined): string {
  if (status === 'draft') return '作者 · task-author'
  if (status && ENDED_STATUSES.has(status)) return '主 Agent'
  return '执行者 · task-doer'
}

interface TalkSession {
  sessionId: string | null
  identity: string
}

/** 目标 → 会话：显式 session > 作者线程 > 委派 / job / task 的 doer 会话。 */
function useTalkSession(
  target: ReturnType<typeof useCabinContext>['talkTarget'],
): TalkSession | null {
  const { cabinId } = useCabinContext()
  const immediate = useMemo<TalkSession | null>(() => {
    if (!target) return null
    if (target.sessionId) {
      return { sessionId: target.sessionId, identity: target.identity ?? '执行者 · task-doer' }
    }
    const author = target.item?.ask?.author_session_id
    if (author) {
      return { sessionId: author, identity: target.identity ?? '作者 · task-author' }
    }
    return null
  }, [target])
  const [resolved, setResolved] = useState<TalkSession | null>(immediate)

  useEffect(() => {
    setResolved(immediate)
    if (!target || immediate) return
    let alive = true
    const item = target.item
    void (async () => {
      try {
        if (item?.subject?.kind === 'delegation') {
          const list = await listCabinDelegations(cabinId)
          const hit = list.find((d) => d.id === item.subject?.id)
          if (alive && hit?.doer_session_id) {
            setResolved({
              sessionId: hit.doer_session_id,
              identity: hit.origin === 'user' ? '本人 · 直接对话' : '执行者 · task-doer',
            })
            return
          }
        }
        const jobId = target.jobId ?? item?.job_id
        if (jobId) {
          const jobs = await listCabinJobs(cabinId)
          const job = jobs.find((j) => j.id === jobId)
          if (alive && job?.session_id) {
            setResolved({ sessionId: job.session_id, identity: identityOfStatus(job.status) })
            return
          }
        }
        const taskId = target.taskId ?? item?.task_id
          ?? (item?.subject?.kind === 'task' ? item.subject.id : null)
        if (taskId) {
          const detail = await getTask(taskId)
          if (alive && detail.doer_session_id) {
            setResolved({ sessionId: detail.doer_session_id, identity: identityOfStatus(detail.status) })
            return
          }
          // 草稿期还没有 doer 线程：回作者线程（发规格的那条会话）。
          if (alive && detail.source_chat_session_id) {
            setResolved({ sessionId: detail.source_chat_session_id, identity: '作者 · task-author' })
            return
          }
        }
      } catch {
        /* 解析失败：落到「没有可对话的会话」提示，不猜。 */
      }
      if (alive) setResolved({ sessionId: null, identity: target.identity ?? '汐音舰长' })
    })()
    return () => { alive = false }
  }, [cabinId, target, immediate])

  return resolved
}

/** 待放行的执行卡（复用放行窗同一套 API / 回执文案；不回开详情）。 */
function TalkStartCard({ item, onDecided }: {
  item: CabinAttentionItem
  onDecided: () => void
}) {
  const kind = startKindOf(item)
  const options = startOptionsOf(kind)
  const [choice, setChoice] = useState<StartChoice>(options[0]?.id ?? 'enqueue')
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const taskId = item.task_id

  const execute = useCallback(async () => {
    if (!taskId || busy) return
    setBusy(true)
    setError(null)
    try {
      if (choice === 'launch') {
        await readyTask(taskId, { silentCard: true })
        await triggerTask(taskId)
      } else if (choice === 'enqueue') {
        await readyTask(taskId)
      } else if (choice === 'trigger') {
        await triggerTask(taskId)
      } else {
        await resumeTask(taskId)
      }
      setReceipt(START_RECEIPT[choice])
      onDecided()
    } catch (err) {
      setError(startErrorText(err))
    } finally {
      setBusy(false)
    }
  }, [busy, choice, onDecided, taskId])

  return (
    <div className="shrink-0 border-b border-pop-bd/70 bg-pop-paper px-4 py-3" data-testid="cabin-talk-start-card">
      <div className="flex items-center gap-1.5 text-[11px] text-pop-dim">
        <Zap className="size-3 shrink-0 text-pop-cyan" aria-hidden="true" />
        <span><b className="text-pop-ink">汐音</b> · {START_SUMMARY[kind]}</span>
      </div>
      <div className="mt-1 text-[12px] font-semibold text-pop-ink">{startItemName(item)}</div>
      {item.detail && <div className="mt-1 text-[10.5px] leading-relaxed text-pop-dim">{item.detail}</div>}
      {receipt ? (
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-pop-green" data-testid="cabin-talk-start-receipt">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          <span>{receipt}</span>
        </div>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {options.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={choice === option.id}
                data-testid={`cabin-talk-start-opt-${option.id}`}
                onClick={() => setChoice(option.id)}
                className={cn(
                  'rounded-md border px-2 py-1 text-left text-[10.5px] transition-colors',
                  choice === option.id
                    ? 'border-pop-cyan/60 bg-pop-cyan/10 text-pop-ink'
                    : 'border-pop-bd bg-pop-idle text-pop-dim hover:text-pop-ink',
                )}
              >
                <b>{option.label}</b>
                <span className="text-pop-dim"> · {option.impact}</span>
              </button>
            ))}
          </div>
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              data-testid="cabin-talk-start-exec"
              disabled={busy || !taskId}
              onClick={() => void execute()}
              className="rounded-md border border-pop-pink bg-pop-pink px-2.5 py-1 text-[10.5px] font-semibold text-pop-bg transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {busy ? '执行中…' : '确认执行'}
            </button>
          </div>
          {error && <div className="mt-1.5 text-[10.5px] text-pop-red" data-testid="cabin-talk-start-error">{error}</div>}
        </>
      )}
    </div>
  )
}

export function CabinTalkBody({ shared }: { shared: ChatPaneShared }) {
  const { cabinId, cabin, talkTarget, closeModule, refresh } = useCabinContext()
  const resolved = useTalkSession(talkTarget)
  const [sessionId, setSessionId] = useState<string | null>(resolved?.sessionId ?? null)
  useEffect(() => { setSessionId(resolved?.sessionId ?? null) }, [resolved?.sessionId])

  const startItem = talkTarget?.item?.stage === 'start' ? talkTarget.item : null
  const identity = talkTarget?.identity ?? resolved?.identity ?? '执行者 · task-doer'
  const taskWorkspaceId = talkTarget?.taskId
    ? shared.chatTasks.find((task) => task.id === talkTarget.taskId)?.workspace_id ?? null
    : null
  const layerRoot = typeof document !== 'undefined'
    ? document.querySelector<HTMLElement>('[data-testid="cabin-chat-region"]')
    : null

  const onStartDecided = useCallback(() => {
    if (!startItem) return
    window.dispatchEvent(new CustomEvent('octopus:cabin-start-decided', {
      detail: { key: startDecisionKey(startItem) },
    }))
    void refresh()
    // 纯放行卡没有后续聊天：回执停 1.2s 后收窗（与放行窗同口径）。
    if (!sessionId) window.setTimeout(() => closeModule('talk'), 1_200)
  }, [closeModule, refresh, sessionId, startItem])

  if (!talkTarget) {
    return (
      <div className="grid h-full place-items-center p-6 text-center text-[11.5px] text-pop-dim" data-testid="cabin-talk-empty">
        从右侧编队点 💬，或在「要我处理」里点一条。
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="cabin-talk-body">
      {startItem && <TalkStartCard item={startItem} onDecided={onStartDecided} />}
      {sessionId ? (
        <ChatPane
          pane="left"
          split={false}
          focused
          secondary={false}
          sessionId={sessionId}
          setSessionId={setSessionId}
          activeTask={null}
          setActiveTask={() => {}}
          pendingTaskSession={null}
          setPendingTaskSession={() => {}}
          command={null}
          layerRoot={layerRoot}
          otherSessionId={null}
          otherTaskId={null}
          onOpenSession={setSessionId}
          shared={shared}
          onFocus={() => {}}
          onStreamingChange={() => {}}
          onOpenSidebar={() => {}}
          onExitSplit={() => {}}
          onSwapPanes={() => {}}
          canSwap={false}
          cabinId={cabinId}
          cabinWorkspaceId={cabin?.workspace_id ?? null}
          directThreadIdentity={identity}
          chromeInline
          workspaceIdOverride={taskWorkspaceId}
          hideDock
          timelineThreadFallback
        />
      ) : resolved ? (
        <div className="grid flex-1 place-items-center p-6 text-center text-[11.5px] leading-relaxed text-pop-dim" data-testid="cabin-talk-no-session">
          这条待办还没有可对话的会话 —— 先在「作战详情」里确认它的进度。
        </div>
      ) : (
        <div className="grid flex-1 place-items-center p-6 text-[11.5px] text-pop-dim" data-testid="cabin-talk-loading">
          正在接上会话…
        </div>
      )}
    </div>
  )
}
