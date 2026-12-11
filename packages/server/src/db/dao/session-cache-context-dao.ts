import crypto from "crypto"
import type Database from "better-sqlite3"
import { BaseDAO } from "./base"

export interface PromptSnapshot {
  systemPrompt: string
  promptHash: string
}

/** Which roster the active identity id belongs to (v59). */
export type RoleKind = 'expert' | 'clone'

export interface SessionRoleState {
  activeExpert: string | null
  activeKind: RoleKind
  revision: number
  deliveredRevision: number
}

/**
 * Session-scoped cache-stability state (schema v56).
 *
 * The provider prompt cache is a prefix cache; this DAO is the persistence
 * seam for the two parts that must stay byte-identical across resumed turns:
 *   - the system prompt (persona + memory snapshot, frozen on first use)
 *   - the expert roster registered as SDK `agents` metadata
 *
 * Generic across agent sessions (sessions) and workspace task chats
 * (chat_sessions) — ids are UUIDs, so one pair of tables serves both.
 */
export class SessionCacheContextDAO extends BaseDAO {
  constructor(db: Database.Database) {
    super(db)
  }

  getPromptSnapshot(sessionId: string): PromptSnapshot | null {
    const row = this.stmt(
      "SELECT system_prompt, prompt_hash FROM session_prompt_snapshots WHERE session_id = ?",
    ).get(sessionId) as { system_prompt: string; prompt_hash: string } | undefined
    return row ? { systemPrompt: row.system_prompt, promptHash: row.prompt_hash } : null
  }

  savePromptSnapshot(sessionId: string, systemPrompt: string): PromptSnapshot {
    const promptHash = hashPrompt(systemPrompt)
    const now = new Date().toISOString()
    this.stmt(`
      INSERT INTO session_prompt_snapshots (session_id, system_prompt, prompt_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        system_prompt = excluded.system_prompt,
        prompt_hash   = excluded.prompt_hash,
        updated_at    = excluded.updated_at
    `).run(sessionId, systemPrompt, promptHash, now, now)
    return { systemPrompt, promptHash }
  }

  /**
   * Return the frozen system prompt, building + persisting it on first use.
   *
   * The snapshot survives memory drift by design (prefix-cache stability).
   * It is dropped at the natural cache-cold boundaries — compaction / `/clear`
   * / engine handoff / a dead provider transcript — so the next turn rebuilds
   * from the current files.
   */
  getOrCreatePromptSnapshot(sessionId: string, build: () => string): PromptSnapshot {
    const existing = this.getPromptSnapshot(sessionId)
    if (existing) return existing
    const content = build()
    // A transient empty build (missing clone file during startup, test double)
    // must not lock an empty prompt in forever — retry next turn.
    if (!content) return { systemPrompt: "", promptHash: hashPrompt("") }
    return this.savePromptSnapshot(sessionId, content)
  }

  /** Drop a snapshot (session reset / explicit memory refresh). */
  invalidatePromptSnapshot(sessionId: string): void {
    this.stmt("DELETE FROM session_prompt_snapshots WHERE session_id = ?").run(sessionId)
  }

  getExpertRoster(sessionId: string): string[] {
    const row = this.stmt(
      "SELECT experts FROM session_expert_rosters WHERE session_id = ?",
    ).get(sessionId) as { experts: string } | undefined
    if (!row) return []
    try {
      const parsed = JSON.parse(row.experts) as unknown
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []
    } catch {
      return []
    }
  }

  /** Persist the roster (order-preserving, de-duplicated). */
  saveExpertRoster(sessionId: string, experts: readonly string[]): string[] {
    const next = dedupe(experts)
    this.stmt(`
      INSERT INTO session_expert_rosters (session_id, experts, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        experts = excluded.experts,
        updated_at = excluded.updated_at
    `).run(sessionId, JSON.stringify(next), new Date().toISOString())
    return next
  }

  /** Union new expert ids into the session roster; returns the stable roster. */
  addExpertsToRoster(sessionId: string, ids: readonly string[]): string[] {
    const current = this.getExpertRoster(sessionId)
    const merged = dedupe([...current, ...ids])
    if (merged.length === current.length) return current
    return this.saveExpertRoster(sessionId, merged)
  }

  // ── Role state (session-level expert identity) ────────────────────

  getRoleState(sessionId: string): SessionRoleState {
    const row = this.stmt(
      "SELECT active_expert, expert_kind, revision, delivered_revision FROM session_role_states WHERE session_id = ?",
    ).get(sessionId) as {
      active_expert: string | null
      expert_kind: string | null
      revision: number
      delivered_revision: number
    } | undefined
    if (!row) return { activeExpert: null, activeKind: 'expert', revision: 0, deliveredRevision: 0 }
    return {
      activeExpert: row.active_expert,
      // Legacy rows predate the column-wide backfill → default 'expert'.
      activeKind: row.expert_kind === 'clone' ? 'clone' : 'expert',
      revision: row.revision,
      deliveredRevision: row.delivered_revision,
    }
  }

  /**
   * Set the session's active identity (null = back to the base role).
   * Returns the new state. Selecting the same id+kind twice is a no-op
   * (no needless role card). Clearing an already-clear role is a no-op.
   */
  setActiveExpert(sessionId: string, expertId: string | null, kind: RoleKind = 'clone'): SessionRoleState {
    const current = this.getRoleState(sessionId)
    // Clearing an already-clear role is a no-op regardless of kind.
    if (current.activeExpert === expertId && (expertId === null || current.activeKind === kind)) {
      return current
    }
    const revision = current.revision + 1
    const now = new Date().toISOString()
    this.stmt(`
      INSERT INTO session_role_states (session_id, active_expert, expert_kind, revision, delivered_revision, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        active_expert = excluded.active_expert,
        expert_kind = excluded.expert_kind,
        revision = excluded.revision,
        updated_at = excluded.updated_at
    `).run(sessionId, expertId, kind, revision, current.deliveredRevision, now)
    return { activeExpert: expertId, activeKind: kind, revision, deliveredRevision: current.deliveredRevision }
  }

  /** Mark the provider transcript as having received the current role card. */
  markRoleDelivered(sessionId: string, revision: number): void {
    this.stmt(`
      UPDATE session_role_states
      SET delivered_revision = MAX(delivered_revision, ?), updated_at = ?
      WHERE session_id = ?
    `).run(revision, new Date().toISOString(), sessionId)
  }

  /** A provider session was dropped: the role card must be re-injected. */
  resetRoleDelivery(sessionId: string): void {
    this.stmt(
      "UPDATE session_role_states SET delivered_revision = 0, updated_at = ? WHERE session_id = ?",
    ).run(new Date().toISOString(), sessionId)
  }

  /**
   * A built-in clone's persona template was upgraded on disk (CloneInitService
   * refreshed `built-in/<name>/persona.md`): every session currently wearing
   * that identity still holds the OLD role card. Clear the delivery mark so the
   * next turn re-sends the card — revision stays put (same identity, new text).
   * Returns the number of sessions that will re-receive it.
   */
  resetRoleDeliveryForExpert(expertId: string): number {
    const result = this.stmt(`
      UPDATE session_role_states
      SET delivered_revision = 0, updated_at = ?
      WHERE active_expert = ? AND expert_kind = 'clone' AND delivered_revision > 0
    `).run(new Date().toISOString(), expertId)
    return Number(result.changes ?? 0)
  }

  // ── Task-thread playbook delivery (schema v61) ────────────────────

  /** The playbook body the provider transcript already holds (null = never
   *  delivered, or invalidated by compaction / `/clear`). */
  getPlaybookHash(sessionId: string): string | null {
    const row = this.stmt(
      "SELECT playbook_hash FROM session_turn_context WHERE session_id = ?",
    ).get(sessionId) as { playbook_hash: string } | undefined
    return row?.playbook_hash ?? null
  }

  /** Record that the current playbook body reached the provider transcript. */
  savePlaybookHash(sessionId: string, hash: string): void {
    const now = new Date().toISOString()
    this.stmt(`
      INSERT INTO session_turn_context (session_id, playbook_hash, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        playbook_hash = excluded.playbook_hash,
        updated_at    = excluded.updated_at
    `).run(sessionId, hash, now)
  }

  /** Compaction / transcript reset: the stored body is gone → re-deliver. */
  resetPlaybook(sessionId: string): void {
    this.stmt("DELETE FROM session_turn_context WHERE session_id = ?").run(sessionId)
  }

  /** Remove both cache-stability rows when a session is physically deleted. */
  deleteSession(sessionId: string): void {
    this.stmt("DELETE FROM session_prompt_snapshots WHERE session_id = ?").run(sessionId)
    this.stmt("DELETE FROM session_expert_rosters WHERE session_id = ?").run(sessionId)
    this.stmt("DELETE FROM session_role_states WHERE session_id = ?").run(sessionId)
    this.stmt("DELETE FROM session_turn_context WHERE session_id = ?").run(sessionId)
  }
}

export function hashPrompt(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 16)
}

function dedupe(ids: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of ids) {
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}
