// packages/server/src/__tests__/moa-chat-route.test.ts
//
// `/moa` 路由契约（2026-12-06）：
//   ① /moa 空正文 → 落用法系统行，不调 provider；
//   ② /moa cancel → 清 pending，落取消行，不调 provider；
//   ③ /moa <需求> → provider 收到的是 topic（不含 /moa），并注册 octopus-moa；
//   ④ 续轮 → userTurns+1，提醒词告诉主 Agent「这是用户对模型选择的回答」；
//   ⑤ --models ≥2 → 系统级确认闸门直接放行（modelsConfirmed=true）。
//
// Anti-fake-run: 真 better-sqlite3 + applySchema + Hono app.request + fake provider。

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
import { moaState } from '../services/chat/moa-session-state'
import type { MessageChunk } from '@octopus/providers'
import * as providers from '@octopus/providers'

const ORG = 'E2E_TEST_moa_chat'
const SESSION = 's-moa-chat'
const ROOT = path.join(os.tmpdir(), `moa-chat-route-${Date.now()}`)
const OCTO_HOME = path.join(ROOT, 'octopus')
const PROC_HOME = path.join(ROOT, 'home')
const CLAUDE_DIR = path.join(ROOT, 'claude')
const AGENT_DIR = path.join(OCTO_HOME, 'agent')

const MODELS_YAML = `
default: pro
providers:
  pi:
    pro: miyuanai/deepseek-v4-flash
custom_providers:
  miyuanai:
    base_url: https://ai-gateway.example/v1
    env_key: MIYUANAI_API_KEY
    models:
      - id: deepseek-v4-flash
        name: DeepSeek V4 Flash
      - id: qwen3.8-flash
        name: Qwen3.8 Flash
      - id: ZHIPU/GLM-5.3-Flash
        name: GLM-5.3 Flash
moa:
  models:
    - id: miyuanai/deepseek-v4-flash
      label: DeepSeek V4 Flash
    - id: miyuanai/qwen3.8-flash
      label: Qwen3.8 Flash
    - id: miyuanai/ZHIPU/GLM-5.3-Flash
      label: GLM-5.3 Flash
`

let db: Database.Database
let sessionDAO: AgentSessionDAO
let tokenUsageDao: TokenUsageDAO
let script: MessageChunk[][]
let providerCalls: Array<{ prompt: string; cwd: string; options: any }> = []
const prevHome = process.env.HOME

function installProvider() {
  providerCalls = []
  vi.spyOn(providers, 'getProvider').mockImplementation((() => ({
    sendQuery: async function* (prompt: string, cwd: string, _resume?: string, options?: any) {
      providerCalls.push({ prompt, cwd, options })
      const chunks = script.shift() ?? []
      for (const chunk of chunks) yield chunk
    },
  })) as never)
}

function app() {
  const a = new Hono()
  a.route('/api/agent', createChatRoutes({
    sessionDAO,
    safetyDAO: { insertSafetyEvent: vi.fn() } as never,
    scheduleConfigDAO: {} as never,
    tokenUsageDao,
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

function systemRows() {
  return db.prepare(
    "SELECT content, metadata FROM messages WHERE session_id = ? AND role = 'system' ORDER BY created_at ASC",
  ).all(SESSION) as Array<{ content: string; metadata: string | null }>
}

const USAGE = { inputTokens: 12, outputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 0 }
const MODEL_USAGE = { model: 'pi-test', ...USAGE }

function successResult(content: string): MessageChunk {
  return { type: 'result', content, usage: USAGE, modelUsages: [MODEL_USAGE] }
}

beforeAll(() => {
  fs.mkdirSync(path.join(AGENT_DIR, 'memory'), { recursive: true })
  fs.mkdirSync(path.join(AGENT_DIR, 'experiences'), { recursive: true })
  fs.mkdirSync(path.join(AGENT_DIR, 'skills'), { recursive: true })
  fs.mkdirSync(path.join(CLAUDE_DIR, 'projects'), { recursive: true })
  fs.mkdirSync(path.join(PROC_HOME, '.octopus'), { recursive: true })
  fs.writeFileSync(path.join(PROC_HOME, '.octopus', 'models.yaml'), MODELS_YAML)
  process.env.OCTOPUS_HOME = OCTO_HOME
  process.env.HOME = PROC_HOME
  process.env.CLAUDE_CONFIG_DIR = CLAUDE_DIR
  db = new Database(':memory:')
  applySchema(db)
  sessionDAO = new AgentSessionDAO(db)
  tokenUsageDao = new TokenUsageDAO(db)
})

beforeEach(() => {
  db.prepare('DELETE FROM messages').run()
  db.prepare('DELETE FROM sessions').run()
  db.prepare('DELETE FROM session_prompt_snapshots').run()
  db.prepare('DELETE FROM session_expert_rosters').run()
  db.prepare('DELETE FROM session_role_states').run()
  db.prepare('DELETE FROM llm_calls').run()
  script = []
  moaState.cancel(SESSION)
  installProvider()
  initAgentService(sessionDAO, { insertSafetyEvent: vi.fn() } as never)
  const now = new Date().toISOString()
  sessionDAO.insertSession({
    id: SESSION, title: 'T', clone_name: null, session_type: 'main',
    created_at: now, updated_at: now,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  moaState.cancel(SESSION)
})

afterAll(() => {
  process.env.HOME = prevHome
  delete process.env.OCTOPUS_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  try { fs.rmSync(ROOT, { recursive: true, force: true }) } catch { /* non-fatal */ }
  db.close()
})

describe('/moa chat route', () => {
  it('bare /moa shows usage and never calls the provider', async () => {
    const res = await chat('/moa')
    const body = await res.text()

    expect(body).toContain('event: done')
    expect(providerCalls).toHaveLength(0)
    const rows = systemRows()
    expect(rows.some((r) => r.content.includes('用法：/moa'))).toBe(true)
    expect(rows.some((r) => JSON.parse(r.metadata ?? '{}').displayType === 'moa_usage')).toBe(true)
  })

  it('/moa cancel clears the pending state and never calls the provider', async () => {
    moaState.begin({
      sessionId: SESSION,
      topic: 'stale',
      runId: 'stale-run',
      space: { dir: ROOT, kind: 'cwd', fallback: false },
      modelsConfirmed: false,
      userTurns: 0,
    })

    const res = await chat('/moa cancel')
    const body = await res.text()

    expect(body).toContain('event: done')
    expect(providerCalls).toHaveLength(0)
    expect(moaState.get(SESSION)).toBeNull()
    expect(systemRows().some((r) => r.content.includes('已取消 MoA'))).toBe(true)
  })

  it('/moa <topic> strips the command, registers octopus-moa and opens the gate path', async () => {
    script.push([successResult('好的，我先确认模型。')])
    const res = await chat('/moa 设计离线优先的笔记同步方案')
    await res.text()

    expect(providerCalls).toHaveLength(1)
    const { prompt, options } = providerCalls[0]
    expect(prompt).toContain('设计离线优先的笔记同步方案')
    expect(prompt.startsWith('/moa')).toBe(false)
    expect(options?.mcpServers?.['octopus-moa']).toBeTruthy()

    const pending = moaState.get(SESSION)
    expect(pending).not.toBeNull()
    expect(pending?.topic).toBe('设计离线优先的笔记同步方案')
    expect(pending?.modelsConfirmed).toBe(false)
    expect(pending?.userTurns).toBe(0)
  })

  it('the next plain message counts as the model-selection answer', async () => {
    script.push([successResult('先确认模型。')], [successResult('开始跑 MoA。')])
    await (await chat('/moa 设计同步方案')).text()
    const first = providerCalls[0].options

    await (await chat('用 DeepSeek 和 Qwen 两个')).text()

    expect(providerCalls).toHaveLength(2)
    const second = providerCalls[1]
    expect(second.options?.mcpServers?.['octopus-moa']).toBeTruthy()
    expect(second.prompt).toContain('这是用户对模型选择的回答')
    expect(moaState.get(SESSION)?.userTurns).toBe(1)
    // The first turn's reminder carried the "ask the user" instruction.
    expect(providerCalls[0].prompt).toContain('moa_list_models')
  })

  it('server wake turns do not advance the confirmation gate', async () => {
    script.push([successResult('先确认模型。')], [])
    await (await chat('/moa 设计同步方案')).text()
    const before = moaState.get(SESSION)
    expect(before?.userTurns).toBe(0)

    const res = await app().request(`/api/agent/sessions/${SESSION}/chat`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ message: '后台作业完成', wake: true }),
    })
    await res.text()

    expect(moaState.get(SESSION)?.userTurns).toBe(0)
    const wakeCall = providerCalls[providerCalls.length - 1]
    expect(wakeCall.prompt).not.toContain('这是用户对模型选择的回答')
    expect(wakeCall.options?.mcpServers?.['octopus-moa']).toBeUndefined()
  })

  it('ephemeral wake turns that are not decision replies still do not advance the gate', async () => {
    script.push([successResult('先确认模型。')], [])
    await (await chat('/moa 设计同步方案')).text()

    const res = await app().request(`/api/agent/sessions/${SESSION}/chat`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ message: '[活动通知 · task] 都完成了', wake: true, ephemeral: true }),
    })
    await res.text()

    expect(moaState.get(SESSION)?.userTurns).toBe(0)
    const wakeCall = providerCalls[providerCalls.length - 1]
    expect(wakeCall.options?.mcpServers?.['octopus-moa']).toBeUndefined()
  })

  it('a cabin decision reply delivered as wake+ephemeral counts as the model-selection answer', async () => {
    script.push([successResult('先确认模型。')], [successResult('开始跑 MoA。')])
    await (await chat('/moa 设计同步方案')).text()

    // cabin-decision-service.injectDecisionMessage：消息先落库，再 wake+ephemeral 叫醒作者会话
    const res = await app().request(`/api/agent/sessions/${SESSION}/chat`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({
        message: '[决策 · D4 接口治理 · ask_1] 三个全上（推荐）\n（逐字）三个全上（推荐）',
        wake: true,
        ephemeral: true,
      }),
    })
    await res.text()

    expect(providerCalls).toHaveLength(2)
    const second = providerCalls[1]
    expect(second.options?.mcpServers?.['octopus-moa']).toBeTruthy()
    expect(second.prompt).toContain('这是用户对模型选择的回答')
    expect(moaState.get(SESSION)?.userTurns).toBe(1)
  })

  it('--models >= 2 confirms the model set up-front', async () => {
    script.push([successResult('直接开跑。')])
    await (await chat('/moa --models=miyuanai/deepseek-v4-flash,miyuanai/qwen3.8-flash 设计同步方案')).text()

    const pending = moaState.get(SESSION)
    expect(pending?.models).toEqual(['miyuanai/deepseek-v4-flash', 'miyuanai/qwen3.8-flash'])
    expect(pending?.modelsConfirmed).toBe(true)
    expect(providerCalls[0].prompt).toContain('用户已在命令里指定模型')
  })

  it('naming >= 2 candidate models in the topic confirms the model set', async () => {
    script.push([successResult('开跑。')])
    await (await chat('/moa 用 deepseek-v4-flash 和 qwen3.8-flash 各做一版')).text()
    expect(moaState.get(SESSION)?.modelsConfirmed).toBe(true)
  })
})
