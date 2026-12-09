// packages/server/src/db/types.ts
// Row type interfaces used by DAOs — mirrors schema.sql column definitions.

import type { LlmCallSourcePath } from "@octopus/shared"

// ── Core Tables ─────────────────────────────────────────────────────

export interface WorkspaceRow {
  id: string
  name: string
  /** Repo-registry key only (org demotion). NULL = no repo group bound. */
  repo_group: string | null
  description: string | null
  status: string
  path: string
  created_at: string
  updated_at: string
  source: string
  source_schedule_id: string | null
  /** v41 (ADR-0021): direct task ownership — which task this workspace serves.
   *  Replaces the old `source_schedule_id → schedules.origin_id` reverse lookup. */
  task_id: string | null
  archive_status: string | null
  /** Cabin (S2 no FK): directory-bound cockpit ownership. Additive/optional. */
  cabin_id?: string | null
}

export interface ExecutionRow {
  id: string
  workspace_id: string
  parent_id: string
  child_index: number
  workflow_ref: string
  workflow_name: string
  status: string
  gate_status: string
  rollback: string
  rollback_on_error: number
  input_values: string
  var_pool: string
  progress: number
  triggered_by: string
  node_type: string
  branch: string | null
  start_commit_id: string | null
  end_commit_id: string | null
  name: string | null
  instance_id: string | null
  global_session_id: string | null
  retry_count: number
  pending_hooks: string
  approval_metadata: string | null
  interaction_metadata: string | null
  resume_attempts: number
  pipeline_config: string
  chain_retry_count: number
  preset_inputs: string | null
  harness_status: string | null
  harness_summary: string | null
  budget_snapshot: string | null
  /** v40 (task-phase-redesign K4): round identity — 1 execution = 1 round.
   *  NULL = v3/generic (non-phase execution). */
  phase_index: number | null
  round_index: number | null
  /** v51 (taskboard-modal-v2 票08, ADR-0025): 人工接管留痕 —— takeover_at = 停流时刻
   *  (现场快照时间点), takeover_delivered_at = 「确认交付」事件时刻。
   *  takeover_at 非空 & delivered 空 = 接管进行中（derive 认 phase 'takeover'）。 */
  takeover_at: string | null
  takeover_delivered_at: string | null
  /** v41 (ADR-0021): the board reaches an execution directly by task instead of joining
   *  through the scheduler's tables. NULL = not a task launch. A task-bound row is also
   *  the task-side launch queue ('pending' = armed, waiting behind the concurrency gate). */
  task_id: string | null
  /** Cabin ownership (2026-11-17, write-once): the cabin this execution was
   *  launched from — snapshot at insert (task.cabin_id → workspace.cabin_id).
   *  NULL = outside any cabin. Distinct from workspace_id (where it runs). */
  cabin_id?: string | null
  started_at: string | null
  completed_at: string | null
  duration: number | null
  /** design 41 归档闸（0/1）：编队里的工作流行归档后不再列出。 */
  is_archived?: number
  created_at: string
  updated_at: string
}

export interface NodeExecutionRow {
  id: string
  execution_id: string
  node_id: string
  node_type: string
  status: string
  started_at: string | null
  completed_at: string | null
  duration: number | null
  exit_code: number | null
  error: string | null
  vars_snapshot: string | null
  outputs: string | null
  session_id: string | null
  retry_count: number
  last_retry_at: string | null
  parent_node_id: string | null
  iteration_index: number | null
  harness_status: string | null
  harness_interventions: string | null
}

export interface NodeEdgeRow {
  id: string
  execution_id: string
  from_node_id: string
  to_node_id: string
  edge_type: string
  label: string | null
}

export interface BranchExecutionRow {
  id: string
  node_execution_id: string
  iteration: number | null
  branch_label: string | null
  status: string
  started_at: string | null
  completed_at: string | null
  duration: number | null
  output: string | null
}

export interface AgentEventRow {
  node_execution_id: string
  event_order: number
  turn_index: number
  event_type: string
  timestamp: number
  content: string | null
  content_length: number
  tool_call_id: string | null
  tool_name: string | null
  tool_input: string | null
  tool_result: string | null
  tool_is_error: number
  tool_duration_ms: number | null
  status_value: string | null
  error_code: string | null
  error_message: string | null
}

export interface NodeTokenUsageRow {
  id: string
  node_execution_id: string
  model: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  created_at: string
}

export interface LlmCallRow {
  id: string
  /** v47 (票04/KD17): 聊天/压缩类行无执行链路，归属列可空 —— 可得性如实。 */
  node_execution_id: string | null
  execution_id: string | null
  turn_index: number
  call_index: number
  message_id: string | null
  /** v48 (billing NEW-r2): 规范模型名（shared normalizeModelId 落账前归一）。 */
  model: string | null
  stop_reason: string | null
  timestamp: number
  duration_ms: number
  ttft_ms: number | null
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  // v48: cost_usd/cost_native/cost_currency/price_status 快照列已删除 ——
  // 钱不落账本，一切费用都是查询时按 billing_price_config 窗口匹配的派生值。
  workspace_id: string | null
  workflow_ref: string | null
  node_id: string | null
  session_id: string | null
  instance_id: string | null
  /** billing-coverage-2 票01 (KD20): 来源维度。新行必经共用落账 helper 带枚举值；
   *  列可空只为老行回填前的过渡态服务（回填后全表非 NULL，unknown 兜底）。 */
  source_path?: LlmCallSourcePath | null
}

export interface OptimizationSuggestionRow {
  id: string
  workspace_id: string
  workflow_ref: string
  rule_name: string
  node_id: string | null
  severity: string
  title: string
  detection: string
  diagnosis: string
  prescription: string
  impact_estimate: string | null
  status: string
  applied_at: string | null
  applied_changes: string | null
  created_at: string
}

export interface ExecutionSummaryRow {
  id: string
  execution_id: string
  workflow_ref: string
  workspace_id: string
  summary: string
  status: string
  duration_ms: number
  failed_nodes: string | null
  created_at: string
}

export interface PipelineStateRow {
  id: number
  workspace_id: string
  chain_status: string
  config_hash: string | null
  config_change_strategy: string
  last_execution_id: string | null
  started_at: string | null
  updated_at: string
}

// ── Chat Tables ─────────────────────────────────────────────────────

export interface ChatSessionRow {
  id: string
  workspace_id: string
  title: string | null
  is_active: number
  created_at: string
  updated_at: string
  provider: string
  provider_session_id: string | null
}

export interface ChatMessageRow {
  id: string
  session_id: string
  role: string
  type: string
  content: string
  metadata: string | null
  created_at: string
}

// ── Org Table ───────────────────────────────────────────────────────

export interface OrgRow {
  id: number
  name: string
  path: string
  prefix: string
  description: string
  platform: string
  groups_json: string
  clone_base: string | null
  created_at: string
  updated_at: string
}

// ── Repo Registry ───────────────────────────────────────────────────

/** One org repo row (replaces repos/manifest.json + repos/index.json). */
export interface RepoRow {
  id: number
  org: string
  name: string
  group_name: string
  git_url: string
  branch: string
  manual_tags: string
  description: string
  desc_source: string
  tag_source: string
  knowledge_line: string
  local_path: string | null
  created_at: string
  updated_at: string
}

// ── Schedule Tables ─────────────────────────────────────────────────

export interface ScheduleRow {
  id: string
  name: string
  cron_expression: string | null
  timezone: string
  workspace_id: string | null
  workflow_ref: string | null
  input_values: string
  enabled: number
  timeout_seconds: number
  notify_on_failure: number
  notify_channel: string | null
  notify_target: string | null
  container_execution_id: string | null
  missed_alert_dismissed_at: string | null
  deleted_at: string | null
  created_at: string
  updated_at: string
  next_trigger_at: string | null
  job_type: string
  config: string
  parallel_policy: string
  description: string | null
  version: number
  consecutive_failures: number
  max_retain: number
  status: string
  claimed_at: string | null
  // v42 (ADR-0021 票03): origin_type / origin_id / origin_role / assoc_meta and
  // scheduled_at are gone with the task envelope. A schedule is a definition; whose task
  // (if any) it served was a back-reference no job definition should carry.
}

export interface ScheduleExecutionRow {
  id: string
  schedule_id: string
  execution_id: string | null
  status: string
  trigger_type: string
  triggered_at: string
  timezone_offset: string
  timezone_iana: string
  duration_ms: number | null
  skip_reason: string | null
  missed_reason: string | null
  retry_of: string | null
  error_summary: string | null
  exit_code: number | null
  agent_output: string | null
  model_used: string | null
  token_usage: string
  metadata: string
  triggered_by: string | null
  workspace_id: string | null
  created_at: string
  completed_at: string | null
}

export interface ScheduleAuditLogRow {
  id: string
  action: string
  actor_id: string | null
  actor_name: string
  schedule_id: string | null
  schedule_name: string | null
  workspace_id: string
  changes: string | null
  created_at: string
}

export interface SchedulerStateRow {
  id: number
  last_heartbeat: string | null
  schema_version: number
  missed_alert_pending: number
}

export interface SchedulerAuditLogRow {
  id: string
  schedule_id: string | null
  action: string
  actor: string
  changes: string | null
  ip_address: string | null
  workspace_id: string | null
  created_at: string
}

export interface ScheduleWorkspaceRow {
  id: string
  schedule_id: string
  workspace_id: string
  execution_id: string | null
  status: string
  branch_suffix: string
  started_at: string
  completed_at: string | null
  error: string | null
}

// ── Tasks Table (schema v38 — first-class task domain, v2-D1) ──────────

/** A first-class task row. S2 polymorphic origin: NO schedule_id / execution_id /
 *  claimed_at — the link to schedules is via
 *  `schedules WHERE origin_type='task' AND origin_id=task.id` (no FK; integrity
 *  via app-level cascade-reap + orphan reaper, SG12). task_spec/resources/
 *  authoring_resources/skills/project_ids are JSON TEXT; the autosave seam writes
 *  ONLY name+updated_at and never touches task_spec/resources/version (SG8). */
export interface TaskRow {
  id: string
  /** Repo-registry key only (org demotion). NULL = no repos bound. */
  repo_group: string | null
  name: string
  /** v40 (K3): 'draft' | 'ready' | 'running' | 'awaiting_review' | 'archiving' |
   *  'done' | 'aborted' (v4) + 'failed' (v3 legacy rows only — CHECK keeps it). */
  status: string
  /** FK→sessions.id; back-ref for sessions.scope_id (SG3 retarget). */
  source_chat_session_id: string | null
  /** JSON TaskSpec — the structured WHAT (D9). */
  task_spec: string
  /** JSON ResourceRef[] — draft-scope, prompt-injected (v2-D8/D13). */
  authoring_resources: string
  /** JSON ResourceRef[] — workspace-scope → workflow.requires at dispatch (v2-D13/SG7). */
  resources: string
  /** JSON string[] — bound skill names. */
  skills: string
  /** JSON string[] — bound project ids. */
  project_ids: string
  workflow_ref: string | null
  /** Optimistic concurrency; bumped on task_spec/resources/authoring_resources writes. */
  version: number
  /** Soft-delete marker (discard draft/ready = soft delete, not a status). */
  deleted_at: string | null
  /** design 41 归档闸（0/1）：完成 ≠ 归档，与 status 正交。 */
  is_archived?: number
  created_at: string
  updated_at: string
  /** Set when status reaches terminal done/failed/aborted. */
  completed_at: string | null
  /** v40 (K4): bound workspace — NULL = never triggered; first trigger creates +
   *  binds, later phase rounds reuse (dispatchPhaseRound, 票 05). */
  workspace_id: string | null
  /** schema v50 (ADR-0025, taskboard-modal-v2 票01): the task's single task-doer
   *  chat session (→chat_sessions.id, workspace-chat channel, cwd = the bound
   *  workspace). Lazy-created + idempotent via GET/POST /api/tasks/:id/chat;
   *  persists across Rounds (一面两会话的「做」面 — 「谈」面是 source_chat_session_id). */
  /** LEGACY (retired 2026-10-28 task-thread): the old task-doer chat pointer.
   *  No longer written — the task's ONE main chat is `source_chat_session_id`
   *  and its identity switches in place. Kept for old rows / usage joins. */
  doer_session_id: string | null
  /** 归档资产化 P3 票06 (语义摘要进任务板): 归档总结生成链写入的多面摘要（干了什么/
   *  关键决策/产出指针），任务板搜索 LIKE 命中 name ∨ semantic_summary。ADDITIVE 列
   *  （schema.sql CREATE + schema.ts ensureColumn 双落）。历史已归档 task 无摘要 = null
   *  （宽容读：DAO 读出 null、搜索 LIKE 跳过不报错）。非生命周期列，写面不碰 status/version。 */
  semantic_summary: string | null
  /** Cabin (S2 no FK): cockpit ownership. Additive/optional. */
  cabin_id?: string | null
  // ── schema v41 (ADR-0021): WHEN this task wants to run — the task's own data. ──
  // Before v41 the due time lived on a private `schedules` row that readyTask
  // pre-created and parked ('draft'); arming a task meant flipping that row, which
  // is how task and scheduler ended up owning each other's lifecycle.
  /** 'manual' (human presses 触发) | 'once' (one-shot at trigger_at) | 'cron' */
  trigger_mode: string
  /** Author input for trigger_mode='once' — the ISO time shown on the board badge. */
  trigger_at: string | null
  cron_expression: string | null
  cron_timezone: string
  /** Master switch for trigger_mode='cron' (pausing a recurring task). */
  trigger_enabled: number
  /** The SINGLE due cursor the scheduler's scan reads. once: = trigger_at;
   *  cron: recomputed after each fire; NULL = nothing armed. */
  next_fire_at: string | null
  last_fired_at: string | null
}

// ── Task Phase Acceptances (schema v40 — task-phase-redesign K4) ────────

/** One row per human 验收 decision on a phase round. APPEND-ONLY (DB triggers
 *  reject UPDATE/DELETE, mirrors the audit-log immutability precedent): a round's
 *  decision is historical fact — corrections append, never mutate. No FK on
 *  task_id (S2 polymorphic convention — app-level integrity). */
export interface TaskPhaseAcceptanceRow {
  id: string
  task_id: string
  phase_index: number
  round_index: number
  /** 'accepted' | 'rejected' (CHECK-enforced). */
  decision: string
  /** 打回反馈文本; NULL for accepted rows. */
  feedback: string | null
  /** ISO timestamp of the decision. */
  decided_at: string
}

// ── Agent Tables ────────────────────────────────────────────────────

export interface SessionRow {
  id: string
  title: string
  clone_name: string | null
  perspective_clone_name: string | null
  session_type: string
  is_active: number
  is_deleted: number
  /** design 41 归档闸（0/1）：归档 ≠ 删除，也不等于「结束」。 */
  is_archived?: number
  scope_id: string | null
  /** Which agent provider runs this session's turns: 'claude' (default) or 'pi'. */
  provider: string
  provider_session_id: string | null
  /** v58: chat cwd (workspace path or arbitrary directory chosen on first prompt). */
  cwd: string | null
  /** v58: bound workspace (main-agent / user / task workspace). */
  workspace_id: string | null
  /** Cabin (S2 no FK): cabin orchestrator main session or task author/doer session. Additive/optional. */
  cabin_id?: string | null
  /** Last provider-reported context-window usage (JSON) — see AgentSession.context_usage. */
  context_usage: string | null
  last_message_at: string | null
  created_at: string
  updated_at: string
}

export interface MessageRow {
  id: string
  session_id: string
  role: string
  content: string
  type: string           // 'text' | 'thinking' | 'tool_call' | 'tool_result' | 'error'
  metadata: string | null  // JSON metadata
  tool_calls: string | null
  is_summary: number
  is_compressed: number
  is_edited: number
  source: string         // 'main' | clone-name (memory source for FTS)
  created_at: string
}

export interface CloneRow {
  name: string
  type: string           // 'built-in' | 'user'
  status: string
  persona: string
  skills: string
  workspace_ref: string
  memory_scope: string
  last_active_at: string | null
  created_at: string
  updated_at: string
}

export interface EvolutionLogRow {
  id: number
  skill_name: string
  change_type: string
  level: string
  summary: string
  diff_path: string | null
  rolled_back: number
  timestamp: string
}

export interface ExperienceRow {
  id: number
  skill_name: string
  content: string
  source_session_id: string | null
  created_at: string
}

/**
 * ExperienceRowV2 — extends ExperienceRow with scope-aware columns (schema version 35).
 * All new columns have DEFAULT values for backward compatibility.
 */
export interface ExperienceRowV2 extends ExperienceRow {
  /** Scope dimension: 'agent' | 'workflow' | 'harness' | 'global' */
  scope: string
  /** Reference within scope: skill_name / workflow_ref / detector name */
  scope_ref: string | null
  /** JSON array of pattern tags, e.g. '["deterministic_error","bash","critical"]' */
  pattern_tags: string
  /** Outcome JSON: {label, success_rate, usage_count, last_applied} or null if pending */
  outcome: string | null
  /** Source type: 'session' | 'harness' | 'reflection' */
  source_type: string
  /** Execution ID for node-level association */
  execution_id: string | null
  /** Node ID for node-level association */
  node_id: string | null
}

export interface InsightMarkRow {
  id: number
  skill_name: string
  insight: string
  session_id: string | null
  marked_at: string
  processed: number
}

export interface SafetyEventRow {
  id: number
  type: string
  operation: string
  decision: string
  actor: string
  context: string | null
  timestamp: string
}

export interface ReportRow {
  id: string
  task_name: string
  date: string
  file_path: string
  status: string
  created_at: string
}

export interface ScheduledJobExecutionRow {
  id: string
  job_name: string
  status: string
  started_at: string
  finished_at: string | null
  duration_ms: number | null
  report_path: string | null
  report_summary: string | null
  error_message: string | null
  trigger_type: string
  metadata: string | null
}

// ── Interaction Messages ─────────────────────────────────────────────

export interface InteractionMessageRow {
  id: string
  execution_id: string
  node_id: string
  role: "user" | "assistant" | "system"
  type: "text" | "thinking" | "tool_call" | "ask_user_question"
  content: string
  metadata: string | null
  created_at: string
}

// ── Pagination ──────────────────────────────────────────────────────

export interface PaginatedResult<T> {
  data: T[]
  total: number
  page: number
  pageSize: number
}

// ── Agent Version Tables ────────────────────────────────────────────

export interface AgentVersionRow {
  id: string
  agent_name: string
  version: string
  major: number
  minor: number
  patch: number
  stage: string            // 'alpha' | 'beta' | 'rc' | 'stable'
  status: string           // 'draft' | 'published' | 'archived'
  snapshot: string         // JSON: { persona: string, config: object, skills: string[] }
  changelog: string | null
  published_at: string | null
  published_by: string | null
  created_at: string
}

// ── Archive Tables ──────────────────────────────────────────────────

export interface ExecutionArchiveRow {
  execution_id: string
  workspace_id: string
  workflow_name: string | null
  /** C3: ledger 三态 —— NULL = 归档时全部未定价（REAL DEFAULT 0 可空，存量 0 不回填） */
  total_cost: number | null
  total_duration_ms: number
  node_count: number
  success_rate: number
  token_breakdown: string | null
  model_breakdown: string | null
  node_summary: string | null
  chain_info: string | null
  status: string
  archived_at: string
  metadata: string | null
}

export interface WorkspaceArchiveRow {
  workspace_id: string
  name: string
  description: string | null
  source: string | null
  execution_count: number
  total_cost: number | null
  total_duration_ms: number
  created_at: string | null
  archived_at: string
  metadata: string | null
  extracted_experiences: number
  extracted_skills: number
  extracted_workflows: number
  extracted_agents: number
  analysis_report: string | null
  file_deleted: number
}

export interface ArchiveStats {
  total_executions: number
  total_cost: number | null
  avg_duration_ms: number
  avg_cost_per_execution: number | null
  success_rate: number
  archived_workspaces: number
  archived_workspace_cost: number | null
}

export interface CostTrend {
  date: string
  cost: number | null
  execution_count: number
}

export interface WorkflowStat {
  workflow_name: string
  execution_count: number
  success_rate: number
  avg_duration_ms: number
  avg_cost: number | null
}

export interface LeaderboardEntry {
  workflow_name: string
  metric_value: number
  execution_count: number
}

// ── Cabin (directory-bound long-lived cockpit) ──
export type CabinStatus = 'draft' | 'initializing' | 'active' | 'dormant' | 'archived'

export interface CabinRow {
  id: string
  name: string
  path: string
  workspace_id: string | null
  main_session_id: string | null
  requirements: string
  status: CabinStatus
  mainline_strategy: string
  org: string | null
  init_state: string | null
  cockpit_prefs: string | null
  version: number
  created_at: string
  updated_at: string
  last_active_at: string | null
  archived_at: string | null
  /** 软删除时间（2026-11-15）：非空 = 已删。计费与历史行保留，只是不再出现在列表/接口。 */
  deleted_at: string | null
}

export type CabinJobKind = 'task' | 'workflow' | 'subagent'

export interface CabinJobRow {
  id: string
  cabin_id: string
  kind: CabinJobKind
  ref_id: string | null
  session_id: string | null
  title: string
  mandate: string | null
  prompt: string | null
  created_at: string
  ended_at: string | null
}

export type CabinJobEventKind = 'dispatch' | 'report' | 'attention' | 'handback' | 'human_input' | 'resume' | 'brief' | 'decision' | 'note'

export interface CabinJobEventRow {
  id: string
  job_id: string
  cabin_id: string
  kind: CabinJobEventKind
  actor: string | null
  payload: string | null
  created_at: string
}

/** 独立委派（design 25 §4.2）：不是任务 —— 没有 phase / worktree / 验收。
 *  会话有自己的归档闸（2026-11-25 用户）：state=done 只代表交完结论（活跃），
 *  `archived_at` 有值才是已归档（由汐音管理，可带反思 / wiki 沉淀）。
 *  与 cabin_jobs 账本不合并（CHECK 约束不可扩值），读侧归一化。 */
export type CabinDelegationState = 'queued' | 'running' | 'waiting_input' | 'done' | 'failed' | 'cancelled'

/** 会话创建者（2026-11-27）：同一种会话，只差谁开的。 */
export type CabinDelegationOrigin = 'xiyin' | 'user'

export interface CabinDelegationRow {
  id: string
  cabin_id: string
  title: string
  intent_text: string
  brief: string | null
  autonomy: 'approve' | 'checkpoint' | 'hands-off'
  state: CabinDelegationState
  origin: CabinDelegationOrigin
  doer_session_id: string | null
  result_summary: string | null
  created_at: string
  updated_at: string
  ended_at: string | null
  archived_at: string | null
}

/** 舱内事项（2026-11-24）：零散小待办；与 task 不是一层。 */
export interface CabinItemRow {
  id: string
  cabin_id: string
  seq: number
  kind: 'optimize' | 'fix' | 'idea'
  status: 'todo' | 'delivered' | 'done' | 'dropped'
  title: string
  body: string
  created_at: string
  updated_at: string
  delivered_at: string | null
  closed_at: string | null
  delivery_session_id: string | null
  delivery_message_id: string | null
}

/** 手机设备令牌（M3 · 2026-11-27）：一台设备一条长期令牌。
 *  `token_hash` 是 sha256(明文令牌)，明文只在兑换响应里出现一次；
 *  `token_prefix` 只用于设置页认出是哪一条。 */
export interface DeviceRow {
  id: string
  name: string
  token_hash: string
  token_prefix: string
  platform: string | null
  created_at: string
  last_seen_at: string | null
  revoked_at: string | null
  /** M4 远程拉起：配对时下发的那把 SSH 密钥槽（如 slot-03）；null = 没配远程。 */
  ssh_key_slot: string | null
}
