import type Database from "better-sqlite3"
import { BaseDAO } from "./base"
import type { RepoRow } from "../types"

/** Fields a caller may set on a repo registry row. */
export interface RepoInput {
  org: string
  name: string
  group_name: string
  git_url: string
  branch: string
  manual_tags?: string[]
  description?: string
  desc_source?: string
  tag_source?: string
  knowledge_line?: string
  local_path?: string | null
}

/**
 * RepoDAO — org repo registry (2026-11-29).
 * Replaces orgs/<org>/repos/manifest.{json,md} + repos/index.{json,md}: the DB is
 * the source of truth; local git clones under projects/<group>/<name> are only
 * referenced by `local_path`.
 */
export class RepoDAO extends BaseDAO {
  constructor(db: Database.Database) { super(db) }

  listByOrg(org: string): RepoRow[] {
    return this.stmt(
      "SELECT * FROM repos WHERE org = ? ORDER BY group_name ASC, name ASC"
    ).all(org) as RepoRow[]
  }

  find(org: string, name: string): RepoRow | null {
    return (this.stmt("SELECT * FROM repos WHERE org = ? AND name = ?").get(org, name) as RepoRow) ?? null
  }

  countByOrg(org: string): number {
    const row = this.stmt("SELECT COUNT(*) AS cnt FROM repos WHERE org = ?").get(org) as { cnt: number }
    return row.cnt
  }

  insert(input: RepoInput): void {
    const now = new Date().toISOString()
    this.stmt(`
      INSERT INTO repos
        (org, name, group_name, git_url, branch, manual_tags, description,
         desc_source, tag_source, knowledge_line, local_path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.org,
      input.name,
      input.group_name,
      input.git_url,
      input.branch,
      JSON.stringify(input.manual_tags ?? []),
      input.description ?? "",
      input.desc_source ?? "none",
      input.tag_source ?? "manual",
      input.knowledge_line ?? "",
      input.local_path ?? null,
      now,
      now,
    )
  }

  upsert(input: RepoInput): void {
    const now = new Date().toISOString()
    this.stmt(`
      INSERT INTO repos
        (org, name, group_name, git_url, branch, manual_tags, description,
         desc_source, tag_source, knowledge_line, local_path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(org, name) DO UPDATE SET
        group_name = excluded.group_name,
        git_url = excluded.git_url,
        branch = excluded.branch,
        manual_tags = excluded.manual_tags,
        description = excluded.description,
        desc_source = excluded.desc_source,
        tag_source = excluded.tag_source,
        knowledge_line = excluded.knowledge_line,
        local_path = excluded.local_path,
        updated_at = excluded.updated_at
    `).run(
      input.org,
      input.name,
      input.group_name,
      input.git_url,
      input.branch,
      JSON.stringify(input.manual_tags ?? []),
      input.description ?? "",
      input.desc_source ?? "none",
      input.tag_source ?? "manual",
      input.knowledge_line ?? "",
      input.local_path ?? null,
      now,
      now,
    )
  }

  update(org: string, name: string, patch: Partial<Omit<RepoInput, "org" | "name">>): void {
    const sets: string[] = []
    const vals: unknown[] = []
    if (patch.group_name !== undefined) { sets.push("group_name = ?"); vals.push(patch.group_name) }
    if (patch.git_url !== undefined) { sets.push("git_url = ?"); vals.push(patch.git_url) }
    if (patch.branch !== undefined) { sets.push("branch = ?"); vals.push(patch.branch) }
    if (patch.manual_tags !== undefined) { sets.push("manual_tags = ?"); vals.push(JSON.stringify(patch.manual_tags)) }
    if (patch.description !== undefined) { sets.push("description = ?"); vals.push(patch.description) }
    if (patch.desc_source !== undefined) { sets.push("desc_source = ?"); vals.push(patch.desc_source) }
    if (patch.tag_source !== undefined) { sets.push("tag_source = ?"); vals.push(patch.tag_source) }
    if (patch.knowledge_line !== undefined) { sets.push("knowledge_line = ?"); vals.push(patch.knowledge_line) }
    if (patch.local_path !== undefined) { sets.push("local_path = ?"); vals.push(patch.local_path) }
    if (sets.length === 0) return
    sets.push("updated_at = ?")
    vals.push(new Date().toISOString(), org, name)
    this.stmt(`UPDATE repos SET ${sets.join(", ")} WHERE org = ? AND name = ?`).run(...vals)
  }

  remove(org: string, name: string): void {
    this.stmt("DELETE FROM repos WHERE org = ? AND name = ?").run(org, name)
  }

  /** Replace the whole org registry atomically (used by the import/rebuild path). */
  replaceAll(org: string, inputs: RepoInput[]): void {
    this.transaction(() => {
      this.stmt("DELETE FROM repos WHERE org = ?").run(org)
      for (const input of inputs) this.insert({ ...input, org })
    })
  }
}
