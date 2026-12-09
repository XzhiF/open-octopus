// packages/server/src/__tests__/agent-session-turns.test.ts
//
// 对话索引（≡ N 轮）的权威口径（2026-12-08 用户）：
//  ① GET /sessions/:id 透出 `turn_count` —— 全量 COUNT，与「已加载多少」无关；
//  ② GET /sessions/:id/turns 分页给轮次索引：最新在前、`no` 稳定、游标 (created_at,id)；
//  ③ 「轮」= 真人输入：event 卡 / 汐音代述 / auto-continue 代发 / 空正文都不算；
//  ④ GET /sessions/:id?anchor= 只取该条前后一屏 —— 1 万轮会话跳到 #3 也是一次请求。

import { describe, it, expect, beforeAll, beforeEach } from "vitest"
import Database from "better-sqlite3"
import { Hono } from "hono"
import { applySchema } from "../db/schema"
import { AgentSessionDAO } from "../db/dao"
import { createSessionRoutes } from "../routes/agent/sessions"
import { initSessionService } from "../services/agent/session-service"

const NOW = "2026-12-01T09:00:00.000Z"
const SID = "s-turns-1"

let db: Database.Database
let dao: AgentSessionDAO

function app() {
  const a = new Hono()
  a.route("/api/agent", createSessionRoutes(dao))
  return a
}

let seq = 0
function msg(opts: {
  role?: "user" | "assistant" | "system"
  content: string
  metadata?: Record<string, unknown> | null
  sessionId?: string
}): string {
  seq += 1
  const id = `m-${String(seq).padStart(3, "0")}`
  const at = `2026-12-01T09:${String(Math.floor(seq / 60)).padStart(2, "0")}:${String(seq % 60).padStart(2, "0")}.000Z`
  db.prepare(`
    INSERT INTO messages (id, session_id, role, content, metadata, is_summary, is_compressed, is_edited, created_at)
    VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?)
  `).run(id, opts.sessionId ?? SID, opts.role ?? "user", opts.content, opts.metadata ? JSON.stringify(opts.metadata) : null, at)
  return id
}

function seedSession(id = SID) {
  db.prepare(`
    INSERT INTO sessions (id, title, session_type, created_at, updated_at, last_message_at)
    VALUES (?, '会话', 'main', ?, ?, ?)
  `).run(id, NOW, NOW, NOW)
}

beforeAll(() => {
  db = new Database(":memory:")
  applySchema(db)
  dao = new AgentSessionDAO(db)
  initSessionService(dao)
})

beforeEach(() => {
  db.prepare("DELETE FROM messages").run()
  db.prepare("DELETE FROM sessions").run()
  seq = 0
})

describe("GET /sessions/:id/turns —— 权威轮次索引", () => {
  it("只数真人输入：event 卡 / 代述 / auto-continue / 空正文都不算", async () => {
    seedSession()
    msg({ content: "帮我把渠道接进来" }) // #1
    msg({ role: "assistant", content: "收到" })
    msg({ content: "[任务提问 · 待回答] 用去重还是覆盖？", metadata: { displayType: "event" } })
    msg({ content: "[舱派发 · mandate=explicit] 任务「支付回调」" })
    msg({ content: "[汐音 · 代用户转达] 授权：explicit" })
    msg({ content: "继续下一步：S2 改页面。", metadata: { via: "auto-continue" } })
    msg({ content: "   " })
    msg({ content: "先跑测试" }) // #2

    const res = await app().request(`/api/agent/sessions/${SID}/turns`)
    expect(res.status).toBe(200)
    const body = await res.json() as { total: number; has_more: boolean; items: Array<{ id: string; no: number; text: string }> }
    expect(body.total).toBe(2)
    expect(body.has_more).toBe(false)
    // 最新在前，编号是原始轮次
    expect(body.items.map((it) => [it.no, it.text])).toEqual([
      [2, "先跑测试"],
      [1, "帮我把渠道接进来"],
    ])
  })

  it("分页：50 条一页，游标是 (created_at,id)，编号跨页连续", async () => {
    seedSession()
    for (let i = 1; i <= 60; i++) msg({ content: `第 ${i} 条` })

    const first = await (await app().request(`/api/agent/sessions/${SID}/turns?limit=50`))
      .json() as { total: number; has_more: boolean; items: Array<{ id: string; no: number; created_at: string }> }
    expect(first.total).toBe(60)
    expect(first.has_more).toBe(true)
    expect(first.items).toHaveLength(50)
    expect(first.items[0].no).toBe(60)
    expect(first.items[49].no).toBe(11)

    const last = first.items[first.items.length - 1]
    const second = await (await app().request(
      `/api/agent/sessions/${SID}/turns?limit=50&cursor=${encodeURIComponent(last.created_at)}&cursorId=${last.id}`,
    )).json() as { total: number; has_more: boolean; items: Array<{ no: number }> }
    expect(second.has_more).toBe(false)
    expect(second.items.map((it) => it.no)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
  })

  it("会话详情透出 turn_count（一次 COUNT）", async () => {
    seedSession()
    msg({ content: "一" })
    msg({ content: "二" })
    msg({ content: "三", metadata: { displayType: "event" } })

    const body = await (await app().request(`/api/agent/sessions/${SID}?limit=10`)).json() as {
      turn_count: number
      messages: { items: unknown[]; has_more: boolean; has_newer: boolean }
    }
    expect(body.turn_count).toBe(2)
    expect(body.messages.has_newer).toBe(false)
  })

  it("anchor 窗口：只要该条前后各一屏，并给 has_more / has_newer", async () => {
    seedSession()
    // 30 轮，每轮 = user + assistant 两行（真实落库形态）。
    const all: string[] = []
    for (let i = 1; i <= 30; i++) {
      all.push(msg({ content: `第 ${i} 条` }))
      all.push(msg({ role: "assistant", content: `答 ${i}` }))
    }
    const anchor = all[18] // 第 10 轮的 user 行

    const body = await (await app().request(
      `/api/agent/sessions/${SID}?anchor=${anchor}&before=3&after=2`,
    )).json() as {
      turn_count: number
      messages: { items: Array<{ id: string }>; has_more: boolean; has_newer: boolean; anchor_id: string }
    }
    expect(body.turn_count).toBe(30)
    expect(body.messages.anchor_id).toBe(anchor)
    // 前 3 行（第 8 答 / 第 9 问 / 第 9 答）+ 锚 + 后 2 行（第 10 答 / 第 11 问）
    expect(body.messages.items.map((m) => m.id)).toEqual([
      all[15], all[16], all[17], all[18], all[19], all[20],
    ])
    expect(body.messages.has_more).toBe(true)
    expect(body.messages.has_newer).toBe(true)
  })

  it("anchor 不存在 → 404", async () => {
    seedSession()
    msg({ content: "只有一条" })
    const res = await app().request(`/api/agent/sessions/${SID}?anchor=nope`)
    expect(res.status).toBe(404)
  })
})
