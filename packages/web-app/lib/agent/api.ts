import type { SkillSource } from './types'
import type {
  AgentSession, AgentMessage, PaginatedResponse,
  MemoryContent, MemorySearchResult, MemoryLayer,
  CloneInfo, CreateCloneRequest, Experience,
  SkillInfo, EvolutionLogEntry,
  TaskInfo, ScheduledJob, ReportInfo,
  AgentConfig, SafeModeStatus,
  SafetyEvent, DebugLogEntry,
  AgentVersionInfo, VersionListResponse, VersionDiffResponse, RollbackResponse,
  ChatSendMeta,
} from './types'
import type { ComposerContext, ComposerEffort } from './composer-settings'
import { getServerUrl } from '@/lib/server-config'
import { openChatStream } from '@/lib/conn-budget'

/**
 * Parse metadata JSON from a message and extract thinking/tool_calls
 * to top-level properties. The backend stores these as a JSON string
 * in the metadata column: { thinking?: string, tool_calls?: ToolCallRecord[] }
 */
export function parseMessageMetadata(msg: any): AgentMessage {
  // Normalize boolean fields from SQLite (stored as 0/1 integers) to real
  // booleans. Without this, `{0}` could leak into JSX if any code path
  // accidentally renders a numeric field — React renders `0` as visible text.
  const normalized = {
    ...msg,
    is_summary: !!msg.is_summary,
    is_compressed: !!msg.is_compressed,
    is_edited: !!msg.is_edited,
  }
  if (!normalized.metadata || typeof normalized.metadata !== 'string') return normalized
  try {
    const meta = JSON.parse(normalized.metadata)
    return {
      ...normalized,
      thinking: meta.thinking ?? normalized.thinking,
      tool_calls: meta.tool_calls ?? normalized.tool_calls,
      timeline: meta.timeline ?? normalized.timeline,
      interrupted: meta.interrupted ?? normalized.interrupted,
      streaming: meta.streaming ?? normalized.streaming,
      error: meta.error ?? normalized.error,
      displayType: meta.displayType ?? normalized.displayType,
      activity: meta.activity ?? normalized.activity,
      handoff: meta.handoff ?? normalized.handoff,
      autoCompact: meta.autoCompact ?? normalized.autoCompact,
      roleSwitch: meta.role_switch ?? normalized.roleSwitch,
      via: meta.via ?? normalized.via,
      items: meta.items ?? normalized.items,
      plan: meta.plan ?? normalized.plan,
      moa: meta.moa ?? normalized.moa,
      planCheckpoint: meta.checkpoint && typeof meta.checkpoint === 'object'
        ? meta.checkpoint
        : normalized.planCheckpoint,
      checkpoint: typeof meta.checkpoint === 'boolean' ? meta.checkpoint : normalized.checkpoint,
      rewind: meta.rewind ?? normalized.rewind,
    }
  } catch {
    return normalized
  }
}

const BASE = () => `${getServerUrl()}/api/agent`
const AUTH_HEADER = 'Bearer agent'

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE()}${url}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': AUTH_HEADER,
      ...init?.headers,
    },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: { code: 'UNKNOWN', message: res.statusText } }))
    const err = new Error(body.error?.message ?? res.statusText) as Error & {
      code?: string
      status?: number
      details?: unknown
    }
    err.code = body.error?.code
    err.status = res.status
    err.details = body.error?.details
    throw err
  }
  if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T
  return res.json() as Promise<T>
}

// Sessions
export function createSession(opts?: {
  clone_name?: string
  cwd?: string
  workspace_id?: string
  /** 新会话的身份（分身）。未显式挑目录时，服务端把 cwd 落在该分身自己的工作区。 */
  identity_clone?: string
  /** 运行本会话的 agent provider：'claude'（默认）或 'pi'。 */
  provider?: 'claude' | 'pi'
}) {
  return request<AgentSession>('/sessions', { method: 'POST', body: JSON.stringify(opts ?? {}) })
}
export function listSessions(query?: { clone?: string; limit?: number; cursor?: string }) {
  const params = new URLSearchParams()
  if (query?.clone) params.set('clone', query.clone)
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  const qs = params.toString()
  return request<PaginatedResponse<AgentSession>>(`/sessions${qs ? `?${qs}` : ''}`)
}
/** 会话里正在跑的后台任务（provider 的 `background_tasks` 电平）。 */
export interface BackgroundTaskInfo {
  id: string
  description: string
  taskType?: string
}

/** 回合阶段（2026-11-23 用户 #8）：
 *  - generating：模型在生成 / 调工具 —— 输入只能排队或 steer；
 *  - background-wait：模型空闲、只等后台任务唤醒 —— 可以直接继续说话。 */
export type TurnPhase = 'generating' | 'background-wait'

export function getSessionRunning(id: string) {
  return request<{
    running: boolean
    partial: boolean
    background_tasks?: BackgroundTaskInfo[]
    phase?: TurnPhase | null
    /** 本轮真实起点（服务端内存流）。 */
    started_at?: string | null
    /** 会话最后一条消息的落库时间 —— 桌面空闲时拿它当「别的设备说过话」的
     *  轻量版本号（2026-12-01：手机起的回合在 running 采样之间收口就看不到）。 */
    last_message_at?: string | null
  }>(`/sessions/${id}/running`)
}

// ── 后台作业（run_in_background）· 2026-11-24 用户 #1 活动日志 ──────────
/** 后台作业的一条记录：运行中来自电平，已结束来自 task_notification 留档。 */
export interface BackgroundRunInfo {
  id: string
  session_id: string
  task_id: string
  run_id: string | null
  description: string
  task_type: string | null
  status: 'running' | 'completed' | 'failed' | 'stopped'
  summary: string | null
  output_file: string | null
  started_at: string
  ended_at: string | null
  created_at: string
  updated_at: string
}

export function listSessionBackgroundRuns(id: string) {
  return request<{ runs: BackgroundRunInfo[] }>(`/sessions/${id}/background-runs`)
}

export interface BackgroundTaskOutput {
  output: string
  total_bytes: number
  truncated: boolean
  /** live = SDK 实时读取；file = 结束后读 CLI 留下的输出文件末尾。 */
  source: 'live' | 'file'
}

/** 后台作业输出末尾（≤8 KiB）。作业已结束且文件还在时也能读一次。 */
export function getBackgroundOutput(id: string, taskId: string) {
  return request<BackgroundTaskOutput>(
    `/sessions/${id}/background/${encodeURIComponent(taskId)}/output`,
  )
}

/** 单独停一个后台作业（不打断主对话的当前轮）。 */
export function stopBackgroundTask(id: string, taskId: string) {
  return request<{ success: boolean }>(
    `/sessions/${id}/background/${encodeURIComponent(taskId)}/stop`,
    { method: 'POST' },
  )
}

/** 后台等待期的追加输入：注进服务端同一条 provider 查询（不新开回合）。
 *  返回 `injected=false` / 抛 409 时应回退普通发送或排队。 */
export function injectChat(id: string, message: string, meta?: { via?: 'items'; itemIds?: string[] }) {
  return request<{ injected: boolean; session_id: string }>(`/sessions/${id}/chat/inject`, {
    method: 'POST',
    // 事项投递要靠 meta 才能在服务端落 via/items 并把事项标成 delivered
    // （2026-12-04 舱事项 IT-2：以前注入注入不带 meta，事项永远卡在 todo）。
    body: JSON.stringify({ message, ...(meta ? { meta } : {}) }),
  })
}
/** Slash commands the CLI advertised for this session (empty until a turn ran). */
export function getSessionSlashCommands(id: string) {
  return request<{ commands: string[] }>(`/sessions/${id}/slash-commands`)
}

// ── /rewind 回溯（2026-12-02）────────────────────────────────────────
// 只换 provider 上下文指针：消息行 / 账本 / 文件都不动。
export function rewindSession(id: string, messageId: string) {
  return request<{
    success: boolean
    session_id: string
    markerId: string
    targetMessageId: string
    prevProviderSessionId: string | null
    forkProviderSessionId: string
  }>(`/sessions/${id}/rewind`, {
    method: 'POST',
    body: JSON.stringify({ messageId }),
  })
}

export function undoRewind(id: string, markerId: string) {
  return request<{ success: boolean; session_id: string }>(
    `/sessions/${id}/rewind/${encodeURIComponent(markerId)}/undo`,
    { method: 'POST' },
  )
}
export interface RunningAgentSession {
  id: string
  title: string
  clone_name: string | null
  session_type: string
  started_at: string
  stream_count: number
  /** 归属舱（写一次不跨舱；舱外会话为 null）。时空隧道按它标「运行中」。 */
  cabin_id?: string | null
  /** 非空 = 这轮在等后台任务（chip 上显示「后台：在跑什么」）。 */
  background_tasks?: BackgroundTaskInfo[]
  /** 这一流当前阶段；多流时任一 generating 即 generating。老服务端没有该字段。 */
  phase?: TurnPhase
}
export function listRunningSessions(limit = 50, signal?: AbortSignal) {
  return request<{ items: RunningAgentSession[] }>(`/sessions/running?limit=${limit}`, { signal })
}

// ── Subagents（作业坞「子代理」，2026-11-04）───────────────────────────
// 主 Agent 通过 Agent 工具派生的子代理作业。运行中 / 已完成都返回；
// 详情端点多一个 steps（与 chat 工具时间线同形的日志块）。
export interface SubagentLogBlock {
  kind: 'text' | 'thinking' | 'tool_use' | 'tool_result'
  text?: string
  toolName?: string
  toolUseId?: string
  input?: unknown
  content?: string
  isError?: boolean
}

export interface SubagentArtifact {
  /** 绝对路径。 */
  path: string
  bytes?: number
}

export interface SubagentRunSummary {
  id: string
  session_id: string
  parent_tool_use_id: string | null
  agent_type: string | null
  description: string | null
  prompt: string | null
  status: 'running' | 'completed' | 'failed' | 'killed' | string
  started_at: string
  ended_at: string | null
  summary: string | null
  model: string | null
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  tool_uses: number
  duration_ms: number | null
  step_count: number
  /** MoA 专家产物（命令行里给的是绝对路径）；原生子代理为空数组。 */
  artifacts: SubagentArtifact[]
  /** 读时派生（不入库）：USD 估算费用；null = 无用量 / 未配价。 */
  cost_usd: number | null
  /** 1 = 模型已配价；0 = 未定价（formatCost 渲染「—」）。 */
  cost_complete: number
}

export interface SubagentRunDetail extends SubagentRunSummary {
  steps?: SubagentLogBlock[]
}

export function listSessionSubagents(id: string) {
  return request<{ runs: SubagentRunSummary[] }>(`/sessions/${id}/subagents`)
}

export function getSessionSubagent(id: string, agentId: string) {
  return request<{ run: SubagentRunDetail }>(
    `/sessions/${id}/subagents/${encodeURIComponent(agentId)}`,
  )
}

/**
 * 只停本次 MoA（2026-12-06）：异步 run 不再跟主轮停止绑定。运行卡 / 右栏
 * 活动详情里的「停止」调用；专家走 aborted 收口，已写产物保留。
 */
export function cancelMoaRun(sessionId: string, runId: string) {
  return request<{ success: boolean; runId: string; status: string }>(
    `/sessions/${sessionId}/moa/${encodeURIComponent(runId)}/cancel`,
    { method: 'POST' },
  )
}

/**
 * 运行中的工作流执行（header 右上角指示）。
 *
 * 与 RunningAgentSession 的分工：那边是 chat 的内存生成流；这边是 executions
 * 表的顶层 running 行 —— 工作流 Agent 节点不注册 chat 流，只有这里能看见。
 */
export interface RunningExecution {
  id: string
  workspaceId: string
  /** 人看的名字：任务名 → 工作流名 → ref。 */
  title: string
  workflowRef: string
  workflowName: string
  taskId: string | null
  taskName: string | null
  phaseIndex: number | null
  roundIndex: number | null
  status: string
  startedAt: string | null
}

export function listRunningExecutions(limit = 50) {
  return request<{ runs: RunningExecution[] }>(`/executions/running?limit=${limit}`)
}
/** Session detail. The server spreads the session row at the top level and adds
 *  `messages` (it does NOT wrap them in `{ session, messages }`). */
export function getSession(id: string, query?: {
  limit?: number; cursor?: string; anchor?: string; before?: number; after?: number
}) {
  const params = new URLSearchParams()
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  if (query?.anchor) params.set('anchor', query.anchor)
  if (query?.before) params.set('before', String(query.before))
  if (query?.after) params.set('after', String(query.after))
  const qs = params.toString()
  return request<AgentSession & { messages: PaginatedResponse<AgentMessage>; turn_count?: number }>(
    `/sessions/${id}${qs ? `?${qs}` : ''}`,
  ).then((raw) => ({
    ...raw,
    messages: {
      ...raw.messages,
      items: (raw.messages.items ?? []).map(parseMessageMetadata),
    },
  }))
}
/** 对话索引（≡ N 轮）的一页。`total` 是全量 COUNT（与已加载窗口无关），
 *  `no` 是服务端算好的稳定轮次编号（#1 = 最早的真人输入）。 */
export interface SessionTurnItem {
  id: string
  no: number
  text: string
  created_at: string
}
export interface SessionTurnsPage {
  total: number
  has_more: boolean
  items: SessionTurnItem[]
}

/** GET /sessions/:id/turns —— 最新在前，游标 = (created_at, id) 复合。 */
export function listSessionTurns(id: string, query?: { limit?: number; cursor?: string; cursorId?: string }) {
  const params = new URLSearchParams()
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  if (query?.cursorId) params.set('cursorId', query.cursorId)
  const qs = params.toString()
  return request<SessionTurnsPage>(`/sessions/${id}/turns${qs ? `?${qs}` : ''}`)
}

export function updateSession(id: string, data: { title: string }) {
  // 服务端会话路由是 PUT /sessions/:id（packages/server/src/routes/agent/sessions.ts）；
  // 这里曾写成 PATCH，Hono 无匹配路由直接 404 —— 重命名看起来「没反应」。
  return request<void>(`/sessions/${id}`, { method: 'PUT', body: JSON.stringify(data) })
}

/**
 * 记录人对决策卡的选择（启动方式 / 动作请求 / 反思条目）。
 * 服务端把 decision 写进该条消息的 metadata.activity —— 卡片据此渲染
 * 「所选按钮高亮 + 其余只读」，刷新后仍保持。
 */
export function recordCardDecision(
  messageId: string,
  body: { actionId: string; label?: string; entryId?: string },
) {
  return request<{ ok: boolean; activity: Record<string, unknown> }>(
    `/messages/${encodeURIComponent(messageId)}/decision`,
    { method: 'POST', body: JSON.stringify(body) },
  )
}
export function deleteSession(id: string) {
  return request<void>(`/sessions/${id}`, { method: 'DELETE' })
}
export function stopChat(id: string) {
  return request<void>(`/sessions/${id}/stop`, { method: 'POST' })
}

/** design 38 · 手动关闭输入框上方的计划卡（只对已停止/未收口的计划有意义）。
 *  服务端按转录兜底落一行 `compact_plan_cancel`，返回该行供前端即时追加；
 *  下一轮聊天会据此提醒模型「计划已取消」。 */
export function cancelCompactPlan(id: string) {
  return request<{ cancelled: boolean; message: AgentMessage | null }>(
    `/sessions/${id}/compact-plan/cancel`,
    { method: 'POST' },
  )
}

// Session identity (role switch). The role card is delivered on the next chat
// turn; system prompt/tools stay frozen. v59: identities are clones — `expert`
// only resolves for legacy rows (agency era).
export interface SessionRoleClone {
  id: string
  display_name: string
  type: 'built-in' | 'user'
  skills: string[]
  memory_scope: 'shared' | 'isolated'
  status: 'active' | 'idle' | 'executing'
}

export interface SessionRoleState {
  session_id: string
  active_expert: string | null
  active_kind: 'expert' | 'clone'
  expert: { id: string; name: string; label: string; desc: string } | null
  clone: SessionRoleClone | null
  revision: number
  delivered_revision: number
}

export function getSessionRole(id: string) {
  return request<SessionRoleState>(`/sessions/${id}/role`)
}

export function setSessionRole(id: string, expert: string | null) {
  return request<SessionRoleState>(`/sessions/${id}/role`, {
    method: 'PUT',
    body: JSON.stringify({ expert }),
  })
}

// Chat SSE (POST + ReadableStream, compatible with contract POST method)
export interface AgentSSEConnection {
  reader: ReadableStreamDefaultReader<Uint8Array>
  abort: () => void
}

export function chatStream(id: string, message: string, opts?: {
  debug?: boolean
  model?: string
  effort?: ComposerEffort
  maxContext?: ComposerContext
  /** Claude：自动压缩点绝对值（200K–800K）；null = 跟随默认。 */
  autoCompact?: number | null
  /** Pi：自动压缩点窗口百分比（20–80）；null = 跟随默认。 */
  autoCompactPercent?: number | null
  /** 本轮选择的引擎。与会话当前 provider 不同 → 服务端先做交接摘要再切。 */
  provider?: 'claude' | 'pi'
  subagents?: Array<{ id: string; label?: string }>
  /** 事项投递（2026-11-24）：来源 + itemIds；服务端写进 user message metadata。 */
  meta?: ChatSendMeta
}): AgentSSEConnection {
  const abortCtrl = new AbortController()
  const url = `${BASE()}/sessions/${id}/chat`
  const body = JSON.stringify({
    message,
    debug: opts?.debug,
    session_id: id,
    ...(opts?.model ? { model: opts.model } : {}),
    ...(opts?.effort ? { effort: opts.effort } : {}),
    ...(opts?.provider ? { provider: opts.provider } : {}),
    ...(opts?.subagents && opts.subagents.length > 0 ? { subagents: opts.subagents } : {}),
    ...(opts?.maxContext ? { maxContext: opts.maxContext } : {}),
    // 显式带上「有没有设置」：null = 跟随默认（服务端要清掉本会话记住的值），
    // 缺省字段 = 内部唤醒轮，沿用上一次选择。
    ...(opts && 'autoCompact' in opts ? { autoCompact: opts.autoCompact ?? null } : {}),
    ...(opts && 'autoCompactPercent' in opts ? { autoCompactPercent: opts.autoCompactPercent ?? null } : {}),
    ...(opts?.meta?.via === 'items' && opts.meta.itemIds && opts.meta.itemIds.length > 0
      ? { meta: { via: 'items', itemIds: opts.meta.itemIds } }
      : {}),
  })

  const streamPromise = fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': AUTH_HEADER },
    body,
    signal: abortCtrl.signal,
  })

  // 这条 POST 流占住一条 HTTP/1.1 连接直到收尾，计入长连接预算（SSE 会让位）。
  const release = openChatStream()

  // Create a readable stream that wraps the fetch response
  const readable = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const response = await streamPromise
        if (!response.ok || !response.body) {
          // Surface the server's structured error (409 STREAM_IN_PROGRESS from
          // the concurrency guard, with details.phase) — the hook branches on
          // it: background-wait → inject, generating → tail/queue.
          let code: string | undefined
          let details: unknown
          let message = `SSE connection failed: ${response.status}`
          if (!response.ok) {
            try {
              const errBody = await response.json()
              if (errBody?.error?.code) code = errBody.error.code
              if (errBody?.error?.message) message = errBody.error.message
              if (errBody?.error?.details) details = errBody.error.details
            } catch { /* non-JSON error body — keep generic message */ }
          }
          controller.error(Object.assign(new Error(message), {
            code, status: response.status, details,
          }))
          return
        }
        const reader = response.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          controller.enqueue(value)
        }
        controller.close()
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          controller.error(err)
        }
      } finally {
        release()
      }
    },
    cancel() {
      release()
      abortCtrl.abort()
    },
  })

  return {
    reader: readable.getReader(),
    abort: () => {
      release()
      abortCtrl.abort()
    },
  }
}

// Memory
export function getMemory(layer: MemoryLayer, query?: { clone?: string; date?: string }) {
  const params = new URLSearchParams()
  if (query?.clone) params.set('clone', query.clone)
  if (query?.date) params.set('date', query.date)
  const qs = params.toString()
  return request<MemoryContent | MemoryContent[]>(`/memory/${layer}${qs ? `?${qs}` : ''}`)
}
export function addMemory(data: { layer: MemoryLayer; content: string; clone_name?: string; expected_last_modified?: string }) {
  return request<{ ok: boolean; token_count: number }>('/memory', { method: 'POST', body: JSON.stringify(data) })
}
export function searchMemory(q: string, limit?: number) {
  const params = new URLSearchParams({ q })
  if (limit) params.set('limit', String(limit))
  return request<{ results: MemorySearchResult[]; degraded: boolean }>(`/memory/search?${params}`)
}
export function refineMemory() {
  return request<{
    ok: boolean; refined: string; before_tokens: number; after_tokens: number;
    backup_path: string; saved_tokens: number
  }>('/memory/refine', { method: 'POST' })
}

// ── Main Agent files (~/.octopus/agent) ─────────────────────────────
export function listMainAgentFiles(query?: { path?: string; recursive?: boolean }) {
  const params = new URLSearchParams()
  if (query?.path) params.set('path', query.path)
  if (query?.recursive) params.set('recursive', 'true')
  const qs = params.toString()
  return request<{ files: import('./types').MainAgentFileInfo[]; path: string }>(
    `/files${qs ? `?${qs}` : ''}`,
  )
}
export function getMainAgentFile(filePath: string) {
  return request<{
    path: string
    content: string
    size: number
    modified: string
    readonly: boolean
  }>(`/files/${encodeURIComponent(filePath)}`)
}
export function updateMainAgentFile(filePath: string, content: string) {
  return request<{ ok: true; path: string }>(`/files/${encodeURIComponent(filePath)}`, {
    method: 'PUT',
    body: JSON.stringify({ content }),
  })
}

// Clones (unified API at /api/clones)
const CLONE_BASE = () => `${getServerUrl()}/api/clones`

async function cloneRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${CLONE_BASE()}${url}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': AUTH_HEADER,
      ...init?.headers,
    },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: { code: 'UNKNOWN', message: res.statusText } }))
    const err = new Error(body.error?.message ?? res.statusText) as Error & { code?: string; status?: number }
    err.code = body.error?.code
    err.status = res.status
    throw err
  }
  if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T
  return res.json() as Promise<T>
}

export function createClone(data: CreateCloneRequest) {
  return cloneRequest<CloneInfo>('', { method: 'POST', body: JSON.stringify(data) })
}
export function listClones() {
  return cloneRequest<{ clones: CloneInfo[]; total: number }>('')
}
export function deleteClone(name: string) {
  return cloneRequest<{ ok: true }>(`/${name}`, { method: 'DELETE' })
}
/** 更新分身可编辑设置（显示名 / 记忆范围 / 技能）。人格走 persona.md 文件编辑。 */
export function updateCloneSettings(
  name: string,
  patch: { display_name?: string; memory_scope?: 'shared' | 'isolated'; skills?: string[] },
) {
  return cloneRequest<{ clone: CloneInfo }>(`/${name}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}
export function getCloneFile(name: string, filePath: string) {
  return cloneRequest<{ content: string; path: string; size: number; readonly: boolean }>(`/${name}/files/${encodeURIComponent(filePath)}`)
}
export function updateCloneFile(name: string, filePath: string, data: { content: string }) {
  return cloneRequest<{ ok: true }>(`/${name}/files/${encodeURIComponent(filePath)}`, {
    method: 'PUT', body: JSON.stringify(data),
  })
}
export function listCloneFiles(name: string, recursive?: boolean) {
  const qs = recursive ? '?recursive=true' : ''
  return cloneRequest<{ files: import('./types').FileInfo[] }>(`/${name}/files${qs}`)
}
export function createCloneDirectory(name: string, dirPath: string) {
  return cloneRequest<{ success: boolean }>(`/${name}/files/${encodeURIComponent(dirPath)}`, {
    method: 'POST', body: JSON.stringify({ type: 'directory' }),
  })
}
export function deleteCloneFile(name: string, filePath: string) {
  return cloneRequest<{ success: boolean }>(`/${name}/files/${encodeURIComponent(filePath)}`, {
    method: 'DELETE',
  })
}

// ── Clone Session & Chat (scoped to /api/clones/:name/sessions) ─────

export function createCloneSession(cloneName: string, body?: { title?: string; scope_id?: string }) {
  return cloneRequest<AgentSession>(`/${cloneName}/sessions`, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  })
}

export function listCloneSessions(cloneName: string, query?: { limit?: number; cursor?: string }) {
  const params = new URLSearchParams()
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  const qs = params.toString()
  return cloneRequest<{ sessions: AgentSession[]; has_more: boolean; next_cursor: string | null }>(
    `/${cloneName}/sessions${qs ? `?${qs}` : ''}`
  )
}

export function getCloneSession(cloneName: string, sessionId: string, query?: { limit?: number; cursor?: string }) {
  const params = new URLSearchParams()
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  const qs = params.toString()
  // Normalize response to match main agent format: { session, messages: { items: [...] } }
  return cloneRequest<{ session: AgentSession; messages: PaginatedResponse<AgentMessage>; has_more: boolean }>(
    `/${cloneName}/sessions/${sessionId}${qs ? `?${qs}` : ''}`
  ).then(raw => {
    const msgs = Array.isArray(raw.messages) ? raw.messages : (raw.messages as any).items ?? []
    // Parse metadata JSON string → extract thinking/tool_calls to top-level props
    const parsed = msgs.map(parseMessageMetadata)
    return {
      ...raw,
      messages: { items: parsed, has_more: raw.has_more ?? false, next_cursor: null, total: parsed.length },
    }
  })
}

/** Probe whether a clone session has an in-flight server-side turn
 *  (stream-resume: reopening a dialog after close asks this, then polls
 *  messages while `running` is true). `partial` = a streaming assistant row
 *  exists in the DB (survives server restarts; running does not). */
export function getCloneSessionRunning(cloneName: string, sessionId: string) {
  return cloneRequest<{ running: boolean; partial: boolean }>(
    `/${cloneName}/sessions/${sessionId}/running`,
  )
}

export function cloneChatStream(
  cloneName: string,
  sessionId: string,
  message: string,
  opts?: {
    model?: string
    effort?: ComposerEffort
    maxContext?: ComposerContext
    autoCompact?: number
    autoCompactPercent?: number
    subagents?: Array<{ id: string; label?: string }>
  },
): AgentSSEConnection {
  const abortCtrl = new AbortController()
  const url = `${CLONE_BASE()}/${cloneName}/sessions/${sessionId}/chat`
  const body = JSON.stringify({
    message,
    ...(opts?.model ? { model: opts.model } : {}),
    ...(opts?.effort ? { effort: opts.effort } : {}),
    ...(opts?.maxContext ? { maxContext: opts.maxContext } : {}),
    // 显式带上「有没有设置」：null = 跟随默认（服务端要清掉本会话记住的值），
    // 缺省字段 = 内部唤醒轮，沿用上一次选择。
    ...(opts && 'autoCompact' in opts ? { autoCompact: opts.autoCompact ?? null } : {}),
    ...(opts && 'autoCompactPercent' in opts ? { autoCompactPercent: opts.autoCompactPercent ?? null } : {}),
    ...(opts?.subagents && opts.subagents.length > 0 ? { subagents: opts.subagents } : {}),
  })

  const streamPromise = fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': AUTH_HEADER },
    body,
    signal: abortCtrl.signal,
  })

  const release = openChatStream()

  const readable = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      try {
        const response = await streamPromise
        if (!response.ok || !response.body) {
          // Surface the server's structured error (e.g. 409 STREAM_IN_PROGRESS
          // from the concurrency guard) — without this the code is lost and
          // the client can't tell a bounced send from a transport failure.
          let code: string | undefined
          let message = `SSE connection failed: ${response.status}`
          if (!response.ok) {
            try {
              const errBody = await response.json()
              if (errBody?.error?.code) code = errBody.error.code
              if (errBody?.error?.message) message = errBody.error.message
            } catch { /* non-JSON error body — keep generic message */ }
          }
          ctrl.error(Object.assign(new Error(message), { code, status: response.status }))
          return
        }
        const reader = response.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          ctrl.enqueue(value)
        }
        ctrl.close()
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          ctrl.error(err)
        }
      } finally {
        release()
      }
    },
    cancel() {
      release()
      abortCtrl.abort()
    },
  })

  return {
    reader: readable.getReader(),
    abort: () => {
      release()
      abortCtrl.abort()
    },
  }
}

export function stopCloneChat(cloneName: string, sessionId: string) {
  return cloneRequest<{ success: boolean }>(`/${cloneName}/sessions/${sessionId}/stop`, {
    method: 'POST',
  })
}

// Clone-session expert identity (task-author chat etc.).
export function getCloneSessionRole(cloneName: string, sessionId: string) {
  return cloneRequest<SessionRoleState>(`/${cloneName}/sessions/${sessionId}/role`)
}

export function setCloneSessionRole(cloneName: string, sessionId: string, expert: string | null) {
  return cloneRequest<SessionRoleState>(`/${cloneName}/sessions/${sessionId}/role`, {
    method: 'PUT',
    body: JSON.stringify({ expert }),
  })
}

// ── 票08 · 草稿期会话全史只读回放取数 ────────────────────────────────
//
// 与草稿工作台（authoring-workspace）完全同源：同一端点
// GET /api/clones/task-author/sessions/:id，同一 parseMessageMetadata ——
// metadata JSON（thinking/tool_calls/timeline/interrupted）解出后，回放的
// 折叠 meta 形制与草稿侧逐字一致。服务端零新端点。
//
// 翻页纪律：该端点的游标参数名是 `before`（按 created_at 向**更早**走；页内
// items 正序），既有的 getCloneSession 包装只传 `cursor` —— 服务端不认，
// 全量取数必须像这里一样自持翻页。
//
// 上限纪律（票面「如无分页截断则取全量注上限并留注释」的落地）：
// 逐页翻到尽头；累计达 SESSION_REPLAY_MAX 即止，truncated=true —— 装载的
// 是**最近**的 ≤MAX 条（回放面挂截断标注如实说明），超长会话渲染不崩。
// 服务端 `created_at <` 严格比较在「同秒消息」理论上可漏 —— 这是该端点
// 既有的游标语义（草稿工作台同受），本函数不改写、不另造。
// guard 圈数兜底：同秒并列导致 next_cursor 不前进时限 64 页（12800 行）断流。
export const SESSION_REPLAY_PAGE = 200
export const SESSION_REPLAY_MAX = 1000

export interface AuthorSessionReplay {
  items: AgentMessage[]
  /** true = 已达上限：更早的消息未纳入回放（装载的是最近 SESSION_REPLAY_MAX 条）。 */
  truncated: boolean
}

export async function getAuthorSessionReplay(sessionId: string): Promise<AuthorSessionReplay> {
  const cloneName = 'task-author'
  let before: string | null = null
  const pages: AgentMessage[][] = []
  let total = 0
  let truncated = false
  for (let guard = 0; guard < 64; guard++) {
    const params = new URLSearchParams({ limit: String(SESSION_REPLAY_PAGE) })
    if (before) params.set('before', before)
    const raw = await cloneRequest<{
      messages: unknown[] | { items?: unknown[] }
      has_more?: boolean
      next_cursor?: string | null
    }>(`/${cloneName}/sessions/${sessionId}?${params.toString()}`)
    const rows = Array.isArray(raw.messages) ? raw.messages : raw.messages.items ?? []
    // 页页向更早 → 新页压到头部，flat 后整体 created_at 正序（到达序回放）。
    pages.unshift(rows.map(parseMessageMetadata))
    total += rows.length
    before = raw.next_cursor ?? null
    if (!raw.has_more || !before) break
    if (total >= SESSION_REPLAY_MAX) { truncated = true; break }
  }
  const items = pages.flat()
  return {
    items: truncated ? items.slice(Math.max(0, items.length - SESSION_REPLAY_MAX)) : items,
    truncated,
  }
}

export function mergeClone(name: string) {
  return request<{ ok: boolean; archived_lessons: number; clone_removed: boolean }>(`/clones/${name}/merge`, { method: 'POST' })
}

// Skills
export function listSkills() {
  return request<{ skills?: SkillInfo[]; items?: SkillInfo[] }>('/skills')
}

// MCP catalog（＋面板「MCP」类别，只读元数据）
export interface McpToolMeta {
  name: string
  description: string
}
export interface McpServerMeta {
  server: string
  label: string
  description: string
  when: string
  tools: McpToolMeta[]
}
export function listMcpServers() {
  return request<{ servers?: McpServerMeta[] }>('/mcp/servers')
}
export function getSkill(name: string) {
  return request<{ name: string; source: SkillSource; content: string; token_count: number; last_modified: string | null }>(`/skills/${name}`)
}
export function getSkillDiff(name: string) {
  return request<{ has_diff: boolean; diff: string | null; local_version: string | null; builtin_version: string | null }>(`/skills/${name}/diff-builtin`)
}
export function saveSkill(name: string, content: string) {
  return request<{ ok: boolean; token_count: number }>(`/skills/${name}`, {
    method: 'PUT', body: JSON.stringify({ content }),
  })
}
export function revertToBuiltin(name: string) {
  return request<{ ok: boolean; reverted_to: string; backup_created: string }>(`/skills/${name}/local`, { method: 'DELETE' })
}

// Evolution
export function getChangelog(query?: { skill?: string; limit?: number; cursor?: string }) {
  const params = new URLSearchParams()
  if (query?.skill) params.set('skill', query.skill)
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  const qs = params.toString()
  return request<PaginatedResponse<EvolutionLogEntry>>(`/evolution/changelog${qs ? `?${qs}` : ''}`)
}
export function getExperiences(query?: { skill?: string; q?: string }) {
  const params = new URLSearchParams()
  if (query?.skill) params.set('skill', query.skill)
  if (query?.q) params.set('q', query.q)
  const qs = params.toString()
  return request<{ experiences?: Experience[]; items?: Experience[] }>(`/evolution/experiences${qs ? `?${qs}` : ''}`)
}
export function rollbackEvolution(id: number) {
  return request<{ ok: boolean; rolled_back_skill: string; new_changelog_id: number }>(`/evolution/rollback/${id}`, { method: 'POST' })
}

// Tasks
export function getTasks(history = false) {
  return request<{ active: TaskInfo[]; scheduled: ScheduledJob[] }>(`/tasks${history ? '?history=true' : ''}`)
}
export function cancelTask(id: string) {
  return request<{ ok: boolean }>(`/tasks/${id}/cancel`, { method: 'POST' })
}
export function getReports(query?: { task?: string; date?: string; q?: string; limit?: number; cursor?: string }) {
  const params = new URLSearchParams()
  if (query?.task) params.set('task', query.task)
  if (query?.date) params.set('date', query.date)
  if (query?.q) params.set('q', query.q)
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  const qs = params.toString()
  return request<PaginatedResponse<ReportInfo>>(`/tasks/reports${qs ? `?${qs}` : ''}`)
}
export function getReport(id: string) {
  return request<{ report: ReportInfo; content: string | null; rebuilt: boolean }>(`/tasks/reports/${id}`)
}

// Config
export function getConfig() {
  return request<AgentConfig & { config_degraded: boolean }>('/config')
}
export function updateConfig(data: Partial<AgentConfig>) {
  return request<{ ok: boolean; config_degraded: boolean }>('/config', { method: 'PUT', body: JSON.stringify(data) })
}
export function testNotification(message?: string) {
  return request<{ ok: boolean; detail: string }>('/config/test-notification', {
    method: 'POST',
    body: JSON.stringify({ message }),
  })
}
export function getPersona() {
  return request<{ content: string; token_count: number }>('/config/persona')
}
export function updatePersona(content: string) {
  return request<{ ok: boolean; token_count: number }>('/config/persona', { method: 'PUT', body: JSON.stringify({ content }) })
}

// Safety
export function confirmSafety(eventId: string, decision: 'accept' | 'reject') {
  return request<{ ok: boolean; decision_applied: string }>('/safety/confirm', {
    method: 'POST', body: JSON.stringify({ event_id: eventId, decision })
  })
}
export function getSafetyEvents(query?: { type?: string; actor?: string; limit?: number; cursor?: string }) {
  const params = new URLSearchParams()
  if (query?.type) params.set('type', query.type)
  if (query?.actor) params.set('actor', query.actor)
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  const qs = params.toString()
  return request<PaginatedResponse<SafetyEvent>>(`/safety/events${qs ? `?${qs}` : ''}`)
}

// Safe Mode
export function getSafeMode() { return request<SafeModeStatus>('/safe-mode') }
export function enableSafeMode() {
  return request<{ ok: boolean; safe_mode: SafeModeStatus }>('/safe-mode/enable', { method: 'POST' })
}
export function disableSafeMode() {
  return request<{ ok: boolean; safe_mode: SafeModeStatus }>('/safe-mode/disable', { method: 'POST' })
}

// Debug
export function getDebugLog(query?: { session_id?: string; limit?: number; cursor?: string; search?: string; start_date?: string; end_date?: string }) {
  const params = new URLSearchParams()
  if (query?.session_id) params.set('session_id', query.session_id)
  if (query?.limit) params.set('limit', String(query.limit))
  if (query?.cursor) params.set('cursor', query.cursor)
  if (query?.search) params.set('search', query.search)
  if (query?.start_date) params.set('start_date', query.start_date)
  if (query?.end_date) params.set('end_date', query.end_date)
  const qs = params.toString()
  return request<PaginatedResponse<DebugLogEntry> & { has_more: boolean }>(`/debug/log${qs ? `?${qs}` : ''}`)
}
export function getAssembleDetail(chatId: string) {
  return request<DebugLogEntry>(`/debug/assemble/${chatId}`)
}

// ── Scheduler (for cron-based archive config) ───────────────────────

const SCHEDULER_BASE = () => `${getServerUrl()}/api/scheduler`

async function schedulerRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${SCHEDULER_BASE()}${url}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': AUTH_HEADER,
      ...init?.headers,
    },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: { code: 'UNKNOWN', message: res.statusText } }))
    const err = new Error(body.error?.message ?? res.statusText) as Error & { code?: string; status?: number }
    err.code = body.error?.code
    err.status = res.status
    throw err
  }
  if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T
  return res.json() as Promise<T>
}

export interface SchedulerJob {
  id: string
  name: string
  cron_expression: string
  timezone: string
  version: number
  enabled: number
  [key: string]: unknown
}

export interface CronParseResult {
  valid: boolean
  description: string
  next_executions: string[]
  is_high_frequency: boolean
  dst_notes: string[]
}

export function getSchedulerJob(id: string) {
  return schedulerRequest<SchedulerJob>(`/jobs/${encodeURIComponent(id)}`)
}

export function updateSchedulerJob(id: string, data: { cron_expression: string }, version: number) {
  return schedulerRequest<SchedulerJob>(`/jobs/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'If-Match': String(version) },
    body: JSON.stringify(data),
  })
}

export function parseCronExpression(expression: string, timezone: string) {
  return schedulerRequest<CronParseResult>('/cron/parse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expression, timezone }),
  })
}

// ── Agent Version Management ───────────────────────────────────────

// Clone versions (base: /api/clones)
export function listCloneVersions(name: string, query?: { status?: string; stage?: string; limit?: number }) {
  const params = new URLSearchParams()
  if (query?.status) params.set('status', query.status)
  if (query?.stage) params.set('stage', query.stage)
  if (query?.limit) params.set('limit', String(query.limit))
  const qs = params.toString()
  return cloneRequest<VersionListResponse>(`/${name}/versions${qs ? `?${qs}` : ''}`)
}

export function publishCloneVersion(name: string, data: { version: string; stage?: string; changelog?: string }) {
  return cloneRequest<{ version: AgentVersionInfo }>(`/${name}/versions`, {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export function archiveCloneVersion(name: string, version: string) {
  return cloneRequest<{ version: AgentVersionInfo }>(`/${name}/versions/${encodeURIComponent(version)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'archived' }),
  })
}

export function rollbackCloneVersion(name: string, version: string) {
  return cloneRequest<RollbackResponse>(`/${name}/versions/${encodeURIComponent(version)}/rollback`, {
    method: 'POST',
  })
}

export function diffCloneVersions(name: string, from: string, to: string) {
  const params = new URLSearchParams({ from, to })
  return cloneRequest<VersionDiffResponse>(`/${name}/versions/diff?${params}`)
}

// Main Agent versions (base: /api/agents/main)
const MAIN_AGENT_BASE = () => `${getServerUrl()}/api/agents/main`

async function mainAgentRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${MAIN_AGENT_BASE()}${url}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': AUTH_HEADER,
      ...init?.headers,
    },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: { code: 'UNKNOWN', message: res.statusText } }))
    const err = new Error(body.error?.message ?? res.statusText) as Error & { code?: string; status?: number }
    err.code = body.error?.code
    err.status = res.status
    throw err
  }
  if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T
  return res.json() as Promise<T>
}

export function listMainAgentVersions(query?: { status?: string; stage?: string; limit?: number }) {
  const params = new URLSearchParams()
  if (query?.status) params.set('status', query.status)
  if (query?.stage) params.set('stage', query.stage)
  if (query?.limit) params.set('limit', String(query.limit))
  const qs = params.toString()
  return mainAgentRequest<VersionListResponse>(`/versions${qs ? `?${qs}` : ''}`)
}

export function publishMainAgentVersion(data: { version: string; stage?: string; changelog?: string }) {
  return mainAgentRequest<{ version: AgentVersionInfo }>('/versions', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export function archiveMainAgentVersion(version: string) {
  return mainAgentRequest<{ version: AgentVersionInfo }>(`/versions/${encodeURIComponent(version)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'archived' }),
  })
}

export function rollbackMainAgentVersion(version: string) {
  return mainAgentRequest<RollbackResponse>(`/versions/${encodeURIComponent(version)}/rollback`, {
    method: 'POST',
  })
}

export function diffMainAgentVersions(from: string, to: string) {
  const params = new URLSearchParams({ from, to })
  return mainAgentRequest<VersionDiffResponse>(`/versions/diff?${params}`)
}
