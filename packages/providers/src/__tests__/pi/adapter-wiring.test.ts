import { describe, it, expect } from 'vitest'
import { promptSession, ensureCustomProvidersRegistered, getContextBreakdown } from '../../pi/pi-sdk-adapter'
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
})
