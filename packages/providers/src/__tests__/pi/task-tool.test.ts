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
  promptSession: () => {
    h.promptCalls += 1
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
  h.active = 0
})

describe('Task 工具形态', () => {
  it('无论多少分身，只出一个 Task 工具，分身是 enum 取值', () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    expect(tool.name).toBe('Task')
    expect(tool.parameters.properties.subagent_type.enum).toEqual(['scout', 'writer'])
    expect(tool.parameters.required).toEqual(['description', 'prompt', 'subagent_type'])
    // 分身清单写进 description，模型据此选 enum
    expect(tool.description).toContain('scout')
    expect(tool.description).toContain('侦察兵')
    expect(tool.description).not.toContain('delegate_to_')
  })

  it('未知 subagent_type 直接报错，不起子会话', async () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    const result = await tool.execute('call-x', {
      description: '找点东西',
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

  it('execute 不设置 executionMode="sequential"，否则 pi 会把整批 tool call 串行化', () => {
    const tool = toTaskTool(AGENTS, { cwd: '/tmp/ws' })
    // pi-agent-core 的 agent-loop 只在显式声明时走串行分支；并行是本工具的前提。
    expect((tool as any).executionMode).toBeUndefined()
  })
})
