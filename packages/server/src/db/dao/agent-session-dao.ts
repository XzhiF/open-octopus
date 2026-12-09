import type Database from "better-sqlite3"
import { BaseDAO } from "./base"
import type { SessionRow, MessageRow, PaginatedResult } from "../types"

/**
 * AgentSessionDAO — agent session and message management.
 * Covers: sessions, messages, session_memory_fts tables.
 */
export class AgentSessionDAO extends BaseDAO {
  constructor(db: Database.Database) { super(db) }

  // ── sessions ────────────────────────────────────────────────────

  findById(id: string): SessionRow | null {
    return (this.stmt("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow) ?? null
  }

  /** List sessions globally (org demotion: sessions are no longer tenant-scoped).
   *
   *  Task-bound sessions (`tasks.source_chat_session_id`) are excluded at the
   *  SQL level: one task = one main-chat thread, and that thread is reached via
   *  its task row, not the 会话 list. The web sidebar filters them client-side
   *  too, but that filter needs the task list — while it is loading, or if its
   *  fetch fails, every task thread would otherwise "fall into" 会话 (2026-10-30).
   *  A soft-deleted task releases its session back into the list (same rule as
   *  the clone-session route).
   *
   *  Cabin main sessions (`cabins.main_session_id`) get the same treatment
   *  (2026-11-13): the cabin's orchestrator chat is one thread bound to the
   *  cabin row, not a conversation in the left 会话 list. Listing it there made
   *  the cabin chat look like a normal session that "syncs" with whatever was
   *  open in 会话 — users read that as two chats sharing one history. The cabin
   *  row is the only entry point; the chat pane still resolves the session by
   *  id. */
  listSessions(filters?: {
    clone?: string; session_type?: string; limit?: number; cursor?: string
    /** design 41：默认不列归档会话；true = 只要归档的（「已归档」抽屉）。 */
    archived?: boolean
  }): { items: SessionRow[]; has_more: boolean; next_cursor: string | null } {
    const limit = filters?.limit ?? 20
    let sql = `SELECT * FROM sessions WHERE is_deleted = 0
      AND is_archived = ${filters?.archived ? 1 : 0}
      AND NOT EXISTS (
        SELECT 1 FROM tasks t
         WHERE t.source_chat_session_id = sessions.id
           AND t.deleted_at IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM cabins c
         WHERE c.main_session_id = sessions.id
      )`
    const params: unknown[] = []
    if (filters?.clone) { sql += ` AND clone_name = ?`; params.push(filters.clone) }
    if (filters?.session_type) { sql += ` AND session_type = ?`; params.push(filters.session_type) }
    if (filters?.cursor) { sql += ` AND created_at < ?`; params.push(filters.cursor) }
    sql += ` ORDER BY last_message_at DESC, created_at DESC LIMIT ?`
    params.push(limit + 1)

    const rows = this.stmt(sql).all(...params) as SessionRow[]
    const hasMore = rows.length > limit
    const items = hasMore ? rows.slice(0, limit) : rows
    return { items, has_more: hasMore, next_cursor: hasMore ? items[items.length - 1].created_at : null }
  }

  /** Cabin (C2/G2): all live sessions belonging to a cabin (main + task author/doer).
   *  design 41：默认排除归档会话（归档 = 从编队/左栏消失，历史另查）。 */
  listByCabinId(cabinId: string, opts?: { includeArchived?: boolean }): SessionRow[] {
    return this.stmt(
      `SELECT * FROM sessions WHERE cabin_id = ? AND is_deleted = 0
       ${opts?.includeArchived ? "" : "AND is_archived = 0"}
       ORDER BY created_at`,
    ).all(cabinId) as SessionRow[]
  }

  insertSession(row: Omit<SessionRow, "is_active" | "is_deleted" | "perspective_clone_name" | "last_message_at" | "scope_id" | "provider" | "provider_session_id" | "cwd" | "workspace_id" | "context_usage"> & {
    is_active?: number; is_deleted?: number; perspective_clone_name?: string | null;
    /** Agent provider for this session: 'claude' (default) or 'pi'. */
    provider?: string
    scope_id?: string | null; provider_session_id?: string | null
    cwd?: string | null; workspace_id?: string | null; context_usage?: string | null
  }): Database.RunResult {
    return this.stmt(`
      INSERT INTO sessions (id, title, clone_name, perspective_clone_name, session_type, is_active, is_deleted, scope_id, provider, provider_session_id, cwd, workspace_id, cabin_id, last_message_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.id, row.title, row.clone_name,
      row.perspective_clone_name ?? null, row.session_type,
      row.is_active ?? 1, row.is_deleted ?? 0,
      row.scope_id ?? null, row.provider ?? 'claude', row.provider_session_id ?? null,
      row.cwd ?? null, row.workspace_id ?? null, row.cabin_id ?? null,
      null,
      row.created_at, row.updated_at,
    )
  }

  updateSession(id: string, fields: Partial<SessionRow>): Database.RunResult {
    const sets: string[] = []
    const vals: unknown[] = []
    for (const [k, v] of Object.entries(fields)) {
      if (k === "id") continue
      sets.push(`${k} = ?`)
      vals.push(v)
    }
    if (sets.length === 0) return { changes: 0, lastInsertRowid: 0 }
    sets.push("updated_at = ?")
    vals.push(new Date().toISOString())
    vals.push(id)
    return this.stmt(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`).run(...vals)
  }

  /** 用户改名（2026-11-30）：只写标题，不动 updated_at —— 改名不是活跃行为，
   *  人自开会话的「本轮起跑秒表」读的就是 updated_at，改名不该把秒表清零。 */
  updateSessionTitle(id: string, title: string): Database.RunResult {
    return this.stmt("UPDATE sessions SET title = ? WHERE id = ? AND is_deleted = 0").run(title, id)
  }

  /** 自动标题的条件写入：只有当前标题仍是 `expected`（上一步的自动派生值）才落地。
   *  LLM 精炼晚到、而人已经手动改名时，这次更新匹配不到行 → 丢弃，不覆盖人的命名。 */
  updateSessionTitleIfCurrent(id: string, title: string, expected: string): Database.RunResult {
    return this.stmt(
      "UPDATE sessions SET title = ? WHERE id = ? AND is_deleted = 0 AND title = ?"
    ).run(title, id, expected)
  }

  softDelete(id: string): Database.RunResult {
    const now = new Date().toISOString()
    return this.stmt(
      "UPDATE sessions SET is_deleted = 1, is_active = 0, updated_at = ? WHERE id = ?"
    ).run(now, id)
  }

  updateLastMessageAt(id: string, timestamp: string): Database.RunResult {
    return this.stmt(
      "UPDATE sessions SET last_message_at = ?, updated_at = ? WHERE id = ?"
    ).run(timestamp, timestamp, id)
  }

  /** Persist the last provider-reported context usage (JSON) for a session.
   *  Deliberately does not touch updated_at — this is observed telemetry, not
   *  user activity (the sidebar sorts by updated_at). */
  updateContextUsage(id: string, json: string | null): Database.RunResult {
    return this.stmt("UPDATE sessions SET context_usage = ? WHERE id = ?").run(json, id)
  }

  // ── messages ────────────────────────────────────────────────────

  /** Number of persisted user turns (excludes role-switch/system rows and
   *  server-originated event cards). The debug inspector uses it so `T{n}`
   *  matches the transcript's turn number instead of a recorder-local count.
   *  2026-12-08：改用与对话索引同一套严格谓词（USER_TURN_PREDICATE）—— 之前只排除
   *  event 卡，代述回执 / auto-continue 也计进去，调试器的 T{n} 比界面上的轮次
   *  编号偏大。两边对齐后，「≡ N 轮 / 第 N 轮 / T{n}」指的是同一批消息。 */
  countUserTurns(sessionId: string): number {
    const row = this.stmt(
      `SELECT COUNT(*) AS c FROM messages WHERE session_id = ? AND ${AgentSessionDAO.USER_TURN_PREDICATE}`,
    ).get(sessionId) as { c: number } | undefined
    return row?.c ?? 0
  }

  findMessagesBySession(sessionId: string, filters?: {
    limit?: number; cursor?: string
  }): { items: MessageRow[]; has_more: boolean; next_cursor: string | null } {
    const limit = filters?.limit ?? 50
    let sql = `SELECT * FROM messages WHERE session_id = ?`
    const params: unknown[] = [sessionId]
    if (filters?.cursor) { sql += ` AND created_at < ?`; params.push(filters.cursor) }
    sql += ` ORDER BY created_at DESC LIMIT ?`
    params.push(limit + 1)

    const rows = this.stmt(sql).all(...params) as MessageRow[]
    const hasMore = rows.length > limit
    const items = (hasMore ? rows.slice(0, limit) : rows).reverse()
    return { items, has_more: hasMore, next_cursor: hasMore ? rows[limit - 1]?.created_at : null }
  }

  findAllMessages(sessionId: string): MessageRow[] {
    return this.stmt(
      "SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC"
    ).all(sessionId) as MessageRow[]
  }

  countMessages(sessionId: string): number {
    return (this.stmt(
      "SELECT COUNT(*) as count FROM messages WHERE session_id = ?"
    ).get(sessionId) as { count: number }).count
  }

  insertMessage(row: Omit<MessageRow, "is_summary" | "is_compressed" | "is_edited" | "tool_calls" | "type" | "metadata" | "source"> & {
    is_summary?: number; is_compressed?: number; is_edited?: number; tool_calls?: string | null;
    type?: string; metadata?: string | null; source?: string
  }): Database.RunResult {
    return this.stmt(`
      INSERT INTO messages (id, session_id, role, content, type, metadata, tool_calls, is_summary, is_compressed, is_edited, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.id, row.session_id, row.role, row.content,
      row.type ?? 'text', row.metadata ?? null,
      row.tool_calls ?? null, row.is_summary ?? 0,
      row.is_compressed ?? 0, row.is_edited ?? 0, row.source ?? 'main', row.created_at,
    )
  }

  findMessageById(id: string): MessageRow | null {
    return (this.stmt("SELECT * FROM messages WHERE id = ?").get(id) as MessageRow) ?? null
  }

  updateMessage(id: string, fields: Partial<MessageRow>): Database.RunResult {
    const sets: string[] = []
    const vals: unknown[] = []
    for (const [k, v] of Object.entries(fields)) {
      if (k === "id") continue
      sets.push(`${k} = ?`)
      vals.push(v)
    }
    if (sets.length === 0) return { changes: 0, lastInsertRowid: 0 }
    vals.push(id)
    return this.stmt(`UPDATE messages SET ${sets.join(", ")} WHERE id = ?`).run(...vals)
  }

  deleteMessage(id: string): Database.RunResult {
    return this.stmt("DELETE FROM messages WHERE id = ?").run(id)
  }

  /** 回溯撤销用 rowid 判定「之后有没有新消息」——同毫秒时间戳不可靠。 */
  countMessagesAfterRow(sessionId: string, messageId: string): number {
    const row = this.stmt(`
      SELECT COUNT(*) AS n FROM messages
       WHERE session_id = ? AND rowid > (SELECT rowid FROM messages WHERE id = ?)
    `).get(sessionId, messageId) as { n: number }
    return row.n
  }

  latestMessageAt(sessionId: string): string | null {
    const row = this.stmt(
      "SELECT MAX(created_at) AS last_at FROM messages WHERE session_id = ?"
    ).get(sessionId) as { last_at: string | null } | undefined
    return row?.last_at ?? null
  }

  // ── session_memory_fts ──────────────────────────────────────────

  searchSessionMemory(query: string, limit: number = 3, source?: string): Array<{
    session_id: string; summary: string; session_title: string; created_at: string; source: string
  }> {
    try {
      let sql = `SELECT session_id, summary, session_title, created_at, source FROM session_memory_fts WHERE session_memory_fts MATCH ?`
      const params: unknown[] = [query]

      if (source) {
        sql += ` AND source = ?`
        params.push(source)
      }

      sql += ` ORDER BY rank LIMIT ?`
      params.push(limit)

      return this.stmt(sql).all(...params) as Array<{
        session_id: string; summary: string; session_title: string; created_at: string; source: string
      }>
    } catch {
      // FTS degraded: fallback to LIKE
      let sql = `SELECT session_id, summary, session_title, created_at, source FROM session_memory_fts WHERE summary LIKE ?`
      const params: unknown[] = [`%${query}%`]

      if (source) {
        sql += ` AND source = ?`
        params.push(source)
      }

      sql += ` LIMIT ?`
      params.push(limit)

      return this.stmt(sql).all(...params) as Array<{
        session_id: string; summary: string; session_title: string; created_at: string; source: string
      }>
    }
  }

  rebuildFtsIndex(): number {
    this.stmt("DELETE FROM session_memory_fts").run()
    const summaryMessages = this.stmt(`
      SELECT m.rowid, m.session_id, m.content, m.created_at, m.source, s.title
      FROM messages m JOIN sessions s ON s.id = m.session_id
      WHERE m.is_summary = 1
      ORDER BY m.created_at
    `).all() as Array<{ rowid: number; session_id: string; content: string; created_at: string; source: string; title: string }>

    const insertFts = this.stmt(
      "INSERT INTO session_memory_fts (session_id, summary, session_title, created_at, source) VALUES (?, ?, ?, ?, ?)"
    )
    for (const msg of summaryMessages) {
      insertFts.run(msg.session_id, msg.content, msg.title, msg.created_at, msg.source || 'main')
    }
    return summaryMessages.length
  }

  // ── Additional methods for service migrations ────────────────────

  findSessionById(id: string): SessionRow | null {
    return (this.stmt("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow) ?? null
  }

  countUncompressedMessages(sessionId: string): { count: number; total_chars: number } {
    return this.stmt(`
      SELECT COUNT(*) as count,
             COALESCE(SUM(LENGTH(content)), 0) as total_chars
      FROM messages
      WHERE session_id = ?
        AND is_compressed = 0
    `).get(sessionId) as { count: number; total_chars: number }
  }

  findUncompressedMessagesOrdered(sessionId: string): Array<{ id: string; role: string; content: string; created_at: string }> {
    return this.stmt(`
      SELECT id, role, content, created_at
      FROM messages
      WHERE session_id = ?
        AND is_compressed = 0
      ORDER BY created_at ASC
    `).all(sessionId) as Array<{ id: string; role: string; content: string; created_at: string }>
  }

  markMessagesCompressed(ids: string[]): Database.RunResult {
    if (ids.length === 0) return { changes: 0, lastInsertRowid: 0 }
    const placeholders = ids.map(() => "?").join(",")
    return this.stmt(`
      UPDATE messages SET is_compressed = 1 WHERE id IN (${placeholders})
    `).run(...ids)
  }

  insertSummaryMessage(id: string, sessionId: string, content: string, createdAt: string, source: string = 'main'): Database.RunResult {
    return this.stmt(`
      INSERT INTO messages (id, session_id, role, content, created_at, is_summary, is_compressed, source)
      VALUES (?, ?, 'system', ?, ?, 1, 0, ?)
    `).run(id, sessionId, content, createdAt, source)
  }

  findSummaryMessage(sessionId: string): { content: string } | null {
    return (this.stmt(`
      SELECT content FROM messages
      WHERE session_id = ? AND is_summary = 1
      ORDER BY created_at DESC LIMIT 1
    `).get(sessionId) as { content: string }) ?? null
  }

  findRecentActiveMessages(sessionId: string, limit: number): Array<{ role: string; content: string }> {
    return this.stmt(`
      SELECT role, content FROM messages
      WHERE session_id = ? AND is_compressed = 0 AND is_summary = 0
      ORDER BY created_at DESC LIMIT ?
    `).all(sessionId, limit) as Array<{ role: string; content: string }>
  }

  countActiveSessions(): number {
    return (this.stmt(
      "SELECT COUNT(*) as count FROM sessions WHERE is_active = 1 AND is_deleted = 0"
    ).get() as { count: number }).count
  }

  findLatestMessageTimestamp(): { last_at: string | null } | null {
    return (this.stmt("SELECT MAX(created_at) as last_at FROM messages").get() as { last_at: string | null }) ?? null
  }

  findMessagesBySessionWithCursor(sessionId: string, limit: number, cursor?: string): Array<{
    id: string; session_id: string; role: string; content: string;
    type: string; metadata: string | null;
    tool_calls: string | null; is_summary: number; is_compressed: number; created_at: string;
  }> {
    let sql = `SELECT * FROM messages WHERE session_id = ?`
    const params: unknown[] = [sessionId]
    if (cursor) { sql += ` AND created_at < ?`; params.push(cursor) }
    sql += ` ORDER BY created_at DESC LIMIT ?`
    params.push(limit)
    return this.stmt(sql).all(...params) as Array<{
      id: string; session_id: string; role: string; content: string;
      type: string; metadata: string | null;
      tool_calls: string | null; is_summary: number; is_compressed: number; created_at: string;
    }>
  }

  // ── 用户轮次索引（对话索引 ≡ N 轮）──────────────────────────────
  //
  // 索引里的「轮」= 真人输入，不是所有 role='user' 行。排除项：
  //   · 任务提问镜像卡 / wake 活动卡 —— metadata.displayType = 'event'
  //   · 汐音代述回执 —— 正文前缀 [舱派发 ·] / [舱备注 ·] / [汐音 · 代用户转达] / [汐音 · 派活]
  //   · 人做的结构化选择 —— [决策 ·] + 「用户回答了以下问题」
  //   · compact_plan 的代发续跑轮 —— metadata.via = 'auto-continue'（不是人打的字）
  //   · 空白正文
  // 规则与 web-app `lib/agent/user-turns.ts` 一一对应：改一边必须改另一边，
  // 否则「≡ N 轮」的数和点开后的列表会各说一套。
  private static readonly USER_TURN_PREDICATE = `(
    role = 'user'
    AND length(trim(content)) > 0
    AND COALESCE(CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.displayType') END, '') <> 'event'
    AND COALESCE(CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.via') END, '') <> 'auto-continue'
    AND trim(content, char(9) || char(10) || char(13) || ' ') NOT LIKE '[汐音 · 代用户转达]%'
    AND trim(content, char(9) || char(10) || char(13) || ' ') NOT LIKE '[汐音 · 派活]%'
    AND trim(content, char(9) || char(10) || char(13) || ' ') NOT LIKE '[舱派发 ·%'
    AND trim(content, char(9) || char(10) || char(13) || ' ') NOT LIKE '[舱备注 ·%'
    AND NOT (
      trim(content, char(9) || char(10) || char(13) || ' ') LIKE '[决策 ·%'
      AND instr(content, '用户回答了以下问题') > 0
    )
  )`

  /** 权威轮数见上方的 `countUserTurns`（同一套谓词）。 */

  /** 轮次索引的一页（最新在前）。`no` 由 ROW_NUMBER 在整个过滤集合上算好 ——
   *  编号是稳定的「第几轮」，不随加载窗口漂移。游标 = (created_at, id) 复合，
   *  同毫秒并列的行才不会在翻页边界上被漏掉。 */
  listUserTurns(sessionId: string, opts?: {
    limit?: number; cursor?: string | null; cursorId?: string | null
  }): {
    total: number
    has_more: boolean
    items: Array<{ id: string; no: number; text: string; created_at: string }>
  } {
    const limit = Math.max(1, Math.min(opts?.limit ?? 50, 200))
    const total = this.countUserTurns(sessionId)
    let sql = `
      SELECT id, no, content, created_at FROM (
        SELECT id, content, created_at,
               ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) AS no
          FROM messages
         WHERE session_id = ? AND ${AgentSessionDAO.USER_TURN_PREDICATE}
      )`
    const params: unknown[] = [sessionId]
    if (opts?.cursor) {
      sql += ` WHERE (created_at < ? OR (created_at = ? AND id < ?))`
      params.push(opts.cursor, opts.cursor, opts.cursorId ?? '')
    }
    sql += ` ORDER BY created_at DESC, id DESC LIMIT ?`
    params.push(limit + 1)
    const rows = this.stmt(sql).all(...params) as Array<{
      id: string; no: number; content: string; created_at: string
    }>
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    return {
      total,
      has_more: hasMore,
      items: page.map((r) => ({ id: r.id, no: r.no, text: r.content.trim(), created_at: r.created_at })),
    }
  }

  /** 以某条消息为锚，取它前后各一段（anchor 跳转：索引里点到还没载入转录的轮，
   *  只按这一屏取，不去连翻 1 万行）。用 rowid 而不是 created_at 切分 ——
   *  同毫秒写入的行（user 行 + 计划卡 + assistant 行）靠时间戳分不开。
   *  返回 `has_more` = 更早还有、`has_newer` = 更新还有（前端据此给「回最新」）。 */
  findMessagesAround(sessionId: string, anchorId: string, before = 50, after = 50): {
    items: MessageRow[]
    has_more: boolean
    has_newer: boolean
  } | null {
    const anchor = this.stmt(
      'SELECT rowid AS rid FROM messages WHERE session_id = ? AND id = ?',
    ).get(sessionId, anchorId) as { rid: number } | undefined
    if (!anchor) return null
    const beforeLimit = Math.max(1, Math.min(before, 200))
    const afterLimit = Math.max(1, Math.min(after, 200))
    // `before` = 锚之前多少行（不含锚自己）；锚行单独取，窗口总长 = before+1+after。
    const olderRows = this.stmt(
      'SELECT * FROM messages WHERE session_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?',
    ).all(sessionId, anchor.rid, beforeLimit + 1) as MessageRow[]
    const hasMore = olderRows.length > beforeLimit
    const older = (hasMore ? olderRows.slice(0, beforeLimit) : olderRows).reverse()
    const anchorRow = this.stmt(
      'SELECT * FROM messages WHERE session_id = ? AND rowid = ?',
    ).get(sessionId, anchor.rid) as MessageRow | undefined
    const newerRows = this.stmt(
      'SELECT * FROM messages WHERE session_id = ? AND rowid > ? ORDER BY rowid ASC LIMIT ?',
    ).all(sessionId, anchor.rid, afterLimit + 1) as MessageRow[]
    const hasNewer = newerRows.length > afterLimit
    const newer = hasNewer ? newerRows.slice(0, afterLimit) : newerRows
    return {
      items: anchorRow ? [...older, anchorRow, ...newer] : [...older, ...newer],
      has_more: hasMore,
      has_newer: hasNewer,
    }
  }

  updateSessionIfActive(id: string, fields: Record<string, unknown>): Database.RunResult {
    const sets: string[] = ["updated_at = ?"]
    const vals: unknown[] = [new Date().toISOString()]
    for (const [k, v] of Object.entries(fields)) {
      sets.push(`${k} = ?`)
      vals.push(v)
    }
    vals.push(id)
    return this.stmt(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ? AND is_deleted = 0`).run(...vals)
  }

  // ── Clone session methods ────────────────────────────────────────

  /** Update provider_session_id for SDK resume */
  updateProviderSession(id: string, providerSessionId: string): Database.RunResult {
    return this.stmt(
      "UPDATE sessions SET provider_session_id = ?, updated_at = ? WHERE id = ?"
    ).run(providerSessionId, new Date().toISOString(), id)
  }

  /** Drop a stale/expired provider session (resume retry path). */
  clearProviderSession(id: string): Database.RunResult {
    return this.stmt(
      "UPDATE sessions SET provider_session_id = NULL, updated_at = ? WHERE id = ?"
    ).run(new Date().toISOString(), id)
  }

  /**
   * Switch a session's agent provider ('claude' | 'pi').
   *
   * The provider transcript is per-engine and not portable, so a switch drops
   * the stored `provider_session_id` in the same write — the next turn must be
   * a cold turn on the new engine (its context comes from the handoff summary).
   */
  updateProvider(id: string, provider: 'claude' | 'pi'): Database.RunResult {
    return this.stmt(
      "UPDATE sessions SET provider = ?, provider_session_id = NULL, updated_at = ? WHERE id = ?"
    ).run(provider, new Date().toISOString(), id)
  }

  /** Insert message with type + metadata (clone-specific) */
  insertCloneMessage(row: {
    id: string; session_id: string; role: string;
    type: string; content: string; metadata: string | null;
    created_at: string;
  }): Database.RunResult {
    return this.stmt(`
      INSERT INTO messages (id, session_id, role, type, content, metadata, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.id, row.session_id, row.role, row.type,
      row.content, row.metadata, row.created_at,
    )
  }

  /** Whether the session has an unfinished streaming assistant partial
   *  (metadata JSON written by the clone chat route with streaming:true).
   *  LIKE substring is acceptable here: the flag key is only ever written by
   *  that route's own JSON.stringify of a controlled object shape. */
  hasStreamingMessage(sessionId: string): boolean {
    const row = this.stmt(
      `SELECT 1 FROM messages WHERE session_id = ? AND metadata LIKE '%"streaming":true%' LIMIT 1`,
    ).get(sessionId)
    return row !== undefined
  }

  /** All streaming partial rows across sessions (server-startup orphan sweep). */
  findStreamingMessages(): Array<{ id: string; metadata: string }> {
    return this.stmt(
      `SELECT id, metadata FROM messages WHERE metadata LIKE '%"streaming":true%'`,
    ).all() as Array<{ id: string; metadata: string }>
  }

  /** Find sessions by clone_name */
  findByClone(cloneName: string, filters?: {
    limit?: number; cursor?: string
  }): { items: SessionRow[]; has_more: boolean; next_cursor: string | null } {
    const limit = filters?.limit ?? 20
    let sql = `SELECT * FROM sessions WHERE clone_name = ? AND is_deleted = 0`
    const params: unknown[] = [cloneName]
    if (filters?.cursor) { sql += ` AND created_at < ?`; params.push(filters.cursor) }
    sql += ` ORDER BY last_message_at DESC, created_at DESC LIMIT ?`
    params.push(limit + 1)

    const rows = this.stmt(sql).all(...params) as SessionRow[]
    const hasMore = rows.length > limit
    const items = hasMore ? rows.slice(0, limit) : rows
    return { items, has_more: hasMore, next_cursor: hasMore ? items[items.length - 1].created_at : null }
  }
}
