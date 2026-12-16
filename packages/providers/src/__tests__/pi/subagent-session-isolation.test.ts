/**
 * 同一 cwd 多个会话并行的子代理事件隔离（2026-12-15 实机事故）。
 *
 * 舱里常同时开着多个会话（舱主对话 + 独立会话窗），共享同一个 workspace cwd。
 * 以前 subagentSink / 后台子代理表 / 按轮工具集都按 cwd 存：另一个会话开一轮
 * 覆盖出口、结束一轮再把它删掉 —— 正在跑的子代理事件全断（行永远 running、
 * token 恒 0、尾部日志丢）。这里钉住两点：
 *   1. 会话 B 在同一 cwd 跑完一轮，不能影响会话 A 的子代理事件；
 *   2. 同一会话第二点轮（SessionCache 命中、工具是旧的）仍要接到当轮的流。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  seq: 0,
  listeners: new Map<string, Array<(e: any) => void>>(),
  customTools: new Map<string, any[]>(),
  gates: new Map<string, () => void>(),
}))

function emit(sessionId: string, event: any) {
  for (const cb of [...(h.listeners.get(sessionId) ?? [])]) cb(event)
}

vi.mock('../../pi/pi-sdk-adapter', () => ({
  createSession: async (opts: any) => {
    h.seq += 1
    const sessionId = `sess-${h.seq}`
    const listeners: Array<(e: any) => void> = []
    h.listeners.set(sessionId, listeners)
    // 主轮第一轮的工具表按会话收着：缓存命中的旧工具就是这个数组里的对象。
    h.customTools.set(sessionId, opts?.customTools ?? [])
    return {
      session: {
        sessionId,
        subscribe: (cb: (e: any) => void) => {
          listeners.push(cb)
          return () => {
            const i = listeners.indexOf(cb)
            if (i !== -1) listeners.splice(i, 1)
          }
        },
        agent: {
          state: {
            messages: [{ role: 'assistant', content: [{ type: 'text', text: '子代理汇报' }] }],
          },
        },
        setModel: async () => {},
        setThinkingLevel: () => {},
        abort: () => {},
        dispose: () => {},
      },
      sessionId,
      modelRegistry: { find: (provider: string, id: string) => ({ provider, id, reasoning: true }), getAll: () => [] },
    }
  },
  ensureCustomProvidersRegistered: () => {},
  subscribeEvents: (session: any, cb: (e: any) => void) => {
    const listeners = h.listeners.get(session.sessionId) ?? []
    if (!h.listeners.has(session.sessionId)) h.listeners.set(session.sessionId, listeners)
    listeners.push(cb)
    return () => {
      const i = listeners.indexOf(cb)
      if (i !== -1) listeners.splice(i, 1)
    }
  },
  promptSession: (session: any, prompt: string) => {
    // 主轮的首次 prompt 挂住，让另一轮有机会在同一 cwd 上跑完；其余直接完成。
    if (prompt === 'A-turn' || prompt === 'A-turn-2') {
      return new Promise<void>((resolve) => { h.gates.set(prompt, resolve) })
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

const CWD = '/tmp/shared-cabin-ws'
const AGENTS = { scout: { description: '侦察兵', prompt: 'You are a scout.' } }

function startTurn(
  provider: InstanceType<typeof PiAgentProvider>,
  prompt: string,
  resumeSessionId: string | undefined,
) {
  const collected: any[] = []
  const consumer = (async () => {
    for await (const c of provider.sendQuery(prompt, CWD, resumeSessionId, {
      model: 'gzmiyuan/deepseek-v4-flash',
      env: { GZMIYUAN_API_KEY: 'test-key' },
      agents: AGENTS,
    } as any)) collected.push(c)
  })()
  return { collected, consumer }
}

function taskToolOf(sessionId: string) {
  return (h.customTools.get(sessionId) ?? []).find((t: any) => t?.name === 'Task')
}

beforeEach(() => {
  h.seq = 0
  h.listeners.clear()
  h.customTools.clear()
  h.gates.clear()
})

describe('pi provider — 同 cwd 多会话的子代理事件隔离', () => {
  it('会话 B 在同一 cwd 收轮后，会话 A 的子代理事件仍流向 A 的流', async () => {
    const provider = new PiAgentProvider()
    const a = startTurn(provider, 'A-turn', 'resume-a')
    await vi.waitFor(() => expect(h.customTools.get('sess-1')).toBeTruthy())
    const toolA = taskToolOf('sess-1')
    expect(toolA).toBeTruthy()

    // 会话 B：同一 cwd、另一个会话，一轮瞬间跑完并收轮（会清它自己的 hooks）。
    const b = startTurn(provider, 'hi', 'resume-b')
    await b.consumer

    // A 仍在跑（主轮 prompt 挂着），此时派子代理。
    await toolA.execute('call-iso-1', {
      description: '找鉴权代码',
      prompt: '找鉴权代码',
      subagent_type: 'scout',
    })
    await vi.waitFor(() => {
      const evs = a.collected.filter((c) => c.type === 'subagent').map((c) => c.event)
      expect(evs.some((e: any) => e.phase === 'completed')).toBe(true)
    }, { timeout: 3000 })

    // B 的流里不该出现 A 的子代理事件。
    expect(b.collected.some((c) => c.type === 'subagent')).toBe(false)

    // 收 A 的轮：主轮 prompt 结算 → join 注入一轮 → 结束。
    emit('sess-1', {
      type: 'agent_end',
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }],
    })
    h.gates.get('A-turn')?.()
    await a.consumer
  })

  it('同一会话第二轮的缓存命中工具，事件接到第二轮的流', async () => {
    const provider = new PiAgentProvider()

    // 第一轮：无 resume id → 新建会话 sess-1，工具表进缓存 key=cwd:resume-1。
    const first = startTurn(provider, 'A-turn', 'resume-1')
    await vi.waitFor(() => expect(h.customTools.get('sess-1')).toBeTruthy())
    const tool1 = taskToolOf('sess-1')
    emit('sess-1', {
      type: 'agent_end',
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }],
    })
    h.gates.get('A-turn')?.()
    await first.consumer

    // 第二轮：同一 resume id → SessionCache 命中，复用旧工具（闭包引用旧 hooks）。
    const second = startTurn(provider, 'A-turn-2', 'resume-1')
    await vi.waitFor(() => expect(h.gates.has('A-turn-2')).toBe(true))
    // 第二轮里模型调的还是同一个 Task 工具对象。
    await tool1.execute('call-iso-2', {
      description: '找鉴权代码',
      prompt: '找鉴权代码',
      subagent_type: 'scout',
    })
    await vi.waitFor(() => {
      const evs = second.collected.filter((c) => c.type === 'subagent').map((c) => c.event)
      expect(evs.some((e: any) => e.phase === 'completed')).toBe(true)
    }, { timeout: 3000 })

    emit('sess-1', {
      type: 'agent_end',
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }],
    })
    h.gates.get('A-turn-2')?.()
    await second.consumer
  })
})
