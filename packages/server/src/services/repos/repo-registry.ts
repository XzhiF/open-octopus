// packages/server/src/services/repos/repo-registry.ts
//
// Org repo registry — DB is the source of truth (2026-11-29).
//
// Was: orgs/<org>/repos/manifest.{json,md} (declared repos) + index.{json,md}
// (derived metadata) + projects/<group>/<name> (git clones). The clone directories
// stay on disk; the registry rows own declaration + metadata + local path.
//
// Compatibility: on first touch of an org with no rows, import the legacy
// manifest/index files once. Files are never written again.

import fs from "fs"
import os from "os"
import path from "path"
import {
  parseManifest,
  parseManifestJson,
  parseIndex,
  parseIndexJson,
  buildProjectInfos,
  type ManifestEntry,
} from "@octopus/shared"
import { getDb } from "../../db/connection"
import { OrgDAO, RepoDAO, type RepoInput } from "../../db/dao"

export function octopusHome(): string {
  return process.env.OCTOPUS_HOME ?? path.join(os.homedir(), ".octopus")
}

export function orgReposDir(org: string): string {
  return path.join(octopusHome(), "orgs", org, "repos")
}

function repoDao(): RepoDAO {
  return new RepoDAO(getDb())
}

export function repoCloneBase(org: string): string {
  try {
    const row = new OrgDAO(getDb()).findByName(org)
    if (row?.clone_base) return row.clone_base.replace(/^~/, os.homedir())
  } catch {
    // DB unavailable — fall through to the default layout
  }
  return path.join(orgReposDir(org), "projects")
}

function readLegacyManifest(org: string): Record<string, ManifestEntry[]> {
  const dir = orgReposDir(org)
  const jsonPath = path.join(dir, "manifest.json")
  const mdPath = path.join(dir, "manifest.md")
  if (fs.existsSync(jsonPath)) return parseManifestJson(fs.readFileSync(jsonPath, "utf-8"))
  if (fs.existsSync(mdPath)) return parseManifest(fs.readFileSync(mdPath, "utf-8"))
  return {}
}

interface LegacyIndexEntry {
  name: string
  group: string
  git_url: string
  branch: string
  local_path: string | null
}

/**
 * Parse the legacy `repos/index.md` keeping its `## group` sections. parseIndex()
 * in @octopus/shared drops the group header and only keeps entries that have a
 * `- git:` line — imports need both.
 */
function parseLegacyIndexMd(content: string): LegacyIndexEntry[] {
  const out: LegacyIndexEntry[] = []
  let group = ""
  let cur: LegacyIndexEntry | null = null
  const flush = () => { if (cur) { out.push(cur); cur = null } }
  for (const line of content.replace(/\r\n/g, "\n").split("\n")) {
    const stripped = line.trim()
    if (stripped.startsWith("## ")) {
      flush()
      group = stripped.slice(3).split("(")[0].trim()
    } else if (stripped.startsWith("### ")) {
      flush()
      cur = { name: stripped.slice(4).trim(), group, git_url: "", branch: "main", local_path: null }
    } else if (cur) {
      if (stripped.startsWith("- git:")) {
        cur.git_url = stripped.slice(6).trim()
      } else if (stripped.startsWith("- branch:")) {
        cur.branch = stripped.slice(9).trim() || "main"
      } else if (stripped.startsWith("- local:") && stripped.includes("✓ cloned")) {
        cur.local_path = stripped.slice(8).replace("✓ cloned", "").trim() || null
      }
    }
  }
  flush()
  return out.filter((e) => e.name)
}

function readLegacyIndexMd(org: string): LegacyIndexEntry[] {
  const mdPath = path.join(orgReposDir(org), "index.md")
  if (!fs.existsSync(mdPath)) return []
  return parseLegacyIndexMd(fs.readFileSync(mdPath, "utf-8"))
}

function readLegacyIndex(org: string) {
  const dir = orgReposDir(org)
  const jsonPath = path.join(dir, "index.json")
  const mdPath = path.join(dir, "index.md")
  if (fs.existsSync(jsonPath)) return parseIndexJson(fs.readFileSync(jsonPath, "utf-8"))
  if (fs.existsSync(mdPath)) return parseIndex(fs.readFileSync(mdPath, "utf-8"))
  return []
}

/** One-time import of legacy manifest/index files into the DB. Idempotent. */
export function importOrgReposFromFiles(org: string): number {
  const d = repoDao()
  if (d.countByOrg(org) > 0) return 0

  const manifest = readLegacyManifest(org)
  const index = readLegacyIndex(org)
  const indexMd = readLegacyIndexMd(org)

  // No manifest but an index exists: reconstruct declarations from the index.
  // index.md keeps groups; index.json does not (everything lands in "").
  if (Object.keys(manifest).length === 0 && indexMd.length > 0) {
    for (const e of indexMd) {
      const group = e.group || ""
      if (!manifest[group]) manifest[group] = []
      manifest[group].push({
        name: e.name,
        git_url: e.git_url,
        branch: e.branch,
        manual_tags: [],
        group,
      })
    }
  } else if (Object.keys(manifest).length === 0 && index.length > 0) {
    manifest[""] = index.map((e) => ({
      name: e.name,
      git_url: e.git_url,
      branch: e.branch,
      manual_tags: e.tag_source === "manual" ? e.tags : [],
      group: "",
    }))
  }
  if (Object.keys(manifest).length === 0) return 0

  const existingPaths: Record<string, string> = {}
  for (const e of indexMd) if (e.local_path) existingPaths[e.name] = e.local_path
  for (const e of index) if (e.local_path) existingPaths[e.name] = e.local_path

  const infos = buildProjectInfos(manifest, repoCloneBase(org), undefined, true, existingPaths)
  let count = 0
  d.transaction(() => {
    for (const projects of Object.values(infos)) {
      for (const p of projects) {
        d.insert({
          org,
          name: p.name,
          group_name: p.group,
          git_url: p.git_url,
          branch: p.branch,
          manual_tags: p.tag_source === "manual" ? p.tags : [],
          description: p.description,
          desc_source: p.desc_source,
          tag_source: p.tag_source,
          knowledge_line: p.knowledge.formatLine(),
          local_path: p.local_path,
        })
        count++
      }
    }
  })
  return count
}

/** Import-on-first-touch. Safe to call from every read path. */
export function ensureOrgRepos(org: string): void {
  if (!org) return
  if (repoDao().countByOrg(org) > 0) return
  importOrgReposFromFiles(org)
}

/** API-facing group entry: legacy ManifestEntry + DB-only metadata. */
export type RepoGroupEntry = ManifestEntry & {
  local_path: string | null
  description: string
  knowledge_line: string
}

/** Rows → the legacy `{ group: ManifestEntry[] }` shape the API/UI speak. */
export function listRepoGroups(org: string): Record<string, RepoGroupEntry[]> {
  ensureOrgRepos(org)
  const groups: Record<string, RepoGroupEntry[]> = {}
  for (const row of repoDao().listByOrg(org)) {
    const group = row.group_name || ""
    if (!groups[group]) groups[group] = []
    groups[group].push({
      name: row.name,
      git_url: row.git_url,
      branch: row.branch,
      manual_tags: safeTags(row.manual_tags),
      group,
      local_path: row.local_path,
      description: row.description,
      knowledge_line: row.knowledge_line,
    })
  }
  return groups
}

export function findRepo(org: string, name: string) {
  ensureOrgRepos(org)
  return repoDao().find(org, name)
}

/** All rows for an org (imported on first touch). */
export function listRepoRows(org: string) {
  ensureOrgRepos(org)
  return repoDao().listByOrg(org)
}

export function findRepoEntry(
  org: string, name: string,
): { entry: ManifestEntry; group: string } | null {
  const row = findRepo(org, name)
  if (!row) return null
  return {
    group: row.group_name,
    entry: {
      name: row.name,
      git_url: row.git_url,
      branch: row.branch,
      manual_tags: safeTags(row.manual_tags),
      group: row.group_name,
    },
  }
}

/** Resolve a repo name to its on-disk clone (throws when unresolvable). */
export function resolveRepoLocalPath(org: string, name: string, group?: string): string {
  ensureOrgRepos(org)
  const rows = repoDao().listByOrg(org)
  if (rows.length === 0) {
    throw new Error(`repo registry is empty for org '${org}' (no repos imported)`)
  }
  const row = rows.find((r) => r.name === name)
  if (!row) {
    throw new Error(`repo '${name}' not found in repo registry for org '${org}'`)
  }
  if (group && group.trim() !== "" && row.group_name !== group) {
    const groupExists = rows.some((r) => r.group_name === group)
    if (!groupExists) {
      throw new Error(`group '${group}' not found in repo registry for org '${org}'`)
    }
    throw new Error(`repo '${name}' not found under group '${group}' for org '${org}'`)
  }
  const localPath =
    row.local_path && fs.existsSync(row.local_path)
      ? row.local_path
      : path.join(repoCloneBase(org), row.group_name, row.name)
  if (!fs.existsSync(localPath) || !fs.existsSync(path.join(localPath, ".git"))) {
    throw new Error(`repo '${name}' local path unreachable: ${localPath}`)
  }
  return localPath
}

/** Recompute tags / description / knowledge / local path for every row. */
export function refreshOrgRepoMetadata(org: string): number {
  const d = repoDao()
  const rows = d.listByOrg(org)
  if (rows.length === 0) return 0

  const manifest: Record<string, ManifestEntry[]> = {}
  const existingPaths: Record<string, string> = {}
  for (const row of rows) {
    const group = row.group_name || ""
    if (!manifest[group]) manifest[group] = []
    manifest[group].push({
      name: row.name,
      git_url: row.git_url,
      branch: row.branch,
      manual_tags: safeTags(row.manual_tags),
      group,
    })
    if (row.local_path) existingPaths[row.name] = row.local_path
  }

  const infos = buildProjectInfos(manifest, repoCloneBase(org), undefined, true, existingPaths)
  let updated = 0
  d.transaction(() => {
    for (const projects of Object.values(infos)) {
      for (const p of projects) {
        d.update(org, p.name, {
          description: p.description,
          desc_source: p.desc_source,
          tag_source: p.tag_source,
          knowledge_line: p.knowledge.formatLine(),
          local_path: p.local_path,
        })
        updated++
      }
    }
  })
  return updated
}

export function upsertRepo(input: RepoInput): void {
  repoDao().upsert(input)
}

export function insertRepo(input: RepoInput): void {
  repoDao().insert(input)
}

export function updateRepo(
  org: string,
  name: string,
  patch: Partial<Omit<RepoInput, "org" | "name">>,
): void {
  repoDao().update(org, name, patch)
}

export function removeRepo(org: string, name: string): void {
  repoDao().remove(org, name)
}

function safeTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : []
  } catch {
    return []
  }
}
