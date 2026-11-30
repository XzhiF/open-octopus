// packages/server/src/services/reports/report-registry.ts
//
// Agent report index — DB is the source of truth (2026-11-29).
// Report markdown files stay on disk under ~/.octopus/agent/reports/; the
// `reports` table owns the index (id / task_name / date / file_path / status).
// Files are imported once (and re-synced when mtime changes) instead of being
// scanned on every list request.

import fs from "fs"
import path from "path"
import { getReportsDir } from "../agent/paths"
import { getDb } from "../../db/connection"
import { SafetyDAO } from "../../db/dao"
import type { ReportRow } from "../../db/types"

function dao(): SafetyDAO {
  return new SafetyDAO(getDb())
}

/** Scan the legacy reports directory and upsert index rows. Idempotent. */
export function syncReportsFromFiles(): number {
  const dir = getReportsDir()
  if (!fs.existsSync(dir)) return 0

  const d = dao()
  let inserted = 0

  const upsert = (id: string, taskName: string, dateStr: string, filePath: string): void => {
    try {
      const stat = fs.statSync(filePath)
      const createdAt = stat.mtime.toISOString()
      const existing = d.findReportById(id)
      if (!existing) {
        d.insertReport({
          id,
          task_name: taskName,
          date: dateStr,
          file_path: filePath,
          status: "ok",
          created_at: createdAt,
        })
        inserted++
      } else if (existing.file_path !== filePath || existing.created_at !== createdAt) {
        d.updateReport(id, { task_name: taskName, file_path: filePath, created_at: createdAt, status: "ok" })
      }
    } catch {
      // A file that vanished mid-scan is simply not indexed.
    }
  }

  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const taskDir = path.join(dir, entry.name)
        for (const file of fs.readdirSync(taskDir)) {
          if (!file.endsWith(".md")) continue
          upsert(`${entry.name}/${file.replace(".md", "")}`, entry.name, file.replace(".md", ""), path.join(taskDir, file))
        }
      } else if (entry.name.endsWith(".md")) {
        const dateStr = entry.name.replace(".md", "")
        upsert(dateStr, "general", dateStr, path.join(dir, entry.name))
      }
    }
  } catch {
    // Directory read failure — keep whatever is already indexed.
  }

  return inserted
}

export interface ReportQuery {
  task?: string
  date?: string
  q?: string
}

/** DB-backed report list (syncs new files first). */
export function listReportsFromRegistry(query: ReportQuery = {}): ReportRow[] {
  try {
    syncReportsFromFiles()
    const rows = dao().listReports({ task_name: query.task, date: query.date })
    if (!query.q) return rows
    const needle = query.q.toLowerCase()
    return rows.filter((row) => {
      try {
        return fs.readFileSync(row.file_path, "utf-8").toLowerCase().includes(needle)
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
}

export function findReportRow(id: string): ReportRow | null {
  try {
    return dao().findReportById(id)
  } catch {
    return null
  }
}

/** Latest report row by date (used by scheduled-task prompt context). */
export function latestReportRow(): ReportRow | null {
  const rows = listReportsFromRegistry()
  return rows[0] ?? null
}

/** Latest report for a task directory (used for dedup context). */
export function latestReportForTaskName(taskName: string): ReportRow | null {
  const rows = listReportsFromRegistry({ task: taskName })
  return rows[0] ?? null
}

export function readReportContent(row: ReportRow | null): string | null {
  if (!row) return null
  try {
    return fs.readFileSync(row.file_path, "utf-8")
  } catch {
    return null
  }
}
