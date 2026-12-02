// packages/providers/src/__tests__/claude-rewind.test.ts
//
// /rewind 的 provider 侧契约：
//   1. 流式首条消息按 options.messageUuid 盖章（本地 messages.id → SDK user uuid）；
//   2. 后台等待期注入的消息同样可带 uuid；
//   3. forkProviderSessionAt 透传 dir / upToMessageId。

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ClaudeSDKProvider } from '../claude/provider'

let mockQuery: ReturnType<typeof vi.fn>
let mockFork: ReturnType<typeof vi.fn>

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  forkSession: (...args: unknown[]) => mockFork(...args),
}))

beforeEach(() => {
  mockQuery = vi.fn()
  mockFork = vi.fn(async () => ({ sessionId: 'sdk-fork' }))
})

/** 只取首条消息的 prompt 流（不等待注入）。 */
function firstOnlyPromptGenerator(captured: unknown[]) {
  return (async function* (prompt: AsyncIterable<unknown>) {
    const it = prompt[Symbol.asyncIterator]()
    captured.push((await it.next()).value)
    yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1', model: 'test-model' } } }
    yield { type: 'stream_event', event: { type: 'message_stop' } }
  })
}

function userPromptGenerator(captured: unknown[]) {
  return (async function* (prompt: AsyncIterable<unknown>) {
    const it = prompt[Symbol.asyncIterator]()
    captured.push((await it.next()).value)
    yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1', model: 'test-model' } } }
    const second = await it.next()
    if (!second.done) captured.push(second.value)
    yield { type: 'stream_event', event: { type: 'message_stop' } }
  })
}

describe('ClaudeSDKProvider /rewind checkpoints', () => {
  it('stamps the first streaming user message with messageUuid', async () => {
    const captured: unknown[] = []
    mockQuery.mockImplementation(({ prompt }: { prompt: AsyncIterable<unknown> }) => firstOnlyPromptGenerator(captured)(prompt))

    const provider = new ClaudeSDKProvider()
    for await (const _chunk of provider.sendQuery('hello', '/tmp', undefined, {
      interruptible: true,
      messageUuid: 'uuid-1',
    })) { /* drain */ }

    expect(captured[0]).toMatchObject({
      type: 'user',
      uuid: 'uuid-1',
      message: { role: 'user', content: 'hello' },
    })
  })

  it('omits uuid when no messageUuid is given', async () => {
    const captured: unknown[] = []
    mockQuery.mockImplementation(({ prompt }: { prompt: AsyncIterable<unknown> }) => firstOnlyPromptGenerator(captured)(prompt))

    const provider = new ClaudeSDKProvider()
    for await (const _chunk of provider.sendQuery('hello', '/tmp', undefined, { interruptible: true })) { /* drain */ }

    expect(captured[0]).toMatchObject({ type: 'user', message: { content: 'hello' } })
    expect((captured[0] as { uuid?: string }).uuid).toBeUndefined()
  })

  it('passes uuid through the input channel (inject)', async () => {
    const captured: unknown[] = []
    let push: ((text: string, uuid?: string) => boolean) | undefined
    mockQuery.mockImplementation(({ prompt }: { prompt: AsyncIterable<unknown> }) => userPromptGenerator(captured)(prompt))

    const provider = new ClaudeSDKProvider()
    const gen = provider.sendQuery('first', '/tmp', undefined, {
      interruptible: true,
      messageUuid: 'uuid-1',
      onInputChannel: (p) => { push = p },
    })

    await gen.next() // 首条已送进 prompt 流
    expect(push!('second', 'uuid-2')).toBe(true)
    await gen.next()

    expect(captured.map((m) => (m as { uuid?: string }).uuid)).toEqual(['uuid-1', 'uuid-2'])
  })

  it('forkProviderSessionAt delegates to forkSession with dir + upToMessageId', async () => {
    const provider = new ClaudeSDKProvider()
    const result = await provider.forkProviderSessionAt('sdk-old', '/tmp/project', 'uuid-target')

    expect(mockFork).toHaveBeenCalledWith('sdk-old', { dir: '/tmp/project', upToMessageId: 'uuid-target' })
    expect(result).toEqual({ sessionId: 'sdk-fork' })
  })
})
