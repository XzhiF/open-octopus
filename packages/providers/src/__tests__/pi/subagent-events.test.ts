/**
 * 子代理事件观察者（`subagent-events.ts`）单测。
 *
 * 锁住的是「pi 子会话事件 → 与 claude 同形的 SubagentEvent」这条映射：
 * 作业坞子代理面板只认这个形状，映射错了就整个观测面失效（而且不会报错，
 * 只会静默空白 —— 所以必须有测试兜）。
 */
import { describe, it, expect } from 'vitest'
import { createSubagentObserver } from '../../pi/subagent-events'
import type { SubagentEvent } from '../../types'

function fakeSession() {
  let cb: ((event: any) => void) | null = null
  let unsubscribed = false
  const session = {
    subscribe: (fn: (event: any) => void) => {
      cb = fn
      return () => {
        unsubscribed = true
        cb = null
      }
    },
  }
  return {
    session,
    emitEvent: (event: any) => cb?.(event),
    isUnsubscribed: () => unsubscribed,
  }
}

describe('createSubagentObserver', () => {
  it('运行中的 progress 带实时累计 token（用户：边跑边看输入/输出/缓存）', () => {
    const events: SubagentEvent[] = []
    const { session, emitEvent } = fakeSession()
    createSubagentObserver(
      session,
      { id: 'call-u', agentType: 'scout', description: 'x', prompt: 'go' },
      (e) => events.push(e),
    )
    events.length = 0

    // 子会话每轮结束都会给一条 message_end，usage 在 message.usage 上（pi 结构）。
    emitEvent({
      type: 'message_end',
      message: { role: 'assistant', usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 5 } },
    })
    emitEvent({
      type: 'message_end',
      message: { role: 'assistant', usage: { input: 50, output: 10, cacheRead: 200, cacheWrite: 5 } },
    })

    const progress = events.filter((e) => e.phase === 'progress')
    expect(progress.length).toBeGreaterThanOrEqual(2)
    // 是**累计**，不是最后一次：150 / 30 / 500 / 10
    expect(progress.at(-1)?.usage).toEqual({ input: 150, output: 30, cacheRead: 500, cacheWrite: 10 })
  })
  it('第一帧就是 started，且带上 agent 身份与 prompt', () => {
    const events: SubagentEvent[] = []
    const { session } = fakeSession()
    createSubagentObserver(
      session,
      { id: 'call-1', agentType: 'scout', description: 'Fast recon', prompt: 'find auth code' },
      (e) => events.push(e),
    )

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      id: 'call-1',
      agentType: 'scout',
      description: 'Fast recon',
      prompt: 'find auth code',
      phase: 'started',
      status: 'running',
    })
  })

  it('tool_execution_start/end 映射成 tool_use / tool_result 日志块 + progress', () => {
    const events: SubagentEvent[] = []
    const { session, emitEvent } = fakeSession()
    createSubagentObserver(session, { id: 'call-2', agentType: 'worker' }, (e) => events.push(e))

    emitEvent({ type: 'tool_execution_start', toolName: 'read', toolCallId: 't1', args: { path: 'a.ts' } })
    emitEvent({ type: 'tool_execution_end', toolCallId: 't1', result: { content: [{ type: 'text', text: 'file body' }] } })

    const logs = events.filter((e) => e.phase === 'log')
    expect(logs.flatMap((l) => l.blocks ?? [])).toEqual([
      expect.objectContaining({ kind: 'tool_use', toolName: 'Read', toolUseId: 't1' }),
      expect.objectContaining({ kind: 'tool_result', toolUseId: 't1', content: 'file body', isError: false }),
    ])
    const progress = events.filter((e) => e.phase === 'progress')
    expect(progress.length).toBeGreaterThanOrEqual(2)
    expect(progress.at(-1)).toMatchObject({ toolUses: 1, lastToolName: 'Read', status: 'running' })
  })

  it('文本增量攒批，flush() 强制吐出 thinking + text', () => {
    const events: SubagentEvent[] = []
    const { session, emitEvent } = fakeSession()
    const observer = createSubagentObserver(
      session,
      { id: 'call-3', agentType: 'worker' },
      (e) => events.push(e),
    )

    emitEvent({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '想一想' } })
    emitEvent({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '结论是' } })
    observer.flush()

    const blocks = events.filter((e) => e.phase === 'log').flatMap((e) => e.blocks ?? [])
    expect(blocks).toEqual([
      { kind: 'thinking', text: '想一想' },
      { kind: 'text', text: '结论是' },
    ])
  })

  it('超长 tool_result 被截断并标注', () => {
    const events: SubagentEvent[] = []
    const { session, emitEvent } = fakeSession()
    createSubagentObserver(session, { id: 'call-4', agentType: 'worker' }, (e) => events.push(e), )

    emitEvent({ type: 'tool_execution_end', toolCallId: 't9', result: 'x'.repeat(5000) })

    const result = events
      .filter((e) => e.phase === 'log')
      .flatMap((e) => e.blocks ?? [])
      .find((b) => b.kind === 'tool_result')
    expect(result?.content?.endsWith('…（已截断）')).toBe(true)
    expect(result?.content?.length).toBeLessThan(5_000)
  })

  it('unsubscribe 之后不再发事件（避免 dispose 后打到已释放会话）', () => {
    const events: SubagentEvent[] = []
    const { session, emitEvent } = fakeSession()
    const observer = createSubagentObserver(session, { id: 'call-5', agentType: 'worker' }, (e) => events.push(e))

    observer.unsubscribe()
    emitEvent({ type: 'agent_end' })

    expect(events).toHaveLength(1) // 只有 started
  })

  it('session 没有 subscribe（SDK 变动）时退化成只发 started，不抛错', () => {
    const events: SubagentEvent[] = []
    const observer = createSubagentObserver({}, { id: 'call-6', agentType: 'worker' }, (e) => events.push(e))
    expect(events).toHaveLength(1)
    expect(() => observer.stats()).not.toThrow()
  })

  it('emit 抛错被吞掉 —— 观测面坏了不能影响子代理本身', () => {
    const { session, emitEvent } = fakeSession()
    createSubagentObserver(session, { id: 'call-7', agentType: 'worker' }, () => {
      throw new Error('db down')
    })
    expect(() => emitEvent({ type: 'tool_execution_start', toolName: 'Bash', toolCallId: 't1' })).not.toThrow()
  })
})
