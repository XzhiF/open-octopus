// packages/server/src/__tests__/chat-inject.test.ts
//
// 2026-11-23 用户 #8：
//   1. 后台任务（run_in_background 的 dev 服务）在跑、模型空闲等唤醒时，
//      会话不能被当成「忙」——用户消息经 POST /chat/inject 注进**同一条**
//      provider 查询，后台任务不被打断；
//   2. 注入开启的新一轮换一条新的 assistant 行，转录顺序是
//      「助手(前半) → 用户(追加) → 助手(回答)」；
//   3. 生成中 / 没有活跃流时 inject 一律 409，且消息不落库；
//   4. /running 暴露 phase（background-wait），客户端据此解锁输入。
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
import { TokenUsageDAO } from "../db/dao/token-usage-dao"
import { createChatRoutes } from "../routes/agent/chat-routes"
import { initAgentService } from "../services/agent/agent-service"
import { CabinItemService } from "../services/cabin/cabin-item-service"
import * as providers from "@octopus/providers"

const ORG = "E2E_TEST_chat_inject"
const SESSION = "s-inj-1"
const ROOT = path.join(os.tmpdir(), `chat-inject-${Date.now()}`)
const HOME = path.join(ROOT, "octopus")
const CLAUDE_DIR = path.join(ROOT, "claude")
const AGENT_DIR = path.join(HOME, "agent")

let db: Database.Database
let sessionDAO: AgentSessionDAO
let behaviors: Array<"park" | "hang" | "park-slow-abort" | "park-compact" | "park-compact-blocking">
/** park-compact-blocking：压缩进行中 = true（此时注入必须被拒）。 */
let compactBlocked = false
/** park-compact-blocking：测试放行压缩。 */
let compactRelease: (() => void) | null = null

const CTX = {
  categories: [],
  totalTokens: 16148,
  maxTokens: 1_000_000,
  rawMaxTokens: 1_000_000,
  percentage: 1.6,
  model: "claude-test",
}

function installProvider() {
  vi.spyOn(providers, "getProvider").mockImplementation((() => ({
    sendQuery: async function* (
      _prompt: string,
      _cwd: string,
      _resume: string | undefined,
      options?: {
        abortSignal?: AbortSignal
        onInputChannel?: (push: (text: string) => boolean) => void
      },
    ) {
      const mode = behaviors.shift() ?? "hang"
      if (mode === "hang") {
        yield { type: "message_start", messageId: "m-hang" }
        yield { type: "text_delta", content: "正在跑…", messageId: "m-hang" }
        while (!options?.abortSignal?.aborted) {
          await new Promise((r) => setTimeout(r, 15))
        }
        return
      }

      // 'park-slow-abort'：与 park 一样先进后台等待，但 abort 之后故意拖 3.5s
      // 才退出（> 服务端 STOP_SETTLE_MS=3s）—— 模拟「停止接口已返回、路由还没
      // finalize」的收尾窗口，用来验证这期间不允许再注入。
      if (mode === "park-slow-abort") {
        const pendingInput: string[] = []
        options?.onInputChannel?.((text) => {
          pendingInput.push(text)
          return true
        })
        yield { type: "background_tasks", tasks: [{ id: "bg-1", description: "dev server" }] }
        yield { type: "message_start", messageId: "m-1" }
        yield { type: "text_delta", content: "STARTED", messageId: "m-1" }
        yield { type: "result", content: "STARTED", sessionId: "sdk-inj-1" }
        // 不管 abort 何时到，都拖满 3.5s 才退出 —— 模拟路由 finalize 慢于
        // 停止接口的收尾窗口（测试里读端持续 drain，路由才能走到这里）。
        await new Promise<void>((resolve) => setTimeout(resolve, 3_500))
        return
      }

      // 'park-compact'：后台等待期注入 /compact —— CLI 把它当排队本地命令执行，
      // 只发压缩状态 / boundary / 回执，没有自己的 message_start + result。
      // 后台任务结束后唤醒的续轮才是本轮唯一一次 message_start。
      if (mode === "park-compact") {
        const pending: string[] = []
        let notify: (() => void) | null = null
        options?.onInputChannel?.((text) => {
          pending.push(text)
          notify?.()
          notify = null
          return true
        })
        yield { type: "background_tasks", tasks: [{ id: "bg-1", description: "jenkins build" }] }
        yield { type: "message_start", messageId: "m-1" }
        yield { type: "text_delta", content: "STARTED", messageId: "m-1" }
        yield { type: "result", content: "STARTED", sessionId: "sdk-inj-1" }

        await new Promise<string>((resolve) => {
          if (pending.length > 0) { resolve(pending.shift()!); return }
          notify = () => resolve(pending.shift()!)
        })

        yield { type: "status", status: "compacting" }
        yield { type: "context_usage", data: CTX }
        yield { type: "compaction", trigger: "manual", preTokens: 288634, postTokens: 16148 }
        yield { type: "local_command_output", content: "上下文已压缩：288,634 → 16,148 tokens" }

        yield { type: "background_tasks", tasks: [] }
        yield { type: "message_start", messageId: "m-2" }
        yield { type: "text_delta", content: "BUILD DONE", messageId: "m-2" }
        yield { type: "result", content: "BUILD DONE", sessionId: "sdk-inj-1" }
        return
      }

      // 'park-compact-blocking'：后台等待期注入 /compact，压缩**卡住**直到测试放行。
      // 用来钉住 IT-1：压缩进行中再注入必须当场被拒（宿主 409 + 不落库），
      // 回执到达后相位切回 background-wait（客户端据此补发排队消息）。
      if (mode === "park-compact-blocking") {
        const pending: string[] = []
        let notify: (() => void) | null = null
        options?.onInputChannel?.((text) => {
          if (compactBlocked) return false // 真 pi：「Cannot submit a prompt while compaction is in progress」
          pending.push(text)
          notify?.()
          notify = null
          return true
        })
        yield { type: "background_tasks", tasks: [{ id: "bg-1", description: "jenkins build" }] }
        yield { type: "message_start", messageId: "m-1" }
        yield { type: "text_delta", content: "STARTED", messageId: "m-1" }
        yield { type: "result", content: "STARTED", sessionId: "sdk-inj-1" }

        await new Promise<void>((resolve) => {
          if (pending.length > 0) { pending.length = 0; resolve(); return }
          notify = () => resolve()
        })

        compactBlocked = true
        yield { type: "status", status: "compacting" }
        await new Promise<void>((resolve) => { compactRelease = resolve })
        // 压缩一结束就解锁（不等下一轮 yield）：读端看到回执时
        // compactBlocked 必须已是 false，否则“回执后可以再注入”会撞竞态。
        compactBlocked = false
        yield { type: "compaction", trigger: "manual", preTokens: 288634, postTokens: 16148 }
        yield { type: "local_command_output", content: "上下文已压缩：288,634 → 16,148 tokens" }

        // 压缩完成后**停在后台等待**（真机：dev server 常驻、没人说话就是这个
        // 状态）。相位应该保持在 background-wait，用户的排队消息能继续注入。
        // 若这里接一个 message_start，那是“续轮已开始生成”，相位会被压回
        // generating（服务端 message_start 分支），就不能再注入了。
        await new Promise<void>((resolve) => {
          if (pending.length > 0) { pending.length = 0; resolve(); return }
          notify = () => resolve()
        })

        yield { type: "message_start", messageId: "m-2" }
        yield { type: "text_delta", content: "PONG:续上", messageId: "m-2" }
        yield { type: "result", content: "PONG:续上", sessionId: "sdk-inj-1" }
        yield { type: "background_tasks", tasks: [] }
        return
      }

      // 'park'：首轮结束但后台任务还在 → 等注入；注入后跑第二轮。
      // 队列语义与真 provider 的输入流一致：任何时刻 push 都能收下。
      const pending: string[] = []
      let notify: (() => void) | null = null
      options?.onInputChannel?.((text) => {
        pending.push(text)
        notify?.()
        notify = null
        return true
      })
      yield { type: "background_tasks", tasks: [{ id: "bg-1", description: "dev server" }] }
      yield { type: "message_start", messageId: "m-1" }
      yield { type: "text_delta", content: "STARTED", messageId: "m-1" }
      yield { type: "result", content: "STARTED", sessionId: "sdk-inj-1" }

      const injected = await new Promise<string>((resolve) => {
        if (pending.length > 0) { resolve(pending.shift()!); return }
        notify = () => resolve(pending.shift()!)
      })
      yield { type: "message_start", messageId: "m-2" }
      yield { type: "text_delta", content: `PONG:${injected}`, messageId: "m-2" }
      yield { type: "result", content: `PONG:${injected}`, sessionId: "sdk-inj-1" }
      yield { type: "background_tasks", tasks: [] }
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

function chat(message: string) {
  return app().request(`/api/agent/sessions/${SESSION}/chat`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ message }),
  })
}

function inject(message: string) {
  return app().request(`/api/agent/sessions/${SESSION}/chat/inject`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ message }),
  })
}

function injectWithMeta(message: string, meta: { via?: "items"; itemIds?: string[] }) {
  return app().request(`/api/agent/sessions/${SESSION}/chat/inject`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ message, meta }),
  })
}

function running() {
  return app().request(`/api/agent/sessions/${SESSION}/running`, { headers: HEADERS })
}

function stop() {
  return app().request(`/api/agent/sessions/${SESSION}/stop`, {
    method: "POST",
    headers: HEADERS,
  })
}

/** 读 SSE 直到累计文本里出现 `needle`；返回 reader 供继续读。 */
async function readUntil(res: Response, needle: string): Promise<{ reader: ReadableStreamDefaultReader<Uint8Array>; text: string }> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let acc = ""
  while (!acc.includes(needle)) {
    const { value, done } = await reader.read()
    if (done) break
    acc += decoder.decode(value, { stream: true })
  }
  return { reader, text: acc }
}

/** 继续读同一个 reader 直到出现 `needle`。 */
async function readReaderUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string): Promise<string> {
  const decoder = new TextDecoder()
  let acc = ""
  while (!acc.includes(needle)) {
    const { value, done } = await reader.read()
    if (done) break
    if (value) acc += decoder.decode(value, { stream: true })
  }
  return acc
}

function userRows() {
  return db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC",
  ).all(SESSION) as Array<{ content: string }>
}

function assistantRows() {
  return db.prepare(
    "SELECT id, content, created_at, metadata FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC",
  ).all(SESSION) as Array<{ id: string; content: string; created_at: string; metadata: string | null }>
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
  db.prepare("DELETE FROM messages").run()
  db.prepare("DELETE FROM sessions").run()
  db.prepare("DELETE FROM session_prompt_snapshots").run()
  db.prepare("DELETE FROM session_expert_rosters").run()
  db.prepare("DELETE FROM session_role_states").run()
  db.prepare("DELETE FROM llm_calls").run()
  db.prepare("DELETE FROM cabin_items").run()
  db.prepare("DELETE FROM cabins").run()
  behaviors = []
  compactBlocked = false
  compactRelease = null
  installProvider()
  initAgentService(sessionDAO, { insertSafetyEvent: vi.fn() } as never)
  const now = new Date().toISOString()
  sessionDAO.insertSession({
    id: SESSION, title: "T", clone_name: null, session_type: "main",
    created_at: now, updated_at: now,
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

describe("main chat — 后台等待期注入（#8）", () => {
  it("后台等待 → /running phase=background-wait；inject 202 且注入同一查询、换新 assistant 行", async () => {
    behaviors.push("park")
    const first = await chat("起个服务")
    expect(first.status).toBe(200)
    const { reader } = await readUntil(first, '"phase":"background-wait"')

    const probe = await running()
    const probeBody = (await probe.json()) as { running: boolean; phase: string }
    expect(probeBody.running).toBe(true)
    expect(probeBody.phase).toBe("background-wait")

    const injected = await inject("服务起来了吗？")
    expect(injected.status).toBe(202)
    expect(((await injected.json()) as { injected: boolean }).injected).toBe(true)

    // 第一条 SSE 继续把注入轮的回答送回来。
    await readReaderUntil(reader, "event: done")

    expect(userRows().map((u) => u.content)).toEqual(["起个服务", "服务起来了吗？"])
    const rows = assistantRows()
    expect(rows.map((r) => r.content)).toEqual(["STARTED", "PONG:服务起来了吗？"])
    // 前半行在注入时已收口（不再挂 streaming），顺序也早于用户消息之后的回答行。
    expect(rows[0].created_at <= rows[1].created_at).toBe(true)
    expect(JSON.parse(rows[0].metadata ?? "{}").streaming).toBeUndefined()
    try { await reader.cancel() } catch { /* already closed */ }
  })

  // 2026-12-01 用户：后台等待期发 /compact 时界面没有任何「排队 / 运行」反馈，
  // 压缩却在几十秒后真的发生了。这里钉住：① 压缩阶段下发可读状态行；
  // ② 压缩回执即使没有自己的 result 也要落到对话里（独立 assistant 行，
  // 且排在用户消息之后）；③ ctx 角标在 boundary 当轮刷新。
  it("后台等待期注入 /compact：压缩状态可见、回执单独成行、ctx 即时刷新", async () => {
    behaviors.push("park-compact")
    const first = await chat("盯住构建")
    expect(first.status).toBe(200)
    const { reader, text: head } = await readUntil(first, '"phase":"background-wait"')
    expect(head).toContain("STARTED")

    const injected = await inject("/compact")
    expect(injected.status).toBe(202)

    const stream = await readReaderUntil(reader, "event: done")
    expect(stream).toContain('"message":"上下文压缩中…"')
    expect(stream).toContain("上下文已压缩：288,634 → 16,148 tokens")
    expect(stream).toContain("BUILD DONE")

    expect(userRows().map((u) => u.content)).toEqual(["盯住构建", "/compact"])
    // 回执独立成行，不和注入前的回复（STARTED）或唤醒续轮（BUILD DONE）合并。
    const rows = assistantRows()
    expect(rows.map((r) => r.content)).toEqual([
      "STARTED",
      "上下文已压缩：288,634 → 16,148 tokens",
      "BUILD DONE",
    ])
    expect(JSON.parse(rows[0].metadata ?? "{}").streaming).toBeUndefined()

    const persisted = db.prepare("SELECT context_usage FROM sessions WHERE id = ?").get(SESSION) as {
      context_usage: string | null
    }
    expect(JSON.parse(persisted.context_usage ?? "null")).toMatchObject({ totalTokens: 16148 })
    try { await reader.cancel() } catch { /* already closed */ }
  })

  // 2026-12-04 用户实机（舱事项 IT-1，pi→零回复的那条消息）：/compact 跑着的时候
  // 再发消息，前端判定「可注入」→ inject 202 → **落库** → pi 内部
  // `sendUserMessage` 抛「Cannot submit a prompt while compaction is in
  // progress」→ 那条消息永远躺在转录里没人回，用户只能重发。
  // 钉死三件事：① 注入本地命令后相位立刻离开 background-wait；
  // ② 压缩期间再注入被拒（409）且**不落库**；③ 回执到达后相位切回
  // background-wait（客户端据此重新武装队列、自动补发）。
  it("压缩进行中：inject 409 且不落库，回执后相位回到 background-wait（IT-1）", { timeout: 20000 }, async () => {
    behaviors.push("park-compact-blocking")
    const first = await chat("盯住构建")
    expect(first.status).toBe(200)
    const { reader } = await readUntil(first, '"phase":"background-wait"')

    // 注入本地命令：pi 会在同一条流里跑 96 秒，相位得先离开 background-wait
    const compact = await inject("/compact")
    expect(compact.status).toBe(202)

    await vi.waitFor(async () => {
      const body = (await (await running()).json()) as { running: boolean; phase?: string }
      expect(body.running).toBe(true)
      expect(body.phase).toBe("generating")
    })

    // 压缩还在跑：再注入必须被拒，而且**不能落库**（以前是 202 + 落库 + 永无回复）
    const rejected = await inject("顺便问一句")
    expect(rejected.status).toBe(409)
    expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe("STREAM_IN_PROGRESS")
    expect(userRows().map((u) => u.content)).toEqual(["盯住构建", "/compact"])

    // 放行压缩 → 回执后面必须跟一条 turn_phase，把相位切回 background-wait
    expect(compactRelease).toBeTypeOf("function")
    compactRelease!()
    const afterReceipt = await readReaderUntil(reader, '"phase":"background-wait"')
    expect(afterReceipt).toContain("上下文已压缩：288,634 → 16,148 tokens")

    const probe = (await (await running()).json()) as { phase?: string }
    expect(probe.phase).toBe("background-wait")

    // 收尾：停掉这一轮，等注册真正摘除（不把活跃流泄漏给下一个用例）。
    // 不断言「恢复后再注入 202」—— mock 跑完压缩会等下一次输入，注入与否
    // 取决于 provider 就绪时机，属于集成边界；相位恢复本身已由上面钉死。
    try { await reader.cancel() } catch { /* already closed */ }
    await stop()
    const deadline = Date.now() + 6000
    let idle = false
    while (Date.now() < deadline) {
      const body = (await (await running()).json()) as { running: boolean }
      if (!body.running) { idle = true; break }
      await new Promise((r) => setTimeout(r, 150))
    }
    expect(idle).toBe(true)
  })

  // 2026-12-04 用户实机（舱事项 IT-2）：后台等待期给会话投递「事项」时，消息只能
  // 排队等本轮收口 —— 而 pi 有常驻后台任务时那一轮根本不收口，事项永远吊着
  // （界面上像「一直在激活」）。注入通道现在收 meta：落库带 via/items，并把事项
  // todo → delivered，与普通 /chat 完全同口径。
  it("事项投递走注入：202、落库带 via/items、事项转 delivered（IT-2）", async () => {
    behaviors.push("park")

    // 舱 + 一条待投递事项（正文比标题长，验证服务端按库补全正文）
    const now = new Date().toISOString()
    db.prepare("INSERT INTO cabins (id, name, path, created_at, updated_at) VALUES (?,?,?,?,?)")
      .run("cabin-inj", "测试舱", "/tmp/cabin-inj", now, now)
    db.prepare("UPDATE sessions SET cabin_id = ? WHERE id = ?").run("cabin-inj", SESSION)
    const items = new CabinItemService(db)
    const item = items.create("cabin-inj", {
      title: "排队问题",
      body: "后台等待期投递事项时，事项应该真的送到模型面前。",
      kind: "fix",
    })

    const first = await chat("起个服务")
    const { reader } = await readUntil(first, '"phase":"background-wait"')

    const injected = await injectWithMeta("看看这个事项", { via: "items", itemIds: [item.id] })
    expect(injected.status).toBe(202)

    // 落库带 via/items（转录行据此渲染「☑ 事项」来源签）
    const row = db.prepare(
      "SELECT content, metadata FROM messages WHERE session_id = ? AND role = 'user' AND content LIKE '%排队问题%'",
    ).get(SESSION) as { content: string; metadata: string } | undefined
    expect(row).toBeTruthy()
    expect(JSON.parse(row!.metadata)).toMatchObject({ via: "items", items: [item.id] })
    // 正文兜底：模型看到的不只是标题
    expect(row!.content).toContain("后台等待期投递事项时")

    // 投递 = 事项 todo → delivered
    expect(items.get("cabin-inj", item.id).status).toBe("delivered")

    try { await reader.cancel() } catch { /* already closed */ }
    await stop()
  })

  it("生成中（没有 background-wait）→ inject 409，消息不落库", async () => {
    behaviors.push("hang")
    const first = await chat("跑个长任务")
    const { reader } = await readUntil(first, "text_delta")

    const rejected = await inject("插一句")
    expect(rejected.status).toBe(409)
    expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe("STREAM_IN_PROGRESS")
    expect(userRows().map((u) => u.content)).toEqual(["跑个长任务"])

    await stop()
    try { await reader.cancel() } catch { /* already closed */ }
  })

  it("没有活跃流 → inject 409，消息不落库", async () => {
    const rejected = await inject("插一句")
    expect(rejected.status).toBe(409)
    expect(userRows()).toEqual([])
  })

  // 2026-11-30 用户：点停止后的收尾窗口（路由还没 finalize、流仍注册着）里
  // 不能再注入 —— provider 的 push 在输入流真正关闭前都收得下，注进去的消息
  // 会落库却没人应答。停止即摘注入通道，客户端改走「可见排队 + 收口补发」。
  it("停止后的收尾窗口内 inject 409，消息不落库", { timeout: 15000 }, async () => {
    behaviors.push("park-slow-abort")
    const first = await chat("起个服务")
    const { reader } = await readUntil(first, '"phase":"background-wait"')

    // stop 在 3s 超时返回时路由还没 finalize（3.5s 才退出）—— 正是危险窗口。
    // 读端持续 drain，路由才不会被 SSE 背压卡住、能走到 3.5s 的收尾等待。
    void (async () => { try { for (;;) { const { done } = await reader.read(); if (done) break } } catch { /* closed */ } })()
    const stopping = stop()
    await new Promise((r) => setTimeout(r, 200))
    const probe = (await (await running()).json()) as { running: boolean }
    expect(probe.running).toBe(true)

    const rejected = await inject("停止后再插一句")
    expect(rejected.status).toBe(409)
    expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe("STREAM_IN_PROGRESS")
    expect(userRows().map((u) => u.content)).toEqual(["起个服务"])

    try { await reader.cancel() } catch { /* already closed */ }
    await stopping

    // 路由收尾、注册摘除（不把这个「运行中」留给下一个用例）。
    const deadline = Date.now() + 6000
    let idle = false
    while (Date.now() < deadline) {
      const body = (await (await running()).json()) as { running: boolean }
      if (!body.running) { idle = true; break }
      await new Promise((r) => setTimeout(r, 150))
    }
    expect(idle).toBe(true)
  })
})
