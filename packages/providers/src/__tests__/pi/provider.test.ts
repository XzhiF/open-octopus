import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PiAgentProvider, resolveSystemPrompt } from '../../pi/provider'
import { ensureCustomProvidersRegistered } from '../../pi/pi-sdk-adapter'
import { classifyProviderError } from '../../errors'
import { TokenAggregator } from '../../pi/token-aggregator'

describe('PiAgentProvider', () => {
  it('getType returns "pi"', () => {
    const provider = new PiAgentProvider()
    expect(provider.getType()).toBe('pi')
  })

  it('keeps lazy config cache, but reloads models.yaml once when incoming model is missing from cache', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'octopus-pi-fallback-'))
    const oldHome = process.env.HOME
    process.env.HOME = tmp
    try {
      const modelsDir = path.join(tmp, '.octopus')
      fs.mkdirSync(modelsDir, { recursive: true })
      const file = path.join(modelsDir, 'models.yaml')
      const writeConfig = (models: string[]) => {
        const lines = [
          'default: pro',
          'providers:',
          '  pi:',
          '    pro: gw/' + models[0],
          'custom_providers:',
          '  gw:',
          '    base_url: https://gw.example/v1',
          '    env_key: GW_API_KEY',
          '    models:',
        ]
        for (const m of models) lines.push('      - id: ' + m, '')
        fs.writeFileSync(file, lines.join('\n'), 'utf-8')
      }
      const provider = new PiAgentProvider() as any
      writeConfig(['alpha'])
      expect(provider.resolveModelNameWithFallback('gw/alpha')).toBe('gw/alpha')

      // 手改文件加 gamma，但 alpha 仍在：缓存未命中前不整份重读（保持懒缓存）
      writeConfig(['alpha', 'gamma'])
      expect(provider.resolveModelNameWithFallback('gw/alpha')).toBe('gw/alpha')
      expect(provider.getCustomProviders().gw.models.map((m: any) => m.id)).toEqual(['alpha'])

      // 传入缓存里读不到的 gw/gamma → 立即重读一次，拿到新模型
      expect(provider.resolveModelNameWithFallback('gw/gamma')).toBe('gw/gamma')
      expect(provider.getCustomProviders().gw.models.map((m: any) => m.id)).toEqual(['alpha', 'gamma'])
    } finally {
      if (oldHome === undefined) delete process.env.HOME
      else process.env.HOME = oldHome
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('ensureCustomProvidersRegistered re-registers a provider when its model list gained new models', () => {
    const registered: Record<string, any> = {}
    const registry = {
      getAll: () => Object.values(registered).flatMap((c) => c.models.map((m: any) => ({ provider: c.name, id: m.id }))),
      registerProvider: (name: string, config: any) => {
        registered[name] = config
      },
    }
    registry.registerProvider('gw', {
      name: 'gw',
      baseUrl: 'https://gw.example/v1',
      api: 'openai-completions',
      apiKey: 'old',
      models: [{ id: 'alpha', name: 'alpha', api: 'openai-completions' }],
    })
    ensureCustomProvidersRegistered(
      registry,
      { GW_API_KEY: 'secret' },
      {
        gw: {
          base_url: 'https://gw.example/v1',
          api: 'openai-completions',
          env_key: 'GW_API_KEY',
          models: [
            { id: 'alpha', name: 'alpha', api: 'openai-completions' },
            { id: 'gamma', name: 'gamma', api: 'openai-completions' },
          ] as any,
        },
      } as any,
    )
    expect(registered.gw.models.map((m: any) => m.id)).toEqual(['alpha', 'gamma'])
  })

  it('API key missing yields auth_missing error (TC-019)', async () => {
    const provider = new PiAgentProvider()
    const original = process.env.DASHSCOPE_API_KEY
    delete process.env.DASHSCOPE_API_KEY

    const chunks: any[] = []
    for await (const chunk of provider.sendQuery('test', '/tmp', undefined, {
      model: 'dashscope/qwen3-max',
    })) {
      chunks.push(chunk)
    }

    expect(chunks[0].type).toBe('error')
    expect(chunks[0].code).toBe('auth_missing')
    expect(chunks[0].message).toContain('DASHSCOPE_API_KEY')

    if (original) process.env.DASHSCOPE_API_KEY = original
  })

  it('pre-aborted signal yields error without creating session (TC-028)', async () => {
    const provider = new PiAgentProvider()
    const controller = new AbortController()
    controller.abort()

    const chunks: any[] = []
    for await (const chunk of provider.sendQuery('test', '/tmp', undefined, {
      model: 'openai/gpt-4o',
      abortSignal: controller.signal,
      env: { OPENAI_API_KEY: 'test-key' },
    })) {
      chunks.push(chunk)
    }

    expect(chunks[0].type).toBe('error')
    expect(chunks[0].code).toBe('aborted')
  })

  it('abort produces no chunks after bridge.end (P1-5, I7)', async () => {
    const { AsyncEventBridge } = await import('../../pi/async-bridge')
    const bridge = new AsyncEventBridge<string, string>((e) => e)
    const controller = new AbortController()

    controller.signal.addEventListener('abort', () => bridge.end(), { once: true })
    controller.abort()
    bridge.push('should-be-discarded')

    const results: string[] = []
    for await (const chunk of bridge.generator()) {
      results.push(chunk)
    }
    expect(results).toEqual([])
  })

  it('S08-6: budget_exceeded error is classifiable and roundtrips through error classifier (TC-020)', () => {
    // Simulate the budget enforcement error message that provider.ts emits
    const agg = new TokenAggregator()
    agg.add('qwen-max', { input: 500, output: 200, cost: { total: 0.055 } })
    const maxBudgetUsd = 0.05

    // Verify the budget check logic works
    expect(agg.totalCost() >= maxBudgetUsd).toBe(true)

    // Simulate the error that provider.ts would throw
    const budgetError = new Error(
      `budget_exceeded: Budget limit exceeded. Accumulated cost $${agg.totalCost().toFixed(6)} >= maxBudgetUsd $${maxBudgetUsd}.`
    )

    // Verify the error classifier recognizes it
    const classified = classifyProviderError(budgetError, { provider: 'dashscope' })
    expect(classified.code).toBe('budget_exceeded')
    expect(classified.message).toContain('Budget limit exceeded')
  })

  it('S08-6: resolveSystemPrompt handles all input types correctly', () => {
    // string passthrough
    expect(resolveSystemPrompt('You are a helpful assistant')).toBe('You are a helpful assistant')
    // undefined returns undefined
    expect(resolveSystemPrompt(undefined)).toBeUndefined()
    // preset with append: Octopus identity + user append
    const withAppend = resolveSystemPrompt({ type: 'preset', preset: 'claude_code', append: 'extra' })
    expect(withAppend).toContain('You are running on the Octopus platform.')
    expect(withAppend).toContain('extra')
    // preset without append still carries the Octopus identity
    expect(resolveSystemPrompt({ type: 'preset', preset: 'claude_code' })).toContain('You are running on the Octopus platform.')
  })
})
