import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PiAgentProvider } from '../../pi/provider'
import * as PiSdk from '../../pi/pi-sdk-adapter'

// 2026-12-03 用户实机：后台等待期发的 /clear、/compact 被当成普通文本进了模型。
// 注入通道（/chat/inject → onInputChannel）不经过首轮 prompt 的本地命令拦截，
// 这里钉住：命令不交给模型，等本轮空闲后按正常口径执行并回执。

const h = vi.hoisted(() => {
  const state = {
    release: (() => {}) as () => void,
    gate: Promise.resolve(),
  }
  const session = {
    setModel: vi.fn(async () => {}),
    compact: vi.fn(async () => ({ tokensBefore: 504_200, estimatedTokensAfter: 50_500 })),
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
  subscribeEvents: vi.fn(() => () => {}),
  promptSession: vi.fn(async () => { await h.state.gate }),
  abortSession: vi.fn(),
  getEntryCount: vi.fn(() => 0),
  recordUserMessageCheckpoint: vi.fn(),
  listSlashCommands: vi.fn(() => []),
  getContextUsageRaw: vi.fn(() => undefined),
  getContextBreakdown: vi.fn(() => undefined),
  ensureCustomProvidersRegistered: vi.fn(),
}))

describe('Pi provider — injected local commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.state.gate = new Promise<void>((resolve) => { h.state.release = resolve })
    vi.mocked(PiSdk.getEntryCount).mockReturnValue(0)
  })

  it('/clear injected while the turn is parked resets context, never prompts the model', async () => {
    const provider = new PiAgentProvider()
    const chunks: any[] = []
    let pushInput: ((text: string, uuid?: string) => boolean) | undefined
    const consume = (async () => {
      for await (const chunk of provider.sendQuery('盯住构建', '/tmp/pi-ws', undefined, {
        onInputChannel: (fn) => { pushInput = fn },
      })) {
        chunks.push(chunk)
      }
    })()

    await vi.waitFor(() => expect(pushInput).toBeTypeOf('function'))
    expect(pushInput!('/clear', 'uuid-1')).toBe(true)
    h.state.release()
    await consume

    expect(h.session.sendUserMessage).not.toHaveBeenCalled()
    expect(chunks.some((c) => c.type === 'conversation_reset')).toBe(true)
    expect(
      chunks.filter((c) => c.type === 'local_command_output').map((c) => c.content).join(''),
    ).toContain('已清空上下文')
  })

  it('/compact injected while parked compacts with the given instructions', async () => {
    vi.mocked(PiSdk.getEntryCount).mockReturnValue(5)
    const provider = new PiAgentProvider()
    const chunks: any[] = []
    let pushInput: ((text: string, uuid?: string) => boolean) | undefined
    const consume = (async () => {
      for await (const chunk of provider.sendQuery('盯住构建', '/tmp/pi-ws', undefined, {
        onInputChannel: (fn) => { pushInput = fn },
      })) {
        chunks.push(chunk)
      }
    })()

    await vi.waitFor(() => expect(pushInput).toBeTypeOf('function'))
    expect(pushInput!('/compact 保留接口说明', 'uuid-2')).toBe(true)
    h.state.release()
    await consume

    expect(h.session.sendUserMessage).not.toHaveBeenCalled()
    expect(h.session.compact).toHaveBeenCalledWith('保留接口说明')
    expect(
      chunks.filter((c) => c.type === 'local_command_output').map((c) => c.content).join(''),
    ).toContain('上下文已压缩：504.2K → 50.5K tokens')
  })

  // 2026-12-04 用户实机：后台任务（dev server）常驻时发 /compact 没有任何回执 ——
  // 命令排队等 quiescence，而 quiescence 要求后台任务先结束，长驻任务等于永远不等。
  // 后台等待期模型本身是空闲的，/compact 应立即执行，不必等 shell 任务退出。
  it('/compact injected during background-wait runs while a background task is still alive', async () => {
    vi.mocked(PiSdk.getEntryCount).mockReturnValue(5)
    // Pi 压缩后拒绝给数：getContextUsage 返回 tokens:null，直到下一条 assistant usage。
    vi.mocked(PiSdk.getContextUsageRaw).mockReturnValue({ tokens: null, contextWindow: 200_000, percent: null })
    const provider = new PiAgentProvider()
    const bgTasks = (provider as any).bgTasks
    vi.spyOn(bgTasks, 'hasRunning').mockReturnValue(true)

    const chunks: any[] = []
    let pushInput: ((text: string, uuid?: string) => boolean) | undefined
    const ac = new AbortController()
    const consume = (async () => {
      for await (const chunk of provider.sendQuery('盯住构建', '/tmp/pi-ws', undefined, {
        onInputChannel: (fn) => { pushInput = fn },
        abortSignal: ac.signal,
      })) {
        chunks.push(chunk)
      }
    })()

    try {
      await vi.waitFor(() => expect(pushInput).toBeTypeOf('function'))
      h.state.release()
      // 等 settle 进入 quiescence 等待（后台任务在跑，流保持打开）。
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(pushInput!('/compact', 'uuid-3')).toBe(true)

      await vi.waitFor(() => expect(h.session.compact).toHaveBeenCalledTimes(1))
      expect(h.session.sendUserMessage).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(
        chunks.filter((c) => c.type === 'local_command_output').map((c) => c.content).join(''),
      ).toContain('上下文已压缩：504.2K → 50.5K tokens'))
      // ctx 角标：压缩后立即推新占用（不等下一轮 assistant 消息）。
      await vi.waitFor(() => expect(
        chunks.find((c) => c.type === 'context_usage')?.data?.totalTokens,
      ).toBe(50_500))
    } finally {
      ac.abort()
      await consume
    }
  })

  // 直接以新消息发 /compact（会话已空闲、但有后台任务在跑）：prompt 会被
  // provider 拦截执行，不进模型，立刻有回执。
  it('prompt-time /compact runs while a background task is still alive', async () => {
    vi.mocked(PiSdk.getEntryCount).mockReturnValue(5)
    // Pi 压缩后拒绝给数：getContextUsage 返回 tokens:null，直到下一条 assistant usage。
    vi.mocked(PiSdk.getContextUsageRaw).mockReturnValue({ tokens: null, contextWindow: 200_000, percent: null })
    const provider = new PiAgentProvider()
    vi.spyOn((provider as any).bgTasks, 'hasRunning').mockReturnValue(true)

    const chunks: any[] = []
    for await (const chunk of provider.sendQuery('/compact', '/tmp/pi-ws', undefined, {})) {
      chunks.push(chunk)
    }

    expect(PiSdk.promptSession).not.toHaveBeenCalled()
    expect(h.session.compact).toHaveBeenCalledWith(undefined)
    expect(
      chunks.filter((c) => c.type === 'local_command_output').map((c) => c.content).join(''),
    ).toContain('上下文已压缩：504.2K → 50.5K tokens')
    expect(chunks.find((c) => c.type === 'context_usage')?.data?.totalTokens).toBe(50_500)
    expect(chunks.some((c) => c.type === 'result')).toBe(true)
  })

  // 2026-12-04 用户实机（舱事项 IT-1）：压缩进行中再注入一条消息，pi SDK 会
  // 抛「Cannot submit a prompt while compaction is in progress」。那句抛错是
  // **异步**的 —— `onInputChannel` 早就同步返回了 true，宿主据此把用户消息
  // 落了库，于是这句话永远躺在转录里没人回，用户只能手打重发。
  // 现在：压缩/本地命令在跑时当场返回 false，宿主走 409 且不落库。
  it('compaction in progress rejects injected input synchronously (IT-1)', async () => {
    vi.mocked(PiSdk.getEntryCount).mockReturnValue(5)
    let releaseCompact: () => void = () => {}
    h.session.compact.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { releaseCompact = resolve })
      return { tokensBefore: 1_000, estimatedTokensAfter: 100 }
    })

    const provider = new PiAgentProvider()
    let pushInput: ((text: string, uuid?: string) => boolean) | undefined
    const chunks: any[] = []
    const ac = new AbortController()
    const consume = (async () => {
      for await (const chunk of provider.sendQuery('盯住构建', '/tmp/pi-ws', undefined, {
        onInputChannel: (fn) => { pushInput = fn },
        abortSignal: ac.signal,
      })) {
        chunks.push(chunk)
      }
    })()

    await vi.waitFor(() => expect(pushInput).toBeTypeOf('function'))
    h.state.release()

    // 注入 /compact → 开始压缩（卡住）
    expect(pushInput!('/compact', 'uuid-c')).toBe(true)
    await vi.waitFor(() => expect(h.session.compact).toHaveBeenCalled())

    // 压缩还在跑：普通消息必须被当场拒，绝不能落到 sendUserMessage
    expect(pushInput!('顺便问一句', 'uuid-d')).toBe(false)
    expect(h.session.sendUserMessage).not.toHaveBeenCalled()

    releaseCompact()
    ac.abort()
    await consume
  })
})
