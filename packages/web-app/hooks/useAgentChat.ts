'use client'

import { useState, useCallback, useRef, useEffect } from 'react'
import type { AgentMessage, ToolCallRecord, ContextUsageData, ChatSendMeta, MessageTimelineEntry, HandoffLive } from '@/lib/agent/types'
import type { ComposerContext, ComposerEffort } from '@/lib/agent/composer-settings'
import * as api from '@/lib/agent/api'
import { normalizePlanMessage } from '@/lib/agent/compact-plan'
import { useSSEConnection, type SSEHandlers } from '@/lib/agent/sse'

/** Ordered stream timeline (2026-08-19 UX fix): thinking / text / tool items
 *  in ARRIVAL order so the streaming UI can render them interleaved (thinking
 *  shows as in-flow cards like tool calls, not one pinned top block). When the
 *  stream ends, the final message's CollapsibleMeta merges thinking again. */
export type StreamTimelineItem =
  | { kind: 'thinking'; id: string; text: string; active: boolean }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'tool'; id: string }
  /** 后台等待期注入的用户消息（/chat/inject，2026-12-01 用户）：注入行原来只
   *  append 进历史区末尾，被本轮已经很高的直播块顶出视口 —— 用户看不到自己
   *  的输入。这里按到达顺序进流里画；id = 历史区那条乐观行的 id，ChatArea
   *  在直播期据此抑制重复。 */
  | { kind: 'inject'; id: string; text: string }

/** 收口时落给助手消息的 timeline（只含 thinking / text / tool）：注入行是
 *  用户的话，不属于「本轮的步骤」，持久化前剔除。 */
function persistableTimeline(timeline: StreamTimelineItem[]): MessageTimelineEntry[] | undefined {
  const entries = timeline.flatMap((it): MessageTimelineEntry[] => {
    if (it.kind === 'inject') return []
    if (it.kind === 'tool') return [{ kind: 'tool', id: it.id }]
    return [{ kind: it.kind, text: it.text }]
  })
  return entries.length > 0 ? entries : undefined
}

/** A subagent (expert) to register for a single chat turn — resolved server-side
 *  into the Claude SDK `agents` option so the main agent can invoke it. */
export interface ChatSubagentRef {
  id: string
  label?: string
}

/** Composer options carried by one send. Kept as a named type so the 409
 *  auto-resend queue can replay the exact same request. */
export type ChatSendOptions = {
  model?: string
  effort?: ComposerEffort
  maxContext?: ComposerContext
  /** Claude：自动压缩点绝对值（200K–800K）；null = 跟随默认（显式清空）。 */
  autoCompact?: number | null
  /** Pi：自动压缩点窗口百分比（20–80）；null = 跟随默认（显式清空）。 */
  autoCompactPercent?: number | null
  /** 本轮选择的引擎（与本会话当前 provider 不同 → 服务端先交接再切）。 */
  provider?: 'claude' | 'pi'
  subagents?: ChatSubagentRef[]
  /** 事项投递来源（via='items' + itemIds）；服务端写进 user message metadata。 */
  meta?: ChatSendMeta
}

/** Transcript reload banner text — cleared by any later successful load. */
const LOAD_MESSAGES_ERROR = 'Failed to load messages'

/** 转录分页（2026-11-20 用户 #11）：首屏只取最近一页，往上拉再按游标要更早
 *  的一页。1000 轮的会话不会一次性铺满 DOM。服务端单页上限 200。 */
export const MESSAGE_PAGE_SIZE = 100

/** 索引跳转的锚定窗口：目标轮前后各取这么多行。50 = 一屏多一点，跳过去就能
 *  看到那一问一答及其上下文，也不会把锚点顶到最上面。 */
export const ANCHOR_PAGE = 50

/** 外部设备同步探针间隔（2026-12-01）：手机上起的回合可能在本端 running 采样
 *  之间就收口，靠 `last_message_at` 水位补拉；2.5s 一次，开销等同 running 轮询。 */
const EXTERNAL_SYNC_POLL_MS = 2_500

/** 合并「最新一页」与已加载的更早历史：切会话回来 / 轮末补拉时，别把用户
 *  上翻加载过的历史冲掉。只保留严格早于新页首条的旧行；乐观 temp- 行永不
 *  保留（它只是本地的占位，服务端落库后由同一页里的真行取代），同 id 去重。
 *  `keepRowId`（2026-11-30 用户）：被 409 弹回、等本轮收口后补发的那条乐观行
 *  还没落库 —— 补拉快照里必然没有它，必须原样留在转录末尾，否则用户的话在
 *  排队期间凭空消失。 */
function mergeLatestPage(
  prev: AgentMessage[],
  latest: AgentMessage[],
  keepRowId?: string | null,
): AgentMessage[] {
  const latestIds = new Set(latest.map((m) => m.id))
  const kept = keepRowId
    ? prev.filter((m) => m.id === keepRowId && !latestIds.has(m.id))
    : []
  if (latest.length === 0) return kept
  const cutoff = latest[0].created_at
  const older = prev.filter((m) =>
    !m.id.startsWith('temp-') && !latestIds.has(m.id) && m.created_at < cutoff)
  return [...older, ...latest, ...kept]
}

/** Last known context usage for a session. localStorage (not sessionStorage) so
 *  the value survives tab closes and browser restarts; legacy sessionStorage
 *  entries stay readable AND get promoted to localStorage on first read so a
 *  pre-existing value becomes durable without waiting for the next turn. */
function readCachedContextUsage(sessionId: string): ContextUsageData | null {
  try {
    const key = `context-usage:${sessionId}`
    const saved = localStorage.getItem(key) ?? sessionStorage.getItem(key)
    if (!saved) return null
    if (!localStorage.getItem(key)) localStorage.setItem(key, saved)
    return JSON.parse(saved)
  } catch {
    return null
  }
}

/** Pull the persisted context usage out of a session-detail response. The main
 *  route returns the session fields flat (`{...session, messages}`), the clone
 *  route nests them under `session` — accept both, and tolerate a raw JSON
 *  string (older clone responses) so the chip never depends on one shape. */
function readServerContextUsage(res: unknown): ContextUsageData | null {
  if (!res || typeof res !== 'object') return null
  const r = res as { context_usage?: unknown; session?: { context_usage?: unknown } | null }
  const raw = r.context_usage ?? r.session?.context_usage
  let value: unknown = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return null }
  }
  if (!value || typeof value !== 'object') return null
  const usage = value as Partial<ContextUsageData>
  return typeof usage.percentage === 'number' && typeof usage.totalTokens === 'number'
    ? (usage as ContextUsageData)
    : null
}

export interface UseAgentChatApiOverride {
  /** Load session messages. Returns { messages: PaginatedResponse<AgentMessage> }
   *  `anchor`/`before`/`after` = 索引跳转的窗口模式（载入某条前后各一屏）。 */
  getSession?: (id: string, query?: {
    limit?: number; cursor?: string; anchor?: string; before?: number; after?: number
  }) => Promise<{
    session: import('@/lib/agent/types').AgentSession
    messages: import('@/lib/agent/types').PaginatedResponse<import('@/lib/agent/types').AgentMessage>
    turn_count?: number
  }>
  /** Create SSE stream for chat. Returns { reader, abort } */
  chatStream?: (id: string, message: string, opts?: {
    debug?: boolean
    model?: string
    effort?: ComposerEffort
    maxContext?: ComposerContext
    autoCompact?: number | null
    autoCompactPercent?: number | null
    provider?: 'claude' | 'pi'
    subagents?: ChatSubagentRef[]
  }) => import('@/lib/agent/api').AgentSSEConnection
  /** Stop an in-progress chat stream */
  stopChat?: (id: string) => Promise<unknown>
  /** design 38：手动关闭已停止的计划卡（缺省走 api.cancelCompactPlan）。 */
  cancelCompactPlan?: (id: string) => Promise<{
    cancelled: boolean
    message: import('@/lib/agent/types').AgentMessage | null
  }>
  /** 后台等待期追加发送（2026-11-23 用户 #8）：注进服务端同一条 provider
   *  查询。缺省走 api.injectChat。 */
  injectChat?: (id: string, message: string, meta?: ChatSendMeta) => Promise<{ injected: boolean; session_id: string }>
  /** CLI-advertised slash commands for the session (composer `/` menu). */
  getSlashCommands?: (id: string) => Promise<{ commands: string[] }>
  /** Probe whether the session has an in-flight server-side turn (clone chat
   *  stream-resume). When present, the hook auto-resumes on mount: reopening
   *  a dialog that was closed mid-generation shows the growing reply (via
   *  message polling) instead of a dead transcript. Absent (main agent
   *  ChatTab) → behavior is byte-identical to before. */
  checkRunning?: (id: string) => Promise<{
    running: boolean
    partial: boolean
    background_tasks?: api.BackgroundTaskInfo[]
    phase?: api.TurnPhase | null
    /** 会话最后一条消息的落库时间（外部设备的轻量版本号）。 */
    last_message_at?: string | null
  }>
}

/** Rebuild the live timeline from a persisted streaming partial (2026-10-29:
 *  switching away and back mid-turn used to demote the growing reply to a
 *  settled message and leave only「Agent 思考中」until the turn ended). New
 *  partials carry `metadata.timeline` (server-side, arrival order); older rows
 *  fall back to thinking → tools → text. */
function streamTimelineFromPartial(msg: AgentMessage): StreamTimelineItem[] {
  const raw = msg.timeline
  if (raw && raw.length > 0) {
    return raw.map((entry, index): StreamTimelineItem => {
      if (entry.kind === 'tool') return { kind: 'tool', id: entry.id ?? `tool-${index}` }
      if (entry.kind === 'thinking') {
        return { kind: 'thinking', id: `th-${index}`, text: entry.text ?? '', active: false }
      }
      return { kind: 'text', id: `tx-${index}`, text: entry.text ?? '' }
    })
  }
  const items: StreamTimelineItem[] = []
  if (msg.thinking) items.push({ kind: 'thinking', id: 'th-0', text: msg.thinking, active: false })
  for (const tc of msg.tool_calls ?? []) items.push({ kind: 'tool', id: tc.id })
  if (msg.content) items.push({ kind: 'text', id: 'tx-0', text: msg.content })
  return items
}

export function useAgentChat(sessionId: string | null, options?: {
  onTitleUpdate?: (sessionId: string, title: string) => void
  api?: UseAgentChatApiOverride
  /** Silence budget for the SSE transport. Pass a smaller value only for
   *  channels that emit server heartbeats (main chat: 15s). Default 5min. */
  stallMs?: number
  /** Task-thread execution turn landed a [quick-edit] commit. */
  onQuickEditCommit?: (data: {
    sessionId?: string
    taskId?: string
    repo: string
    branch: string
    commit: string
    message: string
  }) => void
}) {
  const [messages, setMessages] = useState<AgentMessage[]>([])
  /** 服务端还有更早的消息没加载（分页游标仍在）。 */
  const [hasMoreMessages, setHasMoreMessages] = useState(false)
  /** 正在向更早翻页（转录顶部显示「加载更早的消息…」）。 */
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false)
  const hasMoreMessagesRef = useRef(false)
  const loadingOlderMessagesRef = useRef(false)
  /** 锚定窗口（对话索引跳到很早的一轮）：只载入该轮前后各一屏，
   *  `has_newer` = 还有更新的没载 —— 此时不能拿「最新一页」去冲掉它，
   *  也不做轮末补拉，直到用户点「回最新」或自己发一条。 */
  const [hasNewerMessages, setHasNewerMessages] = useState(false)
  const anchoredRef = useRef(false)
  /** 服务端给的权威轮数（≡ N 轮）。拿不到（旧服务 / 路由未部署）时保持 null，
   *  界面回退到「已加载窗口内的轮数」。 */
  const [turnTotal, setTurnTotal] = useState<number | null>(null)
  // loadOlderMessages 回调里要读当前最早一条做游标，不进依赖数组。
  const messagesRef = useRef<AgentMessage[]>([])
  messagesRef.current = messages
  const [streaming, setStreaming] = useState(false)
  // Session that actually owns the live stream. The sidebar's「运行中」badge must
  // key off THIS, not the active session: on a switch render `streaming` is still
  // the old session's value while activeSessionId is already the new one, so
  // activeSessionId lit up every task the user clicked (bug 2026-10-29).
  const [streamingSessionId, setStreamingSessionId] = useState<string | null>(null)
  /** Wall-clock start of the CURRENT turn (ms). A live send uses Date.now();
   *  a resumed/tailed turn adopts the trigger user message's created_at so the
   *  composer busy timer keeps counting from the real start instead of
   *  restarting at 0 on every switch-away-and-back (2026-10-29). */
  const [turnStartedAt, setTurnStartedAt] = useState<number | null>(null)
  const [streamContent, setStreamContent] = useState('')
  const [streamThinking, setStreamThinking] = useState('')
  const [isThinking, setIsThinking] = useState(false)
  const [toolCalls, setToolCalls] = useState<ToolCallRecord[]>([])
  // Arrival-ordered timeline for interleaved streaming render (see type above).
  const [streamTimeline, setStreamTimeline] = useState<StreamTimelineItem[]>([])
  const timelineRef = useRef<StreamTimelineItem[]>([])
  const [pendingConfirm, setPendingConfirm] = useState<{
    event_id: string
    type: 'dangerous_command' | 'evolution_major'
    operation: string
    detail: string
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState('')
  /** 正在等的后台任务（provider `background_tasks` 电平）。非空时流尾显示
   *  「后台运行中：<description>」，回合收口/停止/新回合都会清空。 */
  const [backgroundTasks, setBackgroundTasks] = useState<api.BackgroundTaskInfo[]>([])
  /** 回合阶段（2026-11-23 用户 #8，server `turn_phase` / `/running.phase`）：
   *  `background-wait` = 模型空闲、只等后台任务唤醒 → 输入不锁定，可直接说话
   *  （经 /chat/inject 注进同一条 provider 查询，不打断后台）。 */
  const [waitPhase, setWaitPhase] = useState<api.TurnPhase | null>(null)
  /** 引擎交接进行中（handoff_start → handoff_done）：转录里画「整理上下文中」
   *  运行行并流式展示摘要。完成后清空，由同位置的交接卡接替。 */
  const [handoffLive, setHandoffLive] = useState<HandoffLive | null>(null)
  /** Slash commands the CLI advertises for this session (`system:init`). The
   *  set is skills/plugins-dependent, so it cannot be hardcoded in the UI. */
  const [slashCommands, setSlashCommands] = useState<string[]>([])
  // Context window usage breakdown (from SDK getContextUsage via SSE context_usage event).
  // Updated at the start of each assistant turn (after message_start).
  // Persisted in localStorage keyed by sessionId: the server does not store this
  // value, so the cache is the only source on a cold load — it must survive tab
  // closes and browser restarts, not just in-tab reloads (sessionStorage would
  // be wiped by a tab close and the status bar would fall back to ctx --%).
  const [contextUsage, setContextUsageRaw] = useState<ContextUsageData | null>(() => {
    if (!sessionId) return null
    return readCachedContextUsage(sessionId)
  })
  const setContextUsage = useCallback((data: ContextUsageData | null) => {
    setContextUsageRaw(data)
    if (sessionId && data) {
      try { localStorage.setItem(`context-usage:${sessionId}`, JSON.stringify(data)) } catch { /* quota */ }
    } else if (sessionId && !data) {
      try { localStorage.removeItem(`context-usage:${sessionId}`) } catch { /* ignore */ }
    }
  }, [sessionId])
  const { connect, disconnect } = useSSEConnection(options?.stallMs ? { stallMs: options.stallMs } : undefined)
  const streamContentRef = useRef('')
  const streamThinkingRef = useRef('')
  const toolCallsRef = useRef<ToolCallRecord[]>([])
  const streamingRef = useRef(false)
  /** 乐观行 id 序号：同一毫秒连发两条时 `temp-${Date.now()}` 会撞 id，
   *  转录按 id 去重后只画得出一条（用户 #2 的另一种「输入消失」）。 */
  const tempIdSeqRef = useRef(0)
  const nextTempId = () => `temp-${Date.now()}-${++tempIdSeqRef.current}`
  // Track the session that initiated the current stream to prevent cross-session contamination
  const streamingSessionRef = useRef<string | null>(null)
  // 409 弹回的普通发送（消息没落库）→ 尾随的回合收口后自动补发一次。
  // 2026-11-10 用户事故：上一轮还在收尾时发的「起来了吗？」被静默吞掉，只好
  // 再问一遍。steer 有自己的重试环（steerLostRef），不走这里。
  // rowId（2026-11-30 用户）：那条乐观行要留在转录里显示「排队中」，补发时
  // 先撤掉它再走正常发送，避免出现两条一样的消息。
  const pendingSendRef = useRef<{ message: string; opts?: ChatSendOptions; rowId?: string } | null>(null)
  // 已吸收的同步水位：last_message_at 比最新行 created_at 新，不 ACK 会反复补拉。
  const lastSyncedWatermarkRef = useRef<string>('')
  // 已发出但服务端可能还没落库的乐观行：更早的快照不能覆盖它。
  const inflightSendRef = useRef<{ rowId: string; at: string } | null>(null)
  // 后台等待期追加发送（#8）：定义在 sendMessage 之后，409 分支经 ref 调用。
  // optimisticId：调用方已经有一条乐观行（409 弹回的那条）时复用它，不再加一行。
  type InterjectFn = (message: string, opts?: { optimisticId?: string; meta?: ChatSendMeta }) => Promise<boolean>
  const interjectRef = useRef<InterjectFn | null>(null)
  // sendMessage 定义在 resume 轮询之后 —— 轮询退出分支经 ref 补发，避免 TDZ。
  const sendMessageRef = useRef<((message: string, opts?: ChatSendOptions) => Promise<void>) | null>(null)
  // ── Resume-polling state (clone chat stream-resume, "关闭不丢失") ──
  // This hook instance does NOT own the SSE stream — it is tailing a
  // server-side turn that outlived a dialog close (the client aborted the
  // connection, but disconnect ≠ stop on the server). resumeStreaming is
  // exposed for UIs that want a distinct banner; streaming=true is reused so
  // the existing send-guard/input-disable applies automatically.
  const [resumeStreaming, setResumeStreaming] = useState(false)
  const resumePollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const resumeModeRef = useRef(false)
  // startResumePolling 定义在 loadMessages 之后；冷加载探测到「服务端还在跑」
  // 时要立刻接管尾随，经这个 ref 调用（loadMessages 里不能直接引用，TDZ）。
  const startResumePollingRef = useRef<((sid: string) => void) | null>(null)
  // Ref-based callback for title updates (avoids recreating sendMessage on every render)
  const onTitleUpdateRef = useRef(options?.onTitleUpdate)
  onTitleUpdateRef.current = options?.onTitleUpdate
  // Ref-based API overrides (avoids recreating callbacks when overrides change identity)
  const apiOverrideRef = useRef(options?.api)
  apiOverrideRef.current = options?.api
  // Current session for stale-response guards.
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId

  // Abort any in-flight stream when session changes
  useEffect(() => {
    return () => {
      disconnect()
      streamingRef.current = false
      streamingSessionRef.current = null
      // Resume-poll is ref-based so the cleanup can clear it without taking
      // stopResumePolling in the dep array (TDZ-safe; runs only on unmount).
      if (resumePollRef.current) { clearInterval(resumePollRef.current); resumePollRef.current = null }
      resumeModeRef.current = false
    }
  }, [disconnect])

  // When sessionId changes while streaming, abort the old stream.
  // Also restore contextUsage from the cache for the new session (so the
  // status bar shows the last known token count without a fresh message).
  useEffect(() => {
    if (streamingSessionRef.current && streamingSessionRef.current !== sessionId) {
      disconnect()
      setStreaming(false)
      setStreamingSessionId(null)
      setTurnStartedAt(null)
      streamingRef.current = false
      streamingSessionRef.current = null
      // Leaving a session mid-resume → its poll belongs to the past now.
      if (resumePollRef.current) { clearInterval(resumePollRef.current); resumePollRef.current = null }
      resumeModeRef.current = false
      setResumeStreaming(false)
    }
    // Never carry another session's transcript/error into this one. The caller
    // reloads the active session right after the switch.
    setMessages([])
    messagesRef.current = []
    hasMoreMessagesRef.current = false
    setHasMoreMessages(false)
    loadingOlderMessagesRef.current = false
    setLoadingOlderMessages(false)
    // 切会话：锚定窗口/权威轮数都属于上一个会话，不能带到新的。
    anchoredRef.current = false
    setHasNewerMessages(false)
    setTurnTotal(null)
    setError(null)
    pendingSendRef.current = null
    lastSyncedWatermarkRef.current = ''
    inflightSendRef.current = null
    setStatusMessage('')
    setBackgroundTasks([])
    setWaitPhase(null)
    setStreamContent('')
    setStreamThinking('')
    setIsThinking(false)
    setToolCalls([])
    setStreamTimeline([])
    streamContentRef.current = ''
    streamThinkingRef.current = ''
    toolCallsRef.current = []
    timelineRef.current = []
    // Restore contextUsage for the new session (or null if no cached value).
    if (sessionId) {
      setContextUsageRaw(readCachedContextUsage(sessionId))
    } else {
      setContextUsageRaw(null)
    }
    setSlashCommands([])
  }, [sessionId, disconnect])

  // Slash commands are discovered by the CLI per session; repaint the composer
  // menu on a cold open from the server's cache (empty until a turn ran in this
  // server process — the UI then falls back to its known list).
  useEffect(() => {
    if (!sessionId) return
    let fetchCommands: ((id: string) => Promise<{ commands: string[] }>) | undefined
    try {
      // Partial module mocks (tests / clone hosts) may not export this — a
      // missing lookup must not crash the effect; the next init event still
      // repaints the menu.
      fetchCommands = apiOverrideRef.current?.getSlashCommands ?? api.getSessionSlashCommands
    } catch {
      return
    }
    if (!fetchCommands) return
    let alive = true
    fetchCommands(sessionId)
      .then((res) => { if (alive) setSlashCommands(res.commands ?? []) })
      .catch(() => { /* best-effort: the next turn's init event repaints it */ })
    return () => { alive = false }
  }, [sessionId])

  /** Feed a live turn's persisted partial into the streaming UI instead of the
   *  transcript list — the resume path should look exactly like the live block
   *  the user left behind (growing text, in-flow thinking/tool cards). */
  const hydrateFromPartial = useCallback((partial: AgentMessage) => {
    const content = partial.content ?? ''
    // 本地实时流自己就是权威：中途补拉的 partial 受 500ms 节流，通常更短 ——
    // 拿它回填会把已收到的正文吞掉（后半段再不来，收口就成半截）。
    // 尾随他端（resume）没有本地流，这里的 partial 是唯一来源，照常回填。
    if (streamingRef.current && !resumeModeRef.current) return
    const thinking = partial.thinking ?? ''
    const tools = partial.tool_calls ?? []
    const timeline = streamTimelineFromPartial(partial)
    streamContentRef.current = content
    streamThinkingRef.current = thinking
    toolCallsRef.current = tools
    timelineRef.current = timeline
    setStreamContent(content)
    setStreamThinking(thinking)
    setToolCalls(tools)
    setStreamTimeline(timeline)
    setIsThinking(timeline.length > 0 && timeline[timeline.length - 1].kind === 'thinking')
  }, [])

  const loadMessages = useCallback(async (opts?: {
    onlyWhenIdle?: boolean
    /** 只有快照里已经包含这条（本轮刚收尾的助手行）才替换 —— 否则保留本地
     *  实录，避免用比本地还旧的快照把刚生成的内容抹掉。 */
    expectMessageId?: string
    /** 锚定窗口下也强制拉最新一页（「回最新」/ 自己发消息时用）。 */
    force?: boolean
    /** 丢弃已载入的更早历史，只保留最新一页（从锚定窗口回最新时用；
     *  否则 mergeLatestPage 会把锚定窗口里那些更早的行留在顶部）。 */
    reset?: boolean
  }) => {
    if (!sessionId) return
    // 锚定窗口（索引跳到很早的一轮）不该被轮末补拉 / 外部同步拉回最新 ——
    // 那会让用户刚跳过去的历史凭空消失。
    if (anchoredRef.current && !opts?.force) return
    if (opts?.force && anchoredRef.current) {
      anchoredRef.current = false
      setHasNewerMessages(false)
    }
    const requestedSessionId = sessionId
    const getSessionFn = apiOverrideRef.current?.getSession ?? api.getSession
    // One silent retry: a lone rejected fetch (keep-alive RST / tailnet blip)
    // says nothing about the session. 2026-10-30 user bug — answering an
    // AskUserQuestion card re-pulled the transcript, that single fetch failed,
    // and a permanent 「Failed to load messages」 banner sat next to the live
    // question card. 4xx is deterministic, so it skips the retry.
    const fetchSession = async () => {
      try {
        return await getSessionFn(sessionId, { limit: MESSAGE_PAGE_SIZE })
      } catch (err) {
        const status = (err as { status?: number }).status
        if (status && status >= 400 && status < 500) throw err
        await new Promise((resolve) => setTimeout(resolve, 200))
        return getSessionFn(sessionId, { limit: MESSAGE_PAGE_SIZE })
      }
    }
    try {
      const res = await fetchSession()
      // Fast session switches: never let an old response overwrite the new chat.
      if (sessionIdRef.current !== requestedSessionId) return
      // stop 之后的补拉与紧接着的新一轮发送会竞态：新一轮已经开始时，服务端
      // 快照比乐观行旧 —— 覆盖会让用户刚发的提示词从实录里消失。
      if (opts?.onlyWhenIdle && (streamingRef.current || resumeModeRef.current)) return
      const items = res.messages.items
      if (opts?.expectMessageId && !items.some((m) => m.id === opts.expectMessageId)) return
      // 发送前的旧快照会冲掉 temp- 乐观行，而本轮流在跑、探针不再补拉：跳过。
      const inflight = inflightSendRef.current
      if (inflight) {
        const newestAt = items.length > 0 ? items[items.length - 1].created_at : ''
        if (!newestAt || newestAt <= inflight.at) return
      }
      // 记下服务端水位（主路由平铺、clone 路由嵌在 session 下都认）。
      const rawSession = res as unknown as {
        last_message_at?: unknown
        session?: { last_message_at?: unknown } | null
      }
      const serverWatermark = [rawSession.last_message_at, rawSession.session?.last_message_at]
        .find((v): v is string => typeof v === 'string' && v.length > 0)
      const newestItemAt = items.length > 0 ? items[items.length - 1].created_at : ''
      const acked = serverWatermark ?? newestItemAt
      if (acked && acked > lastSyncedWatermarkRef.current) lastSyncedWatermarkRef.current = acked
      // 分页游标：这一页之外还有更早的消息 → 转录顶部允许上翻加载。
      const more = !!(res.messages as { has_more?: boolean }).has_more
      hasMoreMessagesRef.current = more
      setHasMoreMessages(more)
      // 已上翻加载过的历史要留住（轮末补拉 / 切回会话都只拿最新一页）。
      // 等补发的那条乐观行也要留住（它还没落库，见 mergeLatestPage）。
      const applyLatest = (latest: AgentMessage[]) =>
        opts?.reset
          ? setMessages((prev) => (latest.length > 0 ? latest : prev))
          : setMessages((prev) => mergeLatestPage(prev, latest, pendingSendRef.current?.rowId))
      // While tailing a server-side turn, its streaming partial belongs to the
      // live area (metadata.streaming). Rendering it as history made a switch
      // mid-turn collapse the output into a settled message with a lone
      // 「Agent 思考中」underneath (bug 2026-10-29). Stale partials outside a
      // live tail keep rendering as normal rows.
      const partial = (resumeModeRef.current || streamingRef.current)
        ? items.find((m) => m.role === 'assistant' && m.streaming)
        : undefined
      if (partial || resumeModeRef.current || streamingRef.current) {
        // A tailed turn keeps the elapsed timer anchored to its real start:
        // the last user message (incl. an event card for wake turns) is the
        // turn's trigger. Without this the busy timer restarted at 0 on every
        // switch-back (2026-10-29).
        const lastUser = [...items].reverse().find((m) => m.role === 'user')
        const startMs = Date.parse(lastUser?.created_at ?? '')
        if (Number.isFinite(startMs)) setTurnStartedAt((prev) => prev ?? startMs)
      }
      if (partial) {
        hydrateFromPartial(partial)
        applyLatest(items.filter((m) => m !== partial))
      } else if (resumeModeRef.current || streamingRef.current) {
        applyLatest(items)
      } else if (items.some((m) => m.streaming)) {
        // 冷加载碰到 metadata.streaming 残行：不能直接判「本轮被截断」——
        // 切走 / 刷新时本实例没有本地流，但服务端这一轮可能还活着（2026-11-30
        // 用户：明明还在出字，先甩一行红字「（本轮被截断）」，下一段输出到了
        // 又恢复正常）。先问服务端运行态，再决定这行到底是什么：
        const checkFn = apiOverrideRef.current?.checkRunning
        let running: boolean | null = null
        if (checkFn) {
          try { running = (await checkFn(requestedSessionId)).running } catch { running = null }
          if (sessionIdRef.current !== requestedSessionId) return
          // 探测期间本地流起来了（用户又发了消息）：别拿旧快照盖掉乐观行。
          if (streamingRef.current && !resumeModeRef.current) return
        }
        if (resumeModeRef.current) {
          // 探测期间已由别处接上尾随：按 tail 口径落地，partial 下一次 tick 提升。
          applyLatest(items)
        } else if (running === true) {
          // 还在跑：不判截断，行保持 streaming；交给 resume 轮询接管 —— 下一个
          // tick 把 partial 提升进流式区，接着实时输出。
          applyLatest(items)
          startResumePollingRef.current?.(requestedSessionId)
        } else {
          // 不在跑 / 探不到：finalize 可能刚好落在这次快照之后 —— 再取一次快照，
          // 仍是 streaming 的才算真残行（上一次中断 / 进程退出留下的残行，
          // 2026-10-29 口径）。
          let finalItems = items
          if (running === false) {
            try {
              const again = await fetchSession()
              if (sessionIdRef.current !== requestedSessionId) return
              finalItems = again.messages.items
            } catch {
              /* 探针已说不在跑：沿用旧快照，照常落 interrupted */
            }
          }
          applyLatest(finalItems.map((m) => (m.streaming ? { ...m, streaming: false, interrupted: true } : m)))
        }
      } else {
        applyLatest(items)
      }
      // ctx chip source of truth on a cold load: the session row carries the
      // last provider-reported usage, so a refresh / server restart / another
      // browser paints the real percentage instead of `ctx --%` until the next
      // turn. (The localStorage cache above stays as the instant-paint path.)
      // 权威轮数（≡ N 轮）：服务端一次 COUNT，与加载窗口无关。
      const serverTurns = (res as { turn_count?: unknown }).turn_count
      if (typeof serverTurns === 'number') setTurnTotal(serverTurns)
      const serverUsage = readServerContextUsage(res)
      if (serverUsage) setContextUsage(serverUsage)
      // A retry or a later turn's reload succeeding means the banner is stale.
      setError((prev) => (prev === LOAD_MESSAGES_ERROR ? null : prev))
    } catch {
      if (sessionIdRef.current !== requestedSessionId) return
      setError(LOAD_MESSAGES_ERROR)
    }
  }, [sessionId, setContextUsage, hydrateFromPartial])

  /** 上翻一页更早的消息（2026-11-20 用户 #11）。游标 = 当前最早一条的
   *  created_at，服务端取 `created_at < cursor` 并页内正序返回。到最早已无
   *  更早时置 hasMore=false；同秒并列导致整页重复时也收口，避免空转请求。 */
  const loadOlderMessages = useCallback(async () => {
    if (!sessionId || loadingOlderMessagesRef.current || !hasMoreMessagesRef.current) return
    const oldest = messagesRef.current[0]
    if (!oldest) return
    const requestedSessionId = sessionId
    const getSessionFn = apiOverrideRef.current?.getSession ?? api.getSession
    loadingOlderMessagesRef.current = true
    setLoadingOlderMessages(true)
    try {
      const fetchPage = () => getSessionFn(sessionId, {
        limit: MESSAGE_PAGE_SIZE,
        cursor: oldest.created_at,
      })
      let res: Awaited<ReturnType<typeof fetchPage>>
      try {
        res = await fetchPage()
      } catch (err) {
        const status = (err as { status?: number }).status
        if (status && status >= 400 && status < 500) throw err
        await new Promise((resolve) => setTimeout(resolve, 200))
        res = await fetchPage()
      }
      if (sessionIdRef.current !== requestedSessionId) return
      const known = new Set(messagesRef.current.map((m) => m.id))
      const older = res.messages.items.filter((m) => !known.has(m.id))
      if (older.length > 0) {
        setMessages((prev) => {
          const have = new Set(prev.map((m) => m.id))
          const fresh = older.filter((m) => !have.has(m.id))
          return fresh.length > 0 ? [...fresh, ...prev] : prev
        })
      }
      // 空页 / 整页重复 = 游标已到尽头（同秒并列），不再发下一枪。
      const more = !!(res.messages as { has_more?: boolean }).has_more && older.length > 0
      hasMoreMessagesRef.current = more
      setHasMoreMessages(more)
    } catch {
      // 网络抖动：保留 hasMore，用户滚到顶上会再试。
    } finally {
      loadingOlderMessagesRef.current = false
      setLoadingOlderMessages(false)
    }
  }, [sessionId])

  /** 对话索引跳转：以某一轮的消息为锚，只载入它前后各一屏（ANCHOR_PAGE 行）。
   *  10000 轮的会话跳 #3 也是 1 次请求，不顺着游标往回翻 200 页。
   *  载入后进「锚定窗口」：has_newer → UI 给「回最新」，
   *  轮末补拉 / 外部同步在本态下不自作主张。 */
  const loadAround = useCallback(async (messageId: string) => {
    if (!sessionId) return
    const requestedSessionId = sessionId
    const getSessionFn = apiOverrideRef.current?.getSession ?? api.getSession
    try {
      const res = await getSessionFn(sessionId, {
        anchor: messageId, before: ANCHOR_PAGE, after: ANCHOR_PAGE,
      })
      if (sessionIdRef.current !== requestedSessionId) return
      const items = res.messages.items
      if (items.length === 0) return
      const page = res.messages as { has_more?: boolean; has_newer?: boolean }
      const hasOlder = !!page.has_more
      anchoredRef.current = true
      hasMoreMessagesRef.current = hasOlder
      setHasMoreMessages(hasOlder)
      setHasNewerMessages(!!page.has_newer)
      // 锚定窗口不做乐观行/分页合并：它就是服务端给的那一屏。
      setMessages(items)
      messagesRef.current = items
      const serverTurns = (res as unknown as { turn_count?: unknown }).turn_count
      if (typeof serverTurns === 'number') setTurnTotal(serverTurns)
    } catch {
      // 跳转失败：保持当前窗口，用户可再点一次。
    }
  }, [sessionId])

  /** 从锚定窗口回最新一页（转录顶部的「回最新」）。 */
  const backToLatest = useCallback(async () => {
    anchoredRef.current = false
    setHasNewerMessages(false)
    await loadMessages({ force: true, reset: true })
  }, [loadMessages])

  const stopResumePolling = useCallback(() => {
    if (resumePollRef.current) { clearInterval(resumePollRef.current); resumePollRef.current = null }
    resumeModeRef.current = false
    setResumeStreaming(false)
  }, [])

  // "关闭不丢失" stream-resume — tail a server-side turn this instance holds
  // no SSE connection for. The clone chat route persists a growing assistant
  // partial (metadata.streaming) every ~1s, so polling the messages endpoint
  // at 1.5s shows the reply advancing near-real-time; when the probe reports
  // running=false, one last poll brings the finalized row and we exit.
  // Declared BEFORE sendMessage so the 409 branch can reference it.
  const startResumePolling = useCallback((sid: string) => {
    if (resumePollRef.current) return // already tailing
    const checkRunningFn = apiOverrideRef.current?.checkRunning
    if (!checkRunningFn) return

    resumeModeRef.current = true
    setResumeStreaming(true)
    streamingSessionRef.current = sid
    streamingRef.current = true
    setStreaming(true) // reuses the send-guard: input disabled + stop button
    setStreamingSessionId(sid)

    const tick = async () => {
      try {
        await loadMessages()
        const r = await checkRunningFn(sid)
        // 切回会话时补齐「后台运行中」——本实例没有这条 SSE，只能从运行态探测拿。
        if (Array.isArray(r.background_tasks)) setBackgroundTasks(r.background_tasks)
        if (r.phase !== undefined) setWaitPhase(r.phase)
        if (!r.running) {
          // The route finalizes the row BEFORE unregistering the stream, so
          // running=false guarantees the finalized content is on this fetch.
          await loadMessages()
          stopResumePolling()
          setStreaming(false)
          setStreamingSessionId(null)
          setTurnStartedAt(null)
          streamingRef.current = false
          streamingSessionRef.current = null
          setStreamContent('')
          setStreamThinking('')
          setIsThinking(false)
          setToolCalls([])
          setStreamTimeline([])
          timelineRef.current = []
          setStatusMessage('')
          setBackgroundTasks([])
          setWaitPhase(null)
          // 被 409 弹回的发送：会话已真正空闲，补发一次（在飞时 sendMessage
          // 会被 streaming 闸挡住，所以放在清状态之后、下一次 tick 之前）。
          // 先撤掉那条「排队中」乐观行，再走正常发送 —— 不让转录里出现两份。
          const pending = pendingSendRef.current
          pendingSendRef.current = null
          if (pending) {
            if (pending.rowId) {
              setMessages((prev) => prev.filter((m) => m.id !== pending.rowId))
            }
            void sendMessageRef.current?.(pending.message, pending.opts)
          }
        }
      } catch {
        // Transient network hiccup — keep polling; the server turn is alive.
      }
    }
    void tick()
    resumePollRef.current = setInterval(tick, 1500)
  }, [loadMessages, stopResumePolling])
  startResumePollingRef.current = startResumePolling

  // Wake path: a server-originated turn (workflow event → ChatEventBridge)
  // starts without a local SSE. Probe once and tail it when it is live.
  const checkAndResume = useCallback(async (sid: string): Promise<boolean> => {
    const fn = apiOverrideRef.current?.checkRunning
    if (!fn) return false
    if (streamingSessionRef.current === sid) return true
    try {
      const r = await fn(sid)
      if (r.running) {
        startResumePolling(sid)
        return true
      }
    } catch {
      /* server offline — nothing to tail */
    }
    return false
  }, [startResumePolling])

  // On (re)mount / session switch: if a turn is still generating server-side
  // and this instance doesn't own the live stream, resume automatically.
  useEffect(() => {
    if (!sessionId) return
    if (!apiOverrideRef.current?.checkRunning) return
    if (streamingSessionRef.current === sessionId) return // our own live SSE stream
    let alive = true
    apiOverrideRef.current.checkRunning(sessionId)
      .then((r) => { if (alive && r.running) startResumePolling(sessionId) })
      .catch(() => { /* server offline — the normal error path covers it */ })
    return () => { alive = false }
  }, [sessionId, startResumePolling])

  // 2026-12-01 用户：手机对主 chat 发令、回合很快收口，回到桌面要 F5 才看到 ——
  // 本轮 SSE 只在发起设备上，`runningAgents` 的 2s 采样又在收口之后才轮到
  // （快照里已经没它了），桌面转录就停在旧快照。`/running` 带回 last_message_at：
  // 空闲时拿它当轻量版本号，比本地最新一行新就补拉一页；别端还在跑就接上尾随。
  // 后台标签页不轮询，回到前台立刻探一次（与 useRunningAgents 同口径）。
  useEffect(() => {
    if (!sessionId) return
    const fn = apiOverrideRef.current?.checkRunning
    if (!fn) return
    let cancelled = false
    const probe = async () => {
      if (typeof document !== 'undefined' && document.hidden) return
      if (streamingRef.current) return // 本地流 / 尾随中：它自己会补拉
      try {
        const r = await fn(sessionId)
        if (cancelled || streamingRef.current) return
        if (r.running) {
          startResumePolling(sessionId)
          return
        }
        const remote = r.last_message_at
        if (!remote) return
        if (remote <= lastSyncedWatermarkRef.current) return // 已由补拉吸收
        const newest = messagesRef.current.reduce(
          (max, m) => (m.created_at > max ? m.created_at : max), '')
        if (remote <= newest) return
        void loadMessages()
      } catch {
        /* 探针失败 = 服务端不可达，下一拍再试 */
      }
    }
    const timer = window.setInterval(() => void probe(), EXTERNAL_SYNC_POLL_MS)
    const onVisibility = () => { if (!document.hidden) void probe() }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [sessionId, loadMessages, startResumePolling])

  const sendMessage = useCallback(async (message: string, opts?: ChatSendOptions) => {
    if (!sessionId || !message.trim()) return
    // Guard: block if already streaming
    if (streamingRef.current) return

    // Abort any lingering stream from a previous session
    if (streamingSessionRef.current && streamingSessionRef.current !== sessionId) {
      disconnect()
    }

    // Capture the session that owns this stream
    streamingSessionRef.current = sessionId
    steerLostRef.current = false
    // 发新消息 = 不再看旧窗口：锚定态淡出，轮末补拉照旧拉最新一页。
    anchoredRef.current = false
    setHasNewerMessages(false)

    // Optimistic: add user message (preserve original @@syntax for display)
    const userMsg: AgentMessage = {
      id: nextTempId(),
      session_id: sessionId,
      role: 'user',
      content: message,
      created_at: new Date().toISOString(),
      is_summary: false,
      is_compressed: false,
      is_edited: false,
      ...(opts?.meta?.via === 'items' && opts.meta.itemIds && opts.meta.itemIds.length > 0
        ? { via: 'items', items: opts.meta.itemIds }
        : {}),
    }
    setMessages(prev => [...prev, userMsg])
    inflightSendRef.current = { rowId: userMsg.id, at: userMsg.created_at }
    setStreaming(true)
    setStreamingSessionId(sessionId)
    setTurnStartedAt(Date.now())
    streamingRef.current = true
    setStreamContent('')
    setStreamThinking('')
    setIsThinking(false)
    setToolCalls([])
    setError(null)
    setStatusMessage('')
    setBackgroundTasks([])
    setWaitPhase(null)
    setHandoffLive(null)
    // contextUsage: NOT reset here — preserve the last known value so the
    // status bar stays populated between sends (and across dialog reopens).
    // The new value arrives via onContextUsage SSE handler during the stream.
    streamContentRef.current = ''
    streamThinkingRef.current = ''
    toolCallsRef.current = []
    timelineRef.current = []
    setStreamTimeline([])

    const chatStreamFn = apiOverrideRef.current?.chatStream ?? api.chatStream
    const source = chatStreamFn(sessionId, message, {
      model: opts?.model,
      effort: opts?.effort,
      maxContext: opts?.maxContext,
      autoCompact: opts?.autoCompact,
      autoCompactPercent: opts?.autoCompactPercent,
      provider: opts?.provider,
      subagents: opts?.subagents,
      meta: opts?.meta,
    })

    const handlers: SSEHandlers = {
      onContextUsage: (data) => {
        setContextUsage(data)
      },
      // 引擎交接：start 立刻把运行行画出来（摘要要跑几秒，不能让转录干等）；
      // progress 更新已压出的正文；done 换成最终统计卡 + 切引擎分隔线。用 temp-
      // 前缀 —— 轮末 loadMessages 会用服务端持久化的同名行替换，不重复。
      onHandoffStart: (data) => {
        setHandoffLive({ from: data.from, to: data.to, text: '', startedAt: Date.now() })
      },
      onHandoffProgress: (data) => {
        setHandoffLive((prev) => (prev
          ? { ...prev, text: data.text }
          : { from: data.from, to: data.to, text: data.text, startedAt: Date.now() }))
      },
      onHandoffDone: (data) => {
        setHandoffLive(null)
        const at = new Date().toISOString()
        const card: AgentMessage = {
          id: `temp-handoff-${Date.now()}`,
          session_id: sessionId,
          role: 'system',
          content: data.summary,
          created_at: at,
          is_summary: false,
          is_compressed: false,
          is_edited: false,
          displayType: 'handoff',
          handoff: data,
        }
        const divider: AgentMessage = {
          id: `temp-engine-switch-${Date.now() + 1}`,
          session_id: sessionId,
          role: 'system',
          content: `—— 引擎已切至 ${data.to === 'pi' ? 'Pi SDK' : 'Claude SDK'} ——`,
          created_at: at,
          is_summary: false,
          is_compressed: false,
          is_edited: false,
          displayType: 'engine_switch',
        }
        setMessages((prev) => [...prev, card, divider])
      },
      // 自动压缩回执：与交接卡同款的单行 meta 行。先插 temp 行，轮末
      // loadMessages 用服务端持久化的同名行替换（不重复）。
      onAutoCompact: (data) => {
        const card: AgentMessage = {
          id: `temp-auto-compact-${Date.now()}`,
          session_id: sessionId,
          role: 'system',
          content: '',
          created_at: new Date().toISOString(),
          is_summary: false,
          is_compressed: false,
          is_edited: false,
          displayType: 'auto_compact',
          autoCompact: data,
        }
        setMessages((prev) => [...prev, card])
      },
      onSlashCommands: (data) => {
        setSlashCommands(data.commands ?? [])
      },
      onQuickEditCommit: (data) => {
        options?.onQuickEditCommit?.(data)
      },
      onTextDelta: (content) => {
        streamContentRef.current += content
        setStreamContent(streamContentRef.current)
        // Timeline: extend the open text segment, or open a new one when the
        // model switched back from thinking/tool to text.
        const tl = timelineRef.current
        const last = tl[tl.length - 1]
        if (last && last.kind === 'text') {
          tl[tl.length - 1] = { ...last, text: last.text + content }
        } else {
          tl.push({ kind: 'text', id: `tx-${Date.now()}`, text: content })
        }
        setStreamTimeline([...tl])
      },
      onThinkingStart: () => {
        setIsThinking(true)
        // Close any still-active thinking segment, then open a fresh one so
        // alternating think/text phases render as separate cards.
        const tl = timelineRef.current
        for (let i = tl.length - 1; i >= 0; i--) {
          const it = tl[i]
          if (it.kind === 'thinking' && it.active) tl[i] = { ...it, active: false }
        }
        tl.push({ kind: 'thinking', id: `th-${Date.now()}-${tl.length}`, text: '', active: true })
        setStreamTimeline([...tl])
      },
      onThinking: (content) => {
        streamThinkingRef.current += content
        setStreamThinking(streamThinkingRef.current)
        const tl = timelineRef.current
        const last = tl[tl.length - 1]
        if (last && last.kind === 'thinking') {
          tl[tl.length - 1] = { ...last, text: last.text + content, active: true }
        } else {
          // Thinking delta without a start event (provider variance) — open one.
          tl.push({ kind: 'thinking', id: `th-${Date.now()}-${tl.length}`, text: content, active: true })
        }
        setStreamTimeline([...tl])
      },
      onThinkingDone: () => {
        setIsThinking(false)
        const tl = timelineRef.current
        const last = tl[tl.length - 1]
        if (last && last.kind === 'thinking') {
          tl[tl.length - 1] = { ...last, active: false }
          setStreamTimeline([...tl])
        }
      },
      onToolCall: (data) => {
        const isResult = data.type === 'result'
        const id = data.id ?? data.tool_call_id
        const name = data.name ?? data.tool_name
        const now = Date.now()

        // Ref is the source of truth (events arrive sequentially) — compute
        // next OUTSIDE setState so the timeline push happens exactly once per
        // new tool call (a side effect inside a setState updater could double-
        // fire under StrictMode).
        const prev = toolCallsRef.current
        let next: ToolCallRecord[]
        let newId: string | null = null
        if (id) {
          const existing = prev.findIndex(tc => tc.id === id)
          if (existing >= 0) {
            const updated = [...prev]
            updated[existing] = {
              ...updated[existing],
              status: data.status ?? data.type ?? updated[existing].status,
              result: data.result ?? data.content,
              input: data.input ?? updated[existing].input,
              ...(isResult ? { ended_at: now } : {}),
            }
            next = updated
          } else if (isResult) {
            next = prev
          } else {
            newId = id
            next = [...prev, { id, name: name ?? 'unknown', input: data.input, status: data.status ?? data.type ?? 'start', result: data.result, started_at: now }]
          }
        } else if (isResult) {
          next = prev
        } else {
          newId = `tc-${name ?? 'tool'}-${now}`
          next = [...prev, { id: newId, name: name ?? 'unknown', input: data.input, status: data.status ?? data.type ?? 'start', result: data.result, started_at: now }]
        }
        toolCallsRef.current = next
        setToolCalls(next)

        // First sight of this tool call → pin its position in the timeline.
        if (newId) {
          timelineRef.current = [...timelineRef.current, { kind: 'tool', id: newId }]
          setStreamTimeline(timelineRef.current)
        }
      },
      onAskUserQuestion: (data) => {
        // AskUserQuestion 显式标记（interactionSession 拦截后 server 发出）：
        // 保证 toolCalls 里有带 questions input 的记录 —— content_block 事件
        // 缺失/乱序时的唯一兜底。id 命中既有记录则只补 input，不重复建条目。
        const id = data.tool_call_id
        const prev = toolCallsRef.current
        const idx = prev.findIndex((tc) => tc.id === id)
        let next: ToolCallRecord[]
        let newId: string | null = null
        if (idx >= 0) {
          if (prev[idx].input) return
          next = [...prev]
          next[idx] = { ...prev[idx], input: data.questions }
        } else {
          newId = id
          next = [...prev, {
            id, name: 'AskUserQuestion', input: data.questions,
            status: 'start', started_at: Date.now(),
          }]
        }
        toolCallsRef.current = next
        setToolCalls(next)
        if (newId) {
          timelineRef.current = [...timelineRef.current, { kind: 'tool', id: newId }]
          setStreamTimeline(timelineRef.current)
        }
      },
      onPlanMessage: (message) => {
        // design 38：服务端在工具调用 / 检查点 / 自动续跑时落库并同推这一行；
        // 轮末 loadMessages 会用同 id 的行替换，不重复。计划卡从 messages 派生。
        // SSE 行里检查点字段叫 `checkpoint`（与落库 metadata 同名），而 AgentMessage
        // 读的是 `planCheckpoint` —— 不归一化的话流式期间进度不前进（2026-12-19）。
        const normalized = normalizePlanMessage(message as AgentMessage & { checkpoint?: unknown })
        setMessages((prev) => (prev.some((m) => m.id === normalized.id) ? prev : [...prev, normalized]))
      },
      onStatus: (data) => {
        setStatusMessage(data.message)
      },
      onBackgroundTasks: (data) => {
        setBackgroundTasks(Array.isArray(data.tasks) ? data.tasks : [])
      },
      onTurnPhase: (data) => {
        setWaitPhase(data.phase)
      },
      onAssistantContinue: (data) => {
        // 后台任务唤醒的续轮：与上一段正文之间留空行，并新开一个 text 段，
        // 避免直播时两段话粘成一个气泡（2026-11-04）。
        const separator = data?.separator ?? ''
        if (!separator) return
        streamContentRef.current += separator
        setStreamContent(streamContentRef.current)
        timelineRef.current = [
          ...timelineRef.current,
          { kind: 'text', id: `tx-cont-${Date.now()}`, text: separator },
        ]
        setStreamTimeline([...timelineRef.current])
      },
      onConfirm: (data) => {
        setPendingConfirm(data)
      },
      onDone: (data) => {
        // Guard against cross-session contamination: only process if session matches
        if (data.session_id !== streamingSessionRef.current) return
        inflightSendRef.current = null

        const finalToolCalls = toolCallsRef.current.length > 0 ? [...toolCallsRef.current] : undefined
        // Persistable timeline (chronological process for the completed
        // message's collapsible meta) — strip streaming-only fields; 注入行是
        // 用户的话，不是本轮步骤，不写进助手 timeline（2026-12-01）。
        const finalTimeline = persistableTimeline(timelineRef.current)
        const assistantMsg: AgentMessage = {
          id: data.message_id ?? `done-${Date.now()}`,
          session_id: data.session_id,
          role: 'assistant',
          content: streamContentRef.current,
          tool_calls: finalToolCalls,
          thinking: streamThinkingRef.current || undefined,
          timeline: finalTimeline,
          created_at: new Date().toISOString(),
          is_summary: false,
          is_compressed: false,
          is_edited: false,
        }
        // Local slash commands can finish with no displayable text (/clear, an
        // empty /compact). The server sends `done` without a message_id; appending
        // an empty bubble here would be noise — just settle the turn.
        const hasPayload = !!streamContentRef.current || !!streamThinkingRef.current || !!finalToolCalls?.length
        if (hasPayload) setMessages(prev => [...prev, assistantMsg])
        setStreaming(false)
        setStreamingSessionId(null)
        setTurnStartedAt(null)
        streamingRef.current = false
        streamingSessionRef.current = null
        setStreamContent('')
        setStreamThinking('')
        setIsThinking(false)
        setToolCalls([])
        setStreamTimeline([])
        timelineRef.current = []
        setStatusMessage('')
        setBackgroundTasks([])
        setWaitPhase(null)
        setHandoffLive(null)
        // Server-side event cards appended during this turn (task tools:
        // launch proposal / action request / reflection…) never ride the SSE
        // stream — without a re-read the card stays invisible until a manual
        // reload (用户 bug 2026-10-30：作者说「启动决策卡已发」，对话里却只有文字).
        // The server commits the assistant row BEFORE `done`, so this snapshot
        // is the finalized turn. onlyWhenIdle: a prompt sent the instant `done`
        // lands must not be overwritten by the older snapshot.
        void loadMessages({ onlyWhenIdle: true, expectMessageId: data.message_id })
        // Propagate auto-generated session title to sidebar
        if (data.session_title) {
          onTitleUpdateRef.current?.(data.session_id, data.session_title)
        }
      },
      onError: (data) => {
        // 409 from the server concurrency guard — the previous turn is still
        // generating (typical: user closed the dialog mid-stream, reopened,
        // and resent). Don't surface an error: drop the (never-persisted)
        // optimistic send and tail the live turn instead.
        if (data.code === 'STREAM_IN_PROGRESS' && apiOverrideRef.current?.checkRunning) {
          inflightSendRef.current = null // 改由注入 / pendingSend 接管
          // 后台等待期（#8）：这条消息该注进同一条 provider 查询，不是「被弹回」。
          // 本地状态可能过期（刚好错过 turn_phase），服务端 409 的 phase 是权威。
          const details = data.details as { phase?: string } | undefined
          if (details?.phase === 'background-wait' && !steeringRef.current) {
            // 这条乐观行不能先撤：注入失败时它要留在转录里标「排队中」，
            // 等本轮收口后补发（2026-11-30 用户 —— 与上面 generating 分支同口径）。
            // interject 复用这条行，注入成功也不会多出一份。
            const requestedSessionId = sessionId
            void (async () => {
              const injected = await interjectRef.current?.(message, { optimisticId: userMsg.id })
              if (injected) return
              if (sessionIdRef.current !== requestedSessionId) return
              // 注入没成（回合正好开始生成等）：退回「尾随 + 收口补发」。
              pendingSendRef.current = { message, opts, rowId: userMsg.id }
              setMessages((prev) => prev
                .filter((m) => m.id === userMsg.id || !m.id.startsWith('temp-'))
                .map((m) => (m.id === userMsg.id ? { ...m, pendingSend: true } : m)))
              startResumePolling(sessionId)
            })()
            return
          }
          if (steeringRef.current) {
            steerLostRef.current = true
            // steer 重试环会重发这条：撤掉乐观行，别和重发的那条并存。
            setMessages((prev) => prev.filter((m) => !m.id.startsWith('temp-')))
          } else {
            // 普通发送撞上仍在生成/收尾的上一轮：本条从未落库，记下来，等
            // 尾随的回合真正收口后自动补发 —— 否则用户只看到自己的话凭空
            // 消失（2026-11-10 用户：连问两次「起来了吗？」）。
            // 2026-11-30 用户：补发之前这条乐观行**留在转录里标成「排队中」**
            // （此前整条撤掉，排队期间什么都看不到，用户以为消息丢了）。
            pendingSendRef.current = { message, opts, rowId: userMsg.id }
            setMessages((prev) => prev
              .filter((m) => m.id === userMsg.id || !m.id.startsWith('temp-'))
              .map((m) => (m.id === userMsg.id ? { ...m, pendingSend: true } : m)))
          }
          startResumePolling(sessionId)
          return
        }
        inflightSendRef.current = null
        const settleTransportError = (transport: boolean) => {
          setError(data.message)
          setStreaming(false)
          setStreamingSessionId(null)
          setTurnStartedAt(null)
          streamingRef.current = false
          streamingSessionRef.current = null
          setBackgroundTasks([])
          setWaitPhase(null)
          setHandoffLive(null)
          setStatusMessage('')
          // Transport died without a terminal frame: the server may still have
          // finalized a partial row before the socket dropped. Re-read once so a
          // reload-after-crash shows whatever was actually produced (and the
          // persisted error row, when the server survived long enough to write it).
          if (transport) {
            // A failed reload must not replace the more specific transport error
            // with the generic 「Failed to load messages」 banner.
            void loadMessages({ onlyWhenIdle: true }).then(() => {
              setError((prev) => (prev === LOAD_MESSAGES_ERROR ? data.message : prev))
            })
          }
        }
        // 传输层判死（60s 无字节 / 静默 EOF）≠ 回合已死：窗口收进托盘、渲染长
        // 任务都会让浏览器一段时间处理不到帧，而服务端回合照跑。先问服务端真相，
        // 还在跑就转尾随，不拿误报打断用户。
        if (
          (data.code === 'STREAM_EOF' || data.code === 'STREAM_STALL') &&
          apiOverrideRef.current?.checkRunning
        ) {
          const requestedSessionId = sessionId
          apiOverrideRef.current.checkRunning(sessionId)
            .then((r) => {
              if (sessionIdRef.current !== requestedSessionId) return
              if (r.running) {
                startResumePolling(requestedSessionId)
                return
              }
              settleTransportError(true)
            })
            .catch(() => {
              if (sessionIdRef.current !== requestedSessionId) return
              settleTransportError(true)
            })
          return
        }
        settleTransportError(data.code === 'STREAM_EOF' || data.code === 'STREAM_STALL')
      },
    }

    connect(source, handlers)
  }, [sessionId, connect, setContextUsage, startResumePolling, loadMessages])
  sendMessageRef.current = sendMessage

  /** 后台等待期追加发送（2026-11-23 用户 #8）：模型空闲等后台唤醒时，用户的
   *  新指令注进服务端**同一条** provider 查询 —— 不开新回合、不打断后台。
   *  成功 = true（乐观行留在转录里，回答经现有 SSE 继续流）；失败 = false
   *  （自建的那条乐观行撤掉，调用方回退普通发送 / 排队；调用方自带行时不动它）。 */
  const interject = useCallback(async (
    message: string,
    opts?: { optimisticId?: string; meta?: ChatSendMeta },
  ): Promise<boolean> => {
    if (!sessionId || !message.trim()) return false
    const injectFn = apiOverrideRef.current?.injectChat ?? api.injectChat
    // 调用方已有乐观行（409 弹回的那条）时复用它 —— 不再加第二行；失败也
    // 不替调用方撤行（由调用方标「排队中」等收口补发，2026-11-30）。
    const ownRowId = opts?.optimisticId ? null : nextTempId()
    if (ownRowId) {
      setMessages((prev) => [...prev, {
        id: ownRowId,
        session_id: sessionId,
        role: 'user',
        content: message,
        created_at: new Date().toISOString(),
        is_summary: false,
        is_compressed: false,
        is_edited: false,
      }])
    }
    try {
      // meta 一起送：事项投递要靠它落 via/items 并把事项标成 delivered
      // （舱事项 IT-2：以前注入不带 meta，事项永远卡在 todo）。
      const res = await injectFn(sessionId, message, opts?.meta)
      if (!res?.injected) throw new Error('not injected')
      // 直播期把注入行按到达位置画进流里（2026-12-01 用户）：历史区那条乐观
      // 行会被本轮已经很高的直播块顶到视口上方，用户看不到自己的输入。
      // ChatArea 按同一个 id 抑制历史区重复；回合收口 timeline 清空后，历史
      // 重拉自然把行放回它自己的位置。
      if (streamingRef.current) {
        const rowId = ownRowId ?? opts?.optimisticId
        if (rowId) {
          timelineRef.current = [...timelineRef.current, { kind: 'inject', id: rowId, text: message }]
          setStreamTimeline([...timelineRef.current])
        }
      }
      return true
    } catch {
      if (ownRowId) setMessages((prev) => prev.filter((m) => m.id !== ownRowId))
      return false
    }
  }, [sessionId])
  interjectRef.current = interject

  const stopGenerate = useCallback(async () => {
    if (!sessionId) return

    // Wrap in try/finally so partial content is ALWAYS preserved — even if
    // the stop API call fails, the user sees what the agent produced so far.
    try {
      const stopChatFn = apiOverrideRef.current?.stopChat ?? api.stopChat
      await stopChatFn(sessionId)
    } catch {
      // Server-side abort failed (network error, 500, etc.) — that's OK,
      // we still disconnect locally and save the partial message.
    }

    // Resume mode: no local SSE stream and no in-memory partial — the server
    // owns the turn (its route persists the interrupted row on abort). The
    // running poll brings the finalized row back and exits on its own; keep
    // streaming=true so input stays disabled until then.
    if (resumeModeRef.current) return

    disconnect()
    setStreaming(false)
    setStreamingSessionId(null)
    setTurnStartedAt(null)
    streamingRef.current = false
    streamingSessionRef.current = null
    inflightSendRef.current = null

    // Preserve ANY content the agent produced before the abort — text,
    // tool calls, or thinking. Previously only text was saved; tool calls
    // and thinking silently vanished.
    const partialText = streamContentRef.current
    // Mark non-terminal tool calls as 'fail' — otherwise they keep spinning
    // (Loader2 icon) indefinitely because no result event will arrive.
    // Also set `ended_at` so the elapsed timer stops counting.
    const stopNow = Date.now()
    const partialTools = toolCallsRef.current.length > 0
      ? toolCallsRef.current.map((tc) => {
          const terminal = tc.status === 'success' || tc.status === 'result' || tc.status === 'fail'
          return terminal ? tc : { ...tc, status: 'fail' as const, ended_at: stopNow }
        })
      : undefined
    const partialThinking = streamThinkingRef.current || undefined
    const partialTimeline = persistableTimeline(timelineRef.current)

    const hasAnyContent = partialText || partialTools || partialThinking

    if (hasAnyContent) {
      const partialMsg: AgentMessage = {
        id: `partial-${Date.now()}`,
        session_id: sessionId,
        role: 'assistant',
        content: partialText,
        tool_calls: partialTools,
        thinking: partialThinking,
        timeline: partialTimeline,
        created_at: new Date().toISOString(),
        is_summary: false,
        is_compressed: false,
        is_edited: false,
        interrupted: true,
      }
      setMessages(prev => [...prev, partialMsg])
    }

    // Clear streaming state
    setStreamContent('')
    setStreamThinking('')
    setIsThinking(false)
    setToolCalls([])
    setStreamTimeline([])
    timelineRef.current = []
    streamContentRef.current = ''
    streamThinkingRef.current = ''
    toolCallsRef.current = []
    setStatusMessage('')
    setBackgroundTasks([])
    setWaitPhase(null)
    setHandoffLive(null)

    // 中断的这一轮由 server 落成 interrupted 行（stopChat 等 finalize 完成才
    // 返回），这里重拉一遍让实录成为权威：本地的 partial 只是即时回显，服务端
    // 的行到了就整份替换。少了这一步，思考阶段被停（本地还没有任何内容）时这
    // 一轮看起来完全消失；刷新后也看不到「本轮被截断」（2026-10-29 用户 bug）。
    // onlyWhenIdle：用户停完立刻又发新提示词时，别拿旧快照覆盖乐观行。
    void loadMessages({ onlyWhenIdle: true })
  }, [sessionId, disconnect, loadMessages])

  const handleConfirm = useCallback(async (eventId: string, decision: 'accept' | 'reject') => {
    try {
      await api.confirmSafety(eventId, decision)
      setPendingConfirm(null)
    } catch {
      setError('Failed to send confirmation')
    }
  }, [])

  // steer（2026-09-24 TUI 改版）：stopGenerate 只保证本地断流并保存 partial；
  // 服务端回合可能仍在收尾，立刻重发会撞 409 STREAM_IN_PROGRESS（乐观消息
  // 被 resume-polling 吞掉）。有 checkRunning 时轮询到回合真正结束再发。
  const awaitTurnSettled = useCallback(async (sid: string, timeoutMs = 8000) => {
    const checkRunningFn = apiOverrideRef.current?.checkRunning
    if (!checkRunningFn) return
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const r = await checkRunningFn(sid)
        if (!r.running) return
      } catch {
        return // probe 失败 = 服务端不可达，交给 sendMessage 的错误路径
      }
      await new Promise((res) => setTimeout(res, 250))
    }
  }, [])

  // steer 在途标记：stop→重发之间 streaming 有一个 false 谷，UI 侧的 done-flush
  // 队列若在此刻抢发，会吞掉接管消息 —— 消费方用本 ref 让闸。
  const steeringRef = useRef(false)
  // sendMessage 乐观入流标记：本轮若被 STREAM_IN_PROGRESS 吞则置 true，
  // steer 重试环据此重发。
  const steerLostRef = useRef(false)

  const steer = useCallback(async (message: string, opts?: ChatSendOptions) => {
    if (!sessionId || !message.trim()) return
    // 尾随他端回合时本实例没有可掐的本地流：stopGenerate 会真的调服务端
    // stop，把那条回合（连同它的 run_in_background 进程）掐掉，然后这里再
    // return 把消息吞掉 —— 2026-11-10 用户事故（「我直接发送会打断了会话，
    // 又立马被截断」）。没有本地流就什么都不做，消息由 UI 侧改为排队。
    if (resumeModeRef.current) return
    steeringRef.current = true
    try {
      await stopGenerate()
      // 服务端 finalize 与 running 反注册之间可能有一瞬窗口：发送被 409 吞时
      // （onError 走 resume-polling、消息不落库）轮询到停后重发，≤3 次。
      for (let attempt = 0; attempt < 6; attempt++) {
        await awaitTurnSettled(sessionId)
        if (!streamingRef.current) {
          await sendMessage(message, opts)
          await new Promise((res) => setTimeout(res, 800)) // 等 409 判定窗
          if (!steerLostRef.current) return
        } else {
          await new Promise((res) => setTimeout(res, 400)) // resume-polling 尾随旧回合
        }
      }
    } finally {
      steeringRef.current = false
    }
  }, [sessionId, stopGenerate, awaitTurnSettled, sendMessage])

  /** design 38：手动关闭已停止的计划卡。服务端按转录兜底落 `compact_plan_cancel`
   *  行并返回，前端即时追加（derive 立刻隐藏卡片）；下一轮聊天服务端会把
   *  「计划已取消」告诉模型。 */
  const dismissCompactPlan = useCallback(async () => {
    if (!sessionId) return
    const cancelFn = apiOverrideRef.current?.cancelCompactPlan ?? api.cancelCompactPlan
    try {
      const res = await cancelFn(sessionId)
      const row = res?.message ? api.parseMessageMetadata(res.message) : null
      if (row) {
        setMessages((prev) => (prev.some((m) => m.id === row.id) ? prev : [...prev, row]))
      }
    } catch {
      // 网络失败时卡片保留，用户可以重试；不假装已取消（否则模型也不会被告知）。
    }
  }, [sessionId])

  return {
    messages,
    /** 首屏只载最近 MESSAGE_PAGE_SIZE 条；这两个状态驱动转录顶部「上翻加载」。 */
    hasMoreMessages,
    loadingOlderMessages,
    loadOlderMessages,
    /** 索引跳转：载入某条前后各一屏（锚定窗口）。 */
    loadAround,
    /** 锚定窗口 → 回最新一页。 */
    backToLatest,
    /** 锚定窗口下方还有更新的没载（UI 给「回最新」）。 */
    hasNewerMessages,
    /** 服务端权威轮数（≡ N 轮）；null = 接口没给（回退到已加载窗口计数）。 */
    turnTotal,
    streaming,
    /** Session that owns the live stream (null when idle). Sidebars must use
     *  this — not the active session — to paint「运行中」. */
    streamingSessionId,
    /** Real start of the current turn (ms) — busy timers count from here, so a
     *  switch-back mid-turn does not restart the clock. */
    turnStartedAt,
    /** True while tailing a server-side turn after a dialog close
     *  (stream-resume). `streaming` is also true in this mode. */
    resumeStreaming,
    streamContent,
    streamThinking,
    streamTimeline,
    isThinking,
    toolCalls,
    pendingConfirm,
    error,
    statusMessage,
    /** 正在等的后台任务（非空时流尾显示「后台运行中：…」）。 */
    backgroundTasks,
    /** 回合阶段（#8）：`background-wait` = 模型空闲等后台，输入不锁定。 */
    waitPhase,
    /** 引擎交接进行中（非空时转录里画「整理上下文中」并流式展示摘要）。 */
    handoffLive,
    /** Slash commands advertised by the CLI for the active session. */
    slashCommands,
    contextUsage,
    sendMessage,
    stopGenerate,
    steer,
    /** 已停止计划卡的手动关闭（design 38 · 2026-12-19）。 */
    dismissCompactPlan,
    /** 后台等待期追加发送（#8）：不打断后台、不开新回合。 */
    interject,
    /** true 期间（stop→重发谷）UI 不应 flush 排队消息。 */
    steeringRef,
    handleConfirm,
    loadMessages,
    checkAndResume,
  }
}
