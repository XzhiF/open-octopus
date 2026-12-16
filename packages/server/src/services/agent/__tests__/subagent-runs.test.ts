import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import Database from "better-sqlite3"
import fs from "fs"
import path from "path"
import os from "os"
import { applySchema } from "../../../db/schema"
import { SubagentRunService } from "../subagent-runs"

const mockGetSubagentMessages = vi.fn(async () => [] as unknown[])
vi.mock("@octopus/providers", () => ({
  getSubagentMessages: (...args: unknown[]) => mockGetSubagentMessages(...(args as [])),
}))

let db: Database.Database
let dbPath: string
const SESSION = "sess-1"

beforeEach(() => {
  dbPath = path.join(os.tmpdir(), `test-subagent-runs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.db`)
  db = new Database(dbPath)
  db.pragma("foreign_keys = ON")
  applySchema(db)
  db.prepare(`INSERT INTO sessions (id, created_at, updated_at) VALUES (?, ?, ?)`)
    .run(SESSION, new Date().toISOString(), new Date().toISOString())
  mockGetSubagentMessages.mockReset()
  mockGetSubagentMessages.mockResolvedValue([])
})

afterEach(() => {
  db.close()
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath)
})

describe("SubagentRunService", () => {
  it("records started → progress → log → completed as one row", () => {
    const service = new SubagentRunService(db)
    service.applyEvent(SESSION, {
      id: "agent-1", parentToolUseId: "tu-1", agentType: "general-purpose",
      description: "审查登录模块", prompt: "审查登录模块的鉴权边界",
      phase: "started", status: "running", sdkSessionId: "sdk-1",
    }, { cwd: "/work" })

    service.applyEvent(SESSION, {
      id: "agent-1", phase: "progress", description: "正在审查",
      toolUses: 2, durationMs: 1200,
    })

    service.applyEvent(SESSION, {
      id: "agent-1", phase: "log",
      blocks: [
        { kind: "thinking", text: "先看入口" },
        { kind: "tool_use", toolName: "Grep", toolUseId: "t1", input: { pattern: "auth" } },
        { kind: "tool_result", toolUseId: "t1", content: "src/auth.ts" },
      ],
    })

    const running = service.find(SESSION, "agent-1")!
    expect(running).toMatchObject({
      id: "agent-1",
      status: "running",
      agent_type: "general-purpose",
      description: "正在审查",
      prompt: "审查登录模块的鉴权边界",
      cwd: "/work",
      sdk_session_id: "sdk-1",
      tool_uses: 2,
      step_count: 3,
    })
    expect(running.steps?.map((s) => s.kind)).toEqual(["thinking", "tool_use", "tool_result"])

    service.applyEvent(SESSION, {
      id: "agent-1", phase: "completed", status: "completed",
      summary: "鉴权边界正常", toolUses: 2, durationMs: 3000,
    })

    const done = service.find(SESSION, "agent-1")!
    expect(done.status).toBe("completed")
    expect(done.summary).toBe("鉴权边界正常")
    expect(done.ended_at).toBeTruthy()
    // 日志不因完成而丢。
    expect(done.step_count).toBe(3)
  })

  it("lists newest first and keeps summary rows free of steps", () => {
    const service = new SubagentRunService(db)
    service.applyEvent(SESSION, { id: "agent-old", phase: "started", description: "旧的" })
    service.applyEvent(SESSION, { id: "agent-new", phase: "started", description: "新的" })
    // started_at 精度到毫秒，同一 tick 时用显式时间差区分先后。
    db.prepare(`UPDATE subagent_runs SET started_at = ? WHERE id = ?`).run("2020-01-01T00:00:00.000Z", "agent-old")

    const rows = service.list(SESSION)
    expect(rows.map((r) => r.id)).toEqual(["agent-new", "agent-old"])
    expect(rows[0]).not.toHaveProperty("steps")
  })

  it("backfills per-agent tokens from the SDK transcript", async () => {
    mockGetSubagentMessages.mockResolvedValue([
      { message: { model: "deepseek-v4-flash[1m]", usage: { input_tokens: 21_323, output_tokens: 65, cache_read_input_tokens: 384 } } },
      { message: { usage: { input_tokens: 483, output_tokens: 9, cache_read_input_tokens: 21_632 } } },
    ])
    const service = new SubagentRunService(db)
    service.applyEvent(SESSION, {
      id: "agent-1", phase: "started", description: "带 token 的子代理",
      sdkSessionId: "sdk-1",
    }, { cwd: "/work" })

    service.find(SESSION, "agent-1")
    // refreshUsage 是 fire-and-forget —— 等它把结果写回。
    await vi.waitFor(() => {
      const row = service.find(SESSION, "agent-1")!
      if (row.input_tokens !== 21_806) throw new Error("usage not refreshed yet")
    })

    const row = service.find(SESSION, "agent-1")!
    expect(row).toMatchObject({
      input_tokens: 21_806,
      output_tokens: 74,
      cache_read_tokens: 22_016,
      model: "deepseek-v4-flash[1m]",
      // 未配价的模型 → 费用留空，不假造 0。
      cost_usd: null,
      cost_complete: 0,
    })
    expect(mockGetSubagentMessages).toHaveBeenCalledWith("sdk-1", "agent-1", { dir: "/work" })
  })

  it("derives cost from the billing price table at read time (nothing persisted)", async () => {
    // 价行与主 chat 账本同源：billing_price_config（USD 3 / 15 / 0.30 / 3.75 per MTok）。
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO billing_price_config (
      id, vendor, model_id, input_unit_price, output_unit_price,
      cache_write_unit_price, cache_read_unit_price, currency, created_at, updated_at
    ) VALUES ('price-1', 'test', 'claude-sonnet-4-20250514', 3, 15, 3.75, 0.30, 'USD', ?, ?)`).run(now, now)

    mockGetSubagentMessages.mockResolvedValue([
      { message: { model: "claude-sonnet-4-20250514", usage: {
        input_tokens: 1_000, output_tokens: 500, cache_read_input_tokens: 2_000, cache_creation_input_tokens: 0,
      } } },
    ])
    const service = new SubagentRunService(db)
    service.applyEvent(SESSION, {
      id: "agent-cost", phase: "started", description: "定价子代理", sdkSessionId: "sdk-1",
    }, { cwd: "/work" })

    await vi.waitFor(() => {
      const row = service.find(SESSION, "agent-cost")!
      if (row.input_tokens !== 1_000) throw new Error("usage not refreshed yet")
    })

    // (1000×3 + 500×15 + 2000×0.30) / 1e6 = 0.0111 USD。
    const row = service.find(SESSION, "agent-cost")!
    expect(row.cost_usd).toBeCloseTo(0.0111, 6)
    expect(row.cost_complete).toBe(1)
    // 费用只派生不落库 —— 表里没有 cost 列。
    const cols = db.prepare("PRAGMA table_info(subagent_runs)").all() as Array<{ name: string }>
    expect(cols.some((c) => c.name.startsWith("cost"))).toBe(false)
  })

  it("ignores runs belonging to another session", () => {
    const service = new SubagentRunService(db)
    service.applyEvent(SESSION, { id: "agent-1", phase: "started" })
    expect(service.find("other-session", "agent-1")).toBeNull()
    expect(service.list("other-session")).toEqual([])
  })

  it("maps MoA expert events into a moa subagent row (artifacts + tokens, no transcript read)", () => {
    const service = new SubagentRunService(db)
    service.applyMoaEvent(SESSION, "run-1", {
      phase: "started", expertIndex: 1, model: "miyuanai/deepseek-v4-flash",
      label: "DeepSeek V4 Flash", dir: "/run/01", prompt: "需求正文",
    })
    service.applyMoaEvent(SESSION, "run-1", { phase: "progress", expertIndex: 1, model: "miyuanai/deepseek-v4-flash", toolUses: 3, lastToolName: "Write" })
    service.applyMoaEvent(SESSION, "run-1", {
      phase: "log", expertIndex: 1, model: "miyuanai/deepseek-v4-flash",
      blocks: [{ kind: "tool_use", toolName: "Write", toolUseId: "t1", input: { file_path: "artifacts/report.md" } }],
    })
    service.applyMoaEvent(SESSION, "run-1", {
      phase: "usage", expertIndex: 1, model: "miyuanai/deepseek-v4-flash",
      usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 0 },
    })
    service.applyMoaEvent(SESSION, "run-1", {
      phase: "completed", expertIndex: 1, model: "miyuanai/deepseek-v4-flash",
      status: "completed", summary: "专家摘要", durationMs: 1500,
      usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 0 },
      artifacts: [{ path: "/run/01/artifacts/report.md", bytes: 42 }],
    })

    const row = service.find(SESSION, "moa:run-1:1")!
    expect(row).toMatchObject({
      agent_type: "moa",
      description: "DeepSeek V4 Flash",
      prompt: "需求正文",
      status: "completed",
      model: "miyuanai/deepseek-v4-flash",
      cwd: "/run/01",
      tool_uses: 3,
      input_tokens: 100,
      output_tokens: 50,
      cache_read_tokens: 20,
      step_count: 1,
      summary: "专家摘要",
    })
    expect(row.artifacts).toEqual([{ path: "/run/01/artifacts/report.md", bytes: 42 }])
    expect(row.steps?.map((s) => s.kind)).toEqual(["tool_use"])
    // MoA token 来自事件本身，不读子代理 transcript。
    expect(mockGetSubagentMessages).not.toHaveBeenCalled()
  })

  /**
   * pi provider 的子代理事件落库（2026-12-08）。
   *
   * 事件序列抄自实机探针 scripts/probe-pi-subagent.mts 的真实抓包：
   * started → log×N(thinking) → progress → completed。与 claude 侧的差异只有
   * `sdkSessionId` 恒为 null（pi 没有 subagents/*.jsonl），所以 refreshUsage 必须
   * 直接跳过 —— 否则会去翻不存的 transcript。
   */
  it("pi 侧事件（无 sdkSessionId）完整落库，作业坞 list/find 都能读到", () => {
    const service = new SubagentRunService(db)
    const id = "call_00_ET_BtetT9d6yNGcMujOqB5I5578"

    service.applyEvent(SESSION, {
      id,
      parentToolUseId: id,
      agentType: "echo",
      description: "测试用回显子代理",
      prompt: "请回传 PONG 这个词",
      model: "gzmiyuan/deepseek-v4-flash",
      phase: "started",
      status: "running",
    }, { cwd: "/tmp/pi-subagent-probe" })

    service.applyEvent(SESSION, {
      id, phase: "log",
      blocks: [{ kind: "thinking", text: "先想一下" }],
    })

    service.applyEvent(SESSION, {
      id, phase: "progress", status: "running", toolUses: 1, durationMs: 900,
    })

    service.applyEvent(SESSION, {
      id, phase: "completed", status: "completed",
      summary: "PONG 已收到任务", toolUses: 1, durationMs: 1200,
    })

    const listRow = service.list(SESSION).find((r) => r.id === id)!
    expect(listRow).toMatchObject({
      id,
      session_id: SESSION,
      parent_tool_use_id: id,       // 幂等：pi 侧与 toolCallId 同值
      agent_type: "echo",
      description: "测试用回显子代理",
      prompt: "请回传 PONG 这个词",
      status: "completed",
      summary: "PONG 已收到任务",
      model: "gzmiyuan/deepseek-v4-flash",
      cwd: "/tmp/pi-subagent-probe",
      sdk_session_id: null,
      tool_uses: 1,
      duration_ms: 1200,
    })
    expect(listRow.step_count).toBe(1)

    const detail = service.find(SESSION, id)!
    expect(detail.steps?.map((s) => s.kind)).toEqual(["thinking"])
    // 没有 sdkSessionId → 绝不能去读 claude 的 subagents/*.jsonl。
    expect(mockGetSubagentMessages).not.toHaveBeenCalled()
  })

  it("pi 侧 completed 自带 usage 时直接落 token 列，不再去读 transcript", () => {
    const service = new SubagentRunService(db)
    const id = "call_usage_1"

    service.applyEvent(SESSION, {
      id, parentToolUseId: id, agentType: "archive",
      phase: "started", status: "running", prompt: "调研",
      model: "gzmiyuan/deepseek-v4-flash",
    }, { cwd: "/tmp/ws" })
    service.applyEvent(SESSION, {
      id, phase: "completed", status: "completed", summary: "完成",
      model: "gzmiyuan/deepseek-v4-flash",
      toolUses: 3, durationMs: 5_000,
      usage: { input: 1200, output: 300, cacheRead: 8000, cacheWrite: 0 },
    })

    expect(service.find(SESSION, id)).toMatchObject({
      status: "completed",
      input_tokens: 1200,
      output_tokens: 300,
      cache_read_tokens: 8000,
      cache_creation_tokens: 0,
    })
    // 带了真值就不能再读 claude 的 subagents/*.jsonl（读也是空，反会用 0 盖掉）
    expect(mockGetSubagentMessages).not.toHaveBeenCalled()
  })

  it("pi 侧失败（超时/中断）也落成 failed/killed 并带 summary", () => {
    const service = new SubagentRunService(db)
    const id = "call_timeout_1"

    service.applyEvent(SESSION, {
      id, parentToolUseId: id, agentType: "researcher",
      phase: "started", status: "running", prompt: "调研",
    }, { cwd: "/tmp/ws" })
    service.applyEvent(SESSION, {
      id, phase: "completed", status: "failed", summary: "子代理超时（600s）已中止。", durationMs: 600_000,
    })

    expect(service.find(SESSION, id)).toMatchObject({
      status: "failed",
      summary: "子代理超时（600s）已中止。",
      duration_ms: 600_000,
    })
  })

  it("相邻的 thinking / text 增量块合并成一段，工具块照常隔开", () => {
    const service = new SubagentRunService(db)
    const id = "call_merge_1"
    service.applyEvent(SESSION, { id, phase: "started", status: "running" }, { cwd: "/tmp/ws" })

    service.applyEvent(SESSION, {
      id, phase: "log",
      blocks: [
        { kind: "thinking", text: "先看" },
        { kind: "thinking", text: "入口。" },
        { kind: "text", text: "## 标" },
        { kind: "text", text: "题" },
      ],
    })
    service.applyEvent(SESSION, {
      id, phase: "log",
      blocks: [
        { kind: "text", text: "正文" },
        { kind: "tool_use", toolName: "Read", toolUseId: "t1", input: { path: "a" } },
        { kind: "thinking", text: "新的" },
        { kind: "thinking", text: "思考" },
      ],
    })

    const row = service.find(SESSION, id)!
    expect(row.steps?.map((s) => s.kind)).toEqual(["thinking", "text", "tool_use", "thinking"])
    expect(row.steps?.map((s) => s.text ?? "")).toEqual(["先看入口。", "## 标题正文", "", "新的思考"])
    expect(row.step_count).toBe(4)
  })

  it("运行中 progress 带 usage 时实时写入 token 列（下一轮 progress 继续覆盖）", () => {
    const service = new SubagentRunService(db)
    const id = "call_live_usage"
    service.applyEvent(SESSION, { id, phase: "started", status: "running" }, { cwd: "/tmp/ws" })
    expect(service.find(SESSION, id)).toMatchObject({
      status: "running", input_tokens: 0, output_tokens: 0,
    })

    service.applyEvent(SESSION, {
      id, phase: "progress", status: "running", toolUses: 1, durationMs: 900,
      usage: { input: 1200, output: 300, cacheRead: 800, cacheWrite: 100 },
    })
    expect(service.find(SESSION, id)).toMatchObject({
      status: "running",
      input_tokens: 1200, output_tokens: 300,
      cache_read_tokens: 800, cache_creation_tokens: 100,
    })

    service.applyEvent(SESSION, {
      id, phase: "progress", status: "running", toolUses: 2, durationMs: 2400,
      usage: { input: 1800, output: 900, cacheRead: 1600, cacheWrite: 100 },
    })
    expect(service.find(SESSION, id)).toMatchObject({
      input_tokens: 1800, output_tokens: 900,
      cache_read_tokens: 1600, cache_creation_tokens: 100, tool_uses: 2,
    })
  })

  it("进程重启后遗留的 running 原生子代理行标成 aborted", () => {
    const id = "call_orphan_1"
    db.prepare(`INSERT INTO subagent_runs (id, session_id, agent_type, status, started_at, created_at, updated_at)
      VALUES (?, ?, 'general-purpose', 'running', ?, ?, ?)`)
      .run(id, SESSION, "2026-12-15T10:27:43.993Z", "2026-12-15T10:27:43.993Z", "2026-12-15T10:29:16.171Z")

    const service = new SubagentRunService(db)
    const row = service.find(SESSION, id)!
    expect(row.status).toBe("aborted")
    expect(row.ended_at).toBeTruthy()
    expect(row.summary).toContain("服务重启")
  })
})
