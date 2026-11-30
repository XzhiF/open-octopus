import { describe, it, expect, afterEach } from "vitest"
import Database from "better-sqlite3"
import { applySchema } from "../db/schema"

function createTestDb(): Database.Database {
  const db = new Database(":memory:")
  db.pragma("foreign_keys = ON")
  return db
}

describe("DB Schema", () => {
  let db: Database.Database

  afterEach(() => {
    db?.close()
  })

  it("creates all expected tables", () => {
    db = createTestDb()
    applySchema(db)
    const rows = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND instr(name, '_fts') = 0 ORDER BY name"
    ).all() as { name: string }[]
    const names = rows.map(r => r.name).sort()
    expect(names).toEqual([
      // Core tables (46) — includes `tasks` (schema v38, v2-D1 first-class task
      // domain) + `task_phase_acceptances` (schema v40, task-phase-redesign K4)
      // + billing_price_config/billing_setting (schema v45, billing-core-1 票01)
      // + `findings` (schema v53, 知识中心票05——此前漏计本清单，票08 顺带补正)
      // + `wiki_articles` (schema v52, LLM-WIKI 票01；wiki_fts 与 fts 影子表被
      //   instr(name,'_fts') 过滤规则挡在清单外，与 experiences_fts 同款先例).
      // v41 (ADR-0021) deliberately adds NO table: `schedules` goes back to being only
      // a job definition and a task launch is an `executions` row carrying task_id.
      // v54 (票08 清理账): `pending_review` 退役——蓝绿 drop，schema.sql 不再 CREATE，
      //   故不在此清单。
      // v55 (P4 票06): `effectiveness_cursors` 记账解析游标（PK=execution_id 幂等盘面）。
      // v56/v57 (缓存稳定 + 身份切换): session_prompt_snapshots / session_expert_rosters /
      //   session_role_states —— 新增三表，本清单随之补正。
      // v60 (dock 调试): session_turn_debug —— 每轮实际交给 SDK 的快照。
      // v61 (playbook 一次送达): session_turn_context —— 任务线程 playbook 的
      //   送达哈希（压缩/清空后重发）。
      // 2026-11-09 (token 账本修复): session_provider_usage —— provider 累计
      //   modelUsage 的差分校准点（每会话上一份累计快照）。
      "agent_events", "agent_versions", "archive_drafts", "background_runs",
      "billing_price_config", "billing_setting",
      "branch_executions",
      // Cabin P1（作战舱）：cabins + 作业台账 / 审计事件。此前漏计本清单。
      // design 25 §4.2：独立委派（第二种工作实体，不并入 cabin_jobs）。
      "cabin_attention_acks", "cabin_delegations", "cabin_items",
      "cabin_job_events", "cabin_jobs", "cabins",
      "chat_messages", "chat_sessions",
      "clones", "devices", "effectiveness_cursors", "evolution_log", "execution_archive", "execution_links", "execution_summaries", "executions", "experiences",
      "findings",
      "harness_events",
      "insight_marks", "interaction_messages",
      // Knowledge tables (1)
      "knowledge_effectiveness",
      "llm_calls", "messages", "node_edges", "node_executions", "node_token_usages",
      "optimization_suggestions", "orgs",
      "pipeline_state", "reports", "repos", "runtime_incidents", "safety_events",
      "schedule_audit_logs", "schedule_executions", "schedule_workspaces",
      "scheduled_job_executions", "scheduler_audit_logs", "scheduler_state", "schedules",
      "session_expert_rosters", "session_prompt_snapshots", "session_provider_usage", "session_role_states",
      "session_turn_context", "session_turn_debug",
      "sessions", "subagent_runs", "task_phase_acceptances", "tasks", "wiki_articles", "workspace_archive", "workspaces",
    ])
  })

  it("creates all indexes (core + agent + knowledge + archive)", () => {
    db = createTestDb()
    applySchema(db)
    const rows = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'"
    ).all() as { name: string }[]
    // 40 core indexes + 28 agent indexes (5 new experiences v2) + 4 knowledge indexes
    // + 6 archive indexes + 2 unique indexes + 2 harness indexes + 2 agent_versions indexes
    // + schema v38: 1 schedules origin index (idx_schedules_origin) + 6 tasks indexes
    // (idx_tasks_status/org_status/org/source_chat_session/updated) = 93
    // + schema v39: idx_schedules_due = 94
    // + schema v40: idx_task_phase_acceptances_task_phase = 95
    // + schema v41 (ADR-0021): idx_tasks_due + idx_exec_task + idx_ws_task
    //   + idx_exec_pending_claimable = 99
    // + schema v42 (ADR-0021 票03): − idx_schedules_origin − idx_schedules_due = 97.
    //   Both existed for the task envelope (origin lookup / queued due-time FIFO).
    //   (The single-instance latch is ux_exec_task_active — outside this idx_%
    //   filter; it is pinned by task-trigger-dao.test.ts instead.)
    // + schema v46 (billing-coverage-2 票01): idx_llm_calls_source_ts = 98.
    // + schema v49 (会话口径账本聚合): idx_llm_calls_session = 99.
    // + schema v52 (LLM-WIKI 票01): idx_wiki_articles_org_domain = 100.
    // 索引账（诚实基线）：历史注释链止于 100，但 知识中心票05 给 `findings` 表加了
    // 2 个 idx_（idx_findings_status / idx_findings_kind_status）却漏更此清单 → drop 前实为 102
    // （基线本即红 +2，票08 补正）。票08 清理账 53→54 再 − idx_pending_status
    // − idx_pending_review_source − idx_pending_review_type_status（pending_review 退役）
    // = 102 − 3 = 99。
    // 2026-10-28 org demotion: −15 org indexes, +5 repo_group/domain/scope indexes = 89.
    // + schema v60 (dock 调试): idx_session_turn_debug_session = 90.
    // + 2026-11-03 消耗口径: execution_links 的 session/task 两条归属索引 = 92.
    // + 2026-11-04 作业坞子代理: idx_subagent_runs_session = 93.
    // + 2026-11-07 runtime supervision: − harness_config (no index) +
    //   idx_runtime_incidents_exec + idx_runtime_incidents_status = 95.
    // + Cabin P1（作战舱）3 条：idx_cabins_status / idx_cabin_jobs_cabin /
    //   idx_cabin_job_events_job = 98（此前漏计，与表清单同上）。迭代退役后 −1。
    // + design 25 §4.2 独立委派 2 条：idx_cabin_delegations_cabin / _doer = 100。
    // + 2026-11-17 舱归属：idx_executions_cabin = 101。
    // + 2026-11-27 设备令牌：idx_devices_active = 102。
    // + 2026-11-28 舱 items / attention ack：idx_cabin_items_cabin +
    //   idx_cabin_attention_acks_cabin = 104。
    // + background_runs：idx_background_runs_session = 105。
    // + 2026-11-29 org repos DB 注册表：idx_repos_org + idx_repos_org_group = 107。
    expect(rows.length).toBe(107)
  })

  it("workspaces table has correct columns", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(workspaces)").all() as { name: string }[]
    expect(cols.map(c => c.name)).toEqual(expect.arrayContaining([
      "id", "name", "repo_group", "status", "path", "created_at", "updated_at",
      "source", "source_schedule_id",
    ]))
  })

  it("executions table has all spec columns", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(executions)").all() as { name: string }[]
    expect(cols.map(c => c.name)).toEqual(expect.arrayContaining([
      "id", "workspace_id", "parent_id", "child_index",
      "workflow_ref", "workflow_name", "name", "status", "gate_status",
      "rollback", "rollback_on_error", "input_values", "var_pool",
      "progress", "triggered_by", "node_type", "branch",
      "start_commit_id", "end_commit_id",
      "instance_id", "global_session_id", "retry_count", "pending_hooks",
      "approval_metadata", "resume_attempts", "pipeline_config",
      "chain_retry_count", "preset_inputs",
      "created_at", "updated_at",
    ]))
  })

  it("enforces foreign keys on node_executions", () => {
    db = createTestDb()
    applySchema(db)
    expect(() => {
      db.prepare("INSERT INTO node_executions (id, execution_id, node_id, node_type, status) VALUES (?, ?, ?, ?, ?)")
        .run("ne-1", "nonexistent", "pull", "bash", "pending")
    }).toThrow()
  })

  it("is idempotent", () => {
    db = createTestDb()
    applySchema(db)
    applySchema(db)
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    expect(rows.length).toBeGreaterThan(0)
  })

  it("creates orgs table with correct columns", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(orgs)").all() as { name: string; pk: number }[]
    const names = cols.map(c => c.name)
    expect(names).toEqual(expect.arrayContaining(["id", "name", "path", "created_at"]))
  })

  it("seeds xzf org on first migration", () => {
    db = createTestDb()
    applySchema(db)
    const row = db.prepare("SELECT * FROM orgs WHERE name = ?").get("xzf") as { name: string; path: string } | undefined
    expect(row).toBeDefined()
    expect(row!.path).toContain("xzf")
  })

  it("org name is unique", () => {
    db = createTestDb()
    applySchema(db)
    expect(() => {
      db.prepare("INSERT INTO orgs (name, path, created_at) VALUES (?, ?, ?)").run("xzf", "/tmp", new Date().toISOString())
    }).toThrow()
  })

  it("id is auto-increment", () => {
    db = createTestDb()
    applySchema(db)
    const row = db.prepare("SELECT id FROM orgs WHERE name = 'xzf'").get() as { id: number }
    expect(row.id).toBeGreaterThan(0)
  })

  it("chat_sessions has provider and provider_session_id columns (v4)", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(chat_sessions)").all() as { name: string }[]
    const colNames = cols.map(c => c.name)
    expect(colNames).toEqual(expect.arrayContaining(["provider", "provider_session_id"]))
  })

  it("executions.parent_id is NOT NULL DEFAULT '0'", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(executions)").all() as { name: string; notnull: number; dflt_value: string | null }[]
    const parentIdCol = cols.find(c => c.name === "parent_id")
    expect(parentIdCol).toBeDefined()
    expect(parentIdCol!.notnull).toBe(1)
    expect(parentIdCol!.dflt_value).toBe("'0'")
  })

  it("executions has node_type/branch/start_commit_id/end_commit_id columns", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(executions)").all() as { name: string }[]
    const colNames = cols.map(c => c.name)
    expect(colNames).toEqual(expect.arrayContaining([
      "node_type", "branch", "start_commit_id", "end_commit_id", "name",
    ]))
  })
})

describe("Schema v17 — Pipeline support", () => {
  let db: Database.Database

  afterEach(() => {
    db?.close()
  })

  it("adds retry_count and last_retry_at to node_executions", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(node_executions)").all() as Array<{ name: string }>
    const colNames = cols.map(c => c.name)
    expect(colNames).toContain("retry_count")
    expect(colNames).toContain("last_retry_at")
  })

  it("adds resume_attempts and pipeline_config to executions", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(executions)").all() as Array<{ name: string }>
    const colNames = cols.map(c => c.name)
    expect(colNames).toContain("resume_attempts")
    expect(colNames).toContain("pipeline_config")
  })

  it("does not create checkpoints table (filesystem storage)", () => {
    db = createTestDb()
    applySchema(db)
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='checkpoints'").all()
    expect(tables).toHaveLength(0)
  })

  it("does not create checkpoint index (filesystem storage)", () => {
    db = createTestDb()
    applySchema(db)
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_checkpoints_execution'").all()
    expect(indexes).toHaveLength(0)
  })

  it("default values are correct", () => {
    db = createTestDb()
    applySchema(db)
    const wsId = "ws-test"
    db.prepare("INSERT INTO workspaces (id, name, repo_group, path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(wsId, "test", "test", "/tmp", "2024-01-01", "2024-01-01")
    const execId = "exec-test"
    db.prepare("INSERT INTO executions (id, workspace_id, workflow_ref, workflow_name, status, org, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(execId, wsId, "test.yaml", "test", "pending", "test", "2024-01-01", "2024-01-01")
    const row = db.prepare("SELECT resume_attempts, pipeline_config FROM executions WHERE id = ?").get(execId) as { resume_attempts: number; pipeline_config: string }
    expect(row.resume_attempts).toBe(0)
    expect(row.pipeline_config).toBe("{}")
  })

  it("execution_summaries table has correct columns and indexes", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(execution_summaries)").all() as { name: string }[]
    const colNames = cols.map(c => c.name)
    expect(colNames).toEqual(expect.arrayContaining([
      "id", "execution_id", "workflow_ref", "workspace_id",
      "summary", "status", "duration_ms", "failed_nodes", "created_at",
    ]))
    const indexes = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='execution_summaries'"
    ).all() as { name: string }[]
    const idxNames = indexes.map(i => i.name)
    expect(idxNames).toContain("idx_summaries_workflow")
    expect(idxNames).toContain("idx_summaries_created")
  })
})

describe("Schema v34 — Harness support", () => {
  let db: Database.Database

  afterEach(() => {
    db?.close()
  })

  it("creates harness_events table with correct columns", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(harness_events)").all() as { name: string }[]
    expect(cols.map(c => c.name)).toEqual(expect.arrayContaining([
      "id", "execution_id", "node_id", "timestamp", "event_type",
      "detector", "severity", "report_json", "action_json",
      "result_json", "token_usage_json", "created_at",
    ]))
  })

  it("creates harness_events indexes", () => {
    db = createTestDb()
    applySchema(db)
    const indexes = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='harness_events'"
    ).all() as { name: string }[]
    const idxNames = indexes.map(i => i.name)
    expect(idxNames).toContain("idx_harness_events_exec")
    expect(idxNames).toContain("idx_harness_events_time")
  })

  it("creates runtime_incidents table with correct columns", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(runtime_incidents)").all() as Array<{ name: string }>
    expect(cols.map((c) => c.name)).toEqual(expect.arrayContaining([
      "id", "execution_id", "workspace_id", "node_id", "display_node_id",
      "phase", "severity", "kind", "status", "owner_kind", "owner_ref",
      "summary", "incident_json", "decision_json", "resolution_source",
      "created_at", "dispatched_at", "resolved_at", "deadline_at",
    ]))
  })

  it("adds harness_status column to node_executions", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(node_executions)").all() as { name: string }[]
    expect(cols.map(c => c.name)).toContain("harness_status")
  })

  it("adds harness_interventions column to node_executions", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(node_executions)").all() as { name: string }[]
    expect(cols.map(c => c.name)).toContain("harness_interventions")
  })

  it("adds source column to node_token_usages with default 'node'", () => {
    db = createTestDb()
    applySchema(db)
    const cols = db.prepare("PRAGMA table_info(node_token_usages)").all() as { name: string; dflt_value: string | null }[]
    const sourceCol = cols.find(c => c.name === "source")
    expect(sourceCol).toBeDefined()
    expect(sourceCol!.dflt_value).toBe("'node'")
  })

  it("is idempotent for harness tables", () => {
    db = createTestDb()
    applySchema(db)
    applySchema(db)
    const events = db.prepare("SELECT COUNT(*) as cnt FROM harness_events").get() as { cnt: number }
    expect(events.cnt).toBe(0)
    const incidents = db.prepare("SELECT COUNT(*) as cnt FROM runtime_incidents").get() as { cnt: number }
    expect(incidents.cnt).toBe(0)
  })
})
