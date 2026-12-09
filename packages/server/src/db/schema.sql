-- =============================================================================
-- Octopus Unified Schema (schema.sql)
-- Complete database schema: 28 tables + 3 FTS5 virtual tables + 4 triggers
-- This file is idempotent — safe to execute on an empty database.
-- =============================================================================

PRAGMA foreign_keys = ON;

-- =============================================================================
-- Core Tables (from main DB — schema.ts)
-- =============================================================================

-- 1. Workspaces
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- org demotion (2026-10-28): repo_group is a repo-registry key only.
  -- NULL = no repo group (plain directory / main-agent workspace).
  repo_group TEXT,
  description TEXT,
  status TEXT DEFAULT 'active',
  path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user',
  source_schedule_id TEXT,
  -- schema v41 (task-scheduler-decouple): direct task ownership. Replaces the
  -- old `source_schedule_id → schedules.origin_id` reverse lookup.
  -- No FK (S2 polymorphic convention).
  task_id TEXT,
  archive_status TEXT DEFAULT NULL,
  -- Cabin (S2 no FK): directory-bound long-lived cockpit ownership.
  cabin_id TEXT
);

-- 2. Executions
-- schema v40 (task-phase-redesign K4): + phase_index/round_index — v4 round
-- identity (1 execution = 1 round). NULL = v3/generic (non-phase execution).
CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  parent_id TEXT NOT NULL DEFAULT '0',
  child_index INTEGER DEFAULT 0,
  workflow_ref TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  gate_status TEXT DEFAULT 'closed',
  rollback TEXT DEFAULT 'none',
  rollback_on_error INTEGER DEFAULT 0,
  input_values TEXT DEFAULT '{}',
  var_pool TEXT DEFAULT '{}',
  progress INTEGER DEFAULT 0,
  triggered_by TEXT DEFAULT 'manual',
  node_type TEXT NOT NULL DEFAULT 'normal',
  branch TEXT,
  start_commit_id TEXT,
  end_commit_id TEXT,
  name TEXT,
  instance_id TEXT,
  global_session_id TEXT,
  retry_count INTEGER DEFAULT 0,
  pending_hooks TEXT DEFAULT '[]',
  approval_metadata TEXT,
  interaction_metadata TEXT,
  resume_attempts INTEGER DEFAULT 0,
  pipeline_config TEXT DEFAULT '{}',
  chain_retry_count INTEGER DEFAULT 0,
  preset_inputs TEXT DEFAULT NULL,
  harness_status TEXT DEFAULT NULL,
  harness_summary TEXT DEFAULT NULL,
  budget_snapshot TEXT DEFAULT NULL,
  phase_index INTEGER DEFAULT NULL,
  round_index INTEGER DEFAULT NULL,
  -- schema v51 (taskboard-modal-v2 票08, ADR-0025): 人工接管留痕（最小落点 = 执行行，
  -- 不新建 TaskStatus、不动信封 K16）。takeover_at = 停流时刻（现场快照时间点，台账 09 读）；
  -- takeover_delivered_at = 「✓ 确认本 Round 交付」时刻（NULL = 接管进行中 —— 派生规则据此
  -- 把该轮认作「人工接管中」而非「待验收」，交付即放行进 Gate）。两列只出现在被人停掉的轮上。
  takeover_at TEXT DEFAULT NULL,
  takeover_delivered_at TEXT DEFAULT NULL,
  -- schema v41 (task-scheduler-decouple): an execution states WHICH task it serves.
  -- Until v41 the board reached a task's executions only by joining through `schedules`
  -- (origin_type='task'), which forced task code to know the scheduler's table. A
  -- task_id row is also the task-side launch queue — status 'pending' means armed and
  -- waiting behind the concurrency gate, claimed by the built-in task-lifecycle job.
  -- No FK (S2 convention: app-level integrity, so a tasks rebuild can't strand the
  -- ledger).
  task_id TEXT,
  -- 舱归属（2026-11-17）：执行在点火那一刻快照自己属于哪个作战舱 —— 单值、写一次、
  -- 不可改（见下方 trg_executions_cabin_write_once）。来源优先级：
  --   executions.task_id → tasks.cabin_id，其次 workspaces.cabin_id。
  -- NULL = 舱外执行（CLI / 全局 chat / 历史数据）。这是账本归属，不是 cwd 分组：
  -- 执行实际跑在哪个 workspace / 目录，由 workspace_id 决定。
  cabin_id TEXT,
  started_at TEXT,
  completed_at TEXT,
  duration INTEGER,
  -- 归档闸（design 41）：编队里的工作流行；归档后不再列出（不删数据）。
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
);
CREATE INDEX IF NOT EXISTS idx_executions_cabin ON executions(cabin_id);
CREATE INDEX IF NOT EXISTS idx_executions_cabin_archived ON executions(cabin_id, is_archived);

-- 2b. Execution ⇄ 归属会话/任务（2026-11-03 消耗口径）
-- 任务轮靠 executions.task_id 归集，但两类执行拿不到 task_id：
--   · 系统辅助执行（验收规划）—— 挂 task_id 会撞 ux_exec_task_active 单实例闸、
--     并混进看板/run_stats 的「轮」口径，所以插行时故意留 NULL；
--   · 主对话里用 run_workflow 直接跑的工作流 —— 本就没有任务。
-- 关联落这张表，任务账本 / 会话账本按它归集；execution_id 唯一，重复登记只更新。
CREATE TABLE IF NOT EXISTS execution_links (
  execution_id TEXT PRIMARY KEY,
  session_id TEXT,
  task_id TEXT,
  kind TEXT NOT NULL,
  phase_index INTEGER,
  round_index INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_execution_links_session ON execution_links(session_id);
CREATE INDEX IF NOT EXISTS idx_execution_links_task ON execution_links(task_id);

-- 3. Node Executions
CREATE TABLE IF NOT EXISTS node_executions (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  started_at TEXT,
  completed_at TEXT,
  duration INTEGER,
  exit_code INTEGER,
  error TEXT,
  vars_snapshot TEXT,
  outputs TEXT,
  session_id TEXT,
  retry_count INTEGER DEFAULT 0,
  last_retry_at TEXT,
  parent_node_id TEXT,
  iteration_index INTEGER,
  harness_status TEXT,
  harness_interventions TEXT,
  FOREIGN KEY (execution_id) REFERENCES executions(id)
);

-- 4. Node Edges
CREATE TABLE IF NOT EXISTS node_edges (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  from_node_id TEXT NOT NULL,
  to_node_id TEXT NOT NULL,
  edge_type TEXT NOT NULL,
  label TEXT,
  FOREIGN KEY (execution_id) REFERENCES executions(id)
);

-- 5. Branch Executions
CREATE TABLE IF NOT EXISTS branch_executions (
  id TEXT PRIMARY KEY,
  node_execution_id TEXT NOT NULL,
  iteration INTEGER,
  branch_label TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  started_at TEXT,
  completed_at TEXT,
  duration INTEGER,
  output TEXT,
  FOREIGN KEY (node_execution_id) REFERENCES node_executions(id)
);

-- 6. Chat Sessions
CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT,
  is_active INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  provider TEXT DEFAULT 'claude',
  provider_session_id TEXT
);

-- 6b. Session prompt cache stability (schema v56)
-- The provider cache is prefix-based: tools → system → messages. Any change
-- before the history invalidates the whole cached prefix. A session therefore
-- freezes its system prompt (persona + memory snapshot) and its expert roster
-- on first use, so resumed turns keep the exact same prefix. Volatile facts
-- (task status / spec notices / authoring resources) travel as a trailing
-- <system-reminder> on the user message, never as a system-prompt mutation.
CREATE TABLE IF NOT EXISTS session_prompt_snapshots (
  session_id    TEXT PRIMARY KEY,
  system_prompt TEXT NOT NULL,
  prompt_hash   TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_expert_rosters (
  session_id TEXT PRIMARY KEY,
  experts    TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

-- 6c. Session role state (schema v57; expert_kind v59)
-- A session's active identity is a *role switch* delivered as an append-only
-- role card on the user message, NOT a system-prompt mutation. revision bumps
-- on every switch; delivered_revision tracks whether the current card is
-- already in the provider transcript. This keeps tools/system/agents stable
-- so the prompt-cache prefix survives every switch.
-- v59: expert_kind distinguishes the identity source ('expert' = legacy
-- agency roster, 'clone' = system/user clone). Identity switching targets
-- clones now; legacy rows keep 'expert' so their already-delivered cards
-- stay interpretable.
CREATE TABLE IF NOT EXISTS session_role_states (
  session_id         TEXT PRIMARY KEY,
  active_expert      TEXT,
  expert_kind        TEXT NOT NULL DEFAULT 'expert',
  revision           INTEGER NOT NULL DEFAULT 0,
  delivered_revision INTEGER NOT NULL DEFAULT 0,
  updated_at         TEXT NOT NULL
);

-- 6c-2. Task-thread playbook delivery (schema v61)
-- The per-turn task <system-reminder> has two parts: a tiny status head
-- (refreshed every turn) and a large playbook (identity / discipline / tools /
-- guides) that only changes on identity or state transitions. Sending the
-- playbook once per change keeps the prompt cache intact and stops every turn
-- re-paying for it. `playbook_hash` records which body the provider transcript
-- already holds; a compaction or /clear wipes the row so the next turn
-- re-delivers the full block.
CREATE TABLE IF NOT EXISTS session_turn_context (
  session_id    TEXT PRIMARY KEY,
  playbook_hash TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- 6d. Per-turn debug snapshots (schema v60)
-- The dock's 「调试」 inspector needs what was ACTUALLY handed to the SDK for
-- each turn — the raw user message and the provider message after the role
-- card / transient reminders were appended, the frozen system-prompt append,
-- the sendQuery options, the SDK `system:init` snapshot and getContextUsage().
-- None of that is reconstructible after the fact (the provider transcript is
-- opaque and `sessions.context_usage` is a single overwritten column), so it is
-- written once per turn. Large fields are capped + secret-redacted at capture.
CREATE TABLE IF NOT EXISTS session_turn_debug (
  id                     TEXT PRIMARY KEY,
  session_id             TEXT NOT NULL,
  turn_index             INTEGER NOT NULL,
  user_message_id        TEXT,
  assistant_message_id   TEXT,
  started_at             TEXT NOT NULL,
  ended_at               TEXT,
  status                 TEXT NOT NULL DEFAULT 'running',
  model                  TEXT,
  effort                 TEXT,
  cwd                    TEXT,
  identity               TEXT,
  role_revision          INTEGER NOT NULL DEFAULT 0,
  role_card              TEXT,
  provider_message       TEXT,
  system_prompt          TEXT,
  system_prompt_hash     TEXT,
  sdk_options            TEXT,
  context_usage          TEXT,
  system_init            TEXT,
  usage                  TEXT,
  ttft_ms                INTEGER,
  duration_ms            INTEGER,
  error                  TEXT,
  events                 TEXT,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  UNIQUE(session_id, turn_index),
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_session_turn_debug_session
  ON session_turn_debug(session_id, turn_index DESC);

-- 7. Chat Messages
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  type TEXT DEFAULT 'text',
  content TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL
);

-- 8. Orgs
-- 2026-11-29: org config lives in DB (was orgs/<org>/config.yaml). The filesystem
-- import below is one-time seed only; DB is the source of truth afterwards.
CREATE TABLE IF NOT EXISTS orgs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL,
  prefix TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'gitlab',
  groups_json TEXT NOT NULL DEFAULT '[]',
  clone_base TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT ''
);

-- 8b. Repo registry (2026-11-29)
-- Was: orgs/<org>/repos/{manifest.json|md,index.json|md}. Now DB rows; local git
-- clones stay on disk under projects/<group>/<name> and only their path is stored.
CREATE TABLE IF NOT EXISTS repos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org TEXT NOT NULL,
  name TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT '',
  git_url TEXT NOT NULL,
  branch TEXT NOT NULL DEFAULT 'main',
  manual_tags TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  desc_source TEXT NOT NULL DEFAULT 'none',
  tag_source TEXT NOT NULL DEFAULT 'manual',
  knowledge_line TEXT NOT NULL DEFAULT '',
  local_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org, name)
);
CREATE INDEX IF NOT EXISTS idx_repos_org ON repos(org);
CREATE INDEX IF NOT EXISTS idx_repos_org_group ON repos(org, group_name);

-- 9. Node Token Usages
-- billing NEW-r2: cost_usd 快照列移除 —— 节点/执行/工作区费用全部从 llm_calls 查询时现算。
CREATE TABLE IF NOT EXISTS node_token_usages (
  id TEXT PRIMARY KEY,
  node_execution_id TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
  source TEXT DEFAULT 'node',
  created_at TEXT NOT NULL,
  FOREIGN KEY (node_execution_id) REFERENCES node_executions(id)
);

-- 10. Agent Events
CREATE TABLE IF NOT EXISTS agent_events (
  node_execution_id TEXT NOT NULL,
  event_order       INTEGER NOT NULL,
  turn_index        INTEGER NOT NULL,
  event_type        TEXT NOT NULL,
  timestamp         INTEGER NOT NULL,
  content           TEXT,
  content_length    INTEGER DEFAULT 0,
  tool_call_id      TEXT,
  tool_name         TEXT,
  tool_input        TEXT,
  tool_result       TEXT,
  tool_is_error     INTEGER DEFAULT 0,
  tool_duration_ms  INTEGER,
  status_value      TEXT,
  error_code        TEXT,
  error_message     TEXT,
  PRIMARY KEY (node_execution_id, event_order)
);

-- 11. LLM Calls
CREATE TABLE IF NOT EXISTS llm_calls (
  id                    TEXT PRIMARY KEY,
  -- v47 (billing-coverage-2 票04, KD17「归属维度可得性如实」): node_execution_id /
  -- execution_id 放宽为可空 —— 聊天/压缩类行(session_compress/clone_chat/global_chat)
  -- 没有执行链路，归属只到 session 级，不造 FK 目标。FK 保留：非 NULL 值仍须真实。
  node_execution_id     TEXT,
  execution_id          TEXT,
  turn_index            INTEGER NOT NULL,
  call_index            INTEGER NOT NULL,
  message_id            TEXT,
  model                 TEXT,
  stop_reason           TEXT,
  timestamp             INTEGER NOT NULL,
  duration_ms           INTEGER NOT NULL,
  ttft_ms               INTEGER,
  input_tokens          INTEGER NOT NULL DEFAULT 0,
  output_tokens         INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens     INTEGER NOT NULL DEFAULT 0,
  cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
  -- billing NEW-r2：钱不落账本 —— 快照列(cost_usd/cost_native/cost_currency/
  -- price_status)整体移除，费用一律查询时按 billing_price_config 窗口现算。
  workspace_id          TEXT,
  workflow_ref          TEXT,
  node_id               TEXT,
  session_id            TEXT,
  instance_id           TEXT,
  -- billing-coverage-2 v46 (KD20/KD21): 来源维度。新行经共用落账 helper 必带枚举值；
  -- 老行由 backfillLlmCallSourcePath 回填（推不出 = unknown），不造假归属。
  source_path           TEXT,
  FOREIGN KEY (node_execution_id) REFERENCES node_executions(id)
);

-- 11b. Session provider usage baseline (2026-11-09 token 账本修复)
-- Claude Agent SDK 的 result.modelUsage 是**跨 turn 的会话累计**（SDK 文档：
-- 「cumulative across turns in streaming-input sessions — read the latest result
-- rather than summing across results」）。每轮把它当本轮用量落账 = 整段会话被
-- 重复记 N 遍（真机：一个 chat 记账 87M cache-read，真实累计只有 11M）。
-- 落账方要差分成增量，就必须记住「上一份累计快照」—— 一会话一行，进程重启
-- 也在；provider 会话 id 变化（/clear、重开会话）= 累计从头开始，基线归零。
-- 刻意不做 FK（同 llm_calls.session_id）：账本旁路不得因会话行缺失而失败。
CREATE TABLE IF NOT EXISTS session_provider_usage (
  session_id          TEXT PRIMARY KEY,
  provider_session_id TEXT,
  -- JSON: { [model]: { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens } }
  usage               TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

-- 12. Optimization Suggestions
CREATE TABLE IF NOT EXISTS optimization_suggestions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  workflow_ref TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  node_id TEXT,
  severity TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  detection TEXT NOT NULL,
  diagnosis TEXT NOT NULL,
  prescription TEXT NOT NULL,
  impact_estimate TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  applied_at TEXT,
  applied_changes TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
);

-- 13. Execution Summaries
CREATE TABLE IF NOT EXISTS execution_summaries (
  id          TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  workflow_ref TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  summary     TEXT NOT NULL,
  status      TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  failed_nodes TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (execution_id) REFERENCES executions(id)
);

-- 14. Pipeline State
CREATE TABLE IF NOT EXISTS pipeline_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL UNIQUE,
  chain_status TEXT NOT NULL DEFAULT 'idle',
  config_hash TEXT,
  config_change_strategy TEXT NOT NULL DEFAULT 'snapshot',
  last_execution_id TEXT,
  started_at TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

-- 15. Schedules — A JOB DEFINITION, nothing else.
-- v37/v38 grew this table until it also carried a task: origin_type/origin_id/origin_role/
-- assoc_meta (a schedule row POINTING AT a task), a `config` that doubled as a round
-- cursor, and the run-phase columns the per-task envelope parked in. v41 moved the WHEN
-- onto tasks.trigger_*; 票03 moved the runs onto executions.task_id; v42 takes the rest.
--
-- v42 drops: origin_type / origin_id / origin_role / assoc_meta (a definition never needs
-- to know who asked for it) and scheduled_at (the envelope's one-shot due time, superseded
-- by tasks.next_fire_at). v42 keeps status + claimed_at: they are the pump's own run-state
-- for its cron/agent jobs (manual trigger, aborting a live fire, the stale sweep).
-- Removing those means moving that state onto schedule_executions — a separate change with
-- its own risk surface, and nothing task-shaped reads them any more.
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cron_expression TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  workspace_id TEXT,
  workflow_ref TEXT,
  input_values TEXT DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  timeout_seconds INTEGER NOT NULL DEFAULT 3600,
  notify_on_failure INTEGER NOT NULL DEFAULT 0,
  notify_channel TEXT,
  notify_target TEXT,
  container_execution_id TEXT,
  missed_alert_dismissed_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  next_trigger_at TEXT,
  job_type TEXT NOT NULL DEFAULT 'workflow',
  config TEXT NOT NULL DEFAULT '{}',
  parallel_policy TEXT NOT NULL DEFAULT 'skip',
  description TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  max_retain INTEGER NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'queued',
  claimed_at TEXT,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
);

-- 16. Schedule Executions
CREATE TABLE IF NOT EXISTS schedule_executions (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  execution_id TEXT,
  status TEXT NOT NULL DEFAULT 'triggered',
  trigger_type TEXT NOT NULL DEFAULT 'scheduled',
  triggered_at TEXT NOT NULL,
  timezone_offset TEXT NOT NULL,
  timezone_iana TEXT NOT NULL,
  duration_ms INTEGER,
  skip_reason TEXT,
  missed_reason TEXT,
  retry_of TEXT,
  error_summary TEXT,
  exit_code INTEGER,
  agent_output TEXT,
  model_used TEXT,
  token_usage TEXT DEFAULT '{}',
  metadata TEXT DEFAULT '{}',
  triggered_by TEXT,
  workspace_id TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  FOREIGN KEY (schedule_id) REFERENCES schedules(id),
  FOREIGN KEY (execution_id) REFERENCES executions(id)
);

-- 17. Schedule Audit Logs (immutable)
CREATE TABLE IF NOT EXISTS schedule_audit_logs (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT NOT NULL DEFAULT 'system',
  schedule_id TEXT,
  schedule_name TEXT,
  workspace_id TEXT NOT NULL,
  changes TEXT,
  created_at TEXT NOT NULL
);

-- 18. Scheduler State
CREATE TABLE IF NOT EXISTS scheduler_state (
  id INTEGER PRIMARY KEY DEFAULT 1,
  last_heartbeat TEXT,
  schema_version INTEGER NOT NULL DEFAULT 21,
  missed_alert_pending INTEGER NOT NULL DEFAULT 0
);

-- 19. Scheduler Audit Logs (immutable)
CREATE TABLE IF NOT EXISTS scheduler_audit_logs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'system',
  changes TEXT,
  ip_address TEXT,
  workspace_id TEXT,
  created_at TEXT NOT NULL
);

-- 20. Schedule Workspaces
CREATE TABLE IF NOT EXISTS schedule_workspaces (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  execution_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  branch_suffix TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  error TEXT,
  FOREIGN KEY (schedule_id) REFERENCES schedules(id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (execution_id) REFERENCES executions(id)
);

-- =============================================================================
-- Scheduling v41 (task-scheduler-decouple — ADR-0021)
--
-- NO new tables. `schedules` returns to being ONLY a job definition; every column
-- that existed to bind a definition to a task (origin_type / origin_id / origin_role /
-- assoc_meta) plus the envelope's due-time column (scheduled_at) are dropped in v42.
-- status + claimed_at stay: the pump's run-state for its OWN jobs. v39 pre-created one
-- parked envelope row per task — that is how task and scheduler ended up owning each
-- other's lifecycle (see ADR-0021 背景).
--
-- What task launching uses instead:
--   tasks.trigger_*       WHEN a task wants to run — the task's own data.
--   executions.task_id    the launch instance IS the execution row; one row per v4
--                         round, status 'pending' = armed and waiting behind the
--                         concurrency gate.
--   ux_exec_task_active   「one task, one live instance」as a DB constraint.
--
-- A third job_type ('job') runs a registered TypeScript handler on the same cron /
-- enabled / timeout / consecutive_failures machinery as workflow and agent jobs. The
-- system's single built-in job (task-lifecycle) is the one unit allowed to know both
-- worlds: it arms due tasks, watches their executions, advances phases, reaps orphans.
-- =============================================================================

-- Execution → task direct link (replaces the join through schedules the board needed)
CREATE INDEX IF NOT EXISTS idx_exec_task ON executions(task_id, created_at DESC)
  WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ws_task ON workspaces(task_id) WHERE task_id IS NOT NULL;

-- Single-instance latch over TASK INSTANCES: a root row (v3 and everything pre-v44)
-- plus every tagged v4 ROUND (parent_id = '0' OR phase_index IS NOT NULL). A violating
-- insert IS the 「已触发/排队中/本轮在飞」 answer — the pre-v41 equivalent was ~10 guard
-- queries plus a borrowed UNIQUE index on schedule_executions.
--
-- Why rounds are IN on purpose (task-exec-tree, 2026-09-15): a v4 round now chains under
-- the task's previous instance (parent_id = 上一轮), so the task's run history reads as
-- ONE tree in the ws view. The chains must keep holding the latch or 「一个任务一个在飞」
-- would evaporate for every round after the first. The instance predicate also keeps
-- legacy parented non-phase rows out of the latch.
--
-- Written as NOT IN (terminal) rather than IN (active) ON PURPOSE: an execution is alive
-- in five statuses (pending, running, paused, pending_approval, pending_resume — a
-- waiting approval or interaction node still holds its workspace), and any status added
-- later must default to HOLDING the slot. An allow-list would silently let a task be
-- double-launched the day someone adds a sixth live status. A row stranded in a
-- non-terminal status is the built-in task-lifecycle job's reconciliation pass to
-- resolve, not a license to run a second copy.
CREATE UNIQUE INDEX IF NOT EXISTS ux_exec_task_active ON executions(task_id)
  WHERE task_id IS NOT NULL AND (parent_id = '0' OR phase_index IS NOT NULL)
    AND status NOT IN ('completed','completed_with_failures','failed','cancelled','aborted','skipped','rejected');
-- The job's claim scan — armed-but-not-started task launches, globally ordered.
-- (task_id, created_at) serves 「this task's queue」, which is never the bottleneck: a
-- task has at most one armed instance (ux_exec_task_active) and that index makes the
-- lookup a single-row unique probe, so no task_id index is needed for it either. What
-- needs its own index is the job's per-tick scan across ALL tasks, which filters on
-- status alone and therefore cannot use a task_id-leading index.
--
-- The job is the only owner of the claim queue (票03 deleted the scheduler's own claim
-- loop), so armed-but-not-started task launches park here exactly like any other launch.
CREATE INDEX IF NOT EXISTS idx_exec_pending_claimable ON executions(created_at)
  WHERE task_id IS NOT NULL AND status = 'pending';

-- =============================================================================
-- Agent Tables (from agent_memory.db — agent-schema.ts + agent-migrations/)
-- =============================================================================

-- 21. Sessions
-- scope_id semantics (schema v38): retargeted to tasks.id (was schedules.id soft-link).
-- The writer is the autosave seam (clone/index.ts) + POST /api/tasks (SG3) — both set
-- scope_id = task.id after creating a draft task bound to this chat session. The
-- back-ref lives on tasks.source_chat_session_id.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '新会话',
  clone_name TEXT,
  perspective_clone_name TEXT,
  session_type TEXT NOT NULL DEFAULT 'main',
  is_active INTEGER NOT NULL DEFAULT 1,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  -- design 41 归档闸（2026-12-09 用户口径）：归档 ≠ 删除，也不等于「结束」。
  -- 0/1 与 is_active / is_deleted 同风格；归档时间读 updated_at（归档后不再写）。
  is_archived INTEGER NOT NULL DEFAULT 0,
  scope_id TEXT,
  -- Which agent provider runs this session's turns: 'claude' (default) or 'pi'.
  -- Chosen at birth; the chat route reads it to pick the provider instance.
  provider TEXT NOT NULL DEFAULT 'claude',
  provider_session_id TEXT,
  cwd TEXT,
  workspace_id TEXT,
  -- Cabin (S2 no FK): cabin main/orchestrator or task author/doer session.
  cabin_id TEXT,
  -- Last provider-reported context usage (JSON, SDK context_usage payload).
  -- Turn-granular; persisted so the composer ctx chip paints on a cold load.
  context_usage TEXT,
  last_message_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 21b. Tasks (schema v38 — first-class task domain; v2-D1)
-- Owns draft→ready→running→done/failed/aborted lifecycle + task_spec (WHAT) +
-- resource/skill bindings. S2 polymorphic origin: NO schedule_id / execution_id /
-- claimed_at here — the link to schedules is via
-- `schedules WHERE origin_type='task' AND origin_id=task.id` (no FK; integrity via
-- app-level cascade-reap + orphan reaper, SG12). task_spec is the structured WHAT
-- (D9); resources (workspace-scope → workflow.requires at dispatch, v2-D13/SG7) and
-- authoring_resources (draft-scope, prompt-injected into the task-author session,
-- v2-D8/D13) live as their own JSON columns for query/provisioning convenience.
-- Autosave (clone/index.ts) writes ONLY name+updated_at — never task_spec/resources
-- or version (SG8). status CHECK enforces the lifecycle states (claimed folded into
-- running, v2-D14); soft-deleted drafts/ready carry deleted_at, not a status value.
-- schema v40 (task-phase-redesign K3/K4): + awaiting_review / archiving (v4 gate
-- states); 'failed' KEPT in the CHECK for v3 legacy rows (K13 停用不物理删 — v4
-- derivation never writes it, existing rows must remain readable). + workspace_id
-- (K4): the task's bound workspace — NULL = never triggered; first trigger creates
-- + binds, later rounds reuse (票 05 dispatchPhaseRound).
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  -- org demotion (2026-10-28): repo_group is a repo-registry key only —
  -- used to resolve project_ids → local repo paths. NULL = no repos bound.
  repo_group TEXT,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ready','running','awaiting_review','archiving','done','failed','aborted')),
  source_chat_session_id TEXT,
  task_spec TEXT NOT NULL DEFAULT '{}',
  authoring_resources TEXT NOT NULL DEFAULT '[]',
  resources TEXT NOT NULL DEFAULT '[]',
  skills TEXT NOT NULL DEFAULT '[]',
  project_ids TEXT NOT NULL DEFAULT '[]',
  workflow_ref TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT,
  -- 归档闸（design 41）：status=done 是「交完活」，is_archived 是「我不想再看见它」。
  -- 与 status 正交，不新增 status 取值（先例：cabin_delegations.archived_at）。
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  workspace_id TEXT DEFAULT NULL,
  -- ── schema v41 (task-scheduler-decouple) ── WHEN the task wants to run, owned by
  -- the task. Before v41 `tasks` had no trigger columns at all: the due time lived
  -- on a private `schedules` row that `readyTask` pre-created and parked
  -- ('draft'), so "arming" a task meant flipping that row — which is why task and
  -- scheduler ended up owning each other's lifecycle (see ADR-0021).
  --   manual — a human presses 触发 (writes next_fire_at = now once)
  --   once   — one-shot at trigger_at
  --   cron   — recurring; next_fire_at recomputed after each fire
  -- next_fire_at is the SINGLE due cursor the scheduler's scan reads (once: =
  -- trigger_at; cron: computed by cron-utils.calculateNextExecutions). The task
  -- side owns all of it; the scheduler never writes these columns.
  trigger_mode TEXT NOT NULL DEFAULT 'manual'
    CHECK (trigger_mode IN ('manual','once','cron')),
  trigger_at TEXT,
  cron_expression TEXT,
  cron_timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  trigger_enabled INTEGER NOT NULL DEFAULT 1,
  next_fire_at TEXT,
  last_fired_at TEXT,
  -- ── schema v50 (taskboard-modal-v2 票01, ADR-0025) ── 「一面两会话」的「做」面：
  -- 一 task 唯一的 task-doer 会话（chat_sessions.id，跑在任务绑定 workspace 上，
  -- 懒建 + 幂等，跨 Round 延续）。刻意不做 FK —— chat_sessions 属 workspace 域、
  -- 生命周期独立（同 tasks.workspace_id 先例）；NULL = 从未开过对话。
  -- 「谈」面仍是 source_chat_session_id（sessions 表，task-author），互不侵犯。
  doer_session_id TEXT,
  -- ── schema v50+ (归档资产化 P3 票06) ── 语义摘要进任务板：归档总结生成链把总结的
  -- 「独立字段」（干了什么/关键决策/产出指针多面摘要）写这里，任务板搜索 LIKE 命中
  -- name ∨ semantic_summary。ADDITIVE only（无新表、无新基建，非 FTS——LIKE 即现状最小档）；
  -- 历史已归档 task 无摘要 = NULL（宽容读、搜索不崩）。走 ensureColumn 补列（既有库），
  -- 新库由本 CREATE 直接带上。
  semantic_summary TEXT,
  -- Cabin (S2 no FK): cockpit ownership.
  cabin_id TEXT,
  FOREIGN KEY (source_chat_session_id) REFERENCES sessions(id)
);

-- 21c. Task Phase Acceptances (schema v40 — task-phase-redesign K4)
-- The 验收 Gate ledger: one row per human decision on a phase round
-- (accepted | rejected + feedback). APPEND-ONLY — a round's decision is a
-- historical fact; corrections append a new row, never mutate. No FK on
-- task_id (S2 polymorphic-integrity convention: app-level cascade, same as
-- schedules.origin_id) so future tasks rebuilds can't strand the ledger.
-- UPDATE/DELETE blocked by triggers (mirrors the schedule_audit_logs precedent).
CREATE TABLE IF NOT EXISTS task_phase_acceptances (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  phase_index INTEGER NOT NULL,
  round_index INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('accepted','rejected')),
  feedback TEXT,
  decided_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_phase_acceptances_task_phase
  ON task_phase_acceptances(task_id, phase_index);

CREATE TRIGGER IF NOT EXISTS prevent_task_phase_acceptance_update
  BEFORE UPDATE ON task_phase_acceptances
  BEGIN SELECT RAISE(ABORT, 'task_phase_acceptances is append-only'); END;

CREATE TRIGGER IF NOT EXISTS prevent_task_phase_acceptance_delete
  BEFORE DELETE ON task_phase_acceptances
  BEGIN SELECT RAISE(ABORT, 'task_phase_acceptances is append-only'); END;

-- 22. Messages
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'text',
  metadata TEXT,
  tool_calls TEXT,
  is_summary INTEGER NOT NULL DEFAULT 0,
  is_compressed INTEGER NOT NULL DEFAULT 0,
  is_edited INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'main',
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);

-- 23. Clones
CREATE TABLE IF NOT EXISTS clones (
  name TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  persona TEXT NOT NULL,
  skills TEXT NOT NULL DEFAULT '[]',
  workspace_ref TEXT NOT NULL DEFAULT '{}',
  memory_scope TEXT NOT NULL DEFAULT '[]',
  last_active_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 24. Evolution Log
CREATE TABLE IF NOT EXISTS evolution_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_name TEXT NOT NULL,
  change_type TEXT NOT NULL,
  level TEXT NOT NULL,
  summary TEXT NOT NULL,
  diff_path TEXT,
  rolled_back INTEGER NOT NULL DEFAULT 0,
  timestamp TEXT NOT NULL
);

-- 25. Experiences (v2 — schema version 35: +scope, scope_ref, pattern_tags, outcome, source_type, execution_id, node_id)
CREATE TABLE IF NOT EXISTS experiences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_name TEXT NOT NULL,
  content TEXT NOT NULL,
  source_session_id TEXT,
  created_at TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'agent',
  scope_ref TEXT DEFAULT NULL,
  pattern_tags TEXT DEFAULT '[]',
  outcome TEXT DEFAULT NULL,
  source_type TEXT NOT NULL DEFAULT 'session',
  execution_id TEXT DEFAULT NULL,
  node_id TEXT DEFAULT NULL
);

-- 26. Safety Events
CREATE TABLE IF NOT EXISTS safety_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  operation TEXT NOT NULL,
  decision TEXT NOT NULL,
  actor TEXT NOT NULL,
  context TEXT,
  timestamp TEXT NOT NULL
);

-- 27. Reports
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  task_name TEXT NOT NULL,
  date TEXT NOT NULL,
  file_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',
  created_at TEXT NOT NULL
);

-- 28. Scheduled Job Executions (from agent migration 002)
CREATE TABLE IF NOT EXISTS scheduled_job_executions (
  id TEXT PRIMARY KEY,
  job_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  report_path TEXT,
  report_summary TEXT,
  error_message TEXT,
  trigger_type TEXT NOT NULL DEFAULT 'cron',
  metadata TEXT
);

-- 29. Billing — 价格配置与全局计费设置 (billing NEW-r2：查询时算价的规则表)
-- 单价语义 = 金额 / 1M tokens（KD6）。每模型至多一条「兜底价」(valid_from/valid_to 双 NULL，
-- 全时段生效，晚配价立即回算历史)；「时间段价」至少一端有界、半开区间 [from, to)（本地日界，
-- 同 KD24 口径）、同模型互不重叠（写入侧校验 + SQL 侧命中去重双保险）。
-- model_id = 归一化后的规范模型名（shared normalizeModelId，落账/配价双端同一函数）。
CREATE TABLE IF NOT EXISTS billing_price_config (
  id                     TEXT PRIMARY KEY,
  vendor                 TEXT NOT NULL,
  model_id               TEXT NOT NULL,
  input_unit_price       REAL NOT NULL,
  output_unit_price      REAL NOT NULL,
  cache_write_unit_price REAL NOT NULL,
  cache_read_unit_price  REAL NOT NULL,
  currency               TEXT NOT NULL CHECK (currency IN ('USD','CNY')),
  valid_from             INTEGER,   -- epoch ms，本地零点；NULL = 不设下界
  valid_to               INTEGER,   -- epoch ms，本地零点；NULL = 不设上界
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL
);

-- 兜底价每模型至多一条（双 NULL 行）；时间段行的互不重叠无法用索引表达，由写入校验保证。
CREATE UNIQUE INDEX IF NOT EXISTS ux_price_catchall ON billing_price_config(model_id)
  WHERE valid_from IS NULL AND valid_to IS NULL;
CREATE INDEX IF NOT EXISTS ix_price_match ON billing_price_config(model_id, valid_from);

-- key/value 全局设置：usd_to_cny（1 USD = N CNY 手工汇率，KD7）、display_currency（展示币种，KD8）。
-- 内置键的默认值兜底在 billing-dao 侧（getSetting），不在此种子，避免覆盖用户后改的值。
CREATE TABLE IF NOT EXISTS billing_setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- =============================================================================
-- FTS5 Virtual Tables (from agent DB)
-- =============================================================================

CREATE VIRTUAL TABLE IF NOT EXISTS session_memory_fts USING fts5(
  session_id,
  summary,
  session_title,
  created_at,
  source
);

-- FTS5 v2: scope-aware columns (schema version 35)
-- Blue-green migration: old table is dropped and replaced by v2 in schema.ts migration.
-- External content mode (no content= param): manual sync via DAO.
CREATE VIRTUAL TABLE IF NOT EXISTS experiences_fts USING fts5(
  skill_name,
  content,
  scope,
  scope_ref,
  pattern_tags
);

CREATE VIRTUAL TABLE IF NOT EXISTS reports_fts USING fts5(
  task_name,
  content
);

-- =============================================================================
-- Indexes — Core Tables
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_executions_workspace ON executions(workspace_id);
CREATE INDEX IF NOT EXISTS idx_executions_parent ON executions(parent_id);
CREATE INDEX IF NOT EXISTS idx_node_execs_execution ON node_executions(execution_id);
CREATE INDEX IF NOT EXISTS idx_node_edges_execution ON node_edges(execution_id);
CREATE INDEX IF NOT EXISTS idx_branch_execs_node ON branch_executions(node_execution_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_workspace ON chat_sessions(workspace_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON chat_messages(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_node_token_usages_node ON node_token_usages(node_execution_id);
CREATE INDEX IF NOT EXISTS idx_ntu_composite ON node_token_usages(node_execution_id, model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens);
-- agent_events: node 维度查询走 PK (node_execution_id, event_order) 左前缀即可,
-- 曾有 idx_agent_events_node(node_execution_id) 与之重复 — v43 起删除(迁移侧 DROP)。
-- idx_agent_events_ts 服务 data-retention 的 `timestamp < ?` 范围清理。
CREATE INDEX IF NOT EXISTS idx_agent_events_turn ON agent_events(node_execution_id, turn_index);
CREATE INDEX IF NOT EXISTS idx_agent_events_ts ON agent_events(timestamp);
CREATE INDEX IF NOT EXISTS idx_llm_calls_node ON llm_calls(node_execution_id);
CREATE INDEX IF NOT EXISTS idx_llm_calls_execution ON llm_calls(execution_id);
CREATE INDEX IF NOT EXISTS idx_llm_calls_timestamp ON llm_calls(timestamp);
CREATE INDEX IF NOT EXISTS idx_llm_calls_workspace_workflow ON llm_calls(workspace_id, workflow_ref);
-- billing-coverage-2 票01: 来源筛选 + 各来源小计（(source_path, timestamp)）。
CREATE INDEX IF NOT EXISTS idx_llm_calls_source_ts ON llm_calls(source_path, timestamp);
-- v49: 会话口径账本聚合（聊天角标 GET /api/sessions/:id/llm-calls + 草稿任务的作者会话花费）。
CREATE INDEX IF NOT EXISTS idx_llm_calls_session ON llm_calls(session_id);
CREATE INDEX IF NOT EXISTS idx_suggestions_workspace ON optimization_suggestions(workspace_id);
CREATE INDEX IF NOT EXISTS idx_suggestions_status ON optimization_suggestions(status);
CREATE INDEX IF NOT EXISTS idx_summaries_workflow ON execution_summaries(workflow_ref, workspace_id);
CREATE INDEX IF NOT EXISTS idx_summaries_created ON execution_summaries(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pipeline_state_status ON pipeline_state(chain_status);
CREATE INDEX IF NOT EXISTS idx_executions_chain_retry ON executions(chain_retry_count);

-- Schedules indexes (org demotion: names are globally unique)
CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_name ON schedules(name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_schedules_enabled ON schedules(enabled, deleted_at);
CREATE INDEX IF NOT EXISTS idx_schedules_next_trigger ON schedules(next_trigger_at) WHERE enabled = 1 AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_schedules_job_type ON schedules(job_type);
CREATE INDEX IF NOT EXISTS idx_schedules_enabled_type ON schedules(enabled, job_type) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_schedules_status ON schedules(status) WHERE deleted_at IS NULL;
-- schema v38: additive origin lookup index (S2 polymorphic association).
-- findSchedulesByOrigin + cascade-reap + orphan reaper use (origin_type, origin_id).
CREATE INDEX IF NOT EXISTS idx_schedules_claimed ON schedules(claimed_at) WHERE claimed_at IS NOT NULL;

-- Schedule executions indexes
CREATE INDEX IF NOT EXISTS idx_sched_execs_schedule ON schedule_executions(schedule_id, triggered_at DESC);
CREATE INDEX IF NOT EXISTS idx_sched_execs_status ON schedule_executions(status);
CREATE INDEX IF NOT EXISTS idx_sched_execs_execution ON schedule_executions(execution_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sched_execs_unique_active ON schedule_executions(schedule_id) WHERE status IN ('triggered', 'running');
CREATE INDEX IF NOT EXISTS idx_sched_execs_schedule_status ON schedule_executions(schedule_id, status) WHERE status IN ('triggered', 'running');

-- Schedule audit indexes
CREATE INDEX IF NOT EXISTS idx_sched_audit_ws ON schedule_audit_logs(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sched_audit_schedule ON schedule_audit_logs(schedule_id, created_at DESC);

-- Scheduler audit indexes
CREATE INDEX IF NOT EXISTS idx_scheduler_audit_schedule ON scheduler_audit_logs(schedule_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scheduler_audit_ws ON scheduler_audit_logs(workspace_id, created_at DESC);

-- Schedule workspaces indexes
CREATE INDEX IF NOT EXISTS idx_sched_ws_schedule ON schedule_workspaces(schedule_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sched_ws_workspace ON schedule_workspaces(workspace_id);

-- =============================================================================
-- Indexes — Agent Tables
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_sessions_clone ON sessions(clone_name);
CREATE INDEX IF NOT EXISTS idx_sessions_active ON sessions(is_active) WHERE is_deleted = 0;
CREATE INDEX IF NOT EXISTS idx_sessions_last_message ON sessions(last_message_at DESC) WHERE is_deleted = 0;
CREATE INDEX IF NOT EXISTS idx_sessions_scope ON sessions(scope_id) WHERE scope_id IS NOT NULL;
-- design 41 归档：编队 / 左栏树 / inbox 都按 (cabin, is_archived) 过滤
CREATE INDEX IF NOT EXISTS idx_sessions_cabin_archived ON sessions(cabin_id, is_archived) WHERE is_deleted = 0;

-- Tasks indexes (schema v38; org demotion: repo_group is a repo-registry key only)
-- kanban listByStatus + repo_group filter (active = deleted_at IS NULL)
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_repo_group_status ON tasks(repo_group, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_repo_group ON tasks(repo_group) WHERE deleted_at IS NULL;
-- autosave seam lookup (find the draft task bound to a chat session)
CREATE INDEX IF NOT EXISTS idx_tasks_source_chat_session ON tasks(source_chat_session_id) WHERE source_chat_session_id IS NOT NULL AND deleted_at IS NULL;
-- board recency sort
CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks(updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_cabin_archived ON tasks(cabin_id, is_archived) WHERE deleted_at IS NULL;
-- schema v41 (ADR-0021): the due-trigger scan. next_fire_at is the single cursor the
-- scheduler reads; partial so it stays tiny (only armed, live, ready tasks index).
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(next_fire_at)
  WHERE deleted_at IS NULL AND status = 'ready' AND trigger_enabled = 1
    AND next_fire_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_summary ON messages(is_summary) WHERE is_summary = 1;
CREATE INDEX IF NOT EXISTS idx_clones_status ON clones(status);
CREATE INDEX IF NOT EXISTS idx_evolution_skill ON evolution_log(skill_name);
CREATE INDEX IF NOT EXISTS idx_evolution_timestamp ON evolution_log(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_experiences_skill ON experiences(skill_name);
-- Experiences v2 indexes (schema version 35)
CREATE INDEX IF NOT EXISTS idx_experiences_scope ON experiences(scope);
CREATE INDEX IF NOT EXISTS idx_experiences_scope_ref ON experiences(scope, scope_ref);
CREATE INDEX IF NOT EXISTS idx_experiences_source_type ON experiences(source_type);
CREATE INDEX IF NOT EXISTS idx_experiences_execution_id ON experiences(execution_id);
CREATE INDEX IF NOT EXISTS idx_experiences_scope_time ON experiences(scope, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_safety_events_type ON safety_events(type);
CREATE INDEX IF NOT EXISTS idx_safety_events_timestamp ON safety_events(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_reports_task ON reports(task_name);
CREATE INDEX IF NOT EXISTS idx_reports_date ON reports(date DESC);
CREATE INDEX IF NOT EXISTS idx_sje_job ON scheduled_job_executions(job_name);
CREATE INDEX IF NOT EXISTS idx_sje_started ON scheduled_job_executions(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sje_status ON scheduled_job_executions(status);

-- =============================================================================
-- Interaction Messages (schema version 31)
-- =============================================================================

-- 29. Interaction Messages
CREATE TABLE IF NOT EXISTS interaction_messages (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  role TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (execution_id) REFERENCES executions(id)
);

CREATE INDEX IF NOT EXISTS idx_interaction_msgs_exec_node
  ON interaction_messages(execution_id, node_id, created_at ASC);

-- =============================================================================
-- Insight Marks (evolution pipeline — immediate marking + batch processing)
-- =============================================================================

CREATE TABLE IF NOT EXISTS insight_marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_name TEXT NOT NULL,
  insight TEXT NOT NULL,
  session_id TEXT,
  marked_at TEXT NOT NULL DEFAULT (datetime('now')),
  processed INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_insight_marks_processed ON insight_marks(processed);
CREATE INDEX IF NOT EXISTS idx_insight_marks_marked_at ON insight_marks(marked_at DESC);

-- =============================================================================
-- Agent Version Management (schema version 33)
-- =============================================================================

-- 30. Agent Versions
CREATE TABLE IF NOT EXISTS agent_versions (
  id TEXT PRIMARY KEY,
  agent_name TEXT NOT NULL,
  version TEXT NOT NULL,
  major INTEGER NOT NULL,
  minor INTEGER NOT NULL,
  patch INTEGER NOT NULL,
  stage TEXT NOT NULL DEFAULT 'stable',
  status TEXT NOT NULL DEFAULT 'draft',
  snapshot TEXT NOT NULL,
  changelog TEXT,
  published_at TEXT,
  published_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(agent_name, version)
);

CREATE INDEX IF NOT EXISTS idx_agent_versions_name_status
  ON agent_versions(agent_name, status);
CREATE INDEX IF NOT EXISTS idx_agent_versions_name_stage
  ON agent_versions(agent_name, stage, published_at DESC);

-- =============================================================================
-- Triggers
-- =============================================================================

-- Immutable audit logs: schedule_audit_logs
CREATE TRIGGER IF NOT EXISTS prevent_audit_update
  BEFORE UPDATE ON schedule_audit_logs
  BEGIN SELECT RAISE(ABORT, 'Audit logs are immutable'); END;

CREATE TRIGGER IF NOT EXISTS prevent_audit_delete
  BEFORE DELETE ON schedule_audit_logs
  BEGIN SELECT RAISE(ABORT, 'Audit logs are immutable'); END;

-- Immutable audit logs: scheduler_audit_logs
CREATE TRIGGER IF NOT EXISTS prevent_scheduler_audit_update
  BEFORE UPDATE ON scheduler_audit_logs
  BEGIN SELECT RAISE(ABORT, 'Audit logs are immutable'); END;

CREATE TRIGGER IF NOT EXISTS prevent_scheduler_audit_delete
  BEFORE DELETE ON scheduler_audit_logs
  BEGIN SELECT RAISE(ABORT, 'Audit logs are immutable'); END;

-- FTS sync triggers for messages
CREATE TRIGGER IF NOT EXISTS messages_after_insert
AFTER INSERT ON messages
WHEN NEW.is_summary = 1
BEGIN
  INSERT INTO session_memory_fts(rowid, session_id, summary, session_title, created_at, source)
  VALUES (NEW.rowid, NEW.session_id, NEW.content,
    (SELECT title FROM sessions WHERE id = NEW.session_id),
    NEW.created_at,
    COALESCE(NEW.source, 'main'));
END;

CREATE TRIGGER IF NOT EXISTS messages_after_delete
AFTER DELETE ON messages
WHEN OLD.is_summary = 1
BEGIN
  DELETE FROM session_memory_fts WHERE rowid = OLD.rowid;
END;

-- =============================================================================
-- Harness Tables (schema version 34)
-- =============================================================================

-- 31. Harness Events — records every detector diagnosis, strategy intervention,
--     agent delegation, and blocked event during workflow execution.
CREATE TABLE IF NOT EXISTS harness_events (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  node_id TEXT,
  timestamp INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  detector TEXT,
  severity TEXT,
  report_json TEXT,
  action_json TEXT,
  result_json TEXT,
  token_usage_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_harness_events_exec ON harness_events(execution_id);
CREATE INDEX IF NOT EXISTS idx_harness_events_time ON harness_events(timestamp);

-- 32. Runtime Incidents — AI-native supervision lifecycle.
--     A detector signal becomes an Incident; exactly one owner (chat / human /
--     http) is responsible for resolving it. `allowed_actions_json` is the
--     runtime-issued whitelist; a supervisor cannot exceed it.
CREATE TABLE IF NOT EXISTS runtime_incidents (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  display_node_id TEXT,
  phase TEXT NOT NULL,
  severity TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  owner_kind TEXT,
  owner_ref TEXT,
  summary TEXT,
  incident_json TEXT NOT NULL,
  decision_json TEXT,
  resolution_source TEXT,
  created_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  resolved_at INTEGER,
  deadline_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_runtime_incidents_exec
  ON runtime_incidents(execution_id, status);
CREATE INDEX IF NOT EXISTS idx_runtime_incidents_status
  ON runtime_incidents(status, created_at);

-- =============================================================================
-- Seed Data
-- =============================================================================

-- Default org (idempotent via UNIQUE constraint on name)
INSERT OR IGNORE INTO orgs (name, path, created_at) VALUES ('xzf', '~/.octopus/orgs/xzf', datetime('now'));

-- Scheduler state singleton (idempotent via PRIMARY KEY)
INSERT INTO scheduler_state (id, schema_version, missed_alert_pending)
  VALUES (1, 21, 0) ON CONFLICT DO NOTHING;

-- =============================================================================
-- Knowledge System Tables
-- =============================================================================

-- pending_review 退役注（票08 清理账，spec 故事28）：本表已物理 drop——skill 草案改走
-- 卡片通道、legacy 执行归档审批流（/api/archive/:id/propose + /api/review）随「审批不复活」
-- 红线整体删除后零消费者。既有库的表与三索引由蓝绿退役脚本
-- services/knowledge/retire-pending-review.ts 处理（**导出归档先于删除**，落
-- `<知识根>/_archive/pending-review-{ts}.json`），真实库执行归主控 ops。此处不再 CREATE。

-- knowledge_effectiveness 边界注（P4 票06 起**消费中**；原 code-review S1 预留注兑现）：
-- 消费面 = services/knowledge/effectiveness-ledger.ts（服务端离线增量解析执行 JSONL +
-- executions.var_pool，wiki 页/锚点引用记账 + blocker↔锚点关联落账）。列义对齐
-- effectiveness v2（spec Implementation Decisions）：cited_count=引用计数（锚点/页被
-- wiki_refs 或 Read 消费的次数，v55 蓝绿改名自旧注入计数 injected_count，历史行保留）、
-- last_cited=最近被引用时间（票08 僵尸 90 天/票09 窄口判据原料）、helpful/not_helpful=
-- blocker 关联判定落账（**判定必须走 LLM seam，勿复活旧关键词匹配近似**——旧
-- effectiveness.ts「词面撞车当因果」教训在其 git 史 cc6b2d4b，红线3 双钉不变）。
-- confidence 列义升级为滚动实测值属票07（DB 真源、页 front-matter 为快照）；本票
-- 写面只落计数、不动 confidence。
CREATE TABLE IF NOT EXISTS knowledge_effectiveness (
  rule_id TEXT PRIMARY KEY,
  cited_count INTEGER NOT NULL DEFAULT 0,
  helpful_count INTEGER NOT NULL DEFAULT 0,
  not_helpful_count INTEGER NOT NULL DEFAULT 0,
  last_cited TEXT DEFAULT NULL,
  confidence REAL NOT NULL DEFAULT 0.5
);

CREATE INDEX IF NOT EXISTS idx_effectiveness_stale ON knowledge_effectiveness(cited_count, confidence, last_cited);

-- effectiveness_cursors（P4 票06）：记账解析器的**增量游标**，持久记至 execution。
-- PK=execution_id ⇒ 同一执行至多解析一次，夜巡/手动重跑零重复记账（红线6 幂等纪律的
-- 落盘面）。parsed_at=解析时刻；citations/helpful/not_helpful/link_status 为本轮该执行
-- 的落账摘要（审计可见，「落账可查」观察面）；wiki 写闸不经此表——纯 DB 记账，
-- 不产 wiki 写操作（票06 零新 opKind；confidence 刷页通道属票07）。
CREATE TABLE IF NOT EXISTS effectiveness_cursors (
  execution_id TEXT PRIMARY KEY,
  parsed_at TEXT NOT NULL,
  citations INTEGER NOT NULL DEFAULT 0,
  helpful INTEGER NOT NULL DEFAULT 0,
  not_helpful INTEGER NOT NULL DEFAULT 0,
  link_status TEXT NOT NULL DEFAULT ''
);

-- =============================================================================
-- Wiki Tables (LLM-WIKI knowledge-loop, schema version 52) — ticket 01
-- =============================================================================

-- SQLite is index/追踪 only — the wiki git repo under
-- ~/.octopus/knowledge/wiki/ is the source of truth.
-- org demotion (2026-10-28): wiki is global — id is the primary key.
CREATE TABLE IF NOT EXISTS wiki_articles (
  id TEXT NOT NULL PRIMARY KEY,
  domain TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  topics TEXT NOT NULL DEFAULT '[]',
  stability TEXT NOT NULL DEFAULT 'stable',
  last_compiled TEXT NOT NULL DEFAULT '',
  sources TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0.5,
  body TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  links TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wiki_articles_domain ON wiki_articles(domain);

-- FTS5, external-content-less mode (no content= param — experiences_fts 先例,
-- header comment L740): rowid alignment with wiki_articles is maintained
-- MANUALLY by the wiki compile service; FTS failures are swallowed non-fatally.
CREATE VIRTUAL TABLE IF NOT EXISTS wiki_fts USING fts5(
  id UNINDEXED,
  domain UNINDEXED,
  title,
  summary,
  topics,
  body
);

-- =============================================================================
-- Knowledge findings (schema version 53) — 知识中心票05 finding 持久最小面
-- =============================================================================

-- 编译期/巡检期发现的语义问题（矛盾/stale/孤儿/缺页/缺引用）。票05 只产不裁：
-- 编译管线写 open 条目 + 对话/diff 卡读（裁决即编译的消费面属票13）。
-- status 三态预留 open/resolved/ignored；真源仍是 wiki git 仓——findings 是
-- 发现流水账（kind 值面预留四态给票13 巡检，本票只写 contradiction）。
CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  pages TEXT NOT NULL DEFAULT '[]',
  raw_ref TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'compile',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_findings_status ON findings(status);
CREATE INDEX IF NOT EXISTS idx_findings_kind_status ON findings(kind, status);

-- =============================================================================
-- Archive Tables (schema version 26)
-- =============================================================================

-- execution_archive: permanent storage for archived execution metrics
CREATE TABLE IF NOT EXISTS execution_archive (
  execution_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  workflow_name TEXT,
  total_cost REAL DEFAULT 0,
  total_duration_ms INTEGER DEFAULT 0,
  node_count INTEGER DEFAULT 0,
  success_rate REAL DEFAULT 0,
  token_breakdown TEXT,
  model_breakdown TEXT,
  node_summary TEXT,
  chain_info TEXT,
  status TEXT NOT NULL,
  archived_at TEXT NOT NULL DEFAULT (datetime('now')),
  metadata TEXT
);

CREATE INDEX IF NOT EXISTS idx_execution_archive_workspace ON execution_archive(workspace_id);
CREATE INDEX IF NOT EXISTS idx_execution_archive_archived ON execution_archive(archived_at);
CREATE INDEX IF NOT EXISTS idx_execution_archive_workflow ON execution_archive(workflow_name);

-- workspace_archive: permanent storage for deleted workspace metadata snapshots
CREATE TABLE IF NOT EXISTS workspace_archive (
  workspace_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT,
  execution_count INTEGER DEFAULT 0,
  total_cost REAL DEFAULT 0,
  total_duration_ms INTEGER DEFAULT 0,
  created_at TEXT,
  archived_at TEXT NOT NULL DEFAULT (datetime('now')),
  metadata TEXT,
  extracted_experiences INTEGER DEFAULT 0,
  extracted_skills INTEGER DEFAULT 0,
  extracted_workflows INTEGER DEFAULT 0,
  extracted_agents INTEGER DEFAULT 0,
  analysis_report TEXT,
  file_deleted INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_workspace_archive_archived ON workspace_archive(archived_at);

-- archive_drafts: cached analysis results to avoid repeated LLM calls
CREATE TABLE IF NOT EXISTS archive_drafts (
  workspace_id TEXT PRIMARY KEY,
  analysis_report TEXT NOT NULL,
  experiences TEXT NOT NULL DEFAULT '[]',
  skills TEXT NOT NULL DEFAULT '[]',
  stats TEXT NOT NULL DEFAULT '{}',
  workflows TEXT NOT NULL DEFAULT '[]',
  token_stats TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- subagent_runs: 主 Agent 派生的子代理（SDK Task/Agent 工具）作业记录。
-- 数据源 = provider 的 `subagent` chunk（task_started / task_progress / log /
-- task_completed）。`id` 是 SDK task_id，同时也是 transcript 的 agentId；
-- `steps` 是 JSON 数组（与 chat 工具时间线同形的日志块）。token 由宿主读取
-- `subagents/agent-<id>.jsonl` 汇总后回填（SDK 的 task usage 在代理端点全为 0）。
CREATE TABLE IF NOT EXISTS subagent_runs (
  id                     TEXT PRIMARY KEY,
  session_id             TEXT NOT NULL,
  parent_tool_use_id     TEXT,
  agent_type             TEXT,
  description            TEXT,
  prompt                 TEXT,
  status                 TEXT NOT NULL DEFAULT 'running',
  started_at             TEXT NOT NULL,
  ended_at               TEXT,
  summary                TEXT,
  model                  TEXT,
  cwd                    TEXT,
  sdk_session_id         TEXT,
  input_tokens           INTEGER NOT NULL DEFAULT 0,
  output_tokens          INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_creation_tokens  INTEGER NOT NULL DEFAULT 0,
  tool_uses              INTEGER NOT NULL DEFAULT 0,
  duration_ms            INTEGER,
  step_count             INTEGER NOT NULL DEFAULT 0,
  steps                  TEXT,
  -- 2026-12-06: MoA 专家产物（JSON 数组 [{path,bytes}]）。原生子代理为 NULL。
  artifacts              TEXT,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_subagent_runs_session
  ON subagent_runs(session_id, started_at DESC);

-- background_runs: `run_in_background` 的后台作业（dev 服务 / monitor …）。
-- 2026-11-24 用户 #1（活动日志）：SDK 的 `background_tasks_changed` 只是运行中
-- 电平，结束即出队；这里按电平 upsert running 行、按 `task_notification` 收口，
-- 留下「今天跑过什么」。输出尾不落库（走 get_task_output 实时读，≤8 KiB）；
-- output_file 只记 CLI 给的路径，供结束后再读一次。
CREATE TABLE IF NOT EXISTS background_runs (
  id            TEXT PRIMARY KEY,
  session_id    TEXT NOT NULL,
  task_id       TEXT NOT NULL,
  run_id        TEXT,
  description   TEXT NOT NULL,
  task_type     TEXT,
  status        TEXT NOT NULL DEFAULT 'running',
  summary       TEXT,
  output_file   TEXT,
  started_at    TEXT NOT NULL,
  ended_at      TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_background_runs_task
  ON background_runs(session_id, task_id);
CREATE INDEX IF NOT EXISTS idx_background_runs_session
  ON background_runs(session_id, started_at DESC);

-- ── Cabin (directory-bound long-lived cockpit) ──
-- S2 convention: cross-domain links carry NO foreign key; app-level cascade.
CREATE TABLE IF NOT EXISTS cabins (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  workspace_id TEXT,
  main_session_id TEXT,
  requirements TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','initializing','active','dormant','archived')),
  mainline_strategy TEXT NOT NULL DEFAULT 'clean-main',
  org TEXT,
  init_state TEXT,
  cockpit_prefs TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_active_at TEXT,
  archived_at TEXT,
  -- 软删除（2026-11-15）：删舱不清账 —— 行留在表里，计费 / Trace / 验收历史都还在，
  -- 只是不再出现在列表和接口里。一个目录一个舱的唯一约束只约束「活着的舱」，
  -- 所以软删之后同一个目录还能再建新舱。
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cabins_path ON cabins(path) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_cabins_status ON cabins(status);

CREATE TABLE IF NOT EXISTS cabin_jobs (
  id TEXT PRIMARY KEY,
  cabin_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('task','workflow','subagent')),
  ref_id TEXT,
  session_id TEXT,
  title TEXT NOT NULL,
  mandate TEXT,
  prompt TEXT,
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cabin_jobs_cabin ON cabin_jobs(cabin_id, created_at);

CREATE TABLE IF NOT EXISTS cabin_job_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  cabin_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT,
  payload TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cabin_job_events_job ON cabin_job_events(job_id, created_at);
CREATE TRIGGER IF NOT EXISTS trg_cabin_job_events_no_update
BEFORE UPDATE ON cabin_job_events BEGIN SELECT RAISE(ABORT, 'cabin_job_events is append-only'); END;
-- DELETE is reserved for cabin cascade cleanup (app-level, S2); no app path deletes events otherwise.

-- 独立委派（design 25 §4.2）：轻量工作实体，不是任务 —— 没有 phase / worktree /
-- 验收 / 归档。不复用 cabin_jobs：那一列 kind 带 CHECK（不可扩值），账本不合并，
-- 读侧归一化成同一种 WorkRow。CREATE ... IF NOT EXISTS 让老库 applySchema 时自动补表。
CREATE TABLE IF NOT EXISTS cabin_delegations (
  id TEXT PRIMARY KEY,
  cabin_id TEXT NOT NULL,
  title TEXT NOT NULL,
  intent_text TEXT NOT NULL,
  brief TEXT,
  autonomy TEXT NOT NULL DEFAULT 'checkpoint'
    CHECK (autonomy IN ('approve','checkpoint','hands-off')),
  state TEXT NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','running','waiting_input','done','failed','cancelled')),
  -- 会话创建者（2026-11-27 用户）：同一种会话，只差谁开的。
  -- xiyin = 汐音委派；user = 人在编队里自己开的会话（回合结束落「待命」）。
  origin TEXT NOT NULL DEFAULT 'xiyin' CHECK (origin IN ('xiyin','user')),
  doer_session_id TEXT,
  result_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT,
  -- 归档闸（2026-11-25 用户）：会话也有归档；结束 ≠ 归档。
  -- 归档由汐音管理（可选：先做会话反思并写 wiki，再归档）。
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cabin_delegations_cabin ON cabin_delegations(cabin_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cabin_delegations_doer ON cabin_delegations(doer_session_id);

-- ── 舱内事项（2026-11-24 用户）──────────────────────────────────────────
-- 零散小待办：优化 / 修复 / 想法。与「任务」不是一层 —— 事项只是待办条目，
-- 投递给主对话即 delivered；主对话做完，人确认「完成 / 搁置」才关项。
-- 记录保留（closed_at），删除是显式动作，不做 TTL。seq 舱内自增（#IT-12）。
CREATE TABLE IF NOT EXISTS cabin_items (
  id TEXT PRIMARY KEY,
  cabin_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'optimize'
    CHECK (kind IN ('optimize','fix','idea')),
  status TEXT NOT NULL DEFAULT 'todo'
    CHECK (status IN ('todo','delivered','done','dropped')),
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT,
  closed_at TEXT,
  delivery_session_id TEXT,
  delivery_message_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cabin_items_seq ON cabin_items(cabin_id, seq);
CREATE INDEX IF NOT EXISTS idx_cabin_items_cabin ON cabin_items(cabin_id, status);

-- 完成回流 ack（2026-11-19 用户 #9）：任务 / 委派正常完成后先进「要我处理」，
-- 汐音先审一道；人点「无需回复」只在此表留痕，**不回写任务 / 会话、不唤醒执行者**。
-- 读侧 derive 按 (cabin_id, item_id) 过滤；item_id 形如 done-task-<id> /
-- done-delegation-<id>，同一实体重新完成会换 id，不会被旧 ack 误吞。
CREATE TABLE IF NOT EXISTS cabin_attention_acks (
  id TEXT PRIMARY KEY,
  cabin_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'person',
  created_at TEXT NOT NULL,
  UNIQUE (cabin_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_cabin_attention_acks_cabin ON cabin_attention_acks(cabin_id);

-- ── 设备令牌（M3 · 2026-11-27）───────────────────────────────────────────
-- 一台手机一条长期令牌：`tailscale serve` 之后的请求必须带 Bearer。
-- 只存 sha256（64 hex），明文令牌只在兑换那一刻返回一次；token_prefix 是前 8
-- 位，纯展示用（设置页能认出「是哪一条」，不足以还原令牌）。
-- 吊销 = revoked_at 非空；行保留（谁在什么时候配对过是账本，不做物理删除）。
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  platform TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  -- M4 远程拉起：配对时下发 / 消耗掉的那把 SSH 密钥槽（仅展示与对账）。
  ssh_key_slot TEXT
);
CREATE INDEX IF NOT EXISTS idx_devices_active ON devices(revoked_at);

-- ── 舱归属写一次（2026-11-17）────────────────────────────────────────────
-- 工作区 / 任务 / 会话 / 执行出生在哪个舱就永远属于哪个舱。
-- NULL → 值 允许（认领 / 历史回填），值 → 别的值 或 值 → NULL 一律 ABORT。
-- 与 cabin_job_events 的 append-only 同一套纪律：归属是账本，不重算、不转移。
-- 必须放在文件末尾：CREATE TRIGGER 会校验目标表存在，而这几张表在文件中段才建。
CREATE TRIGGER IF NOT EXISTS trg_workspaces_cabin_write_once
BEFORE UPDATE OF cabin_id ON workspaces
WHEN OLD.cabin_id IS NOT NULL AND (NEW.cabin_id IS NULL OR NEW.cabin_id <> OLD.cabin_id)
BEGIN SELECT RAISE(ABORT, 'workspaces.cabin_id is write-once (cabin ownership cannot be transferred)'); END;
CREATE TRIGGER IF NOT EXISTS trg_tasks_cabin_write_once
BEFORE UPDATE OF cabin_id ON tasks
WHEN OLD.cabin_id IS NOT NULL AND (NEW.cabin_id IS NULL OR NEW.cabin_id <> OLD.cabin_id)
BEGIN SELECT RAISE(ABORT, 'tasks.cabin_id is write-once (cabin ownership cannot be transferred)'); END;
CREATE TRIGGER IF NOT EXISTS trg_sessions_cabin_write_once
BEFORE UPDATE OF cabin_id ON sessions
WHEN OLD.cabin_id IS NOT NULL AND (NEW.cabin_id IS NULL OR NEW.cabin_id <> OLD.cabin_id)
BEGIN SELECT RAISE(ABORT, 'sessions.cabin_id is write-once (cabin ownership cannot be transferred)'); END;
CREATE TRIGGER IF NOT EXISTS trg_executions_cabin_write_once
BEFORE UPDATE OF cabin_id ON executions
WHEN OLD.cabin_id IS NOT NULL AND (NEW.cabin_id IS NULL OR NEW.cabin_id <> OLD.cabin_id)
BEGIN SELECT RAISE(ABORT, 'executions.cabin_id is write-once (cabin ownership cannot be transferred)'); END;
