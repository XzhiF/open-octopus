import type Database from "better-sqlite3"
import { BaseDAO } from "./base"
import type { CloneRow } from "../types"

/**
 * CloneDAO — agent clone management.
 * Covers: clones table.
 */
export class CloneDAO extends BaseDAO {
  constructor(db: Database.Database) { super(db) }

  findByName(name: string): CloneRow | null {
    return (this.stmt("SELECT * FROM clones WHERE name = ?").get(name) as CloneRow) ?? null
  }

  listAll(): CloneRow[] {
    return this.stmt("SELECT * FROM clones ORDER BY name ASC").all() as CloneRow[]
  }

  insert(row: Omit<CloneRow, "type"> & { type?: string }): Database.RunResult {
    return this.stmt(`
      INSERT INTO clones (name, type, status, persona, skills, workspace_ref, memory_scope, last_active_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.name, row.type ?? 'user', row.status, row.persona,
      row.skills, row.workspace_ref, row.memory_scope,
      row.last_active_at, row.created_at, row.updated_at,
    )
  }

  update(name: string, fields: Partial<CloneRow>): Database.RunResult {
    const sets: string[] = []
    const vals: unknown[] = []
    for (const [k, v] of Object.entries(fields)) {
      if (k === "name") continue
      sets.push(`${k} = ?`)
      vals.push(v)
    }
    if (sets.length === 0) return { changes: 0, lastInsertRowid: 0 }
    sets.push("updated_at = ?")
    vals.push(new Date().toISOString())
    vals.push(name)
    return this.stmt(`UPDATE clones SET ${sets.join(", ")} WHERE name = ?`).run(...vals)
  }

  updateLastActive(name: string): Database.RunResult {
    const now = new Date().toISOString()
    return this.stmt(
      "UPDATE clones SET last_active_at = ?, updated_at = ? WHERE name = ?"
    ).run(now, now, name)
  }

  deleteByName(name: string): Database.RunResult {
    return this.stmt("DELETE FROM clones WHERE name = ?").run(name)
  }

  /**
   * 分身退役时的会话归属迁移：把 clone_name / perspective_clone_name 指向它的
   * 历史会话整体改挂到 fallback 身份。
   *
   * 为什么不是直接留着不动：会话打开时会按 clone_name 去磁盘解析分身定义，
   * 解析不到就 404（`resolveCloneDefFromFs` 返回 null）。分身删了而会话没迁，
   * 用户的历史对话就被锁死。
   */
  retireReferences(name: string, fallback: string): number {
    const r = this.stmt(`
      UPDATE sessions SET clone_name = ?
      WHERE clone_name = ? OR perspective_clone_name = ?
    `).run(fallback, name, name)
    return r.changes
  }
}
