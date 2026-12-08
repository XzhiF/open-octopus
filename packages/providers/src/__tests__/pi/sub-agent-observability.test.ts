/**
 * `delegate_to_*` 可观测性 / 超时 / 中断回归（2026-12-08，P0）。
 *
 * 改造前的三条真实缺陷（都会被这个文件锁住）：
 *   ① 子代理过程对宿主完全不可见 —— provider 从不发 `subagent` chunk；
 *   ② `execute` 收到了 `signal` 却没用 —— 主轮中断后子会话还在烧 token；
 *   ③ 没有超时 —— 子代理挂住等于整轮永久阻塞。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  prompt: null as null | (() => Promise<void>),
  eventCb: null as null | ((e: any) => void),
  abortCalls: 0,
  disposeCalls: 0,
  unsubCalls: 0,
  messages: [{ role: 'assistant', content: [{ type: 'text', text: '子代理最终汇报' }] }] as any[],
}))

vi.mock('../../pi/pi-sdk-adapter', () => ({
  createSession: async () => ({
    session: {
      subscribe: (cb: (e: any) => void) => {
        h.eventCb = cb
        return () => {
          h.unsubCalls += 1
          h.eventCb = null
        }
      },
      agent: { state: { get messages() { return h.messages } } },
      setModel: async () => {},
      setThinkingLevel: () => {},
      abort: () => { h.abortCalls += 1 },
      dispose: () => { h.disposeCalls += 1 },
    },
    sessionId: 'sess-sub-1',
    modelRegistry: { find: () => undefined, getAll: () => [] },
  }),
  promptSession: () => (h.prompt ? h.prompt() : Promise.resolve()),
  // 步数闸（maxSteps）在 runSubAgent 内部订阅事件；这个 mock 里不发事件，
  // 所以只需返回一个 unsub。
  subscribeEvents: () => () => {},
  abortSession: () => { h.abortCalls += 1 },
  disposeSession: () => { h.disposeCalls += 1 },
}))

vi.mock('../../pi/security', () => ({ buildSessionEnv: () => ({}) }))
vi.mock('../../pi/extensions/octopus-hooks', () => ({ createOctopusHooks: () => () => {} }))
vi.mock('../../pi/model-resolver', () => ({ resolveModel: () => undefined }))

const { runSubAgent } = await import('../../pi/extensions/sub-agent-tool')
import type { OctopusAgentDef } from '../../types'
import type { SubagentEvent } from '../../types'

const DEF: OctopusAgentDef = { description: '研究助手', prompt: 'You are a researcher.' }

/**
 * 旧 `toSubAgentTool` 已删除（2026-12-08：生产路径是单个 `Task`）。
 * 这些回归测的是 **运行内核**（观测 / 超时 / 中断 / depth），与外壳无关，
 * 所以直接打 `runSubAgent` —— 比当时经旧工具绕一圈更贴近生产。
 */
function toSubAgentTool(
  name: string,
  def: OctopusAgentDef,
  cwd: string,
  opts: { emit?: (e: SubagentEvent) => void } & Record<string, any> = {},
) {
  return {
    execute: (id: string, args: { task: string }, signal?: any) =>
      runSubAgent(id, name, def, args?.task ?? '', cwd, opts, signal),
  }
}

beforeEach(() => {
  h.prompt = null
  h.eventCb = null
  h.abortCalls = 0
  h.disposeCalls = 0
  h.unsubCalls = 0
  h.messages = [{ role: 'assistant', content: [{ type: 'text', text: '子代理最终汇报' }] }]
})

describe('子代理可观测性（原 delegate_to_*，现 Task）', () => {
  it('completed 事件带真实 token 用量（2026-12-08 P2 归集）', async () => {
    // pi 子会话的 usage 在每条 message 上（provider 用同一个 sumUsage 汇总）。
    h.messages = [
      { role: 'user', content: [{ type: 'text', text: '查' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '子代理最终汇报' }],
        usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 10 },
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '补充' }],
        usage: { input: 30, output: 5, cacheRead: 200, cacheWrite: 0 },
      },
    ]
    const events: SubagentEvent[] = []
    const tool = toSubAgentTool('researcher', DEF, '/tmp/ws', { emit: (e: SubagentEvent) => events.push(e) })
    await tool.execute('call-usage', { task: '查' })

    const done = events.find((e) => e.phase === 'completed')
    expect(done?.usage).toEqual({ input: 130, output: 55, cacheRead: 220, cacheWrite: 10 })
  })

  it('正常一轮：started → 过程日志 → completed(completed)，最终文本作为 tool result 返回', async () => {
    const events: SubagentEvent[] = []
    h.prompt = async () => {
      h.eventCb?.({ type: 'tool_execution_start', toolName: 'Read', toolCallId: 't1', args: { path: 'a.ts' } })
      h.eventCb?.({ type: 'tool_execution_end', toolCallId: 't1', result: 'file body' })
    }

    const tool = toSubAgentTool('researcher', DEF, '/tmp/ws', { emit: (e) => events.push(e) })
    const result = await tool.execute('call-abc', { task: '查一下鉴权代码' })

    expect(events[0]).toMatchObject({ id: 'call-abc', agentType: 'researcher', phase: 'started', prompt: '查一下鉴权代码' })
    expect(events.some((e) => e.phase === 'log')).toBe(true)
    expect(events.at(-1)).toMatchObject({
      phase: 'completed',
      status: 'completed',
      summary: '子代理最终汇报',
      toolUses: 1,
    })
    expect(result.content[0].text).toBe('子代理最终汇报')
    // 事件 id 稳定 = 主 Agent 的 toolCallId，重放不会多一行
    expect(events.every((e) => e.id === 'call-abc')).toBe(true)
    // 收尾顺序：先断订阅再销毁会话
    expect(h.unsubCalls).toBe(1)
    expect(h.disposeCalls).toBe(1)
  })

  it('不传 emit 时保持旧的黑盒行为（不炸、仍返回文本）', async () => {
    const tool = toSubAgentTool('researcher', DEF, '/tmp/ws')
    const result = await tool.execute('call-noemit', { task: '看看' })
    expect(result.content[0].text).toBe('子代理最终汇报')
  })

  it('子代理执行抛错：返回结构化失败文本 + completed(failed)，不让异常漏给模型', async () => {
    const events: SubagentEvent[] = []
    h.prompt = async () => { throw new Error('模型网关 500') }

    const tool = toSubAgentTool('researcher', DEF, '/tmp/ws', { emit: (e) => events.push(e) })
    const result = await tool.execute('call-err', { task: '查' })

    expect(result.content[0].text).toContain('failed')
    expect(result.content[0].text).toContain('模型网关 500')
    expect(events.at(-1)).toMatchObject({ phase: 'completed', status: 'failed' })
  })

  it('超时：到点 abort 子会话并标 failed —— 不能永久阻塞整轮', async () => {
    const events: SubagentEvent[] = []
    h.prompt = () => new Promise<void>(() => { /* 永不 resolve：模拟卡死 */ })

    const tool = toSubAgentTool('researcher', DEF, '/tmp/ws', {
      timeoutMs: 40,
      emit: (e) => events.push(e),
    })
    const result = await tool.execute('call-timeout', { task: '卡住' })

    expect(h.abortCalls).toBeGreaterThanOrEqual(1)
    expect(result.content[0].text).toContain('timed out')
    expect(events.at(-1)).toMatchObject({ phase: 'completed', status: 'failed' })
  })

  it('主轮中断：signal abort → 子会话一起中止，标 killed', async () => {
    const events: SubagentEvent[] = []
    h.prompt = () => new Promise<void>(() => { /* 挂住等中断 */ })
    const controller = new AbortController()

    const tool = toSubAgentTool('researcher', DEF, '/tmp/ws', { emit: (e) => events.push(e) })
    const pending = tool.execute('call-abort', { task: '长任务' }, controller.signal)
    setTimeout(() => controller.abort(), 20)
    const result = await pending

    expect(h.abortCalls).toBeGreaterThanOrEqual(1)
    expect(result.content[0].text).toContain('aborted')
    expect(events.at(-1)).toMatchObject({ phase: 'completed', status: 'killed' })
  })

  it('已被中断的调用不再启动子会话', async () => {
    const controller = new AbortController()
    controller.abort()
    const tool = toSubAgentTool('researcher', DEF, '/tmp/ws', { emit: () => {} })
    const result = await tool.execute('call-preabort', { task: 'x' }, controller.signal)
    expect(result.content[0].text).toContain('aborted before start')
    expect(h.disposeCalls).toBe(0)
  })

  it('嵌套深度超限时给出祖先链，不再暴露实现细节', async () => {
    const tool = toSubAgentTool('worker', DEF, '/tmp/ws', { chain: ['scout'], maxDepth: 1 })
    const result = await tool.execute('call-nest', { task: 'x' })
    expect(result.content[0].text).toContain('Sub-agent nesting depth exceeded (max=1)')
    expect(result.content[0].text).toContain('scout → worker')
  })
})
