// packages/server/src/db/schema.ts
//
// Initial schema baseline. There is no version number and no migration path:
// schema.sql IS the current shape. Fresh databases are created from it every
// time; historical data is intentionally not carried.
//
import type Database from "better-sqlite3"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { llmCallsCostedViewSql } from "./price-sql"

// Cross-format __dirname: works in both CJS (tsup provides it) and ESM.
declare const __dirname: string
const _dirname: string =
  typeof __dirname !== "undefined"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url))

/**
 * Apply the complete schema to the given database.
 * Idempotent — every statement uses IF NOT EXISTS.
 */
export function applySchema(db: Database.Database): void {
  // Additive columns must exist BEFORE schema.sql runs: the file below creates
  // partial indexes / triggers that reference them (e.g. ux_cabins_path on
  // cabins.deleted_at, trg_*_cabin_write_once). Fresh databases get the same
  // columns from CREATE TABLE; on existing databases these ALTERs are the only
  // way in (there is no versioned migration path). Each is wrapped because the
  // table may not exist yet on a fresh DB.
  //
  // executions.cabin_id was added 2026-11-17. Detect the pre-migration shape so
  // the one-time backfill below runs exactly once per database, not on every boot.
  const execCols = db.prepare("PRAGMA table_info(executions)").all() as Array<{ name: string }>
  const executionsCabinMissing = execCols.length > 0 && !execCols.some((c) => c.name === "cabin_id")

  for (const [table, column] of [
    ["workspaces", "cabin_id"],
    ["tasks", "cabin_id"],
    ["sessions", "cabin_id"],
    ["executions", "cabin_id"],
    ["cabins", "deleted_at"],
    ["cabin_delegations", "archived_at"],
    ["devices", "ssh_key_slot"],
    // 2026-12-06: MoA 专家产物清单（JSON）。旧库补列，不改已有行。
    ["subagent_runs", "artifacts"],
  ] as const) {
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`) } catch { /* table absent or column exists */ }
  }

  // 2026-12-03: which agent provider runs a session ('claude' default / 'pi').
  // Full DDL (with NOT NULL DEFAULT) — must NOT go through the "column + TEXT"
  // loop above: that would build `... DEFAULT 'claude' TEXT` and the silent
  // catch left old DBs without the column entirely (a chat turn then died on
  // `no such column: provider`).
  try {
    db.exec("ALTER TABLE sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude'")
  } catch { /* table absent or column exists */ }

  // 2026-12-09 design 41: 归档闸（is_archived 0/1）。
  // 同样**不能**走上面的「column + TEXT」兜底循环（那会把 NOT NULL DEFAULT 0
  // 拼成非法 DDL 并被 catch 静默吞掉，老库就没有这一列）。
  for (const table of [
    "sessions",
    "tasks",
    "executions",
  ] as const) {
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0`)
    } catch { /* table absent or column exists */ }
  }

  // 2026-11-29: org config moved from orgs/<org>/config.yaml into the orgs row.
  // Existing DBs get the columns here; fresh DBs get the full shape from schema.sql.
  for (const [table, ddl] of [
    ["orgs", "prefix TEXT NOT NULL DEFAULT ''"],
    ["orgs", "description TEXT NOT NULL DEFAULT ''"],
    ["orgs", "platform TEXT NOT NULL DEFAULT 'gitlab'"],
    ["orgs", "groups_json TEXT NOT NULL DEFAULT '[]'"],
    ["orgs", "clone_base TEXT"],
    ["orgs", "updated_at TEXT NOT NULL DEFAULT ''"],
  ] as const) {
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`) } catch { /* table absent or column exists */ }
  }

  // 历史执行回填（只在新列刚加时跑一次）：task 优先，其次 workspace。
  // 归属是账本，回填完就不再变（后续由 trg_executions_cabin_write_once 兜底）。
  if (executionsCabinMissing) {
    db.exec(`
      UPDATE executions
         SET cabin_id = (SELECT t.cabin_id FROM tasks t WHERE t.id = executions.task_id)
       WHERE cabin_id IS NULL AND task_id IS NOT NULL
         AND (SELECT t.cabin_id FROM tasks t WHERE t.id = executions.task_id) IS NOT NULL;
      UPDATE executions
         SET cabin_id = (SELECT w.cabin_id FROM workspaces w WHERE w.id = executions.workspace_id)
       WHERE cabin_id IS NULL
         AND (SELECT w.cabin_id FROM workspaces w WHERE w.id = executions.workspace_id) IS NOT NULL;
    `)
  }

  const sql = fs.readFileSync(path.join(_dirname, "schema.sql"), "utf-8")
  db.exec(sql)

  // 2026-11-27 用户：会话只有一种 —— 用户在编队里自己开的会话并入
  // cabin_delegations（origin=user），与汐音委派同一本账。
  //   · 老库补 origin 列（新库由 schema.sql 直接建新形状）；
  //   · 上一版短暂用过的 cabin_jobs.kind='chat' 行一次性迁成委派再删掉，
  //     不留下无主的作业行。
  try {
    const cols = db.prepare("PRAGMA table_info(cabin_delegations)").all() as Array<{ name: string }>
    if (cols.length > 0 && !cols.some((c) => c.name === "origin")) {
      db.exec("ALTER TABLE cabin_delegations ADD COLUMN origin TEXT NOT NULL DEFAULT 'xiyin'")
    }
    db.exec(`
      INSERT INTO cabin_delegations
        (id, cabin_id, title, intent_text, brief, autonomy, state,
         origin, doer_session_id, result_summary, created_at, updated_at, ended_at, archived_at)
      SELECT 'u-' || lower(hex(randomblob(16))), cabin_id, title,
             COALESCE(NULLIF(prompt, ''), title), NULL, 'checkpoint', 'done',
             'user', session_id, NULL, created_at, created_at, NULL, NULL
        FROM cabin_jobs
       WHERE kind = 'chat' AND session_id IS NOT NULL;
      DELETE FROM cabin_jobs WHERE kind = 'chat';
    `)
  } catch { /* 迁移失败不阻断启动；写入时会暴露真实错误 */ }

  // Test fixture compatibility only. The production schema is org-free; a large
  // legacy test corpus still seeds raw rows with an `org` column. Keep the column
  // on in-memory/CI test DBs so those fixtures remain valid — never on a real DB.
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    for (const table of [
      "workspaces", "executions", "sessions", "tasks", "schedules", "clones",
      "evolution_log", "experiences", "safety_events", "reports",
      "scheduled_job_executions", "insight_marks", "wiki_articles",
      "execution_archive", "workspace_archive", "archive_drafts", "llm_calls",
    ]) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
      if (cols.length > 0 && !cols.some(c => c.name === "org")) {
        try { db.exec(`ALTER TABLE ${table} ADD COLUMN org TEXT DEFAULT 'default'`) } catch { /* table absent */ }
      }
    }
  }

  // billing NEW-r2: derived view from the ledger + price config.
  // DROP+CREATE every time so the view and the code can never drift.
  db.exec("DROP VIEW IF EXISTS llm_calls_costed")
  db.exec(llmCallsCostedViewSql())
}
