// design 41 归档闸（2026-12-09 用户口径）：
//   · is_archived 状态值（不是时间戳），与 is_active / is_deleted 同风格
//   · 归档 ≠ 结束：done 只是交完活，归档是「我不想再看见它」
//   · 跑着不许归档 · 幂等 · 可撤销 · 不删数据
import { describe, it, expect, beforeEach } from "vitest"
import Database from "better-sqlite3"
import { applySchema } from "../../../db/schema"
import {
  archiveEntity, unarchiveEntity, isArchived, CabinArchiveError,
} from "../cabin-archive"

const NOW = "2026-12-09T10:00:00.000Z"
let db: Database.Database

beforeEach(() => {
  db = new Database(":memory:")
  applySchema(db)
  db.prepare(`
    INSERT INTO sessions (id, title, session_type, is_active, is_deleted, created_at, updated_at)
    VALUES ('s1', '会话', 'main', 1, 0, ?, ?)
  `).run(NOW, NOW)
  db.prepare(`
    INSERT INTO tasks (id, name, status, task_spec, created_at, updated_at)
    VALUES ('t1', '跑着的', 'running', '{}', ?, ?)
  `).run(NOW, NOW)
  db.prepare(`
    INSERT INTO tasks (id, name, status, task_spec, created_at, updated_at)
    VALUES ('t2', '完成的', 'done', '{}', ?, ?)
  `).run(NOW, NOW)
})

const deps = () => ({ db: db as never })

describe("archiveEntity · session", () => {
  it("归档写 is_archived=1 并刷新 updated_at（时间就记在 updated_at）", () => {
    const r = archiveEntity(deps(), "session", "s1")
    expect(r).toEqual({ archived: true, already: false })
    const row = db.prepare("SELECT is_archived, updated_at FROM sessions WHERE id = 's1'").get() as
      { is_archived: number; updated_at: string }
    expect(row.is_archived).toBe(1)
    expect(row.updated_at).not.toBe(NOW)
  })

  it("跑着不许归档", () => {
    expect(() => archiveEntity({ ...deps(), isStreaming: () => true }, "session", "s1"))
      .toThrow(CabinArchiveError)
    expect((db.prepare("SELECT is_archived FROM sessions WHERE id='s1'").get() as
      { is_archived: number }).is_archived).toBe(0)
  })

  it("幂等：已归档再调不报错也不改 updated_at", () => {
    archiveEntity(deps(), "session", "s1")
    const first = (db.prepare("SELECT updated_at FROM sessions WHERE id='s1'").get() as
      { updated_at: string }).updated_at
    expect(archiveEntity(deps(), "session", "s1")).toEqual({ archived: true, already: true })
    expect((db.prepare("SELECT updated_at FROM sessions WHERE id='s1'").get() as
      { updated_at: string }).updated_at).toBe(first)
  })

  it("可撤销：unarchive 只清位，不动其它字段", () => {
    archiveEntity(deps(), "session", "s1")
    expect(unarchiveEntity(deps(), "session", "s1")).toEqual({ archived: false, already: false })
    const row = db.prepare("SELECT is_archived, title FROM sessions WHERE id='s1'").get() as
      { is_archived: number; title: string }
    expect(row.is_archived).toBe(0)
    expect(row.title).toBe("会话")
  })

  it("不存在 → 404 语义", () => {
    try {
      archiveEntity(deps(), "session", "missing")
      throw new Error("should throw")
    } catch (err) {
      expect(err).toBeInstanceOf(CabinArchiveError)
      expect((err as CabinArchiveError).status).toBe(404)
    }
  })
})

describe("archiveEntity · task", () => {
  it("完成的能归档", () => {
    expect(archiveEntity(deps(), "task", "t2")).toEqual({ archived: true, already: false })
  })

  it("还在跑的不能归档（完成 ≠ 归档，但归档要等终态）", () => {
    expect(() => archiveEntity(deps(), "task", "t1")).toThrow(/还在 running/)
  })
})

describe("isArchived 谓词（新列 + 历史 archived_at 两套兼容）", () => {
  it("三种形态", () => {
    expect(isArchived(null)).toBe(false)
    expect(isArchived({ is_archived: 0 })).toBe(false)
    expect(isArchived({ is_archived: 1 })).toBe(true)
    // 历史字段：cabin_delegations / cabins 用的是 archived_at
    expect(isArchived({ archived_at: NOW })).toBe(true)
    expect(isArchived({ is_archived: 0, archived_at: NOW })).toBe(true)
  })
})
