// ===== Enums =====
import type { ChatRewindMeta } from '@octopus/shared'

export type { ChatRewindMeta }

export type SessionType = 'main' | 'delegate' | 'clone_direct'
export type CloneStatus = 'active' | 'idle' | 'executing'
export type MemoryLayer = 'long-term' | 'daily' | 'session'
export type EvolutionChangeType = 'minor' | 'major' | 'rollback' | 'revert_builtin'
export type SafetyEventType = 'dangerous_command' | 'boundary_violation' | 'safe_mode_toggle'
export type SafetyDecision = 'intercept' | 'confirm_accept' | 'confirm_reject'
export type ReportStatus = 'ok' | 'missing' | 'rebuilt'
export type SkillSource = 'local_evolved' | 'builtin'

// ===== Pagination =====
export interface PaginatedResponse<T> {
  items: T[]
  next_cursor?: string | null
  total: number
}

// ===== Health =====
export interface HealthStatus {
  status: 'ok' | 'degraded'
  db: boolean
  skills_loaded: number
  subsystems: Record<string, boolean>
  safe_mode: boolean
  version: string
}

// ===== Sessions =====
export interface AgentSession {
  id: string
  title: string
  clone_name: string | null
  perspective_clone_name: string | null
  session_type: SessionType
  /** Agent provider running this session: 'claude' (default) or 'pi'. */
  provider?: 'claude' | 'pi'
  created_at: string
  updated_at: string
  last_message_at: string | null
  is_active: boolean
  /** 会话挂靠语义（clone 通道：'knowledge'=知识中心；服务端行带此列，知识抽屉历史筛选用） */
  scope_id?: string | null
  /** v58: chat cwd + bound workspace. */
  cwd?: string | null
  workspace_id?: string | null
  /** 归属舱（写一次）：NULL = 舱外。列表过滤 / 行 chip 用。 */
  cabin_id?: string | null
  /** Server-persisted last context usage (Session column). Only the
   *  session-detail endpoint fills it — it is the cold-load source for the
   *  composer's ctx chip (refresh / server restart / another browser). */
  context_usage?: ContextUsageData | null
}

export interface ToolCallRecord {
  id: string
  name: string
  input: unknown
  status: 'pending' | 'success' | 'fail' | 'start' | 'running' | 'result' | string
  result?: unknown
  started_at?: number
  ended_at?: number
}

/** One entry of a turn's arrival-ordered process timeline (2026-08-19):
 *  thinking segment / agent text fragment / tool call, interleaved as they
 *  happened. Persisted by the clone chat route in the message metadata JSON
 *  (`timeline`) so the completed-message collapsible meta can render
 *  chronologically instead of grouping "all thinking" + "all tools". */
export interface MessageTimelineEntry {
  kind: 'thinking' | 'text' | 'tool'
  /** thinking / text content */
  text?: string
  /** tool call id — resolves against message.tool_calls */
  id?: string
}

/** 发送时附带的来源元数据（2026-11-24 用户）。
 *  via='items' = 从舱内「事项」窗投递；itemIds = cabin_items.id 列表。
 *  服务端把它写进 user message 的 metadata，转录行据此渲染来源签，
 *  并把事项标成 delivered —— 不靠正文文本约定。 */
export interface ChatSendMeta {
  via?: 'items'
  itemIds?: string[]
}

/** 只用于输入框挂件展示的附加字段（不发给服务端）。 */
export interface ChatSeedMeta extends ChatSendMeta {
  /** 挂件上的可读标签（#IT-12 …）。 */
  labels?: string[]
}

/** 引擎交接（displayType='handoff'）：旧引擎把上下文压成摘要后切到新引擎。
 *  摘要正文同时是 system 消息的 content，刷新后仍可回看。 */
export interface HandoffMeta {
  from: 'claude' | 'pi'
  to: 'claude' | 'pi'
  /** 旧引擎摘要失败、走了确定性抽取（金色降级态）。 */
  fallback: boolean
  summary: string
  /** 摘要真正跑在哪个模型。 */
  model: string | null
  tokens: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheCreationTokens: number
  } | null
  /** 摘要调用估算费用（USD）；旧卡 / 未定价为 null。 */
  costUsd?: number | null
  durationMs: number
  messageCount: number
}

/** 引擎交接进行中（SSE handoff_start → handoff_done 之间）：转录里先画
 *  「整理上下文中」的运行行，摘要正文边压边流；完成后由同位置的
 *  EngineHandoffCard（displayType='handoff'）接替。 */
export interface HandoffLive {
  from: 'claude' | 'pi'
  to: 'claude' | 'pi'
  /** 已压出的摘要正文（逐段增长；空 = 还没吐字）。 */
  text: string
  /** 本地起算的运行起点（ms），用于秒表。 */
  startedAt: number
}

/** MoA 运行结果（displayType='moa_run' 的系统行 payload）。与 providers 的
 *  MoaRunResult 同形；前端只用摘要 + 产物路径，不读产物正文。 */
export interface MoaExpertPayload {
  index: number
  model: string
  label: string
  /** @deprecated 旧 run 的每模型视角；2026-12-14 起所有专家同一题目，新数据不再带。 */
  role?: string | null
  status: string
  summary: string
  artifacts: string[]
  dir: string
  startedAt: string
  durationMs: number
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number }
  error?: string
}

export interface MoaRunPayload {
  run_id: string
  run_dir: string
  ok: boolean
  experts: MoaExpertPayload[]
  failed: Array<{ model: string; error: string }>
  path_list_markdown?: string
}

/** 自动压缩回执（displayType='auto_compact'）：与「⇄ 上下文交接」同一套单行
 *  meta 行样式。是引擎自己触发的压缩（不是用户输入的 /compact）。 */
export interface AutoCompactMeta {
  /** 哪个引擎做的压缩：Claude 原生 / Pi 钩子。 */
  provider: 'claude' | 'pi'
  /** 压缩前 / 压缩后的上下文 token（before → after）。 */
  before: number
  after: number
  /** 本轮丢掉的 token（Claude 的 cumulative_dropped_tokens；Pi 缺省）。 */
  dropped?: number | null
  /** 压缩耗时（ms）。 */
  durationMs?: number | null
  /** 摘要调用跑在哪个模型（Claude 通常是 haiku；Pi 是当前模型）。 */
  model?: string | null
  /** 摘要调用本身的用量（入 llm_calls 的是同一组数）。 */
  usage?: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheCreationTokens: number
  } | null
  /** 我方价表现算的金额（USD 口径，展示按计价币种换算）；未定价 = null。 */
  costUsd?: number | null
  /** 用户设置的压缩点（token）；缺省 = 跟随默认。 */
  point?: number | null
  /** native = Claude CLI 原生；hook = Pi provider 钩子。 */
  mode?: 'native' | 'hook'
}

export interface AgentMessage {
  id: string
  session_id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  tool_calls?: ToolCallRecord[]
  thinking?: string
  timeline?: MessageTimelineEntry[]
  created_at: string
  is_summary: boolean
  is_compressed: boolean
  is_edited: boolean
  /** metadata.displayType — e.g. 'event' for server-originated activity cards. */
  displayType?: string
  /** metadata.handoff — 引擎交接卡（displayType='handoff'）的载荷。 */
  handoff?: HandoffMeta
  /** metadata.autoCompact — 自动压缩回执（displayType='auto_compact'）的载荷。 */
  autoCompact?: AutoCompactMeta
  /** metadata.via — 'items' = 从「事项」窗投递（来源签据此渲染）。 */
  via?: 'items' | string
  /** metadata.items — 投递的事项 id 列表（舱内事项窗 / 回执卡用）。 */
  items?: string[]
  /** metadata.activity — payload of a server-originated activity event. */
  activity?: {
    kind?: string
    severity?: 'info' | 'warn' | 'critical' | string
    title?: string
    message?: string | null
    executionId?: string | null
    taskId?: string | null
    nodeId?: string | null
    workspaceId?: string | null
    /** 2026-10-28 task-thread: task state card. */
    status?: string | null
    phaseIndex?: number | null
    roundIndex?: number | null
    /** Buttons rendered by the transcript card (ids are the contract). */
    actions?: Array<{ id: string; label: string }>
    /** 人对决策卡的选择（POST /messages/:id/decision 写回 metadata）：
     *  有值 = 卡片只读、所选按钮高亮。 */
    decision?: { id: string; label?: string; at?: string }
    /** 归档反思卡按条目记录的选择（键 = entry.id）。 */
    decisions?: Record<string, { id: string; label?: string; at?: string }>
    /** Tool-specific payload (launch proposal / action request / reflection entries). */
    payload?: Record<string, unknown>
  }
  /** metadata.role_switch — delivered identity switch (v59). Rendered as a
   *  collapsible transcript marker carrying the whole role pack. */
  roleSwitch?: {
    kind: 'clone' | 'reset'
    id: string | null
    displayName: string | null
    revision: number
    card: string
  }
  /** design 38 · 计划模式：步骤计划（displayType='compact_plan'）。 */
  plan?: {
    runId?: string
    steps?: Array<{ n: number; title: string }>
    cancelled?: boolean
    halted?: boolean
  }
  /** design 38 · 检查点（displayType='compact_checkpoint'）。 */
  planCheckpoint?: {
    step: string
    remaining: number
    done: number
    note?: string | null
  }
  /** /moa：完成后的结果卡（displayType='moa_run'）。 */
  moa?: MoaRunPayload
  /** /rewind：这条用户消息在 provider transcript 里有检查点，可作回溯目标。 */
  checkpoint?: boolean
  /** /rewind 标记行的内容（displayType='rewind'）。 */
  rewind?: ChatRewindMeta
  /** True when the user interrupted (stopped) this response mid-stream.
   *  The message contains whatever the agent produced before the abort. */
  interrupted?: boolean
  /** Terminal failure persisted on the turn's row (metadata.error). A turn
   *  that failed before producing text still leaves one of these, so the
   *  failure survives a reload instead of living only in React state. */
  error?: {
    code: string
    message: string
    /** Advisory for a future retry layer. */
    retryable?: boolean
  }
  /** True on an assistant row the server is still growing (clone chat
   *  stream-resume partial). Set from metadata; absence = finalized. */
  streaming?: boolean
  /** 客户端本地：发送撞上仍在跑的上一轮、被 409 弹回，等本轮收口后自动补发。
   *  这条乐观行留在转录里显示「排队中」，补发时换成正常发送（2026-11-30）。 */
  pendingSend?: boolean
  /** Per-turn timing / token stats, attached client-side by ChatTab from the
   *  session ledger (not persisted on the row). Used by the TUI process meta. */
  turnStats?: import('../turn-stats').TurnStats
}

// ===== Memory =====
export interface MemoryContent {
  layer: MemoryLayer
  content: string
  clone_name?: string
  date?: string
  token_count: number
  last_modified?: string
}

export interface MemorySearchResult {
  session_id: string
  summary: string
  score: number
  session_title: string
  created_at: string
}

// ===== Clones =====
export interface CloneInfo {
  name: string
  display_name: string
  type: 'built-in' | 'user'
  persona: string
  skills: string[]
  memory_scope: 'shared' | 'isolated'
  status: 'active' | 'idle' | 'executing'
  created_at?: string
  last_active?: string
}

export interface CreateCloneRequest {
  name: string
  display_name: string
  memory_scope?: 'shared' | 'isolated'
}

export interface FileInfo {
  path: string
  name: string
  type: 'file' | 'directory'
  size: number
  modified: string
  readonly: boolean
}

/** Main Agent 工作目录（~/.octopus/agent）的一行文件树节点。 */
export interface MainAgentFileInfo extends FileInfo {
  /** 目录的直接子项数（文件为 undefined）。 */
  children?: number
}

// ===== Skills =====
export interface SkillInfo {
  name: string
  source: SkillSource
  token_count: number
  file_size: number
  last_modified: string | null
  has_local_backup: boolean
}

export interface EvolutionLogEntry {
  id: number
  skill_name: string
  change_type: EvolutionChangeType
  level: string
  summary: string
  diff_path: string | null
  timestamp: string
  rolled_back: boolean
}

export interface Experience {
  id: number
  skill_name: string
  content: string
  source_session_id: string | null
  created_at: string
}

// ===== Safety =====
export interface SafetyEvent {
  id: number
  type: SafetyEventType
  operation: string
  decision: SafetyDecision
  actor: string
  timestamp: string
  context: unknown
}

// ===== Config =====
export interface AgentConfig {
  model: string
  timeout: number
  max_clones: number
  notification: {
    platform: string
    target: string
    timezone: string
  }
  memory: {
    session_retention_days: number
    long_term_refine_trigger_days: number
    session_compress_threshold_messages: number
  }
  safe_mode: {
    enabled: boolean
    inactive_days_threshold: number
  }
  debug: {
    enabled: boolean
  }
  onboarding_completed: boolean
  default_org: string
}

export interface SafeModeStatus {
  enabled: boolean
  reason?: string
  triggered_at?: string
  inactive_days?: number
}

// ===== Tasks =====
export interface TaskInfo {
  id: string
  type: 'workflow' | 'scheduled'
  name: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  current_node?: string
  progress?: number
  elapsed_ms: number
  started_at: string
  workflow_name?: string
}

export interface ScheduledJob {
  id: string
  cron: string
  workflow_name: string
  notification_target: string
  status: 'active' | 'circuit_broken' | 'paused'
  last_run_at: string | null
  next_run_at: string | null
  consecutive_failures: number
}

export interface ReportInfo {
  id: string
  task_name: string
  date: string
  file_path: string
  status: ReportStatus
  created_at: string
}

// ===== Debug =====
export interface DebugSegment {
  index: number
  name: string
  token_count: number
  budget: number
  degraded: boolean
  content_preview: string
  content: string
}

export interface DebugLogEntry {
  id: string
  session_id: string
  chat_id: string
  timestamp: string
  system_prompt: string
  segments: DebugSegment[]
  skill_sources: Record<string, SkillSource>
  decisions: string[]
}

// ===== Context Usage (from Claude Agent SDK getContextUsage) =====
/** Context window usage breakdown — mirrored from @octopus/providers ContextUsageData. */
export interface ContextUsageData {
  categories: { name: string; tokens: number; color: string; isDeferred?: boolean }[]
  totalTokens: number
  maxTokens: number
  rawMaxTokens: number
  percentage: number
  model: string
  memoryFiles?: { path: string; type: string; tokens: number }[]
  mcpTools?: { name: string; serverName: string; tokens: number; isLoaded?: boolean }[]
  systemPromptSections?: { name: string; tokens: number }[]
  systemTools?: { name: string; tokens: number }[]
  agents?: { agentType: string; source: string; tokens: number }[]
  slashCommands?: { totalCommands: number; includedCommands: number; tokens: number }
  /** Server-derived fallback for sessions whose provider report was never
   *  persisted (turns before the ctx column existed). Rendered as `ctx ~N%`
   *  and replaced by exact numbers on the next turn. */
  estimated?: boolean
}

// ===== SSE Events =====
export type AgentSSEEvent =
  | { event: 'text_delta'; data: { content: string } }
  | { event: 'tool_call'; data: { id: string; name: string; input: unknown; status: 'pending' | 'success' | 'fail'; result?: unknown } }
  | { event: 'ask_user_question'; data: { tool_call_id: string; questions: unknown } }
  /** design 38 · 计划模式：计划 / 检查点 / 取消 / 自动续跑行（落库后同推给在线端）。 */
  | { event: 'plan_message'; data: AgentMessage }
  | { event: 'status'; data: { status?: 'compacting' | 'requesting' | null; phase?: string; message: string; retry?: { attempt: number; maxAttempts: number; delayMs: number; errorMessage?: string } } }
  | { event: 'confirm'; data: { event_id: string; type: 'dangerous_command' | 'evolution_major'; operation: string; detail: string } }
  | { event: 'context_usage'; data: ContextUsageData }
  /** 引擎切换交接（2026-12-03 用户）：start 先到、done 带摘要与账。
   *  done 之后才是新引擎的 text_delta —— 客户端按这个顺序渲染两步。 */
  | { event: 'handoff_start'; data: { from: 'claude' | 'pi'; to: 'claude' | 'pi' } }
  /** 摘要边压边流（节流后推）：text = 已累计的摘要正文。 */
  | { event: 'handoff_progress'; data: { from: 'claude' | 'pi'; to: 'claude' | 'pi'; text: string } }
  | { event: 'handoff_done'; data: HandoffMeta }
  /** 引擎自动压缩（不是用户 /compact）：单行回执，落库后刷新也在。 */
  | { event: 'auto_compact'; data: AutoCompactMeta }
  /** CLI-advertised slash commands for this session (`system:init`). */
  | { event: 'slash_commands'; data: { sessionId?: string; commands: string[] } }
  | { event: 'done'; data: { session_id: string; message_id?: string; session_title?: string; token_usage?: { input: number; output: number }; model?: string } }
  | { event: 'error'; data: { code: string; message: string } }
  /** Keep-alive frame: refreshes the client's stall watchdog. */
  | { event: 'heartbeat'; data: { ts?: string } }

// ===== Agent Versions =====
export type VersionStage = 'alpha' | 'beta' | 'rc' | 'stable'
export type AgentVersionStatus = 'draft' | 'published' | 'archived'

export interface AgentSnapshot {
  persona: string
  config: Record<string, unknown>
  skills: string[]
}

export interface AgentVersionInfo {
  id: string
  agent_name: string
  version: string
  major: number
  minor: number
  patch: number
  stage: VersionStage
  status: AgentVersionStatus
  snapshot: string  // JSON string of AgentSnapshot
  changelog?: string
  published_at?: string
  published_by?: string
  created_at: string
}

export interface VersionListResponse {
  versions: AgentVersionInfo[]
  total: number
}

export interface VersionDiffResponse {
  persona_diff: string
  config_diff: string
  skills_diff: string
}

export interface RollbackResponse {
  success: boolean
  previous_version: string
}

// ===== Error =====
export interface AgentErrorResponse {
  error: {
    code: string
    message: string
    details?: unknown
  }
}
