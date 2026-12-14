// packages/providers/src/__tests__/claude-idle-watchdog.test.ts
//
// P0-2 契约（2026-11-01）：provider 的 SDK 迭代必须有空闲看门狗。
//   - 首个事件不来 / 中途长时间无事件 → 产出结构化 `{type:'error',code:'IDLE_TIMEOUT'}`
//     并结束生成器（而不是静默挂住整条聊天流）；
//   - 用户主动 abort 仍走原有中断路径，不得被误报成 IDLE_TIMEOUT；
//   - 正常流的行为不变。
//
// mock 的是 SDK 的 query()，provider 的转换/看门狗是真实代码。

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { MessageChunk, SendQueryOptions } from '../types'
import { ClaudeSDKProvider } from '../claude/provider'

let mockQuery: ReturnType<typeof vi.fn>
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
}))

const CTX = {
  categories: [],
  totalTokens: 0,
  maxTokens: 200_000,
  rawMaxTokens: 200_000,
  percentage: 0,
  model: 'test-model',
}

function makeQuery(gen: AsyncGenerator<unknown>) {
  const q = gen as AsyncGenerator<unknown> & {
    interrupt: () => Promise<void>
    getContextUsage: () => Promise<unknown>
  }
  q.interrupt = async () => {}
  q.getContextUsage = async () => CTX
  return q
}

async function drain(gen: AsyncGenerator<MessageChunk>): Promise<MessageChunk[]> {
  const out: MessageChunk[] = []
  for await (const c of gen) out.push(c)
  return out
}

beforeEach(() => {
  mockQuery = vi.fn()
})

describe('ClaudeSDKProvider idle watchdog', () => {
  it('mid-stream silence yields IDLE_TIMEOUT and ends the generator', async () => {
    mockQuery.mockImplementation(() => makeQuery((async function* () {
      yield {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'm-1', model: 'test-model' } },
      }
      // Wedged SDK: never produces another event, never throws.
      await new Promise(() => {})
    })()))

    const provider = new ClaudeSDKProvider()
    const chunks = await drain(provider.sendQuery('hi', '/tmp', undefined, {
      firstEventTimeoutMs: 500,
      streamIdleTimeoutMs: 30,
    }))

    const last = chunks.at(-1)
    expect(last?.type).toBe('error')
    if (last?.type === 'error') {
      expect(last.code).toBe('IDLE_TIMEOUT')
      expect(last.message).toContain('30ms')
    }
  })

  it('no first event within the budget yields IDLE_TIMEOUT (subprocess never started)', async () => {
    mockQuery.mockImplementation(() => makeQuery((async function* () {
      await new Promise(() => {})
    })()))

    const provider = new ClaudeSDKProvider()
    const chunks = await drain(provider.sendQuery('hi', '/tmp', undefined, {
      firstEventTimeoutMs: 30,
      streamIdleTimeoutMs: 5_000,
    }))

    expect(chunks).toHaveLength(1)
    expect(chunks[0].type).toBe('error')
    if (chunks[0].type === 'error') {
      expect(chunks[0].code).toBe('IDLE_TIMEOUT')
      expect(chunks[0].message).toContain('30ms')
    }
  })

  it('a user abort is not misreported as IDLE_TIMEOUT', async () => {
    mockQuery.mockImplementation(({ options }: { options?: { abortController?: AbortController } }) =>
      makeQuery((async function* () {
        const signal = options?.abortController?.signal
        await new Promise<void>((resolve) => {
          if (signal?.aborted) { resolve(); return }
          signal?.addEventListener('abort', () => resolve(), { once: true })
        })
      })()))

    const provider = new ClaudeSDKProvider()
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 10)

    const chunks = await drain(provider.sendQuery('hi', '/tmp', undefined, {
      abortSignal: ac.signal,
      firstEventTimeoutMs: 5_000,
      streamIdleTimeoutMs: 5_000,
    } satisfies SendQueryOptions))

    expect(chunks.some((c) => c.type === 'error' && c.code === 'IDLE_TIMEOUT')).toBe(false)
  })

  it('normal streams are unaffected by the watchdog', async () => {
    mockQuery.mockImplementation(() => makeQuery((async function* () {
      yield {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'm-1', model: 'test-model' } },
      }
      yield {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        },
      }
      yield {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'hello' },
        },
      }
      yield {
        type: 'result',
        subtype: 'success',
        session_id: 's-1',
        usage: { input_tokens: 1, output_tokens: 1 },
      }
    })()))

    const provider = new ClaudeSDKProvider()
    const chunks = await drain(provider.sendQuery('hi', '/tmp', undefined, {
      firstEventTimeoutMs: 1_000,
      streamIdleTimeoutMs: 1_000,
    }))

    expect(chunks.some((c) => c.type === 'error')).toBe(false)
    expect(chunks.map((c) => c.type)).toContain('text_delta')
    expect(chunks.at(-1)?.type).toBe('result')
  })

  // 2026-11-04：后台任务在跑时的静默不是死流（Maven/docker 构建可能几分钟）。
  // 看门狗预算按「有后台任务 → backgroundWaitTimeoutMs」动态切换。
  it('后台任务等待期间不触发普通静默预算', async () => {
    mockQuery.mockImplementation(() => makeQuery((async function* () {
      yield {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'bg-1', task_type: 'local_bash', description: 'mvn build' }],
      }
      yield {
        type: 'result', subtype: 'success', session_id: 's-1', num_turns: 1,
        result: '构建中', usage: { input_tokens: 1, output_tokens: 1 },
      }
      // 远超 30ms 的普通预算，但在后台等待预算之内
      await new Promise((resolve) => setTimeout(resolve, 120))
      yield { type: 'system', subtype: 'background_tasks_changed', tasks: [] }
      yield {
        type: 'result', subtype: 'success', session_id: 's-1', num_turns: 1,
        result: '构建完成', usage: { input_tokens: 2, output_tokens: 2 },
      }
    })()))

    const provider = new ClaudeSDKProvider()
    const chunks = await drain(provider.sendQuery('hi', '/tmp', undefined, {
      interruptible: true,
      awaitBackgroundTasks: true,
      firstEventTimeoutMs: 1_000,
      streamIdleTimeoutMs: 30,
      backgroundWaitTimeoutMs: 2_000,
    }))

    expect(chunks.some((c) => c.type === 'error' && c.code === 'IDLE_TIMEOUT')).toBe(false)
    expect(chunks.filter((c) => c.type === 'result')).toHaveLength(2)
  })

  it('后台等待也有上限：超过 backgroundWaitTimeoutMs 仍报 IDLE_TIMEOUT', async () => {
    mockQuery.mockImplementation(() => makeQuery((async function* () {
      yield {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'bg-1', task_type: 'local_bash', description: 'mvn build' }],
      }
      yield {
        type: 'result', subtype: 'success', session_id: 's-1', num_turns: 1,
        result: '构建中', usage: { input_tokens: 1, output_tokens: 1 },
      }
      await new Promise(() => {})
    })()))

    const provider = new ClaudeSDKProvider()
    const chunks = await drain(provider.sendQuery('hi', '/tmp', undefined, {
      interruptible: true,
      awaitBackgroundTasks: true,
      firstEventTimeoutMs: 1_000,
      streamIdleTimeoutMs: 20,
      backgroundWaitTimeoutMs: 40,
    }))

    const last = chunks.at(-1)
    expect(last?.type).toBe('error')
    if (last?.type === 'error') {
      expect(last.code).toBe('IDLE_TIMEOUT')
      expect(last.message).toContain('40ms')
    }
  })

  // 2026-12-14 用户事故：前台 `git push` / `sleep 420` 跑了 300s 没有事件，
  // 看门狗把它当成死流 abort —— 连带杀掉还在跑的后台任务。工具执行期间的
  // 静默必须按工具预算放行（Bash 自报 timeout + 宽限）。
  it('前台工具执行期间的静默按工具预算放行', async () => {
    mockQuery.mockImplementation(({ options }: any) => makeQuery((async function* () {
      yield {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'm-1', model: 'test-model' } },
      }
      const pre = options.hooks.PreToolUse[0].hooks[0]
      const post = options.hooks.PostToolUse[0].hooks[0]
      await pre({
        tool_name: 'Bash',
        tool_input: { command: 'git push origin main', timeout: 600_000 },
        tool_use_id: 't-1',
      })
      // 远超 streamIdleTimeoutMs(40ms)，但远小于工具预算
      await new Promise((resolve) => setTimeout(resolve, 200))
      await post({ tool_name: 'Bash', tool_use_id: 't-1', tool_response: 'done' })
      yield {
        type: 'result', subtype: 'success', session_id: 's-1',
        usage: { input_tokens: 1, output_tokens: 1 },
      }
    })()))

    const provider = new ClaudeSDKProvider()
    const chunks = await drain(provider.sendQuery('hi', '/tmp', undefined, {
      firstEventTimeoutMs: 1_000,
      streamIdleTimeoutMs: 40,
    }))

    expect(chunks.some((c) => c.type === 'error' && c.code === 'IDLE_TIMEOUT')).toBe(false)
    expect(chunks.at(-1)?.type).toBe('result')
  })

  it('工具结束后预算收回：继续静默仍按普通预算判死', async () => {
    mockQuery.mockImplementation(({ options }: any) => makeQuery((async function* () {
      yield {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'm-1', model: 'test-model' } },
      }
      const pre = options.hooks.PreToolUse[0].hooks[0]
      const post = options.hooks.PostToolUse[0].hooks[0]
      await pre({ tool_name: 'Bash', tool_input: { command: 'echo ok' }, tool_use_id: 't-2' })
      await post({ tool_name: 'Bash', tool_use_id: 't-2', tool_response: 'ok' })
      // 工具结束后还有一个事件（真实流里就是 tool_result）—— 下一个 demand
      // 必须回到普通预算，不能在工具预算上继续挂 15min。
      yield { type: 'stream_event', event: { type: 'message_stop' } }
      await new Promise(() => {})
    })()))

    const provider = new ClaudeSDKProvider()
    const chunks = await drain(provider.sendQuery('hi', '/tmp', undefined, {
      firstEventTimeoutMs: 1_000,
      streamIdleTimeoutMs: 40,
    }))

    const last = chunks.at(-1)
    expect(last?.type).toBe('error')
    if (last?.type === 'error') {
      expect(last.code).toBe('IDLE_TIMEOUT')
      expect(last.message).toContain('40ms')
    }
  })
})
