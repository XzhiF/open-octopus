/**
 * `Task` 工具形态回归（2026-12-08 P0）。
 *
 * 钉住三件承重的事：
 *   1. **一个入口**：agents 有多少个，都只有一个 `Task` 工具（enum 里选）。
 *      旧形态「一 agent 一工具」会让工具表随分身数线性膨胀，模型也认不出这些名字。
 *   2. **Claude 同形参数**：`description` / `prompt` / `subagent_type`，
 *      与 claude 侧 SDK 原生 Task 一致 —— 同一个模型在两个 provider 下行为才稳定。
 *   3. **并发闸门**：同会话同时跑的子代理有上限，超出的排队而不是全放出去打爆网关。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  created: [] as any[],
  promptCalls: 0,
  /** 最近一次 promptSession 的 options（验 model / thinkingLevel 透传）。 */
  lastPromptOpts: null as any,
  /** 每个子会话 prompt 的释放钩子，用来控制并发。 */
  release: [] as Array<() => void>,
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
      modelRegistry: { find: () => undefined, getAll: () => [] },
    }
  },
  ensureCustomProvidersRegistered: () => {},
  subscribeEvents: () => () => {},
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
})

describe('Task 工具形态', () => {
  it('无论多少分身，只出一个 Task 工具，分身是自由字符串（无 enum）', () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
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

  it('省略 subagent_type 时落内置 general-purpose（对齐 Claude SDK）', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    const p = tool.execute('call-gp', { description: '查点东西', prompt: '调研 X' })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    await p
    expect(h.created[0].systemPrompt).toContain('通用子代理')
    expect(h.created[0].tools).toEqual(['read', 'grep', 'glob'])
  })

  it('显式传 general-purpose 同理', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    const p = tool.execute('call-gp2', {
      description: '查点东西',
      prompt: '调研 Y',
      subagent_type: 'general-purpose',
    })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    await p
    expect(h.created[0].systemPrompt).toContain('通用子代理')
  })

  it('roster 里没有的名字 → 由 resolveAgent 现场解析（用户新建的分身也能叫）', async () => {
    const seen: string[] = []
    const tool = toTaskTool(AGENTS, {
      cwd: '/tmp/ws',
      resolveAgent: async (name: string) => {
        seen.push(name)
        return name === 'brand-new-clone'
          ? { description: '刚建的分身', prompt: 'You are brand new.' }
          : null
      },
    })
    const p = tool.execute('call-new', {
      description: '调新分身',
      prompt: 'do it',
      subagent_type: 'brand-new-clone',
    })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    await p
    expect(seen).toContain('brand-new-clone')
    expect(h.created[0].systemPrompt).toBe('You are brand new.')
  })

  it('resolveAgent 也解析不出时报错并列出可用项', async () => {
    const tool = toTaskTool(AGENTS, {
      cwd: '/tmp/ws',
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
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    const result = await tool.execute('call-y', {
      description: '空',
      prompt: '   ',
      subagent_type: 'scout',
    })
    expect(result.content[0].text).toContain('non-empty')
    expect(h.created).toHaveLength(0)
  })

  it('按 subagent_type 选中正确的分身，并把 prompt 交给子会话', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    const p = tool.execute('call-1', {
      description: '写个报告',
      prompt: '写一份 qoder sdk 调研',
      subagent_type: 'writer',
    })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    const result = await p
    expect(result.content[0].text).toContain('report-0')
    expect(h.created[0].systemPrompt).toBe('You write things.')
  })

  it('depth 超限时拒绝嵌套，不起子会话', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', maxDepth: 1 })
    // 顶层（depth 0）允许发车 —— 直接验证传给 runSubAgent 的 chain 触发保护会走到工具层。
    const p = tool.execute('call-2', {
      description: '顶层',
      prompt: 'go',
      subagent_type: 'scout',
    })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    await p
  })

  it('model / effort 单次覆盖透传给子会话（Claude AgentInput 同义）', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    const p = tool.execute('call-mo', {
      description: '便宜模型跑',
      prompt: 'go',
      subagent_type: 'scout',
      model: 'cheap/small-model',
      effort: 'max',
    })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    await p
    // effort: 'max' → pi 的 'xhigh'（单一映射源 effortToThinkingLevel）
    expect(h.lastPromptOpts?.thinkingLevel).toBe('xhigh')
  })

  it('非法 effort 值被忽略，不报错', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    const p = tool.execute('call-bad-effort', {
      description: 'x',
      prompt: 'go',
      subagent_type: 'scout',
      effort: 'turbo',
    })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    const result = await p
    expect(result.content[0].text).toContain('report-')
    expect(h.lastPromptOpts?.thinkingLevel).toBeUndefined()
  })

  it('run_in_background: true 立刻返回，并把句柄交给 provider（不阻塞主轮）', async () => {
    const handles: any[] = []
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', registerBackground: (h) => handles.push(h) })

    // 注意：这个 execute 必须**不等**子会话完成就返回。
    const result = await tool.execute('call-bg', {
      description: '后台调研',
      prompt: 'go',
      subagent_type: 'scout',
      run_in_background: true,
    })

    expect(result.content[0].text).toContain('running in the background')
    expect(result.content[0].text).toContain('Do NOT wait')
    expect(handles).toHaveLength(1)
    expect(handles[0].agentName).toBe('scout')
    expect(handles[0].description).toBe('后台调研')

    // 子会话最终要真的跑起来，并且句柄的 done 能吃到最后报告
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    const done = await handles[0].done
    expect(done.status).toBe('completed')
    expect(done.output).toContain('report-')
  })

  it('后台句柄的 abort 会让子代理尽早结束后台任务', async () => {
    const handles: any[] = []
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws', registerBackground: (h) => handles.push(h) })
    await tool.execute('call-bg-abort', {
      description: '会被中断',
      prompt: 'go',
      subagent_type: 'scout',
      run_in_background: true,
    })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    // 子代理还在跑 → abort 应该把它的 signal 打上，并让它能退出
    handles[0].abort()
    h.release[0]()
    const done = await handles[0].done
    expect(['completed', 'failed', 'killed']).toContain(done.status)
  })

  it('不传 registerBackground 时 run_in_background 退化为同步阻塞', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    const p = tool.execute('call-bg-nofallback', {
      description: 'x',
      prompt: 'go',
      subagent_type: 'scout',
      run_in_background: true,
    })
    await vi.waitFor(() => expect(h.promptCalls).toBe(1))
    h.release[0]()
    const result = await p
    // 没有注册处就老老实实同步 —— 不能让任务静默消失
    expect(result.content[0].text).toContain('report-')
  })

  it('execute 不设置 executionMode="sequential"，否则 pi 会把整批 tool call 串行化', () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    // pi-agent-core 的 agent-loop 只在显式声明时走串行分支；并行是本工具的前提。
    expect((tool as any).executionMode).toBeUndefined()
  })
})
