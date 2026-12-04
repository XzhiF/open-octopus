import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PiAgentProvider } from '../../pi/provider'
import * as PiSdk from '../../pi/pi-sdk-adapter'

// 2026-12-04 用户实机：pi 会话 `/compact` 之后该轮是「已完成 1 步 / 工具 0 /
// 思考 0」，账本零行 —— 但压缩摘要是真金白银的一次 LLM 调用（整段历史当 input）。
//
// pi 的 `CompactionResult.usage` 就是这次调用的实测用量（SDK 注释原文：
// "Usage from the LLM call(s) that generated this summary"）。它随
// `compaction_end` 事件发出，provider 必须把它挂到该轮 result 上，记账链路
// （result.usage → recordProviderResultUsage → llm_calls）才会有一行。

const USAGE = {
  input: 270_367,
  output: 6_776,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 277_143,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

const h = vi.hoisted(() => {
  const state: { emit: ((event: any) => void) | null } = { emit: null }
  const session = {
    setModel: vi.fn(async () => {}),
    compact: vi.fn(async () => ({})),
    sendUserMessage: vi.fn(async () => {}),
    isStreaming: false,
    dispose: vi.fn(),
  }
  return { state, session }
})

vi.mock('../../pi/pi-sdk-adapter', () => ({
  createSession: vi.fn(async () => ({
    session: h.session,
    sessionId: 'pi-sess-1',
    modelRegistry: {},
    resourceLoader: {},
  })),
  findSession: vi.fn(async () => null),
  subscribeEvents: vi.fn((_session: unknown, cb: (event: any) => void) => {
    h.state.emit = cb
    return () => { h.state.emit = null }
  }),
  promptSession: vi.fn(async () => {}),
  abortSession: vi.fn(),
  getEntryCount: vi.fn(() => 5),
  recordUserMessageCheckpoint: vi.fn(),
  listSlashCommands: vi.fn(() => ['clear', 'compact']),
  getContextUsageRaw: vi.fn(() => undefined),
  getContextBreakdown: vi.fn(() => undefined),
  ensureCustomProvidersRegistered: vi.fn(),
}))

/** 让 session.compact 像真 pi 一样先发 compaction_start/end，再返回结果。 */
function stubCompact(result: Record<string, unknown>): void {
  h.session.compact.mockImplementation(async () => {
    h.state.emit?.({ type: 'compaction_start', reason: 'manual' })
    h.state.emit?.({ type: 'compaction_end', reason: 'manual', aborted: false, result })
    return result
  })
}

async function runCompact(): Promise<any[]> {
  const provider = new PiAgentProvider()
  const chunks: any[] = []
  for await (const chunk of provider.sendQuery('/compact', '/tmp/pi-ws', undefined, {})) {
    chunks.push(chunk)
  }
  return chunks
}

describe('Pi provider · /compact 的 token 账', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.state.emit = null
    vi.mocked(PiSdk.getEntryCount).mockReturnValue(5)
  })

  it('压缩调用的实测 usage 挂到该轮 result 上（账本才有这一行）', async () => {
    stubCompact({
      summary: '摘要',
      firstKeptEntryId: 'e1',
      tokensBefore: 504_200,
      estimatedTokensAfter: 50_500,
      usage: USAGE,
    })

    const chunks = await runCompact()
    const result = chunks.find((c) => c.type === 'result')

    expect(result).toBeTruthy()
    expect(result.usage).toMatchObject({ inputTokens: 270_367, outputTokens: 6_776 })
    expect(result.modelUsages?.[0]).toMatchObject({ inputTokens: 270_367, outputTokens: 6_776 })
    // 回执照旧在
    expect(
      chunks.filter((c) => c.type === 'local_command_output').map((c) => c.content).join(''),
    ).toContain('上下文已压缩：504.2K → 50.5K tokens')
  })

  it('同一次压缩不会被记两遍（事件 + 返回值只入账一次）', async () => {
    stubCompact({
      summary: '摘要',
      firstKeptEntryId: 'e1',
      tokensBefore: 504_200,
      estimatedTokensAfter: 50_500,
      usage: USAGE,
    })

    const chunks = await runCompact()
    const result = chunks.find((c) => c.type === 'result')
    // 事件里 add 一次就够；若 compactSession 也 add，这里会是 2 倍
    expect(result.usage.inputTokens).toBe(270_367)
  })

  it('provider 不报 usage 时不造数（C2：宁可未定价，不静默猜）', async () => {
    stubCompact({ summary: '摘要', firstKeptEntryId: 'e1', tokensBefore: 1000 })

    const chunks = await runCompact()
    const result = chunks.find((c) => c.type === 'result')

    expect(result).toBeTruthy()
    expect(result.usage).toBeUndefined()
    expect(result.costUsd).toBeUndefined()
  })

  it('压缩失败时 result 也不带 usage（失败那轮没有成功调用）', async () => {
    h.session.compact.mockImplementation(async () => {
      h.state.emit?.({ type: 'compaction_end', reason: 'manual', aborted: true, result: undefined })
      throw new Error('nothing to compact')
    })

    const chunks = await runCompact()
    const result = chunks.find((c) => c.type === 'result')

    expect(
      chunks.filter((c) => c.type === 'local_command_output').map((c) => c.content).join(''),
    ).toContain('上下文太小')
    expect(result.usage).toBeUndefined()
  })
})
