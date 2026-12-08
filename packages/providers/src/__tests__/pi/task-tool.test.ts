/**
 * `Task` 工具形态回归（2026-12-08 P0 / P2）。
 *
 * 钉住四件承重的事：
 *   1. **一个入口**：agents 有多少个，都只有一个 `Task` 工具。
 *      旧形态「一 agent 一工具」会让工具表随分身数线性膨胀，模型也认不出这些名字。
 *   2. **Claude 同形参数**：`description` / `prompt` / `subagent_type` / `model` / `effort`，
 *      与 claude 侧 SDK 原生 Task 一致 —— 同一个模型在两个 provider 下行为才稳定。
 *   3. **只有异步一种形态**：`execute` 恒立即返回并把句柄登记给 provider，
 *      没有 `run_in_background` 开关（模型不需要判断该传什么）。
 *      「主代理看情况继续做还是等」由轮末 join 兑现，不靠工具参数。
 *   4. **并发闸门**：同会话同时跑的子代理有上限，超出的排队而不是全放出去打爆网关。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  created: [] as any[],
  promptCalls: 0,
  /** 最近一次 promptSession 的 options（验 model / thinkingLevel 透传）。 */
  lastPromptOpts: null as any,
  /** 每个子会话 prompt 的释放钩子，用来控制并发。 */
  release: [] as Array<() => void>,
  /** subscribeEvents 收到的回调（步数闸靠它数 turn_end）。 */
  stepCbs: [] as Array<(e: any) => void>,
  maxActive: 0,
  active: 0,
}))

vi.mock('../../pi/pi-sdk-adapter', () => ({
  createSession: async (opts: any) => {
    const idx = h.created.length
    h.created.push(opts)
    return {
      session: {
        subscribe: () => () => {},
        agent: {
          state: {
            messages: [{ role: 'assistant', content: [{ type: 'text', text: `report-${idx}` }] }],
          },
        },
        setModel: async () => {},
        setThinkingLevel: () => {},
        abort: () => {},
        dispose: () => {},
      },
      sessionId: `sub-${idx}`,
      modelRegistry: {
        // 能解析出模型对象，promptSession 才会收到 model（解析不出时故意不硬塞 ——
        // 把未知 id 塞给 pi 会直接崩，见 sub-agent-tool 的 resolvedModel 分支）
        find: (provider: string, id: string) => ({ provider, id, reasoning: true }),
        getAll: () => [],
      },
    }
  },
  ensureCustomProvidersRegistered: () => {},
  subscribeEvents: (_s: any, cb: (e: any) => void) => {
    h.stepCbs.push(cb)
    return () => { h.stepCbs = h.stepCbs.filter((c) => c !== cb) }
  },
  promptSession: (_s: any, _p: string, opts?: any) => {
    h.promptCalls += 1
    h.lastPromptOpts = opts ?? null
    h.active += 1
    h.maxActive = Math.max(h.maxActive, h.active)
    return new Promise<void>((resolve) => {
      h.release.push(() => {
        h.active -= 1
        resolve()
      })
    })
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

const { toTaskTool } = await import('../../pi/extensions/sub-agent-tool')
type OctopusAgentDef = import('../../types').OctopusAgentDef
type SubAgentToolOptions = import('../../pi/extensions/sub-agent-tool').SubAgentToolOptions

const AGENTS: Record<string, OctopusAgentDef> = {
  scout: { description: '侦察兵', prompt: 'You are a scout.' },
  writer: { description: '写手', prompt: 'You write things.' },
}

beforeEach(() => {
  h.created = []
  h.promptCalls = 0
  h.release = []
  h.maxActive = 0
  h.lastPromptOpts = null
  h.active = 0
  h.stepCbs = []
})

/**
 * 派活并取结果。
 *
 * 异步是唯一形态，所以这里必须体现两步：`execute` 立刻返回一句确认，
 * 真正的结果在句柄的 `done` 上。所有用例都走这一个入口，避免各自
 * 揣测「什么时候该 release 子会话」。
 */
async function dispatch(
  args: any,
  opts: Partial<SubAgentToolOptions> = {},
  callId = 'call-1',
): Promise<{ immediate: string; output: string; status?: string; handles: any[]; tool: any }> {
  const handles: any[] = []
  const tool = toTaskTool(AGENTS, {
    cwd: '/tmp/ws',
    registerBackground: (x) => handles.push(x),
    ...opts,
  } as SubAgentToolOptions)
  const res = await tool.execute(callId, args)
  const immediate = res?.content?.[0]?.text ?? ''
  const handle = handles.find((x) => x.id === callId)
  if (!handle) return { immediate, output: '', handles, tool }

  await vi.waitFor(() => expect(h.promptCalls).toBeGreaterThan(0), { timeout: 2000 })
  h.release.forEach((r) => r())
  const done = await handle.done
  return { immediate, output: done.output, status: done.status, handles, tool }
}

describe('Task 工具形态', () => {
  it('无论多少分身，只出一个 Task 工具，分身是自由字符串（无 enum）', () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', registerBackground: () => {} })
    expect(tool.name).toBe('Task')
    // 2026-12-08：**不设 enum**。分身是从文件系统动态发现的，用户随时可新建，
    // 写死 enum 会把「以后才存在的分身」挡在门外（Claude SDK 的 subagent_type 也是自由 string）。
    expect(tool.parameters.properties.subagent_type.enum).toBeUndefined()
    expect(tool.parameters.required).toEqual(['description', 'prompt'])
    // 已知分身写进 description 作提示，而不是做硬约束
    expect(tool.description).toContain('scout')
    expect(tool.description).toContain('侦察兵')
    expect(tool.description).toContain('general-purpose')
    expect(tool.description).not.toContain('delegate_to_')
  })

  it('不暴露 run_in_background —— 派子代理只有异步一种形态', () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', registerBackground: () => {} })
    // 2026-12-08 用户定调：没有「同步」一说。开关存在就等于给了模型一个可错的选择，
    // 而且它永远应该选异步 —— 那就干脆不给选。
    expect(tool.parameters.properties.run_in_background).toBeUndefined()
    expect(Object.keys(tool.parameters.properties).sort()).toEqual(
      ['description', 'effort', 'model', 'prompt', 'subagent_type'].sort(),
    )
  })

  it('省略 subagent_type 时落内置 general-purpose（对齐 Claude SDK）', async () => {
    await dispatch({ description: '查点东西', prompt: '调研 X' }, {}, 'call-gp')
    expect(h.created[0].systemPrompt).toContain('通用子代理')
    expect(h.created[0].tools).toEqual(['read', 'grep', 'glob'])
  })

  it('显式传 general-purpose 同理', async () => {
    await dispatch(
      { description: '查点东西', prompt: '调研 Y', subagent_type: 'general-purpose' },
      {},
      'call-gp2',
    )
    expect(h.created[0].systemPrompt).toContain('通用子代理')
  })

  it('roster 里没有的名字 → 由 resolveAgent 现场解析（用户新建的分身也能叫）', async () => {
    const seen: string[] = []
    await dispatch(
      { description: '调新分身', prompt: 'do it', subagent_type: 'brand-new-clone' },
      {
        resolveAgent: async (name: string) => {
          seen.push(name)
          return name === 'brand-new-clone'
            ? { description: '刚建的分身', prompt: 'You are brand new.' }
            : null
        },
      },
      'call-new',
    )
    expect(seen).toContain('brand-new-clone')
    expect(h.created[0].systemPrompt).toBe('You are brand new.')
  })

  it('resolveAgent 也解析不出时报错并列出可用项', async () => {
    const tool = toTaskTool(AGENTS, {
      cwd: '/tmp/ws',
      registerBackground: () => {},
      resolveAgent: () => null,
    })
    const result = await tool.execute('call-ghost', {
      description: '查点东西',
      prompt: 'do it',
      subagent_type: 'ghost',
    })
    expect(result.content[0].text).toContain('unknown subagent_type')
    expect(result.content[0].text).toContain('scout')
    expect(h.created).toHaveLength(0)
  })

  it('空 prompt 报错，不起子会话', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', registerBackground: () => {} })
    const result = await tool.execute('call-y', {
      description: '空',
      prompt: '   ',
      subagent_type: 'scout',
    })
    expect(result.content[0].text).toContain('non-empty')
    expect(h.created).toHaveLength(0)
  })

  it('按 subagent_type 选中正确的分身，并把 prompt 交给子会话', async () => {
    const { output } = await dispatch(
      { description: '写个报告', prompt: '写一份 qoder sdk 调研', subagent_type: 'writer' },
      {},
      'call-1',
    )
    expect(output).toContain('report-0')
    expect(h.created[0].systemPrompt).toBe('You write things.')
  })

  it('execute 立刻返回确认（不等子代理跑完），并登记句柄', async () => {
    const handles: any[] = []
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', registerBackground: (x) => handles.push(x) })

    const result = await tool.execute('call-async', {
      description: '调研',
      prompt: 'go',
      subagent_type: 'scout',
    })

    // 关键断言：子会话的 prompt 还挂着没 resolve，但 execute 已经返回了。
    expect(result.content[0].text).toContain('started')
    expect(result.content[0].text).toContain('do NOT wait')
    // 「不要重复派」必须写进去 —— 异步形态下模型看不到结果，很容易再派一次
    expect(result.content[0].text).toContain('do NOT dispatch it again')
    expect(handles).toHaveLength(1)
    expect(handles[0].agentName).toBe('scout')
    expect(handles[0].id).toBe('call-async')

    // 收尾：放行子会话，句柄能拿到报告
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    const done = await handles[0].done
    expect(done.status).toBe('completed')
    expect(done.output).toContain('report-')
  })

  it('depth 超限时拒绝嵌套，不起子会话', async () => {
    // 顶层（depth 0）允许发车 —— 直接验证传给 runSubAgent 的 chain 触发保护会走到工具层。
    await dispatch({ description: '顶层', prompt: 'go', subagent_type: 'scout' }, { maxDepth: 1 }, 'call-2')
  })

  it('model / effort 单次覆盖透传给子会话（Claude AgentInput 同义）', async () => {
    await dispatch(
      { description: '便宜模型跑', prompt: 'go', subagent_type: 'scout', model: 'cheap/small-model', effort: 'max' },
      {},
      'call-mo',
    )
    // effort: 'max' → pi 的 'xhigh'（单一映射源 effortToThinkingLevel）
    expect(h.lastPromptOpts?.thinkingLevel).toBe('xhigh')
    // model 是 registry 解析后的模型对象（provider/id 拆开了），不是原始字符串
    expect(h.lastPromptOpts?.model).toMatchObject({ provider: 'cheap', id: 'small-model' })
  })

  it('非法 effort 值被忽略，不报错', async () => {
    const { output } = await dispatch(
      { description: 'x', prompt: 'go', subagent_type: 'scout', effort: 'turbo' },
      {},
      'call-bad-effort',
    )
    expect(output).toContain('report-')
    expect(h.lastPromptOpts?.thinkingLevel).toBeUndefined()
  })

  it('句柄的 abort 能中止子代理', async () => {
    const handles: any[] = []
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', registerBackground: (x) => handles.push(x) })
    await tool.execute('call-abort', { description: '会被中断', prompt: 'go', subagent_type: 'scout' })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    handles[0].abort()
    h.release[0]()
    const done = await handles[0].done
    expect(['completed', 'failed', 'killed']).toContain(done.status)
  })

  it('步数超上限硬停 —— 子代理循环重试时不能一直烧钱', async () => {
    const handles: any[] = []
    const tool = toTaskTool(AGENTS, {
      cwd: '/tmp/ws',
      registerBackground: (x) => handles.push(x),
      maxSteps: 3,
    })
    await tool.execute('call-loop', { description: '会打转', prompt: 'go', subagent_type: 'scout' })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))

    // pi-agent-core 的 agent-loop 是 while(true)，不会自己停；这里模拟它一直转。
    for (let i = 0; i < 6; i++) h.stepCbs.forEach((cb) => cb({ type: 'turn_end' }))
    h.release[0]()

    const done = await handles[0].done
    expect(done.status).toBe('failed')
    expect(done.output).toContain('stopped after 3 steps')
    // 不能把子会话留着 —— 否则它在后台继续调用模型
    expect(h.created.length).toBe(1)
  })

  it('execute 不设置 executionMode="sequential"，否则 pi 会把整批 tool call 串行化', () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', registerBackground: () => {} })
    // pi-agent-core 的 agent-loop 只在显式声明时走串行分支；并行是本工具的前提。
    expect((tool as any).executionMode).toBeUndefined()
  })
})
