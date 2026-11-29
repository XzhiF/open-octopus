import type Database from "better-sqlite3"
import { BaseDAO } from "./base"
import type { OrgRow } from "../types"

/** Full org config shape (2026-11-29: owns what config.yaml used to hold). */
export interface OrgConfigInput {
  name: string
  path: string
  prefix?: string
  description?: string
  platform?: string
  groups?: string[]
  clone_base?: string | null
}

/** Row seed shape — config fields optional so legacy callers keep working. */
export interface OrgInsertInput {
  name: string
  path: string
  created_at: string
  prefix?: string
  description?: string
  platform?: string
  groups_json?: string
  clone_base?: string | null
  updated_at?: string
}

/**
 * OrgDAO — organization management.
 * Covers: orgs table.
 */
export class OrgDAO extends BaseDAO {
  constructor(db: Database.Database) { super(db) }

  findAll(): OrgRow[] {
    return this.stmt("SELECT * FROM orgs ORDER BY name ASC").all() as OrgRow[]
  }

  findById(id: number): OrgRow | null {
    return (this.stmt("SELECT * FROM orgs WHERE id = ?").get(id) as OrgRow) ?? null
  }

  findByName(name: string): OrgRow | null {
    return (this.stmt("SELECT * FROM orgs WHERE name = ?").get(name) as OrgRow) ?? null
  }

  exists(name: string): boolean {
    const row = this.stmt("SELECT 1 FROM orgs WHERE name = ?").get(name)
    return row !== undefined
  }

  insert(row: OrgInsertInput): Database.RunResult {
    return this.stmt(
      `INSERT OR IGNORE INTO orgs
         (name, path, prefix, description, platform, groups_json, clone_base, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.name,
      row.path,
      row.prefix ?? "",
      row.description ?? "",
      row.platform ?? "gitlab",
      row.groups_json ?? "[]",
      row.clone_base ?? null,
      row.created_at,
      row.updated_at ?? row.created_at,
    )
  }

  upsert(row: Omit<OrgRow, "id">): Database.RunResult {
    return this.stmt(
      "INSERT INTO orgs (name, path, created_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET path = excluded.path"
    ).run(row.name, row.path, row.created_at)
  }

  /** Insert or fully update an org row (DB is the config source of truth). */
  upsertConfig(input: OrgConfigInput): Database.RunResult {
    const now = new Date().toISOString()
    return this.stmt(`
      INSERT INTO orgs
        (name, path, prefix, description, platform, groups_json, clone_base, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        path = excluded.path,
        prefix = excluded.prefix,
        description = excluded.description,
        platform = excluded.platform,
        groups_json = excluded.groups_json,
        clone_base = excluded.clone_base,
        updated_at = excluded.updated_at
    `).run(
      input.name,
      input.path,
      input.prefix ?? "",
      input.description ?? "",
      input.platform ?? "gitlab",
      JSON.stringify(input.groups ?? []),
      input.clone_base ?? null,
      now,
      now,
    )
  }
}
