/**
 * 舱归档闸（design 41 · 2026-12-09 用户口径）。
 *
 * 用户原话：「我倾向于 sessions 跟任务都增加归档字段，他们不冲突，不同含义。
 * 工作流的话也是归档之后就不看了。」并明确选 `is_archived` 状态值（不是时间戳）：
 * 「我觉得 is_archived 这种状态值比较清晰含义。」
 *
 * 语义照抄 `cabin-delegations.archive()`（那套已经跑了几个月）：
 *   · **归档 ≠ 结束**：done 只代表交完活，归档是「我不想再看见它」；
 *   · **跑着不许归档**（先等终态或取消）；
 *   · **幂等**（已归档再调直接返回）；
 *   · **可撤销**（unarchive 只清位，不动状态）；
 *   · **不删数据**（只翻一个 0/1）；
 *   · **归档即停投递**（chat-event-bridge 的硬闸 + 这里的 isArchived 谓词）。
 *
 * 时间：不存归档时间戳。三张表都有 updated_at，归档后任何写入都跳过，
 * 所以 updated_at 就固定在归档那一刻（用户口径：「现在有记录 update_time 吗」）。
 */

export type ArchiveKind = "session" | "task" | "execution"

export class CabinArchiveError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message)
    this.name = "CabinArchiveError"
  }
}

interface ArchiveDeps {
  db: {
    prepare: (sql: string) => {
      get: (...params: unknown[]) => unknown
      run: (...params: unknown[]) => unknown
    }
  }
  /** 会话是否正在流式（跑着不许归档）。 */
  isStreaming?: (sessionId: string) => boolean
  now?: () => string
}

/** 行级谓词：新列 is_archived 优先，兼容历史 archived_at（cabins / delegations）。 */
export function isArchived(row: {
  is_archived?: number | null
  archived_at?: string | null
} | null | undefined): boolean {
  if (!row) return false
  return row.is_archived === 1 || !!row.archived_at
}

/** 终态白名单：只有跑完的实体能归档。 */
const TERMINAL = {
  task: new Set(["done", "failed", "aborted"]),
  execution: new Set(["completed", "completed_with_failures", "failed", "cancelled", "aborted"]),
} as const

export function archiveEntity(
  deps: ArchiveDeps,
  kind: ArchiveKind,
  id: string,
): { archived: boolean; already: boolean } {
  const ts = (deps.now ?? (() => new Date().toISOString()))()

  if (kind === "session") {
    const row = deps.db.prepare("SELECT id, is_archived FROM sessions WHERE id = ?").get(id) as
      | { id: string; is_archived?: number | null }
      | undefined
    if (!row) throw new CabinArchiveError(`session not found: ${id}`, 404)
    if (row.is_archived === 1) return { archived: true, already: true }
    if (deps.isStreaming?.(id)) {
      throw new CabinArchiveError("会话还在跑：先等这一轮结束再归档", 409)
    }
    deps.db.prepare("UPDATE sessions SET is_archived = 1, updated_at = ? WHERE id = ?").run(ts, id)
    return { archived: true, already: false }
  }

  const table = kind === "task" ? "tasks" : "executions"
  const row = deps.db.prepare(`SELECT id, status, is_archived FROM ${table} WHERE id = ?`).get(id) as
    | { id: string; status?: string; is_archived?: number | null }
    | undefined
  if (!row) throw new CabinArchiveError(`${kind} not found: ${id}`, 404)
  if (row.is_archived === 1) return { archived: true, already: true }
  const terminal = TERMINAL[kind]
  if (!row.status || !terminal.has(row.status)) {
    throw new CabinArchiveError(
      `${kind} 还在 ${row.status ?? "unknown"}：只能归档已结束的（${[...terminal].join(" / ")}）`,
      409,
    )
  }
  deps.db.prepare(`UPDATE ${table} SET is_archived = 1, updated_at = ? WHERE id = ?`).run(ts, id)
  return { archived: true, already: false }
}

export function unarchiveEntity(
  deps: ArchiveDeps,
  kind: ArchiveKind,
  id: string,
): { archived: boolean; already: boolean } {
  const ts = (deps.now ?? (() => new Date().toISOString()))()
  const table = kind === "session" ? "sessions" : kind === "task" ? "tasks" : "executions"
  const row = deps.db.prepare(`SELECT id, is_archived FROM ${table} WHERE id = ?`).get(id) as
    | { id: string; is_archived?: number | null }
    | undefined
  if (!row) throw new CabinArchiveError(`${kind} not found: ${id}`, 404)
  if (row.is_archived !== 1) return { archived: false, already: true }
  deps.db.prepare(`UPDATE ${table} SET is_archived = 0, updated_at = ? WHERE id = ?`).run(ts, id)
  return { archived: false, already: false }
}
