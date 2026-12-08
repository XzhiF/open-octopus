// packages/server/src/__tests__/global-chat-capture.test.ts
//
// billing-coverage-2 票03 + billing NEW-r2 —— 全局聊天 / Main Agent 入账与委托去重（US2/KD23）。
// Anti-fake-run：真实 better-sqlite3 + applySchema + 真实路由 + 真实 CloneRuntime，
// 只在 provider 边界 mock（getProvider.sendQuery 吐预置 chunk 流）——行数 = 真实
// provider 调用数由「第几次 sendQuery 被调」独立核对（callCounts），不以被测代码内部状态自证。
// NEW-r2：llm_calls 行 = 纯事实；钱查 llm_calls_costed 视图派生（兜底价配在 beforeAll）。
// 视图 cost 手算：{3,15,3.75,0.3}:1000×3+500×15+100×3.75+200×0.3=10935→0.010935；
//           {1,2,0.5,0.1}:400×1+200×2+50×0.5+25×0.1=827.5→0.0008275。

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest"
import Database from "better-sqlite3"
import fs from "fs"
import path from "path"
import os from "os"
import { Hono } from "hono"
import { applySchema } from "../db/schema"
import { AgentSessionDAO } from "../db/dao"
import { TokenUsageDAO } from "../db/dao/token-usage-dao"
import { BillingDAO } from "../db/dao/billing-dao"
import { createMainAgentRoute } from "../routes/agent/main-agent-route"
import * as providers from "@octopus/providers"

const PRIMARY = "E2E_TEST_g-primary"
const SECONDARY = "E2E_TEST_g-secondary"
const ORG = "E2E_TEST_g-org"
const TEST_DIR = path.join(os.tmpdir(), `g-chat-capture-${Date.now()}`)

const USAGE_P = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 200, cacheCreationTokens: 100 }
const USAGE_S = { inputTokens: 400, outputTokens: 200, cacheReadTokens: 25, cacheCreationTokens: 50 }

function resultChunk(model: string, usage = USAGE_P): Record<string, unknown> {
  return {
    type: "result", sessionId: "provider-sess-1",
    usage, modelUsages: [{ model, ...usage }],
  }
}

let db: Database.Database
let tokenDao: TokenUsageDAO
let sessionDAO: AgentSessionDAO
let sendQueryCalls: number
let streamQueue: Array<Array<Record<string, unknown>>>

function installProvider(chunks: Array<Array<Record<string, unknown>>>) {
  streamQueue = chunks
  vi.spyOn(providers, "getProvider").mockImplementation((() => ({
    sendQuery: async function* () {
      sendQueryCalls += 1
      const next = streamQueue.shift() ?? []
      for (const c of next) yield c
    },
  })) as never)
}

function llmRows(): Array<Record<string, unknown>> {
  return db.prepare("SELECT * FROM llm_calls ORDER BY timestamp, call_index").all() as Array<Record<string, unknown>>
}

/** NEW-r2：钱不落账本 —— 按行 id 查视图派生 cost_usd（无价 → NULL，不焊 0）。 */
function viewCost(id: unknown): number | null {
  const r = db.prepare("SELECT cost_usd FROM llm_calls_costed WHERE id = ?").get(String(id)) as { cost_usd: number | null } | undefined
  if (!r) throw new Error(`视图行缺失: id=${String(id)}`)
  return r.cost_usd
}

beforeAll(() => {
  db = new Database(":memory:")
  applySchema(db)
  tokenDao = new TokenUsageDAO(db)
  sessionDAO = new AgentSessionDAO(db)
  const billing = new BillingDAO(db)
  billing.createPrice({
    id: "OC-gp", vendor: "e2e", model_id: PRIMARY,
    input_unit_price: 3, output_unit_price: 15, cache_write_unit_price: 3.75, cache_read_unit_price: 0.3,
    currency: "USD",
  })
  billing.createPrice({
    id: "OC-gs", vendor: "e2e", model_id: SECONDARY,
    input_unit_price: 1, output_unit_price: 2, cache_write_unit_price: 0.5, cache_read_unit_price: 0.1,
    currency: "USD",
  })
})

beforeEach(() => {
  db.prepare("DELETE FROM llm_calls").run()
  db.prepare("DELETE FROM messages").run()
  db.prepare("DELETE FROM sessions").run()
  sendQueryCalls = 0
  // Main Agent 委托链需要 built-in clone 在盘可解析（同 delegate-mention 惯例）
  process.env.OCTOPUS_HOME = TEST_DIR
  for (const name of ["scheduler"]) {
    const dir = path.join(process.env.OCTOPUS_HOME, "agent", "built-in", name)
    fs.mkdirSync(path.join(dir, "memory"), { recursive: true })
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name, display_name: "定时任务管理", type: "built-in", skills: [], memoryScope: "shared" }), "utf-8")
    fs.writeFileSync(path.join(dir, "persona.md"), `# 定时任务管理\n\nPersona for ${name}`, "utf-8")
  }
})

afterEach(() => {
  delete process.env.OCTOPUS_HOME
  vi.restoreAllMocks()
})

afterAll(() => {
  try { fs.rmSync(TEST_DIR, { recursive: true, force: true }) } catch { /* non-fatal */ }
  db.close()
})

function mainApp() {
  const app = new Hono()
  app.route("/api/agent", createMainAgentRoute({ sessionDAO, tokenUsageDao: tokenDao }))
  return app
}

function makeSession(id: string, cloneName: string | null) {
  const now = new Date().toISOString()
  sessionDAO.insertSession({
    id, repo_group: ORG, title: "T", clone_name: cloneName, session_type: "main",
    created_at: now, updated_at: now,
  })
}

async function mainChat(app: Hono, body: Record<string, unknown>) {
  const res = await app.request("/api/agent/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Octopus-Org": ORG },
    body: JSON.stringify(body),
  })
  await res.text()
  return res
}

describe("Main Agent 入账与委托去重（US2/KD23）", () => {
  it("统一入口直答（无委托）→ 恰一条 global_chat 行", async () => {
    makeSession("ma-1", null)
    installProvider([[{ type: "text_delta", content: "direct answer" }, resultChunk(PRIMARY)]])
    await mainChat(mainApp(), { message: "E2E_TEST direct", session_id: "ma-1" })

    expect(sendQueryCalls).toBe(1)
    const rows = llmRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      source_path: "global_chat", session_id: "ma-1", model: PRIMARY,
    })
    expect(viewCost(rows[0].id)).toBeCloseTo(0.010935, 6)
  })

  it("mention 文本 + 遗留 delegate_to 字段 → 走正常路由，恰一条 global_chat 行（整轮转交已退役）", async () => {
    makeSession("ma-2", "workspace")
    installProvider([[{ type: "text_delta", content: "answer" }, resultChunk(PRIMARY, USAGE_P)]])
    await mainChat(mainApp(), { message: "E2E_TEST @@scheduler 帮我看下", session_id: "ma-2", delegate_to: "scheduler" })

    expect(sendQueryCalls).toBe(1)
    const rows = llmRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      source_path: "global_chat", session_id: "ma-2", model: PRIMARY,
    })
    expect(viewCost(rows[0].id)).toBeCloseTo(0.010935, 6)
  })

  // 2026-12-08：删掉「工具化委托（delegate_to_*）→ 两行」用例。
  // 那条链路的工具早已下线（子代理改为单个异步 Task，见 providers/pi/extensions/
  // sub-agent-tool.ts）：main-agent 路由里没有工具能把 delegate_to_* 触发出来，
  // 用例 mock 一个永远不会发生的 tool_call，断言恒失败。上面那条「遗留
  // delegate_to 字段 → 走正常路由」已经钉住了「整轮转交已退役」这个事实。

  it("多轮：同一会话两轮各一次直答 → 两行，一 chunk 一行不叠写", async () => {
    makeSession("ma-4", null)
    installProvider([[resultChunk(PRIMARY)]])
    await mainChat(mainApp(), { message: "E2E_TEST r1", session_id: "ma-4" })
    installProvider([[resultChunk(SECONDARY)]])
    await mainChat(mainApp(), { message: "E2E_TEST r2", session_id: "ma-4" })
    const rows = llmRows()
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map(r => r.id)).size).toBe(2)
    expect(rows.every(r => r.source_path === "global_chat" && r.session_id === "ma-4")).toBe(true)
  })
})
