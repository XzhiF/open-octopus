// ===== Enums =====
// TokenUsage 全站规范形状见 ./usage.ts（C1 口径统一）
import type { TokenUsage } from './usage'

export type SessionType = 'main' | 'delegate' | 'clone_direct'
export type CloneStatus = 'active' | 'idle' | 'executing'
export type MemoryLayer = 'long-term' | 'daily' | 'session'
export type EvolutionChangeType = 'minor' | 'major' | 'rollback' | 'revert_builtin'
export type SafetyEventType = 'dangerous_command' | 'boundary_violation' | 'safe_mode_toggle'
export type SafetyDecision = 'intercept' | 'confirm_accept' | 'confirm_reject'
export type ReportStatus = 'ok' | 'missing' | 'rebuilt'
export type SkillSource = 'local_evolved' | 'builtin' | 'prod'

// ===== Error Response =====

export interface AgentErrorResponse {
  error: {
    code: string
    message: string
    details?: unknown
  }
}

// ===== SSE Events =====

export type AgentSSEEvent =
  | { event: 'text_delta'; data: { content: string } }
  | { event: 'tool_call'; data: { id: string; name: string; input: unknown; status: 'pending' | 'success' | 'fail'; result?: unknown } }
  | { event: 'status'; data: { phase: string; message: string } }
  | { event: 'confirm'; data: { event_id: string; type: 'dangerous_command' | 'evolution_major'; operation: string; detail: string } }
  | { event: 'done'; data: { session_id: string; message_id: string; token_usage?: TokenUsage } }
  | { event: 'error'; data: { code: string; message: string } }

// ===== Pagination =====


export interface AgentPaginatedResponse<T> {
  items: T[]
  next_cursor?: string | null
  total: number
  has_more?: boolean
}

// ===== Sessions =====

export interface AgentSession {
  id: string
  title: string
  clone_name: string | null
  perspective_clone_name: string | null
  session_type: SessionType
  /** Which agent provider runs this session's turns: 'claude' (default) or 'pi'. */
  provider?: string
  created_at: string
  updated_at: string
  last_message_at: string | null
  is_active: boolean
  /** v58: chat cwd (workspace path or selected directory). */
  cwd?: string | null
  /** v58: bound workspace id (main-agent / user / task). */
  workspace_id?: string | null
  /** Cabin ownership (2026-11-17, write-once): the cabin this session was born
   *  in. NULL = outside any cabin. Never reassigned. */
  cabin_id?: string | null
  /** Last provider-reported context-window usage (SDK `context_usage` payload).
   *  Turn-granular data the client cannot recompute, persisted so the composer's
   *  ctx chip survives page reloads, server restarts and browser-profile changes
   *  without waiting for the next turn. Only the session-detail endpoint fills
   *  it; list endpoints strip it to keep the sidebar payload small. */
  context_usage?: AgentContextUsage | null
}

/** Mirror of `@octopus/providers` ContextUsageData — kept structural so the
 *  shared package stays provider-free. */
export interface AgentContextUsage {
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
  /** True when the value was derived from the turn token ledger because the
   *  provider's own report was never persisted (turns that predate the
   *  `sessions.context_usage` column). Never stored back — the next real turn
   *  replaces it with the provider's exact numbers. */
  estimated?: boolean
}

export interface AgentMessage {
  id: string
  session_id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  tool_calls?: ToolCallRecord[]
  /** Raw metadata JSON (displayType/timeline/activity wake payload/streaming). */
  metadata?: string | null
  created_at: string
  is_summary: boolean
  is_compressed: boolean
  is_edited: boolean
}

export interface ToolCallRecord {
  id: string
  name: string
  input: unknown
  status: 'pending' | 'success' | 'fail'
  result?: unknown
}

// ===== Chat rewind =====
/** `/rewind` 标记行 metadata（role=system, type=rewind）。历史不删，只换上下文指针。 */
export interface ChatRewindMeta {
  targetMessageId: string
  /** 目标消息的本地 id 同时是它在 SDK transcript 里的 user uuid。 */
  targetUuid: string
  targetText: string
  targetAt: string
  prevProviderSessionId: string | null
  forkProviderSessionId: string
  createdAt: string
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
  source?: string  // 'main' | clone-name (memory source for FTS filtering)
}

// ===== Clones =====

export interface CloneInfo {
  name: string
  status: CloneStatus
  workspace_ref: CloneWorkspaceRef
  persona_summary: string
  last_active_at: string
  created_at: string
  workspace_exists: boolean
}

export interface CloneWorkspaceRef {
  workspace_name: string
  workspace_path: string
  branch: string
  projects: string[]
}

export interface CreateCloneRequest {
  name: string
  persona: string
  skills: string[]
  workspace_config: {
    name?: string
    projects: string[]
    branch?: string
  }
  memory_scope: string[]
}

// ===== Clone System Types (Refactor) =====

/**
 * workflow-operator — 缺省执行身份分身名（LLM-WIKI P1 票 09，spec §执行身份）。
 * 常量放 shared 是为了引擎侧（票 10：agent 节点未写 `as:` 时缺省装配此身份）
 * 能引用而不反向依赖 server 的注册表模块；真相仍是 server `builtin-clones.ts`
 * 的 BUILTIN_CLONES 条目，本常量与之一致（有测试钉住）。
 */
export const WORKFLOW_OPERATOR_CLONE_NAME = 'workflow-operator'

/**
 * CloneDef — Runtime clone definition (filesystem + DB backed).
 * Defines a clone's persona, skills, memory scope, and configuration.
 */
export interface CloneDef {
  name: string                    // 'workspace' | 'scheduler' | 'archive' | 'resource' | user-defined
  displayName: string             // Human-readable display name (supports CJK)
  type: 'built-in' | 'user'
  persona: string                 // persona.md content
  skills: string[]                // skill names
  memoryScope: 'shared' | 'isolated'
  workspaceRef?: { name: string; path: string; branch: string }
  config: {
    model?: string
    maxTurns?: number
    tools?: string[]
    /** 版本化身份标记（LLM-WIKI 票 09）：true → 启动时为它发布初始 agent_versions
     *  版本，工作流节点经既有快照机制（VersionResolver）可解析/钉住该身份。 */
    versioned?: boolean
  }
}

/**
 * CloneSession — Session with clone context.
 * Extends SessionRow with clone-specific fields.
 */
export interface CloneSession {
  id: string
  title: string
  clone_name: string              // Required for clone sessions
  perspective_clone_name: string | null
  session_type: string
  is_active: number
  is_deleted: number
  last_message_at: string | null
  scope_id: string | null
  provider_session_id: string | null
  created_at: string
  updated_at: string
}

/**
 * CloneMessage — Message with type + metadata.
 * Extends MessageRow with typed message support.
 */
export interface CloneMessage {
  id: string
  session_id: string
  role: string
  type: string                    // 'thinking' | 'text' | 'tool_call' | 'tool_result' | 'error'
  content: string
  metadata: string | null         // JSON: { tokens, cost, toolDetails, thinkingDuration }
  tool_calls: string | null
  is_summary: number
  is_compressed: number
  is_edited: number
  created_at: string
}

// ===== Skills / Evolution =====

export interface SkillInfo {
  name: string
  source: SkillSource
  token_count: number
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

export interface AgentRuntimeConfig {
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

// ===== Tasks / Reports =====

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

export interface DebugSegment {
  index: number
  name: string
  token_count: number
  budget: number
  degraded: boolean
  content_preview: string
  content: string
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
