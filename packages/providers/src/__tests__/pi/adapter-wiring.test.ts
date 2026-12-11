import { describe, it, expect } from 'vitest'
import { promptSession, ensureCustomProvidersRegistered, getContextBreakdown, listSlashCommands, applyAutoCompactPercent } from '../../pi/pi-sdk-adapter'
import { createOctopusHooks } from '../../pi/extensions/octopus-hooks'

// Regressions for the two pre-existing dead paths fixed during the 1.7.0 upgrade:
//   1. Extension wiring: octopus-hooks used to be a { beforeToolCall } object passed
//      as a non-existent createAgentSession option (inert). It is now an
//      ExtensionFactory that registers a `tool_call` handler via pi.on().
//   2. Per-prompt model/thinking: PromptOptions never carried them; promptSession
//      now calls setModel()/setThinkingLevel() before prompt().

describe('adapter wiring (1.7.0 fixes)', () => {
  it('createOctopusHooks returns an ExtensionFactory that registers a tool_call handler', () => {
    const handlers: Record<string, (e: any) => any> = {}
    const fakePi = { on: (evt: string, h: any) => { handlers[evt] = h; return () => {} } }

    const factory = createOctopusHooks()
    expect(typeof factory).toBe('function')
    ;(factory as any)(fakePi)
    expect(typeof handlers['tool_call']).toBe('function')
  })

  it('tool_call handler blocks blacklisted commands and allows safe ones', () => {
    const handlers: Record<string, (e: any) => any> = {}
    ;(createOctopusHooks() as any)({ on: (evt: string, h: any) => { handlers[evt] = h; return () => {} } })
    const onToolCall = handlers['tool_call']

    expect(onToolCall({ input: { command: 'rm -rf /' } })).toMatchObject({ block: true })
    expect(onToolCall({ input: { command: 'echo hello' } })).toBeUndefined()
    // Non-bash tools (no command) never block.
    expect(onToolCall({ input: {} })).toBeUndefined()
  })

  it('promptSession applies model + thinking before prompt (model/thinking now effective)', async () => {
    const calls: string[] = []
    const sess = {
      setModel: async (m: any) => { calls.push('setModel:' + m.id) },
      setThinkingLevel: (l: string) => { calls.push('thinking:' + l) },
      prompt: async (p: string) => { calls.push('prompt:' + p) },
    }
    await promptSession(sess as any, 'hi', { model: { id: 'm1' } as any, thinkingLevel: 'high' })
    expect(calls).toEqual(['setModel:m1', 'thinking:high', 'prompt:hi'])
  })

  it('applyAutoCompactPercent 按模型挂 reserveTokens = 窗口 − 压缩点（modelOverrides）', () => {
    const overrides: any[] = []
    const sess = { settingsManager: { applyOverrides: (o: any) => overrides.push(o) } }
    applyAutoCompactPercent(sess as any, { provider: 'gzmiyuan', id: 'deepseek-v4-flash', contextWindow: 1_048_576 }, 40)
    expect(overrides).toHaveLength(1)
    expect(overrides[0].compaction.modelOverrides['gzmiyuan/deepseek-v4-flash'])
      .toEqual({ reserveTokens: 1_048_576 - 419_430 })
    // 只写 reserveTokens，不动 keepRecentTokens（深合并不冲掉）。
    expect(overrides[0].compaction.keepRecentTokens).toBeUndefined()
  })

  it('promptSession 把 autoCompactPercent 应用到当前模型', async () => {
    const calls: string[] = []
    const sess = {
      setModel: async (m: any) => { calls.push('setModel:' + m.id) },
      prompt: async (p: string) => { calls.push('prompt:' + p) },
      settingsManager: {
        applyOverrides: (o: any) => calls.push('reserve:' + o.compaction.modelOverrides['p/m'].reserveTokens),
      },
    }
    await promptSession(sess as any, 'hi', {
      model: { provider: 'p', id: 'm', contextWindow: 100_000 } as any,
      autoCompactPercent: 60,
    })
    // 100K 窗口：maxPct = (100000−20000)/100000 = 80；60% → 点 60000 → 余量 40000。
    expect(calls).toEqual(['setModel:m', 'reserve:40000', 'prompt:hi'])
  })

  it('getContextBreakdown estimates categories from the live session (chars/4)', () => {
    const sess = {
      systemPrompt: 'x'.repeat(8000), // 2000 tokens
      getAllTools: () => [{ name: 'bash', description: 'run', parameters: {}, promptGuidelines: [] }],
      resourceLoader: {
        getSkills: () => ({ skills: [{ name: 'a', description: 'b', filePath: '/c' }] }),
        getAgentsFiles: () => ({ agentsFiles: [{ path: 'AGENTS.md', content: 'y'.repeat(400) }] }),
      },
    }
    const bd = getContextBreakdown(sess as any)
    expect(bd).toBeTruthy()
    expect(bd!.memoryTokens).toBe(100)
    expect(bd!.systemTokens).toBe(2000 - bd!.skillTokens - 100)
    expect(bd!.toolTokens).toBeGreaterThan(0)
    expect(bd!.memoryFiles[0].path).toBe('AGENTS.md')
  })

  it('getContextBreakdown returns undefined for a bare session', () => {
    expect(getContextBreakdown({} as any)).toBeUndefined()
  })

  it('promptSession with no model still just prompts', async () => {
    const calls: string[] = []
    const sess = { prompt: async (p: string) => { calls.push(p) } }
    await promptSession(sess as any, 'x')
    expect(calls).toEqual(['x'])
  })

  it('ensureCustomProvidersRegistered dedups via getAll (1.7.0 has no listProviders)', () => {
    let registered = false
    const registry = {
      getAll: () => [{ provider: 'foo', id: 'm' }],
      registerProvider: () => { registered = true },
    }
    ensureCustomProvidersRegistered(
      registry as any,
      { FOO_API_KEY: 'k' },
      { foo: { base_url: 'u', models: [{ id: 'm' }] } } as any,
    )
    expect(registered).toBe(false) // already present → skip
  })

  // Pi 没有 Claude 的 system:init；菜单事实源是本函数。它执行的 /clear、
  // /compact 必须先进菜单（2026-12-03 用户：Pi 会话里这两个命令补不出来）。
  it('listSlashCommands advertises the locally executed built-ins first', () => {
    const loader = {
      getSkills: () => ({ skills: [{ name: 'octo-guide' }] }),
      getPrompts: () => ({ prompts: [{ name: 'review' }] }),
    }
    expect(listSlashCommands({}, loader)).toEqual(['clear', 'compact', 'skill:octo-guide', 'review'])
    // 没有资源加载器时也至少给出内置命令（菜单不会整段消失）。
    expect(listSlashCommands({})).toEqual(['clear', 'compact'])
    // 与提示词模板重名时不重复。
    expect(listSlashCommands({}, { getPrompts: () => ({ prompts: [{ name: 'clear' }] }) }))
      .toEqual(['clear', 'compact'])
  })
})
