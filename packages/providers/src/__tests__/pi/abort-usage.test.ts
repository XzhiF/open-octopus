/**
 * 中断落账回归（2026-12-07，用户报「pi provider 中断后拿不到 token / 没有计费」）。
 *
 * 链路事实（读 pi-agent-core agent-loop 源码 + claude 侧既有实现对出来）：
 *   · pi 的账走 message_end（usage → tokenAgg）→ turn_end → agent_end
 *   · result chunk（带 usage/costUsd）是 agent_end 经 mapper 产出的
 *   · agent-loop 被 abort 时**仍会走完**这条链（stopReason==='aborted' 也会 emit
 *     turn_end + agent_end 再 return）
 *   · 而 claude 侧早就为同一问题做了 q.interrupt() + INTERRUPT_DRAIN_MS=2000 排水
 *
 * 原实现 abort 时直接 bridge.end()，把这条链当场掐断 —— 于是这一轮已完成的模型调用
 * 的 usage 全部丢失。这里锁住修复后的行为：
 *   ① abort 后到达的 message_end / agent_end 必须仍然产出带 usage 的 result
 *   ② prompt 以 reject 收轮（agent_end 没走到）时，要补一笔只带账的 result，不能白跑
 *   ③ 已发过 result 的场景不得双计
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

let eventCb: ((e: any) => void) | null = null
let releasePrompt: ((err?: unknown) => void) | null = null
let abortCalls = 0

vi.mock('../../pi/pi-sdk-adapter', () => ({
  createSession: async () => ({
    session: { setThinkingLevel: () => {}, setModel: async () => {} },
    sessionId: 'sess-abort-1',
    modelRegistry: {
      find: (provider: string, id: string) => ({ provider, id, reasoning: true }),
      getAll: () => [],
    },
  }),
  ensureCustomProvidersRegistered: () => {},
  subscribeEvents: (_s: any, cb: any) => {
    eventCb = cb
    return () => { eventCb = null }
  },
  promptSession: () =>
    new Promise<void>((resolve, reject) => {
      releasePrompt = (err?: unknown) => (err ? reject(err) : resolve())
    }),
  abortSession: () => { abortCalls++ },
  getEntryCount: () => 0,
  recordUserMessageCheckpoint: () => {},
  findSession: async () => null,
  forkSessionAt: async () => null,
  disposeSession: () => {},
  getContextUsageRaw: () => undefined,
  getContextBreakdown: () => undefined,
  listSlashCommands: () => [],
}))

const { PiAgentProvider } = await import('../../pi/provider')

const MESSAGE_END = {
  type: 'message_end',
  message: {
    role: 'assistant',
    content: [{ type: 'text', text: 'partial answer' }],
    stopReason: 'aborted',
    usage: { input: 120, output: 34, cacheRead: 7, cacheWrite: 3 },
  },
}

const AGENT_END = {
  type: 'agent_end',
  messages: [{ role: 'assistant', content: [{ type: 'text', text: 'partial answer' }] }],
}

async function drain(gen: AsyncGenerator<any>) {
  const out: any[] = []
  for await (const chunk of gen) out.push(chunk)
  return out
}

function newProvider() {
  return new PiAgentProvider()
}

beforeEach(() => {
  eventCb = null
  releasePrompt = null
  abortCalls = 0
})

describe('pi provider — 中断仍然落账', () => {
  it('abort 后到达的 agent_end 仍产出带 usage 的 result（不提前掐流）', async () => {
    const provider = newProvider()
    const ac = new AbortController()
    const gen = provider.sendQuery('hello', '/tmp', undefined, {
      model: 'gzmiyuan/deepseek-v4-flash',
      abortSignal: ac.signal,
      env: { GZMIYUAN_API_KEY: 'test-key' },
    })

    const collected: any[] = []
    const consumer = (async () => { for await (const c of gen) collected.push(c) })()

    // 等 session 建好、事件订阅挂上
    await vi.waitFor(() => { expect(eventCb).not.toBeNull() })

    ac.abort()
    expect(abortCalls).toBe(1)

    // SDK 在 abort 之后照常把这一轮收尾（agent-loop 的真实行为）
    await vi.waitFor(() => { expect(eventCb).not.toBeNull() })
    eventCb!(MESSAGE_END)
    eventCb!(AGENT_END)
    releasePrompt!()
    await consumer

    const result = collected.find((c) => c.type === 'result')
    expect(result).toBeTruthy()
    expect(result.usage).toEqual({
      inputTokens: 120,
      outputTokens: 34,
      cacheReadTokens: 7,
      cacheCreationTokens: 3,
    })
  })

  it('prompt reject 收轮（agent_end 没走到）也要补一笔只带账的 result', async () => {
    const provider = newProvider()
    const ac = new AbortController()
    const gen = provider.sendQuery('hello', '/tmp', undefined, {
      model: 'gzmiyuan/deepseek-v4-flash',
      abortSignal: ac.signal,
      env: { GZMIYUAN_API_KEY: 'test-key' },
    })

    const collected: any[] = []
    const consumer = (async () => {
      try { for await (const c of gen) collected.push(c) } catch { /* 中断异常不应吞掉已产出的账 */ }
    })()

    await vi.waitFor(() => { expect(eventCb).not.toBeNull() })

    ac.abort()
    eventCb!(MESSAGE_END)          // usage 入账，但 agent_end 永不出现
    releasePrompt!(new Error('aborted mid-stream'))
    await consumer

    const result = collected.find((c) => c.type === 'result')
    expect(result).toBeTruthy()
    expect(result.usage.inputTokens).toBe(120)
    expect(result.usage.outputTokens).toBe(34)
  })

  it('已发过 result 时不重复补账（防双计）', async () => {
    const provider = newProvider()
    const ac = new AbortController()
    const gen = provider.sendQuery('hello', '/tmp', undefined, {
      model: 'gzmiyuan/deepseek-v4-flash',
      abortSignal: ac.signal,
      env: { GZMIYUAN_API_KEY: 'test-key' },
    })

    const collected: any[] = []
    const consumer = (async () => {
      try { for await (const c of gen) collected.push(c) } catch { /* noop */ }
    })()

    await vi.waitFor(() => { expect(eventCb).not.toBeNull() })

    eventCb!(MESSAGE_END)
    eventCb!(AGENT_END)            // 正常收轮 → 这里已经发过一个 result
    releasePrompt!(new Error('late failure'))
    await consumer

    const results = collected.filter((c) => c.type === 'result')
    expect(results).toHaveLength(1)
  })
})
