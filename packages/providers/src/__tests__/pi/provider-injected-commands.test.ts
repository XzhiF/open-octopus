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
    compact: vi.fn(async () => ({ tokensBefore: 1000, estimatedTokensAfter: 200 })),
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
    ).toContain('已压缩上下文：1000 → 200 tokens')
  })
})
