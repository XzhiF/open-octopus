// 2026-12-14 用户：classic 会话「看着结束了，但最后一段正文没出来；再发一句才看全」。
//
// 根因：流式 partial 行的写库是**前缘节流** —— 只有下一个 chunk 到来时才检查
// 500ms 窗口。模型在最后一个 chunk 之后转入静默（pi 的后台任务等待 / 长工具），
// 最后一批已流过的正文就永远停在内存里，DB 里的 streaming partial 缺最后一截。
// 切窗回来 resume 尾随 / 刷新 / 另一扇窗读到的都是这条落后的行。
//
// 契约：静默超过节流窗口后必须补刷一次（尾缘补刷），收口后迟到的补刷不得把
// streaming 标志写回来。

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest"
import Database from "better-sqlite3"
import fs from "fs"
import path from "path"
import os from "os"
import { Hono } from "hono"
import { applySchema } from "../db/schema"
import { AgentSessionDAO } from "../db/dao"
import { TokenUsageDAO } from "../db/dao/token-usage-dao"
import { createChatRoutes } from "../routes/agent/chat-routes"
import * as providers from "@octopus/providers"

const ORG = "E2E_TEST_chat_partial_flush"
const ROOT = path.join(os.tmpdir(), `chat-partial-flush-${Date.now()}`)
const HOME = path.join(ROOT, "octopus")
const CLAUDE_DIR = path.join(ROOT, "claude")
const AGENT_DIR = path.join(HOME, "agent")

let db: Database.Database
let sessionDAO: AgentSessionDAO
let releaseGate: () => void
let gate: Promise<void>

function installProvider() {
  vi.spyOn(providers, "getProvider").mockImplementation((() => ({
    sendQuery: async function* () {
      // 两个 chunk 落在同一个 500ms 节流窗口内：第一个立即落库，第二个只能
      // 等「下一个 chunk」—— 而下一个 chunk 在 gate 之后。
      yield { type: "text_delta", content: "第一段" }
      yield { type: "text_delta", content: "第二段" }
      await gate
      yield { type: "result", content: "", sessionId: "sdk-1" }
    },
  })) as never)
}

function app() {
  const a = new Hono()
  a.route("/api/agent", createChatRoutes({
    sessionDAO,
    safetyDAO: { insertSafetyEvent: vi.fn() } as never,
    scheduleConfigDAO: {} as never,
    tokenUsageDao: new TokenUsageDAO(db),
  }))
  return a
}

function chat(message: string) {
  return app().request("/api/agent/sessions/s-1/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Octopus-Org": ORG },
    body: JSON.stringify({ message }),
  })
}

function assistantRows(): Array<{ content: string; metadata: string | null }> {
  return db.prepare(
    "SELECT content, metadata FROM messages WHERE session_id = 's-1' AND role = 'assistant'",
  ).all() as Array<{ content: string; metadata: string | null }>
}

async function waitFor(assert: () => void, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try { assert(); return } catch (err) {
      if (Date.now() > deadline) throw err
      await new Promise((r) => setTimeout(r, 25))
    }
  }
}

beforeAll(() => {
  db = new Database(":memory:")
  applySchema(db)
  sessionDAO = new AgentSessionDAO(db)
})

beforeEach(() => {
  fs.mkdirSync(path.join(AGENT_DIR, "memory"), { recursive: true })
  fs.mkdirSync(path.join(AGENT_DIR, "experiences"), { recursive: true })
  fs.mkdirSync(path.join(CLAUDE_DIR, "projects"), { recursive: true })
  fs.mkdirSync(path.join(AGENT_DIR, "skills"), { recursive: true })
  process.env.OCTOPUS_HOME = HOME
  process.env.CLAUDE_CONFIG_DIR = CLAUDE_DIR
  db.prepare("DELETE FROM messages").run()
  db.prepare("DELETE FROM sessions").run()
  db.prepare("DELETE FROM session_prompt_snapshots").run()
  db.prepare("DELETE FROM session_expert_rosters").run()
  db.prepare("DELETE FROM session_role_states").run()
  db.prepare("DELETE FROM llm_calls").run()
  gate = new Promise<void>((resolve) => { releaseGate = resolve })
  installProvider()
  const now = new Date().toISOString()
  sessionDAO.insertSession({
    id: "s-1", repo_group: ORG, title: "T", clone_name: null, session_type: "main",
    created_at: now, updated_at: now,
  })
})

afterEach(() => {
  releaseGate()
  delete process.env.OCTOPUS_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  vi.restoreAllMocks()
})

afterAll(() => {
  try { fs.rmSync(ROOT, { recursive: true, force: true }) } catch { /* non-fatal */ }
  db.close()
})

describe("chat — 流式 partial 的尾缘补刷", () => {
  it("模型静默后，最后一批正文仍会落进 streaming partial；收口后 streaming 标志消失", async () => {
    const res = await chat("跑个长任务")
    expect(res.status).toBe(200)
    const body = res.text() // 后台消费，直到 gate 放行

    // 静默期（gate 未放行）里，partial 必须已经补到「第二段」。
    await waitFor(() => {
      const rows = assistantRows()
      expect(rows).toHaveLength(1)
      expect(rows[0].content).toBe("第一段第二段")
    })
    expect(JSON.parse(assistantRows()[0].metadata ?? "{}").streaming).toBe(true)

    releaseGate()
    await body

    const finalRows = assistantRows()
    expect(finalRows).toHaveLength(1)
    expect(finalRows[0].content).toBe("第一段第二段")
    // 终稿不带宽限标志：迟到的补刷没有把它写回 streaming。
    expect(JSON.parse(finalRows[0].metadata ?? "{}").streaming).toBeUndefined()
  })
})
