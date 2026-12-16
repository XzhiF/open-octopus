// packages/server/src/services/agent/clone-resolver.ts
//
// Filesystem-based clone definition resolver.
// Reads clone definitions from built-in/ and clones/ directories.
// Source of truth for clone definitions (not DB).
//
import fs from 'fs'
import path from 'path'
import type { OctopusAgentDef } from '@octopus/providers'
import { getBuiltInClonesDir, getClonesDir, getBuiltInCloneDir, getCloneDir } from './paths'
import { BUILTIN_CLONES, getBuiltinCloneDef, isBuiltinClone } from './builtin-clones'
import { appendCloneChange } from './clone-changes'
import { resolveExpertDefinition } from './expert-registry'

/** Full coding tools every subagent clone gets (2026-12-16 用户：不接受只读，放开写文件 / 跑命令). */
const SUBAGENT_TOOLS = ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob']

// ── Types ──────────────────────────────────────────────────────────

/**
 * CloneInfo — API response type for clone listing.
 */
export interface CloneInfo {
  name: string
  display_name: string
  type: 'built-in' | 'user'
  persona: string           // Persona excerpt (first 200 chars)
  skills: string[]
  memory_scope: 'shared' | 'isolated'
  status: 'active' | 'idle' | 'executing'
  created_at?: string
  last_active?: string
}

/**
 * CloneConfig — config.json on-disk format.
 */
export interface CloneConfig {
  name: string
  display_name?: string
  type?: 'built-in' | 'user'
  skills?: string[]
  memoryScope?: 'shared' | 'isolated'
  config?: Record<string, unknown>
  created_at?: string
  last_active?: string
}

// ── Safe name validation ───────────────────────────────────────────

const SAFE_NAME_RE = /^[a-z0-9-]+$/

export function isValidCloneName(name: string): boolean {
  return SAFE_NAME_RE.test(name) && name.length > 0 && name.length <= 50
}

// ── Resolver functions ─────────────────────────────────────────────

/**
 * Resolve a single clone's info from the filesystem.
 * Checks built-in directory first, then user clones directory.
 * Returns null if not found.
 */
export function resolveCloneInfo(name: string): CloneInfo | null {
  // Check built-in
  if (isBuiltinClone(name)) {
    return resolveBuiltinCloneInfo(name)
  }

  // Check user clones
  return resolveUserCloneInfo(name)
}

/**
 * A clone's own home directory — the same directory a clone session runs in
 * (CloneRuntime.getDefaultCwd()). Used when a chat session should work in the
 * identity's workspace instead of the Main Agent cwd.
 * Returns null when the clone is unknown or its directory isn't on disk.
 */
export function resolveCloneHomeDir(name: string): string | null {
  const info = resolveCloneInfo(name)
  if (!info) return null
  const dir = info.type === 'built-in' ? getBuiltInCloneDir(name) : getCloneDir(name)
  return fs.existsSync(dir) ? dir : null
}

/** Role-card pack: what an identity switch needs to describe itself. */
export interface CloneRolePack {
  name: string
  displayName: string
  /** Full persona text (persona.md on disk wins over the built-in template). */
  persona: string | null
  /** Where the full persona lives, when a file exists (role card points at it). */
  personaPath: string | null
  skills: string[]
  memoryScope: 'shared' | 'isolated'
  type: 'built-in' | 'user'
}

/**
 * Resolve the full role pack for a clone identity (identity switch / role card).
 * Unlike CloneInfo.persona (200-char excerpt), the persona here is the whole
 * text so the role card can be complete without truncation.
 */
export function resolveCloneRolePack(name: string): CloneRolePack | null {
  if (!isValidCloneName(name)) return null
  const info = resolveCloneInfo(name)
  if (!info) return null

  const cloneDir = info.type === 'built-in' ? getBuiltInCloneDir(name) : getCloneDir(name)
  const personaPath = path.join(cloneDir, 'persona.md')
  let persona: string | null = null
  let personaOnDisk = false
  if (fs.existsSync(personaPath)) {
    try {
      const text = fs.readFileSync(personaPath, 'utf-8').trim()
      if (text) { persona = text; personaOnDisk = true }
    } catch { /* fall through to the built-in template */ }
  }
  if (!persona) {
    const inline = isBuiltinClone(name) ? getBuiltinCloneDef(name)?.persona?.trim() : ''
    if (inline) persona = inline
  }

  return {
    name: info.name,
    displayName: info.display_name,
    persona,
    personaPath: personaOnDisk ? personaPath : null,
    skills: info.skills,
    memoryScope: info.memory_scope,
    type: info.type,
  }
}

/** Clones that may be consulted as subagents (main-agent has no upward target). */
export function listConsultableClones(): CloneInfo[] {
  return listAllClones().filter((c) => c.name !== 'main-agent')
}

export interface CloneMention {
  name: string
  displayName: string
}

/**
 * Parse `@name` / `@@name` clone mentions from a user message. Matches by
 * clone name (slug) or exact display name; ordered, de-duplicated.
 */
export function parseCloneMentions(text: string): CloneMention[] {
  const clones = listConsultableClones()
  const byName = new Map(clones.map((c) => [c.name, c]))
  const out: CloneMention[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(/(^|\s)@(@?)([^\s@]+)/g)) {
    const token = match[3]
    const hit = byName.get(token) ?? clones.find((c) => c.display_name === token)
    if (!hit || seen.has(hit.name)) continue
    seen.add(hit.name)
    out.push({ name: hit.name, displayName: hit.display_name })
  }
  return out
}

/**
 * Resolve clone names into subagent definitions for one-turn consultation
 * (`@分身` / 挂载 panel). The prompt is the clone's WHOLE persona — the same
 * text the identity role card carries.
 */
export function resolveCloneSubagents(names: readonly string[]): Record<string, OctopusAgentDef> | undefined {
  const out: Record<string, OctopusAgentDef> = {}
  for (const name of names) {
    const pack = resolveCloneRolePack(name)
    if (!pack) continue
    out[pack.name] = {
      description: pack.skills.length > 0
        ? `${pack.displayName}（分身 · SKILL ${pack.skills.join(' / ')}）`
        : `${pack.displayName}（分身）`,
      prompt: pack.persona ?? `你是 ${pack.displayName} 分身。基于你的专业视角给出意见，不要编造超出你专业领域的断言。`,
      tools: SUBAGENT_TOOLS,
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 运行时解析**任意**子代理名 —— 给 pi provider 的 `Task` 工具兜底用。
 *
 * 为什么不在工具里写死名单：分身是从文件系统动态发现的，用户随时可以新建一个，
 * 也可能 @ 一个还没进本会话 roster 的。把名单写进工具的 enum 等于把「以后才
 * 存在的分身」永久挡在门外（Claude Agent SDK 的 `subagent_type` 也是自由 string）。
 *
 * 解析顺序：
 *   1. 分身（built-in + 用户 clones/）—— 走 `resolveCloneSubagents`，全套编码工具；
 *   2. 专家 .md（agency-agents-zh / core-pack）—— 与挂载面板里的「专家」一致；
 *   3. null（调用方据此报「未知 subagent_type」并列出可用项）。
 *
 * 每次调用现读文件系统 —— 新建的分身不需要重建会话、不需要等 roster 更新就能被
 * Task 叫到。代价是一次同步读盘（几毫秒），相比一次子代理 LLM 调用可忽略。
 */
export function resolveAnySubagent(name: string): OctopusAgentDef | null {
  const id = name.trim()
  if (!id) return null
  const fromClone = resolveCloneSubagents([id])?.[id]
  if (fromClone) return fromClone
  // 专家 .md 兜底（expert-registry 只依赖 node 内置模块，不会与这里成环）
  try {
    return resolveExpertDefinition(id) ?? null
  } catch {
    return null
  }
}

/**
 * List all clones (built-in + user) from the filesystem.
 */
export function listAllClones(): CloneInfo[] {
  const clones: CloneInfo[] = []

  // 1. Built-in clones
  for (const def of BUILTIN_CLONES) {
    const info = resolveBuiltinCloneInfo(def.name)
    if (info) clones.push(info)
  }

  // 2. User clones from filesystem
  const clonesDir = getClonesDir()
  if (fs.existsSync(clonesDir)) {
    try {
      const entries = fs.readdirSync(clonesDir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isDirectory() && !clones.some(c => c.name === entry.name)) {
          const info = resolveUserCloneInfo(entry.name)
          if (info) clones.push(info)
        }
      }
    } catch {
      // Directory read failure is non-fatal
    }
  }

  return clones
}

/**
 * Create a user clone on the filesystem.
 * Creates directory + config.json + persona.md.
 */
export function createUserClone(params: {
  name: string
  display_name: string
  persona: string
  skills?: string[]
  workspace?: { name?: string; path?: string }
  memory_scope?: 'shared' | 'isolated'
}): { ok: true; clone: CloneInfo } | { ok: false; error: string } {
  const { name, display_name, persona, skills = [], workspace, memory_scope = 'isolated' } = params

  // Validate name
  if (!isValidCloneName(name)) {
    return { ok: false, error: 'name must be lowercase alphanumeric with hyphens, 1-50 chars' }
  }

  // Check built-in conflict
  if (isBuiltinClone(name)) {
    return { ok: false, error: `Cannot create user clone with built-in name "${name}"` }
  }

  // Check existence
  const cloneDir = getCloneDir(name)
  if (fs.existsSync(cloneDir)) {
    return { ok: false, error: `Clone "${name}" already exists` }
  }

  // Create directory structure
  try {
    fs.mkdirSync(cloneDir, { recursive: true })
    fs.mkdirSync(path.join(cloneDir, 'skills'), { recursive: true })
    fs.mkdirSync(path.join(cloneDir, 'memory'), { recursive: true })

    // Write config.json
    const config: CloneConfig = {
      name,
      display_name,
      type: 'user',
      skills,
      memoryScope: memory_scope,
      config: {},
      created_at: new Date().toISOString(),
    }
    fs.writeFileSync(path.join(cloneDir, 'config.json'), JSON.stringify(config, null, 2), 'utf-8')

    // Write persona.md
    fs.writeFileSync(path.join(cloneDir, 'persona.md'), persona, 'utf-8')

    return { ok: true, clone: resolveUserCloneInfo(name)! }
  } catch (err) {
    // Cleanup on failure
    try { fs.rmSync(cloneDir, { recursive: true, force: true }) } catch { /* non-fatal */ }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Delete a user clone from the filesystem.
 * Returns error for built-in clones.
 */
export function deleteUserClone(name: string): { ok: true } | { ok: false; error: string; status?: number } {
  if (isBuiltinClone(name)) {
    return { ok: false, error: `Built-in clone "${name}" cannot be deleted`, status: 403 }
  }

  const cloneDir = getCloneDir(name)
  if (!fs.existsSync(cloneDir)) {
    return { ok: false, error: `Clone "${name}" not found`, status: 404 }
  }

  try {
    fs.rmSync(cloneDir, { recursive: true, force: true })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Update a clone's user-editable settings — display name, memory scope, skills.
 * Writes config.json next to persona.md (creating the built-in directory when the
 * clone only exists as a template). Persona is NOT here: it lives in persona.md
 * and is edited through the clone file editor.
 */
export function updateCloneSettings(
  name: string,
  patch: {
    display_name?: string
    memory_scope?: 'shared' | 'isolated'
    skills?: string[]
  },
): { ok: true; clone: CloneInfo } | { ok: false; error: string; status?: number } {
  const info = resolveCloneInfo(name)
  if (!info) return { ok: false, error: `Clone "${name}" not found`, status: 404 }

  const cloneDir = info.type === 'built-in' ? getBuiltInCloneDir(name) : getCloneDir(name)
  const configPath = path.join(cloneDir, 'config.json')
  const existing = readCloneConfig(cloneDir) ?? { name, type: info.type }

  const next: CloneConfig = {
    ...existing,
    name: existing.name ?? name,
    type: existing.type ?? info.type,
  }

  if (patch.display_name !== undefined) {
    const displayName = patch.display_name.trim()
    if (!displayName) return { ok: false, error: 'display_name must not be empty', status: 400 }
    if (displayName.length > 80) return { ok: false, error: 'display_name is too long', status: 400 }
    next.display_name = displayName
  }
  if (patch.memory_scope !== undefined) {
    if (patch.memory_scope !== 'shared' && patch.memory_scope !== 'isolated') {
      return { ok: false, error: 'memory_scope must be "shared" or "isolated"', status: 400 }
    }
    next.memoryScope = patch.memory_scope
  }
  if (patch.skills !== undefined) {
    if (!Array.isArray(patch.skills) || patch.skills.some((s) => typeof s !== 'string')) {
      return { ok: false, error: 'skills must be an array of strings', status: 400 }
    }
    next.skills = Array.from(new Set(patch.skills.map((s) => s.trim()).filter(Boolean)))
  }

  try {
    fs.mkdirSync(cloneDir, { recursive: true })
    fs.writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf-8')
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }

  // 技能勾选变化 = 分身资产变更（「今日」页变动追踪）。config.json 已落盘；
  // 台账写失败不影响设置保存。
  if (patch.skills !== undefined) {
    const before = new Set(existing.skills ?? [])
    const after = new Set(next.skills ?? [])
    const added = [...after].filter((s) => !before.has(s))
    const removed = [...before].filter((s) => !after.has(s))
    if (added.length > 0 || removed.length > 0) {
      const parts: string[] = []
      if (added.length > 0) parts.push(`+ ${added.join('、')}`)
      if (removed.length > 0) parts.push(`- ${removed.join('、')}`)
      appendCloneChange(cloneDir, {
        ts: new Date().toISOString(),
        kind: 'skill',
        path: 'config.json',
        summary: `技能变更 ${parts.join(' / ')}`,
      })
    }
  }

  const updated = resolveCloneInfo(name)
  if (!updated) return { ok: false, error: `Clone "${name}" could not be reloaded`, status: 500 }
  return { ok: true, clone: updated }
}

// ── Private helpers ────────────────────────────────────────────────

function resolveBuiltinCloneInfo(name: string): CloneInfo | null {
  const def = BUILTIN_CLONES.find(c => c.name === name)
  if (!def) return null

  const cloneDir = getBuiltInCloneDir(name)
  const config = readCloneConfig(cloneDir)
  const persona = readPersona(cloneDir, def.persona)

  return {
    name: def.name,
    display_name: config?.display_name ?? def.displayName ?? def.name,
    type: 'built-in',
    persona: persona.slice(0, 200),
    skills: config?.skills ?? def.skills,
    memory_scope: (config?.memoryScope ?? def.memoryScope) as 'shared' | 'isolated',
    status: 'active',
    created_at: config?.created_at,
    last_active: config?.last_active,
  }
}

function resolveUserCloneInfo(name: string): CloneInfo | null {
  const cloneDir = getCloneDir(name)
  if (!fs.existsSync(cloneDir)) return null

  const config = readCloneConfig(cloneDir)
  if (!config) {
    // Directory exists but no config — skip
    return null
  }

  const persona = readPersona(cloneDir, '')

  return {
    name: config.name ?? name,
    display_name: config.display_name ?? config.name ?? name,
    type: 'user',
    persona: persona.slice(0, 200),
    skills: config.skills ?? [],
    memory_scope: (config.memoryScope ?? 'isolated') as 'shared' | 'isolated',
    workspace: config.workspace ? {
      name: config.workspace.name ?? '',
      path: config.workspace.path ?? '',
    } : undefined,
    status: 'idle',
    created_at: config.created_at,
    last_active: config.last_active,
  }
}

function readCloneConfig(cloneDir: string): CloneConfig | null {
  const configPath = path.join(cloneDir, 'config.json')
  if (!fs.existsSync(configPath)) return null
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as CloneConfig
  } catch {
    return null
  }
}

function readPersona(cloneDir: string, fallback: string): string {
  const personaPath = path.join(cloneDir, 'persona.md')
  if (fs.existsSync(personaPath)) {
    try {
      return fs.readFileSync(personaPath, 'utf-8')
    } catch {
      // Fall through
    }
  }
  return fallback
}
