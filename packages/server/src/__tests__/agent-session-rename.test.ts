// packages/server/src/__tests__/agent-session-rename.test.ts
//
// 手动改名（2026-11-30 用户）：
//  ① PUT /sessions/:id 只写标题，不动 updated_at（改名不是活跃行为，别清零秒表）；
//  ② 只同步人自开会话的编队台账（cabin_delegations origin=user），汐音委派不动；
//  ③ 向会话 workspace 广播 session_updated（phase=title），打开的窗按既有订阅刷新；
//  ④ 空标题 400 —— 改名不是「清空名字」；
//  ⑤ LLM 自动标题的条件写入：人已改名后，迟到的精炼匹配不到行 → 不覆盖。

import { describe, it, expect, beforeAll, beforeEach } from "vitest"
import Database from "better-sqlite3"
import { Hono } from "hono"
import { applySchema } from "../db/schema"
import { AgentSessionDAO } from "../db/dao"
import { createSessionRoutes } from "../routes/agent/sessions"
import { SSEService } from "../services/sse"

const NOW = "2026-11-30T09:00:00.000Z"

let db: Database.Database
let sessionDAO: AgentSessionDAO
let sse: SSEService

function app() {
  const a = new Hono()
  a.route("/api/agent", createSessionRoutes(sessionDAO, sse))
  return a
}

function put(id: string, body: Record<string, unknown>) {
  return app().request(`/api/agent/sessions/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

function seedSession(id: string, title = "新会话", workspaceId: string | null = "ws-1") {
  sessionDAO.insertSession({
    id,
    title,
    clone_name: null,
    session_type: "main",
    workspace_id: workspaceId,
    created_at: NOW,
    updated_at: NOW,
  })
}

function seedDelegation(id: string, sessionId: string, origin: "user" | "xiyin", title: string) {
  db.prepare(`
    INSERT INTO cabin_delegations
      (id, cabin_id, title, intent_text, brief, autonomy, state, origin, doer_session_id,
       result_summary, created_at, updated_at, ended_at, archived_at)
    VALUES (?, 'c1', ?, '意图', NULL, 'checkpoint', 'done', ?, ?, NULL, ?, ?, NULL, NULL)
  `).run(id, title, origin, sessionId, NOW, NOW)
}

beforeAll(() => {
  db = new Database(":memory:")
  applySchema(db)
  sessionDAO = new AgentSessionDAO(db)
  sse = new SSEService()
})

beforeEach(() => {
  db.prepare("DELETE FROM sessions").run()
  db.prepare("DELETE FROM cabin_delegations").run()
})

describe("PUT /sessions/:id 手动改名", () => {
  it("写标题但不动 updated_at；返回清洗后的标题", async () => {
    seedSession("s-1", "新会话")
    const res = await put("s-1", { title: "  网关限流   排查  " })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, title: "网关限流 排查" })

    const row = sessionDAO.findById("s-1")!
    expect(row.title).toBe("网关限流 排查")
    // 改名不是活跃行为：本轮起跑秒表（人自开会话读 updated_at）不被清零。
    expect(row.updated_at).toBe(NOW)
  })

  it("只同步人自开会话的编队台账；汐音委派标题（任务名）不动", async () => {
    seedSession("s-user")
    seedSession("s-xiyin")
    seedDelegation("d-user", "s-user", "user", "旧名")
    seedDelegation("d-xiyin", "s-xiyin", "xiyin", "汐音派的任务名")

    expect((await put("s-user", { title: "我的会话" })).status).toBe(200)
    expect((await put("s-xiyin", { title: "改一下" })).status).toBe(200)

    const titleOf = (id: string) =>
      (db.prepare("SELECT title FROM cabin_delegations WHERE id = ?").get(id) as { title: string }).title
    expect(titleOf("d-user")).toBe("我的会话")
    expect(titleOf("d-xiyin")).toBe("汐音派的任务名")
  })

  it("向会话 workspace 广播 session_updated（phase=title）", async () => {
    seedSession("s-1")
    const events: Array<{ event: string; data: unknown }> = []
    const off = sse.subscribe("ws-1", (event) => events.push(event))
    await put("s-1", { title: "新名字" })
    off()
    expect(events).toContainEqual({
      event: "session_updated",
      data: { sessionId: "s-1", wake: false, phase: "title" },
    })
  })

  it("空标题 / 纯空白 400，不写库", async () => {
    seedSession("s-1", "原名字")
    expect((await put("s-1", { title: "   " })).status).toBe(400)
    expect(sessionDAO.findById("s-1")!.title).toBe("原名字")
  })

  it("不存在的会话 404", async () => {
    expect((await put("nope", { title: "x" })).status).toBe(404)
  })

  it("LLM 精炼晚到不覆盖人的改名：条件写入匹配不到旧标题 → changes 0", async () => {
    seedSession("s-1", "新会话")
    await put("s-1", { title: "我的会话" })

    // 精炼以为标题还是自动派生值，条件更新失败。
    const stale = sessionDAO.updateSessionTitleIfCurrent("s-1", "LLM 精炼名", "自动派生名")
    expect(stale.changes).toBe(0)
    expect(sessionDAO.findById("s-1")!.title).toBe("我的会话")

    // 标题没被人动过时，条件更新照常落地。
    seedSession("s-2", "自动派生名")
    const fresh = sessionDAO.updateSessionTitleIfCurrent("s-2", "LLM 精炼名", "自动派生名")
    expect(fresh.changes).toBe(1)
    expect(sessionDAO.findById("s-2")!.title).toBe("LLM 精炼名")
  })
})
