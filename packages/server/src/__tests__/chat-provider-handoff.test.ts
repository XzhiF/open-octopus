// packages/server/src/__tests__/chat-provider-handoff.test.ts
//
// 2026-12-03 用户：会话中途切换 Agent provider。
//   · 发送时 body.provider 与会话当前引擎不同 → 旧引擎先压交接摘要，再切；
//   · 切完 provider_session_id 必须清空（两家转录不通用）；
//   · 摘要进的新引擎首轮 prompt，但不改用户那条消息；
//   · 旧引擎摘要失败 → 确定性降级，切换照常完成。
//
// Anti-fake-run: 真 better-sqlite3 + applySchema，Hono app.request，mock provider。

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest"
import Database from "better-sqlite3"
import fs from "fs"
import path from "path"
import os from "os"
import { Hono } from "hono"
import { applySchema } from "../db/schema"
import { AgentSessionDAO, BillingDAO } from "../db/dao"
import { TokenUsageDAO } from "../db/dao/token-usage-dao"
import { createChatRoutes } from "../routes/agent/chat-routes"
import { initAgentService } from "../services/agent/agent-service"
import { recordLlmCall } from "../services/llm-call-ledger"
import * as providers from "@octopus/providers"

const ORG = "E2E_TEST_provider_handoff"
const SESSION = "s-hx-1"
const ROOT = path.join(os.tmpdir(), `chat-handoff-${Date.now()}`)
const HOME = path.join(ROOT, "octopus")
const CLAUDE_DIR = path.join(ROOT, "claude")
const AGENT_DIR = path.join(HOME, "agent")

let db: Database.Database
let sessionDAO: AgentSessionDAO
let summaryMode: "ok" | "fail" | "empty"
let turnPrompts: string[]
let summaryPrompts: string[]
/** 每次摘要调用收到的 options（用来断言 model 有没有正确下传）。 */
let summaryOptions: Array<{ model?: string } | undefined>

const SUMMARY_TEXT = "摘要：目标 M2 收口；已定限流 600 rps；待办 3 条。"

function installProvider() {
  vi.spyOn(providers, "getProvider").mockImplementation((() => ({
    sendQuery: async function* (
      prompt: string,
      _cwd?: string,
      _resume?: string,
      options?: { model?: string },
    ) {
      // 交接摘要调用：summarizeForHandoff 的 prompt 以「下面是一段对话历史」开头。
      // （新引擎首轮的交接前言里也含「交接摘要」字样，所以不能用它区分。）
      if (prompt.startsWith("下面是一段对话历史")) {
        summaryPrompts.push(prompt)
        summaryOptions.push(options)
        if (summaryMode === "fail") throw new Error("429 rate limited")
        if (summaryMode === "empty") return
        yield { type: "text_delta", content: SUMMARY_TEXT }
        yield {
          type: "result",
          content: SUMMARY_TEXT,
          sessionId: "sum-1",
          usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheCreationTokens: 0 },
          modelUsages: [{ model: "old-model" }],
          // Claude SDK 的 total_cost_usd —— 外部官价，界面绝不能拿它当账单价
          costUsd: 9.99,
        }
        return
      }
      // 正式回合：新引擎收到带交接前言的 prompt。
      turnPrompts.push(prompt)
      yield { type: "text_delta", content: "已接手继续。" }
      yield { type: "result", content: "已接手继续。", sessionId: "sdk-pi-1" }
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

const HEADERS = { "Content-Type": "application/json", "X-Octopus-Org": ORG }

function chat(message: string, provider?: "claude" | "pi") {
  return app().request(`/api/agent/sessions/${SESSION}/chat`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ message, ...(provider ? { provider } : {}) }),
  })
}

async function drain(res: Response): Promise<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let acc = ""
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    if (value) acc += decoder.decode(value, { stream: true })
  }
  return acc
}

function sessionRow() {
  return db.prepare("SELECT provider, provider_session_id FROM sessions WHERE id = ?")
    .get(SESSION) as { provider: string; provider_session_id: string | null }
}

function systemRows() {
  return db.prepare(
    "SELECT content, metadata FROM messages WHERE session_id = ? AND role = 'system' ORDER BY rowid ASC",
  ).all(SESSION) as Array<{ content: string; metadata: string | null }>
}

beforeAll(() => {
  db = new Database(":memory:")
  applySchema(db)
  sessionDAO = new AgentSessionDAO(db)
})

beforeEach(() => {
  fs.mkdirSync(path.join(AGENT_DIR, "memory"), { recursive: true })
  fs.mkdirSync(path.join(AGENT_DIR, "experiences"), { recursive: true })
  fs.mkdirSync(path.join(AGENT_DIR, "skills"), { recursive: true })
  fs.mkdirSync(path.join(CLAUDE_DIR, "projects"), { recursive: true })
  process.env.OCTOPUS_HOME = HOME
  process.env.CLAUDE_CONFIG_DIR = CLAUDE_DIR
  for (const table of [
    "messages", "sessions", "session_prompt_snapshots", "session_expert_rosters",
    "session_role_states", "llm_calls", "billing_price_config",
  ]) db.prepare(`DELETE FROM ${table}`).run()
  summaryMode = "ok"
  turnPrompts = []
  summaryPrompts = []
  summaryOptions = []
  installProvider()
  initAgentService(sessionDAO, { insertSafetyEvent: vi.fn() } as never)

  const now = new Date().toISOString()
  sessionDAO.insertSession({
    id: SESSION, title: "T", clone_name: null, session_type: "main",
    provider: "claude", provider_session_id: "claude-old-sess",
    created_at: now, updated_at: now,
  })
  // 两轮历史（交给旧引擎压摘要）
  sessionDAO.insertMessage({
    id: "u-1", session_id: SESSION, role: "user",
    content: "把 M2 结算对账收口", created_at: now,
  })
  sessionDAO.insertMessage({
    id: "a-1", session_id: SESSION, role: "assistant",
    content: "已定限流阈值 600 rps，M2 还差大额差异覆盖。", created_at: now,
  })
})

afterEach(() => {
  delete process.env.OCTOPUS_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  vi.restoreAllMocks()
})

afterAll(() => {
  try { fs.rmSync(ROOT, { recursive: true, force: true }) } catch { /* non-fatal */ }
  db.close()
})

describe("引擎交接（中途切换 provider）", () => {
  it("claude → pi：先摘要后切，清空 provider_session_id，落交接卡 + 分隔线", async () => {
    const res = await chat("继续", "pi")
    expect(res.ok).toBe(true)
    const sse = await drain(res)

    expect(sse).toContain("event: handoff_start")
    expect(sse).toContain("event: handoff_done")
    expect(sse).toContain('"from":"claude"')
    expect(sse).toContain('"to":"pi"')
    expect(sse).toContain("已接手继续")
    // 2026-12-05 用户：摘要要跑几秒，转录不能干等 —— start 先到、正文边压边流
    // (handoff_progress)，最后才是 done。
    expect(sse).toContain("event: handoff_progress")
    expect(sse.indexOf("event: handoff_start")).toBeLessThan(sse.indexOf("event: handoff_progress"))
    expect(sse.indexOf("event: handoff_progress")).toBeLessThan(sse.indexOf("event: handoff_done"))
    expect(sse).toContain(SUMMARY_TEXT)

    const sess = sessionRow()
    expect(sess.provider).toBe("pi")
    // 旧 claude 转录指针必须被丢掉；本轮跑完后写回的是新引擎自己的 id。
    expect(sess.provider_session_id).not.toBe("claude-old-sess")
    expect(sess.provider_session_id).toBe("sdk-pi-1")

    const systems = systemRows().filter((r) => r.metadata?.includes("displayType"))
    const handoff = systems.find((r) => r.metadata?.includes('"displayType":"handoff"'))
    expect(handoff?.content).toBe(SUMMARY_TEXT)
    expect(handoff?.metadata).toContain('"fallback":false')
    const divider = systems.find((r) => r.metadata?.includes('"displayType":"engine_switch"'))
    expect(divider?.content).toContain("引擎已切至 Pi SDK")

    // 新引擎首轮必须看到交接摘要；用户消息保持原话。
    expect(turnPrompts).toHaveLength(1)
    expect(turnPrompts[0]).toContain("【上下文交接】")
    expect(turnPrompts[0]).toContain(SUMMARY_TEXT)
    expect(turnPrompts[0]).toContain("继续")
    const userRow = db.prepare(
      "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1",
    ).get(SESSION) as { content: string }
    expect(userRow.content).toBe("继续")
  })

  it("provider 与会话一致 → 不做交接、不切", async () => {
    const res = await chat("继续", "claude")
    const sse = await drain(res)
    expect(sse).not.toContain("handoff_done")
    const sess = sessionRow()
    expect(sess.provider).toBe("claude")
    expect(systemRows().some((r) => r.metadata?.includes('"displayType":"handoff"'))).toBe(false)
  })

  it("旧引擎摘要失败 → 确定性降级，切换照常完成（fallback=true）", async () => {
    summaryMode = "fail"
    const res = await chat("继续", "pi")
    const sse = await drain(res)
    expect(sse).toContain("event: handoff_done")
    expect(sse).toContain('"fallback":true')
    const sess = sessionRow()
    expect(sess.provider).toBe("pi")
    expect(sess.provider_session_id).not.toBe("claude-old-sess")
    const handoff = systemRows().find((r) => r.metadata?.includes('"displayType":"handoff"'))
    // 降级摘要来自确定性抽取：含用户请求原文。
    expect(handoff?.content).toContain("M2 结算对账收口")
  })

  it("旧引擎摘要为空 → 也降级，切换仍完成", async () => {
    summaryMode = "empty"
    const res = await chat("继续", "pi")
    const sse = await drain(res)
    expect(sse).toContain('"fallback":true')
    expect(sessionRow().provider).toBe("pi")
  })

  it("/clear 之后立即切引擎：不压摘要、不落交接卡，只留切引擎分隔线", async () => {
    sessionDAO.insertMessage({
      id: "u-clear", session_id: SESSION, role: "user",
      content: "/clear", created_at: new Date(Date.now() + 1000).toISOString(),
    })

    const res = await chat("继续", "pi")
    const sse = await drain(res)

    // /clear 语义 A：旧上下文已被用户丢弃，没有再压一遍摘要的道理。
    expect(summaryPrompts).toHaveLength(0)
    expect(sse).not.toContain("event: handoff_done")
    // 窗口为空 = 没有可等的摘要：连「整理中」运行行都不该推。
    expect(sse).not.toContain("event: handoff_start")
    expect(turnPrompts).toHaveLength(1)
    expect(turnPrompts[0]).not.toContain("【上下文交接】")
    expect(sessionRow().provider).toBe("pi")

    const systems = systemRows().filter((r) => r.metadata?.includes("displayType"))
    expect(systems.some((r) => r.metadata?.includes('"displayType":"handoff"'))).toBe(false)
    expect(systems.find((r) => r.metadata?.includes('"displayType":"engine_switch"'))?.content)
      .toContain("引擎已切至 Pi SDK")
  })

  it("/clear 之后说过一轮再切：摘要窗口只带 /clear 之后的消息", async () => {
    const base = Date.now()
    sessionDAO.insertMessage({
      id: "u-clear", session_id: SESSION, role: "user",
      content: "/clear", created_at: new Date(base + 1000).toISOString(),
    })
    sessionDAO.insertMessage({
      id: "u-new", session_id: SESSION, role: "user",
      content: "新话题：只聊限流", created_at: new Date(base + 2000).toISOString(),
    })
    sessionDAO.insertMessage({
      id: "a-new", session_id: SESSION, role: "assistant",
      content: "限流按 600 rps 定。", created_at: new Date(base + 3000).toISOString(),
    })

    const res = await chat("继续", "pi")
    await drain(res)

    expect(summaryPrompts).toHaveLength(1)
    expect(summaryPrompts[0]).toContain("新话题：只聊限流")
    // /clear 之前的旧话题不得重新进入交接摘要。
    expect(summaryPrompts[0]).not.toContain("M2 结算对账收口")
  })

  it("DAO updateProvider：切 provider 的同时清空旧转录指针", () => {
    db.prepare("UPDATE sessions SET provider = 'claude', provider_session_id = 'old-claude-x' WHERE id = ?")
      .run(SESSION)
    sessionDAO.updateProvider(SESSION, "pi")
    const row = sessionRow()
    expect(row.provider).toBe("pi")
    expect(row.provider_session_id).toBeNull()
  })

  // 2026-12-04 用户 pi→claude 实测：卡片只有 token、没有钱。
  // 根因不是价目缺行，而是摘要调用根本没告诉 provider 用哪个模型 ——
  // provider 把用量记到 `modelUsages[0].model='unknown'` 上，价目表怎么都匹配不到。
  it("交接摘要沿会话当前模型跑：provider 拿到 model 而不是落到 unknown", async () => {
    // 会话上一轮实际跑的是 claude-sonnet-5（账本里已有这一行）
    recordLlmCall({
      id: "c-prev-model",
      sourcePath: "global_chat",
      nodeExecutionId: null,
      executionId: null,
      turnIndex: 1,
      callIndex: 0,
      model: "claude-sonnet-5",
      usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 },
      timestamp: Date.now() - 60_000,
      durationMs: 1000,
      org: ORG,
      sessionId: SESSION,
    }, new TokenUsageDAO(db))

    const res = await chat("继续", "pi")
    await drain(res)

    expect(summaryOptions).toHaveLength(1)
    expect(summaryOptions[0]?.model).toBe("claude-sonnet-5")
  })

  // 2026-12-04 用户：切一次模型，卡片写「￥0.43」—— 查账单却对不上。
  // 两个病根：① 交接的用量根本没入账（llm_calls 里没这一行）；
  // ② 卡片用的是 Claude SDK 的 total_cost_usd（Anthropic 官价），
  //    和平台价表（billing_price_config）差一个数量级。
  it("交接是一次真实 LLM 调用：入账 + 卡片用账本口径，不用 SDK 官价", async () => {
    // 价目：old-model 内部价 ¥2/M in、¥8/M out（就是账本派生用的那张表）
    new BillingDAO(db).createPrice({
      vendor: "TestVendor",
      model_id: "old-model",
      currency: "CNY",
      input_unit_price: 2,
      output_unit_price: 8,
      cache_read_unit_price: 0.02,
      cache_write_unit_price: 8,
    })

    const res = await chat("继续", "pi")
    expect(res.ok).toBe(true)
    await drain(res)

    // ① 入账：source_path='handoff'，token 用旧引擎实测值
    const calls = db.prepare(
      "SELECT model, source_path, input_tokens, output_tokens FROM llm_calls WHERE session_id = ? ORDER BY rowid",
    ).all(SESSION) as Array<{ model: string; source_path: string; input_tokens: number; output_tokens: number }>
    const handoffCalls = calls.filter((c) => c.source_path === "handoff")
    expect(handoffCalls, "交接调用没入账 —— 账单上会凭空少一次").toHaveLength(1)
    expect(handoffCalls[0]).toMatchObject({ model: "old-model", input_tokens: 120, output_tokens: 30 })

    // ② 展示价 = 账本口径：(120×2 + 30×8)/1e6 人民币 → /7 折美元
    const expectedUsd = ((120 * 2) + (30 * 8)) / 1_000_000 / 7
    const cards = systemRows()
      .map((r) => (r.metadata ? JSON.parse(r.metadata) : null))
      .filter((m) => m?.displayType === "handoff")
    expect(cards).toHaveLength(1)
    expect(cards[0].handoff.costUsd).toBeCloseTo(expectedUsd, 8)
    // ③ mock 里 SDK 给了 9.99 —— 绝不能漏到卡片上
    expect(cards[0].handoff.costUsd).not.toBe(9.99)
  })
})
