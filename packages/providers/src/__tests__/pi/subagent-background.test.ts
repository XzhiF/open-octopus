/**
 * 后台子代理的「轮末 join + 结果注入」（2026-12-08 P2 · run_in_background）。
 *
 * 要钉住的是一条时间线，而不是某个函数：
 *
 *   主轮 prompt 结算
 *     → 本轮还有后台子代理在跑
 *     → 等它们（带超时）
 *     → 把报告作为一条提醒再喂给同一个 session（第二/三轮 prompt）
 *     → 模型接着开口汇报 → 整轮收尾
 *
 * 这等价于 Claude 的「后台跑 + 完成时通知」。区别只在 pi 是 in-process session，
 * 通知得由我们自己注入。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  created: [] as any[],
  /** 每次 promptSession 的调用：谁 + 说了什么。 */
  prompts: [] as Array<{ sessionId: string; prompt: string }>,
  /** 主轮 prompt 的释放钩子（子代理的 prompt 直接 resolve）。 */
  releaseMain: null as null | (() => void),
  sessionSeq: 0,
  customTools: [] as any[],
  eventCbs: [] as Array<(e: any) => void>,
}))

const isNotify = (p: string) => p.startsWith('[后台子代理完成报告]')

vi.mock('../../pi/pi-sdk-adapter', () => ({
  createSession: async (opts: any) => {
    h.sessionSeq += 1
    if (h.sessionSeq === 1) h.customTools = opts?.customTools ?? [] // 主轮的工具表
    const sessionId = `sess-${h.sessionSeq}`
    h.created.push(sessionId)
    return {
      session: {
        sessionId,
        subscribe: (cb: (e: any) => void) => {
          // 只收主轮的订阅：子代理会话订阅的是 observer，别混进来
          if (sessionId === 'sess-1') h.eventCbs.push(cb)
          return () => { h.eventCbs = h.eventCbs.filter((c) => c !== cb) }
        },
        agent: {
          state: {
            messages: [{ role: 'assistant', content: [{ type: 'text', text: `报告来自 ${sessionId}` }] }],
          },
        },
        setModel: async () => {},
        setThinkingLevel: () => {},
        abort: () => {},
        dispose: () => {},
      },
      sessionId,
      modelRegistry: {
        find: (provider: string, id: string) => ({ provider, id, reasoning: true }),
        getAll: () => [],
      },
    }
  },
  ensureCustomProvidersRegistered: () => {},
  subscribeEvents: (_s: any, cb: (e: any) => void) => {
    h.eventCbs.push(cb)
    return () => { h.eventCbs = h.eventCbs.filter((c) => c !== cb) }
  },
  promptSession: (session: any, prompt: string) => {
    h.prompts.push({ sessionId: session?.sessionId ?? 'unknown', prompt })
    // 子代理的 prompt 与注入轮都直接完成；只有主轮第一次 prompt 挂起，
    // 让测试有机会在「主轮还在跑」时派后台任务。
    const isFirstMain = h.prompts.length === 1
    if (isFirstMain) {
      return new Promise<void>((resolve) => { h.releaseMain = () => resolve() })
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
  h.created = []
  h.prompts = []
  h.releaseMain = null
  h.sessionSeq = 0
  h.customTools = []
  h.eventCbs = []
})

describe('后台子代理：轮末 join + 结果注入', () => {
  it('后台 Task 的完成报告会在轮末注入，模型因此再跑一轮', async () => {
    const provider = new PiAgentProvider()
    const collected: any[] = []
    const consumer = (async () => {
      for await (const c of provider.sendQuery('hello', '/tmp/bg-ws', undefined, {
        model: 'gzmiyuan/deepseek-v4-flash',
        env: { GZMIYUAN_API_KEY: 'test-key' },
        agents: { scout: { description: '侦察兵', prompt: 'You are a scout.' } },
      } as any)) collected.push(c)
    })()

    await vi.waitFor(() => expect(h.eventCbs.length).toBeGreaterThan(0))

    const tool = (h.customTools ?? []).find((t: any) => t.name === 'Task')
    expect(tool, 'provider must register exactly one Task tool').toBeTruthy()

    const bgResult = await tool.execute('call-bg-1', {
      description: '后台调研 qoder',
      prompt: '查 qoder agent sdk',
      subagent_type: 'scout',
      run_in_background: true,
    })
    expect(bgResult.content[0].text).toContain('started')
    expect(bgResult.content[0].text).toContain('do NOT wait')

    // 主轮还在跑：子代理已经开始（prompt 记录里有它的那条）
    await vi.waitFor(() => expect(h.prompts.length).toBeGreaterThanOrEqual(2))

    // 结束主轮 → 应该触发 join + 注入
    h.releaseMain?.()
    h.eventCbs[0](AGENT_END)
    await consumer

    const notify = h.prompts.find((p) => isNotify(p.prompt))
    expect(notify, '轮末必须注入后台结果').toBeTruthy()
    expect(notify!.prompt).toContain('后台子代理完成报告')
    expect(notify!.prompt).toContain('scout')
    expect(notify!.prompt).toContain('报告来自 sess-')
    // 注入轮之后模型再说话 → 至少两轮 prompt（主轮 + 注入轮）
    expect(h.prompts.filter((p) => !isNotify(p.prompt)).length).toBeGreaterThanOrEqual(2)
  })

  it('没有后台任务时不注入任何东西（不多跑一轮）', async () => {
    const provider = new PiAgentProvider()
    const consumer = (async () => {
      for await (const _c of provider.sendQuery('hello', '/tmp/bg-ws2', undefined, {
        model: 'gzmiyuan/deepseek-v4-flash',
        env: { GZMIYUAN_API_KEY: 'test-key' },
      } as any)) { /* drain */ }
    })()

    await vi.waitFor(() => expect(h.eventCbs.length).toBeGreaterThan(0))
    h.releaseMain?.()
    h.eventCbs[0](AGENT_END)
    await consumer

    expect(h.prompts.filter((p) => isNotify(p.prompt))).toHaveLength(0)
    expect(h.prompts.map((x) => x.prompt)).toEqual(['hello'])
  })
})
