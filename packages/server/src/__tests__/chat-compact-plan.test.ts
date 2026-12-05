// design 38 · 计划检查点：服务端轮末「压缩 → 续跑」循环 + Agent 取消。
//
// Anti-fake-run: 真 better-sqlite3 + 真 Hono app.request + mock provider；
// 断言 provider 实际收到的 5 轮 prompt（首轮 / /compact / 续跑 S2 / /compact / 续跑 S3），
// 以及自动续跑行、压缩回执、取消回执都真的落库。

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { Hono } from 'hono'
import { applySchema } from '../db/schema'
import { AgentSessionDAO } from '../db/dao'
import { TokenUsageDAO } from '../db/dao/token-usage-dao'
import { createChatRoutes } from '../routes/agent/chat-routes'
import { initAgentService } from '../services/agent/agent-service'
import { compactPlanRegistry } from '../services/chat/compact-plan'
import * as providers from '@octopus/providers'

const ORG = 'E2E_TEST_chat_compact_plan'
const SESSION = 's-plan-1'
const ROOT = path.join(os.tmpdir(), `chat-compact-plan-${Date.now()}`)
const HOME = path.join(ROOT, 'octopus')
const CLAUDE_DIR = path.join(ROOT, 'claude')
const AGENT_DIR = path.join(HOME, 'agent')

const STEPS = [
  { n: 0, title: '登录页超时优化' },
  { n: 0, title: '舱籍列表时间列加宽' },
  { n: 0, title: '归档报告附录排序' },
]

let db: Database.Database
let sessionDAO: AgentSessionDAO
let prompts: string[]
let callIdx: number

function installProvider() {
  vi.spyOn(providers, 'getProvider').mockImplementation((() => ({
    sendQuery: async function* (prompt: string) {
      prompts.push(prompt)
      const idx = callIdx++
      const tag = `m-${idx}`
      if (idx === 0) {
        // 首轮：模型识别计划 → 拆步骤并完成 S1（用工具账本的真实入口登记）
        if (prompt.includes('每完成一个任务 compact 一次')) {
          compactPlanRegistry.begin(SESSION, 'run-int', STEPS)
          compactPlanRegistry.checkpoint(SESSION, { step: 'S1 完成', remaining: 2, note: 'note-1' })
        }
        yield { type: 'message_start', messageId: tag }
        yield { type: 'text_delta', content: '我拆成 3 步，开始 S1。', messageId: tag }
        yield { type: 'result', content: '我拆成 3 步，开始 S1。', sessionId: 'sdk-plan-1' }
        return
      }
      if (prompt === '/compact') {
        const pre = 200_000 - idx * 1_000
        const post = 1_000 + idx * 100
        yield { type: 'status', status: 'compacting' }
        yield { type: 'compaction', trigger: 'manual', preTokens: pre, postTokens: post }
        yield { type: 'local_command_output', content: `上下文已压缩：${pre} → ${post} tokens` }
        yield { type: 'result', content: '', sessionId: 'sdk-plan-1' }
        return
      }
      // 续跑轮：S1 已在首轮完成，第一条续跑就是 S2。
      const stepNo = prompts.filter((p) => p.includes('继续下一步')).length + 1
      yield { type: 'message_start', messageId: tag }
      yield { type: 'text_delta', content: `S${stepNo} 完成，证据已落盘。`, messageId: tag }
      yield {
        type: 'context_usage',
        data: { categories: [], totalTokens: 60_000 + stepNo * 1_000, maxTokens: 1_000_000, rawMaxTokens: 1_000_000, percentage: 6, model: 'claude-test' },
      }
      compactPlanRegistry.checkpoint(SESSION, {
        step: `S${stepNo} 完成`,
        remaining: 3 - stepNo,
        note: `note-${stepNo}`,
      })
      yield { type: 'result', content: `S${stepNo} 完成，证据已落盘。`, sessionId: 'sdk-plan-1' }
    },
  })) as never)
}

function app() {
  const a = new Hono()
  a.route('/api/agent', createChatRoutes({
    sessionDAO,
    safetyDAO: { insertSafetyEvent: vi.fn() } as never,
    scheduleConfigDAO: {} as never,
    tokenUsageDao: new TokenUsageDAO(db),
  }))
  return a
}

const HEADERS = { 'Content-Type': 'application/json', 'X-Octopus-Org': ORG }

function chat(message: string) {
  return app().request(`/api/agent/sessions/${SESSION}/chat`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ message }),
  })
}

function userRows() {
  return db.prepare(
    "SELECT content, metadata FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC, rowid ASC",
  ).all(SESSION) as Array<{ content: string; metadata: string | null }>
}

function systemRows() {
  return db.prepare(
    "SELECT content, metadata FROM messages WHERE session_id = ? AND role = 'system' ORDER BY created_at ASC, rowid ASC",
  ).all(SESSION) as Array<{ content: string; metadata: string | null }>
}

function assistantRows() {
  return db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC, rowid ASC",
  ).all(SESSION) as Array<{ content: string }>
}

beforeAll(() => {
  db = new Database(':memory:')
  applySchema(db)
  sessionDAO = new AgentSessionDAO(db)
})

beforeEach(() => {
  fs.mkdirSync(path.join(AGENT_DIR, 'memory'), { recursive: true })
  fs.mkdirSync(path.join(AGENT_DIR, 'experiences'), { recursive: true })
  fs.mkdirSync(path.join(AGENT_DIR, 'skills'), { recursive: true })
  fs.mkdirSync(path.join(CLAUDE_DIR, 'projects'), { recursive: true })
  process.env.OCTOPUS_HOME = HOME
  process.env.CLAUDE_CONFIG_DIR = CLAUDE_DIR
  db.prepare('DELETE FROM messages').run()
  db.prepare('DELETE FROM sessions').run()
  db.prepare('DELETE FROM session_prompt_snapshots').run()
  db.prepare('DELETE FROM session_expert_rosters').run()
  db.prepare('DELETE FROM session_role_states').run()
  db.prepare('DELETE FROM llm_calls').run()
  compactPlanRegistry.clear(SESSION)
  prompts = []
  callIdx = 0
  installProvider()
  initAgentService(sessionDAO, { insertSafetyEvent: vi.fn() } as never)
  const now = new Date().toISOString()
  sessionDAO.insertSession({
    id: SESSION, title: 'T', clone_name: null, session_type: 'main',
    created_at: now, updated_at: now,
  })
})

afterEach(() => {
  delete process.env.OCTOPUS_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  compactPlanRegistry.clear(SESSION)
  vi.restoreAllMocks()
})

afterAll(() => {
  try { fs.rmSync(ROOT, { recursive: true, force: true }) } catch { /* non-fatal */ }
  db.close()
})

describe('design 38 · 轮末压缩 → 续跑循环', () => {
  it('3 步计划：首轮 → /compact → 续跑 S2 → /compact → 续跑 S3，检查点收口', async () => {
    const res = await chat('帮我按顺序完成 3 个任务：1. 登录页超时优化 2. 舱籍列表时间列加宽 3. 归档报告附录排序。每完成一个任务 compact 一次。')
    expect(res.status).toBe(200)
    const text = await res.text()

    // provider 实际收到的轮次：首轮 + 2 次压缩 + 2 次续跑
    expect(prompts).toHaveLength(5)
    expect(prompts[0]).toContain('每完成一个任务 compact 一次')
    expect(prompts[1]).toBe('/compact')
    expect(prompts[2]).toContain('继续下一步：S2 舱籍列表时间列加宽')
    expect(prompts[2]).toContain('note-1')
    expect(prompts[3]).toBe('/compact')
    expect(prompts[4]).toContain('继续下一步：S3 归档报告附录排序')
    expect(prompts[4]).toContain('note-2')

    // 自动续跑行：落库 + 标记 via，SSE 同推给在线端
    const users = userRows()
    expect(users).toHaveLength(3)
    const autos = users.filter((u) => u.metadata?.includes('"via":"auto-continue"'))
    expect(autos).toHaveLength(2)
    expect(autos[0]!.content).toContain('继续下一步：S2')
    expect(autos[1]!.content).toContain('继续下一步：S3')
    // 2 条续跑行 + 1 条收口回执
    expect((text.match(/event: plan_message/g) ?? []).length).toBe(3)

    // 收口回执：最后一步之后补一条完整计划卡（三步全 ✓ 由前端渲染）
    const doneRows = systemRows().filter((r) => r.metadata?.includes('"displayType":"compact_plan_done"'))
    expect(doneRows).toHaveLength(1)
    expect(doneRows[0]!.content).toContain('3 步')
    const doneMeta = JSON.parse(doneRows[0]!.metadata!) as { plan: { runId: string; steps: Array<{ n: number }> } }
    expect(doneMeta.plan.steps.map((s) => s.n)).toEqual([1, 2, 3])

    // 压缩回执两次（assistant 行），检查点 3 次由计划工具落库（这里直接走账本，
    // 工具行由 compact-plan.test 覆盖），计划最终收口。
    const receipts = assistantRows().filter((a) => a.content.includes('上下文已压缩：'))
    expect(receipts).toHaveLength(2)
    const run = compactPlanRegistry.get(SESSION)!
    expect(run.running).toBe(false)
    expect(run.compacts).toBe(2)
    expect(run.checkpoints.map((c) => c.done)).toEqual([1, 2, 3])

    // 终态帧只发一次
    expect((text.match(/event: done/g) ?? []).length).toBe(1)
  })

  it('取消：停止后说「取消这个多任务」→ 账本清空 + 系统回执落库 + 模型收到取消提示', async () => {
    compactPlanRegistry.begin(SESSION, 'run-cancel', STEPS)
    compactPlanRegistry.checkpoint(SESSION, { step: 'S1 完成', remaining: 2 })

    const res = await chat('取消这个多任务')
    expect(res.status).toBe(200)
    const text = await res.text()

    expect(compactPlanRegistry.get(SESSION)).toBeNull()
    const sys = systemRows().filter((r) => r.metadata?.includes('compact_plan_cancel'))
    expect(sys).toHaveLength(1)
    expect(sys[0]!.content).toContain('停在 1/3 步')
    expect(text).toContain('compact_plan_cancel')
    // 取消不产生收口回执
    expect(systemRows().some((r) => r.metadata?.includes('compact_plan_done'))).toBe(false)
    // 模型本轮收到「计划已移除、不要续跑」的提示
    expect(prompts[0]).toContain('取消之前的多任务计划')
    expect(prompts[0]).toContain('1/3 步')
  })
})
