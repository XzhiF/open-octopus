// packages/server/src/__tests__/chat-rewind.test.ts
//
// /rewind 回溯（2026-12-02）：
//   1. checkpoint 用户消息 → fork 到该条 + 写标记行 + 换 provider 指针；
//   2. 非 checkpoint / 他会话消息 / fork 失败 → 拒绝且不落标记；
//   3. 生成中 → 409；
//   4. 撤销只允许最近一次且其后无消息，恢复指针并删标记。
//
// Anti-fake-run: 真 better-sqlite3 + applySchema，Hono app.request，mock provider。

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest"
import Database from "better-sqlite3"
import fs from "fs"
import path from "path"
import os from "os"
import { Hono } from "hono"
import { applySchema } from "../db/schema"
import { AgentSessionDAO } from "../db/dao"
import { createChatRoutes } from "../routes/agent/chat-routes"
import { initAgentService, registerActiveStream, unregisterActiveStream } from "../services/agent/agent-service"
import { projectDirKey } from "../services/agent/resume"
import * as providers from "@octopus/providers"

const SESSION = "s-rw-1"
const OTHER = "s-rw-2"
const ROOT = path.join(os.tmpdir(), `chat-rewind-${Date.now()}`)
const CLAUDE_DIR = path.join(ROOT, "claude")
const CWD = path.join(ROOT, "project")

let db: Database.Database
let sessionDAO: AgentSessionDAO
let forkImpl: (sessionId: string, cwd: string, upTo: string) => Promise<{ sessionId: string }>
const forkCalls: Array<{ sessionId: string; cwd: string; upTo: string }> = []

function installProvider() {
  vi.spyOn(providers, "getProvider").mockImplementation((() => ({
    sendQuery: async function* () { /* rewind 测试不跑真实对话 */ },
    forkProviderSessionAt: async (sessionId: string, cwd: string, upTo: string) => {
      forkCalls.push({ sessionId, cwd, upTo })
      return forkImpl(sessionId, cwd, upTo)
    },
  })) as never)
}

function app() {
  const a = new Hono()
  a.route("/api/agent", createChatRoutes({
    sessionDAO,
    safetyDAO: { insertSafetyEvent: vi.fn() } as never,
    scheduleConfigDAO: {} as never,
  }))
  return a
}

const HEADERS = { "Content-Type": "application/json", "X-Octopus-Org": "E2E_TEST_chat_rewind" }

function rewind(messageId: string, sessionId = SESSION) {
  return app().request(`/api/agent/sessions/${sessionId}/rewind`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ messageId }),
  })
}

function undo(markerId: string, sessionId = SESSION) {
  return app().request(`/api/agent/sessions/${sessionId}/rewind/${markerId}/undo`, {
    method: "POST",
    headers: HEADERS,
  })
}

function sessionRow(id = SESSION) {
  return db.prepare("SELECT provider_session_id, last_message_at FROM sessions WHERE id = ?").get(id) as {
    provider_session_id: string | null
    last_message_at: string | null
  }
}

function markerRows() {
  return db.prepare(
    "SELECT id, role, type, content, metadata FROM messages WHERE session_id = ? AND type = 'rewind' ORDER BY rowid",
  ).all(SESSION) as Array<{ id: string; role: string; type: string; content: string; metadata: string }>
}

/** 造两轮对话：u1/a1、u2/a2，user 行带 checkpoint。 */
function seedTurns() {
  const base = Date.parse("2026-12-02T02:00:00.000Z")
  const at = (m: number) => new Date(base + m * 60_000).toISOString()
  sessionDAO.insertMessage({
    id: "u1", session_id: SESSION, role: "user", content: "暗号是蓝鲸",
    metadata: JSON.stringify({ checkpoint: true }), created_at: at(0),
  })
  sessionDAO.insertMessage({
    id: "a1", session_id: SESSION, role: "assistant", content: "记住了", created_at: at(1),
  })
  sessionDAO.insertMessage({
    id: "u2", session_id: SESSION, role: "user", content: "另一件事",
    metadata: JSON.stringify({ checkpoint: true }), created_at: at(2),
  })
  sessionDAO.insertMessage({
    id: "a2", session_id: SESSION, role: "assistant", content: "好的", created_at: at(3),
  })
  sessionDAO.updateLastMessageAt(SESSION, at(3))
}

function seedSession(id: string, providerSessionId: string | null) {
  const now = new Date().toISOString()
  sessionDAO.insertSession({
    id, title: "T", clone_name: null, session_type: "main",
    cwd: CWD, provider_session_id: providerSessionId,
    created_at: now, updated_at: now,
  })
}

function writeTranscript(sessionId: string) {
  const dir = path.join(CLAUDE_DIR, "projects", projectDirKey(CWD))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), "{}\n", "utf8")
}

beforeAll(() => {
  db = new Database(":memory:")
  applySchema(db)
  sessionDAO = new AgentSessionDAO(db)
})

beforeEach(() => {
  fs.mkdirSync(CWD, { recursive: true })
  process.env.CLAUDE_CONFIG_DIR = CLAUDE_DIR
  db.prepare("DELETE FROM messages").run()
  db.prepare("DELETE FROM sessions").run()
  db.prepare("DELETE FROM session_prompt_snapshots").run()
  db.prepare("DELETE FROM session_role_states").run()
  db.prepare("DELETE FROM session_expert_rosters").run()
  forkCalls.length = 0
  forkImpl = async () => ({ sessionId: "sdk-fork" })
  installProvider()
  initAgentService(sessionDAO, { insertSafetyEvent: vi.fn() } as never)
  seedSession(SESSION, "sdk-old")
  seedSession(OTHER, "sdk-other")
  writeTranscript("sdk-old")
  seedTurns()
})

afterEach(() => {
  delete process.env.CLAUDE_CONFIG_DIR
  vi.restoreAllMocks()
})

afterAll(() => {
  try { fs.rmSync(ROOT, { recursive: true, force: true }) } catch { /* non-fatal */ }
  db.close()
})

describe("main chat — /rewind 回溯", () => {
  it("回溯到 checkpoint 用户消息：fork 到该条、写标记、换 provider 指针", async () => {
    const res = await rewind("u1")
    expect(res.status).toBe(200)
    const body = (await res.json()) as { markerId: string; targetMessageId: string; forkProviderSessionId: string }
    expect(body.targetMessageId).toBe("u1")
    expect(body.forkProviderSessionId).toBe("sdk-fork")

    expect(forkCalls).toEqual([{ sessionId: "sdk-old", cwd: path.resolve(CWD), upTo: "u1" }])
    expect(sessionRow().provider_session_id).toBe("sdk-fork")

    const markers = markerRows()
    expect(markers).toHaveLength(1)
    expect(markers[0]).toMatchObject({ id: body.markerId, role: "system", type: "rewind" })
    const meta = JSON.parse(markers[0]!.metadata) as { displayType: string; rewind: Record<string, unknown> }
    expect(meta.displayType).toBe("rewind")
    expect(meta.rewind).toMatchObject({
      targetMessageId: "u1",
      targetUuid: "u1",
      prevProviderSessionId: "sdk-old",
      forkProviderSessionId: "sdk-fork",
    })
    // 历史行原样保留（回溯 ≠ 删除）。
    expect((db.prepare("SELECT COUNT(*) AS n FROM messages WHERE session_id = ?").get(SESSION) as { n: number }).n).toBe(5)
  })

  it("非 checkpoint 消息 → 409 REWIND_UNAVAILABLE，不落标记不改指针", async () => {
    sessionDAO.insertMessage({
      id: "legacy", session_id: SESSION, role: "user", content: "旧消息", created_at: new Date().toISOString(),
    })
    const res = await rewind("legacy")
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("REWIND_UNAVAILABLE")
    expect(markerRows()).toEqual([])
    expect(sessionRow().provider_session_id).toBe("sdk-old")
  })

  it("他会话的消息 → 404，不 fork", async () => {
    sessionDAO.insertMessage({
      id: "out-1", session_id: OTHER, role: "user", content: "别的会话",
      metadata: JSON.stringify({ checkpoint: true }), created_at: new Date().toISOString(),
    })
    const res = await rewind("out-1")
    expect(res.status).toBe(404)
    expect(forkCalls).toEqual([])
  })

  it("生成中 → 409 STREAM_IN_PROGRESS，不 fork", async () => {
    const streamId = registerActiveStream(SESSION, () => {})
    try {
      const res = await rewind("u1")
      expect(res.status).toBe(409)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("STREAM_IN_PROGRESS")
      expect(forkCalls).toEqual([])
    } finally {
      unregisterActiveStream(SESSION, streamId)
    }
  })

  it("fork 失败（uuid 不在转录 / 已被 clear）→ 409，不落标记不改指针", async () => {
    forkImpl = async () => { throw new Error("message not found in transcript") }
    const res = await rewind("u1")
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("REWIND_UNAVAILABLE")
    expect(markerRows()).toEqual([])
    expect(sessionRow().provider_session_id).toBe("sdk-old")
  })

  it("撤销：恢复指针、删除标记、last_message_at 回落到剩余最新行", async () => {
    const first = await rewind("u1")
    const { markerId } = (await first.json()) as { markerId: string }
    expect(sessionRow().provider_session_id).toBe("sdk-fork")

    const res = await undo(markerId)
    expect(res.status).toBe(200)
    expect(markerRows()).toEqual([])
    expect(sessionRow().provider_session_id).toBe("sdk-old")
    expect(sessionRow().last_message_at).toBe(new Date(Date.parse("2026-12-02T02:03:00.000Z")).toISOString())
  })

  it("回溯之后已有新消息 → 撤销 409，标记与指针都不动", async () => {
    const first = await rewind("u1")
    const { markerId } = (await first.json()) as { markerId: string }
    sessionDAO.insertMessage({
      id: "u3", session_id: SESSION, role: "user", content: "回溯后又说了话",
      metadata: JSON.stringify({ checkpoint: true }), created_at: new Date().toISOString(),
    })

    const res = await undo(markerId)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("REWIND_UNAVAILABLE")
    expect(markerRows()).toHaveLength(1)
    expect(sessionRow().provider_session_id).toBe("sdk-fork")
  })

  it("撤销不存在的标记 → 404", async () => {
    const res = await undo("nope")
    expect(res.status).toBe(404)
  })
})
