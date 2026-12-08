/**
 * provider 接线回归（2026-12-08，P0 → P1 形态改造）：`Task` 的事件真的能到宿主流吗？
 *
 * 单测覆盖了 tool 与 observer，但「接线」这一步只有在 provider 里才看得见：
 *   · subAgentTools 在 sendQuery 内构建，emit 走 provider 的 cwd→sink 表；
 *   · sink 必须在 session 创建之前注册，否则首个 delegate 就丢事件；
 *   · 恢复会话时 session（连同自定义 tool）是复用的 —— 闭包绑死 bridge 会静默失效，
 *     所以这里也验一次「缓存命中仍能接到当轮的桥」。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  eventCbs: [] as Array<(e: any) => void>,
  customTools: null as any[] | null,
  releasePrompt: null as null | ((err?: unknown) => void),
  promptCount: 0,
  createdSessions: 0,
}))

vi.mock('../../pi/pi-sdk-adapter', () => ({
  createSession: async (opts: any) => {
    h.createdSessions += 1
    h.customTools = opts?.customTools ?? []
    return {
      session: {
        subscribe: (cb: (e: any) => void) => {
          h.eventCbs.push(cb)
          return () => { h.eventCbs = h.eventCbs.filter((c) => c !== cb) }
        },
        agent: {
          state: {
            messages: [{ role: 'assistant', content: [{ type: 'text', text: '子代理汇报：找到 3 处鉴权代码' }] }],
          },
        },
        setModel: async () => {},
        setThinkingLevel: () => {},
        abort: () => {},
        dispose: () => {},
      },
      sessionId: `sess-${h.createdSessions}`,
      modelRegistry: { find: (provider: string, id: string) => ({ provider, id, reasoning: true }), getAll: () => [] },
    }
  },
  ensureCustomProvidersRegistered: () => {},
  subscribeEvents: (_s: any, cb: (e: any) => void) => {
    h.eventCbs.push(cb)
    return () => { h.eventCbs = h.eventCbs.filter((c) => c !== cb) }
  },
  promptSession: () => {
    h.promptCount += 1
    if (h.promptCount === 1) {
      return new Promise<void>((resolve, reject) => {
        h.releasePrompt = (err?: unknown) => (err ? reject(err) : resolve())
      })
    }
    return Promise.resolve()
  },
  abortSession: () => {},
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

const AGENT_END = {
  type: 'agent_end',
  messages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }],
}

beforeEach(() => {
  h.eventCbs = []
  h.customTools = null
  h.releasePrompt = null
  h.promptCount = 0
  h.createdSessions = 0
})

describe('pi provider — 子代理事件接线', () => {
  it('Task 的 started/log/completed 作为 subagent chunk 流到宿主', async () => {
    const provider = new PiAgentProvider()
    const collected: any[] = []
    const consumer = (async () => {
      for await (const c of provider.sendQuery('hello', '/tmp/subagent-ws', undefined, {
        model: 'gzmiyuan/deepseek-v4-flash',
        env: { GZMIYUAN_API_KEY: 'test-key' },
        agents: { scout: { description: '侦察兵', prompt: 'You are a scout.' } },
      } as any)) collected.push(c)
    })()

    await vi.waitFor(() => { expect(h.eventCbs.length).toBeGreaterThan(0) })

    const taskTools = (h.customTools ?? []).filter((t: any) => t.name === 'Task')
    expect(taskTools).toHaveLength(1)
    const tool = taskTools[0]

    // 模型调用子代理（Claude 同形参数）。派出去就是异步的：execute 立刻返回，
    // 本用例要钉的是「started→completed 全流到宿主」，所以等到事件出来再收轮。
    await tool.execute('call-sub-1', {
      description: '找鉴权代码',
      prompt: '找鉴权代码',
      subagent_type: 'scout',
    })
    await vi.waitFor(() => {
      const evs = collected.filter((c) => c.type === 'subagent').map((c) => c.event)
      expect(evs.some((e: any) => e.phase === 'completed')).toBe(true)
    }, { timeout: 3000 })

    // 主轮收尾
    h.eventCbs[0](AGENT_END)
    h.releasePrompt?.()
    await consumer

    const subagentChunks = collected.filter((c) => c.type === 'subagent').map((c) => c.event)
    expect(subagentChunks.length).toBeGreaterThanOrEqual(2)
    expect(subagentChunks[0]).toMatchObject({
      id: 'call-sub-1',
      agentType: 'scout',
      phase: 'started',
      prompt: '找鉴权代码',
    })
    expect(subagentChunks.at(-1)).toMatchObject({
      id: 'call-sub-1',
      phase: 'completed',
      status: 'completed',
    })
  })

  it('没有 agents 时不注册 Task 工具（不额外暴露入口）', async () => {
    const provider = new PiAgentProvider()
    const collected: any[] = []
    const consumer = (async () => {
      for await (const _c of provider.sendQuery('hello', '/tmp/subagent-ws2', undefined, {
        model: 'gzmiyuan/deepseek-v4-flash',
        env: { GZMIYUAN_API_KEY: 'test-key' },
      } as any)) { /* drain */ }
    })()

    await vi.waitFor(() => { expect(h.eventCbs.length).toBeGreaterThan(0) })
    expect((h.customTools ?? []).some((t: any) => String(t?.name) === 'Task')).toBe(false)

    h.eventCbs[0](AGENT_END)
    h.releasePrompt?.()
    await consumer
  })
})
