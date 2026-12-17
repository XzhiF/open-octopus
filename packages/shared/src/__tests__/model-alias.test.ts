import { describe, it, expect } from 'vitest'
import { ModelAliasConfigSchema, DEFAULT_MODEL_ALIASES, resolveModelAlias, resolveDefaultModelFromConfig, resolveAgentModelRef, loadModelAliasConfig, collectNodeEngines } from '../config/model-alias'
import type { ModelAliasConfig } from '../config/model-alias'

describe('ModelAliasConfig', () => {
  it('validates a correct config', () => {
    const raw = {
      default: 'pro',
      providers: {
        claude: { 'pro-max': 'opus', pro: 'sonnet', se: 'haiku' },
        pi: { 'pro-max': 'anthropic/claude-opus-4-20250514', pro: 'anthropic/claude-sonnet-4-20250514' },
      },
    }
    const result = ModelAliasConfigSchema.parse(raw)
    expect(result.default).toBe('pro')
    expect(result.providers.pi['pro-max']).toBe('anthropic/claude-opus-4-20250514')
  })

  it('DEFAULT_MODEL_ALIASES has claude and pi providers', () => {
    expect(DEFAULT_MODEL_ALIASES.providers.claude).toBeDefined()
    expect(DEFAULT_MODEL_ALIASES.providers.pi).toBeDefined()
    expect(DEFAULT_MODEL_ALIASES.default).toBe('pro')
  })
})

describe('resolveModelAlias', () => {
  const config = DEFAULT_MODEL_ALIASES

  it('resolves tier "pro" for provider "pi" (TC-001)', () => {
    const result = resolveModelAlias('pro', 'pi', config)
    expect(result).toBe('dashscope/qwen3.7-plus')
  })

  it('passes through non-tier strings unchanged (TC-002)', () => {
    expect(resolveModelAlias('openai/gpt-4o', 'pi', config)).toBe('openai/gpt-4o')
  })

  it('resolves tier for "claude" provider', () => {
    expect(resolveModelAlias('pro-max', 'claude', config)).toBe('opus')
  })

  it('resolves all pi tiers to dashscope models', () => {
    expect(resolveModelAlias('pro-max', 'pi', config)).toBe('dashscope/qwen3.7-max')
    expect(resolveModelAlias('pro', 'pi', config)).toBe('dashscope/qwen3.7-plus')
    expect(resolveModelAlias('se', 'pi', config)).toBe('dashscope/qwen3.6-plus')
  })

  it('returns model as-is when provider has no mapping for tier', () => {
    expect(resolveModelAlias('pro', 'unknown-provider', config)).toBe('pro')
  })

  it('uses default tier when model is undefined', () => {
    expect(resolveModelAlias(undefined, 'pi', config)).toBe('dashscope/qwen3.7-plus')
  })

  it('handles circular aliases with depth guard', () => {
    const circular: ModelAliasConfig = {
      default: 'a',
      providers: { test: { a: 'b', b: 'a' } },
    }
    const result = resolveModelAlias('a', 'test', circular)
    expect(typeof result).toBe('string')
  })
})

describe('default model resolution (models.yaml default_model → Agent config → default tier)', () => {
  it('accepts default_model as a string or per-provider map', () => {
    const str = ModelAliasConfigSchema.parse({ default_model: 'pi/gw/fast' })
    expect(str.default_model).toBe('pi/gw/fast')
    const map = ModelAliasConfigSchema.parse({ default_model: { claude: 'sonnet', pi: 'pro' } })
    expect(map.default_model).toEqual({ claude: 'sonnet', pi: 'pro' })
  })

  it('prefers models.yaml default_model over Agent model and default tier', () => {
    const cfg = ModelAliasConfigSchema.parse({
      default: 'pro',
      default_model: { claude: 'pro-max', pi: 'gw/fast' },
      providers: {
        claude: { 'pro-max': 'opus', pro: 'sonnet' },
        pi: { 'pro-max': 'gw/max', pro: 'gw/pro' },
      },
    })
    expect(resolveDefaultModelFromConfig('claude', cfg, 'pro')).toBe('opus')
    expect(resolveDefaultModelFromConfig('pi', cfg, 'pi/pro-max')).toBe('gw/fast')
  })

  it('falls back to Agent model when default_model is absent', () => {
    const cfg = ModelAliasConfigSchema.parse({
      default: 'pro',
      providers: {
        claude: { 'pro-max': 'opus', pro: 'sonnet' },
        pi: { 'pro-max': 'gw/max', pro: 'gw/pro' },
      },
    })
    expect(resolveDefaultModelFromConfig('claude', cfg, 'claude/pro-max')).toBe('opus')
    expect(resolveDefaultModelFromConfig('pi', cfg, 'pi/pro-max')).toBe('gw/max')
    // engine mismatch: model is a known tier alias → map it for current provider
    expect(resolveDefaultModelFromConfig('claude', cfg, 'pi/pro-max')).toBe('opus')
    // engine mismatch with a non-tier model id → ignore, fall back to default tier
    expect(resolveDefaultModelFromConfig('claude', cfg, 'pi/gw/max')).toBe('sonnet')
  })

  it('falls back to the legacy default tier when neither default_model nor Agent model is usable', () => {
    const cfg = ModelAliasConfigSchema.parse({
      default: 'pro',
      providers: { claude: { pro: 'sonnet' } },
    })
    expect(resolveDefaultModelFromConfig('claude', cfg, '')).toBe('sonnet')
  })
})

describe('resolveAgentModelRef (Agent config.yaml 默认 model)', () => {
  const base = ModelAliasConfigSchema.parse({
    default: 'pro',
    default_model: 'pi/gw/fast',
    providers: {
      claude: { 'pro-max': 'opus', pro: 'sonnet', se: 'haiku' },
      pi: { 'pro-max': 'gw/fast', pro: 'gw/pro', se: 'gw/small' },
    },
  })

  it('prefers the matching engine/tier alias over a full model ref', () => {
    expect(resolveAgentModelRef(base, { piConfigured: true, claudeConfigured: true })).toBe('pi/pro-max')
  })

  it('maps a per-provider default_model map through the alias of the chosen provider', () => {
    const cfg = ModelAliasConfigSchema.parse({
      default: 'pro',
      default_model: { claude: 'sonnet', pi: 'gw/fast' },
      providers: {
        claude: { 'pro-max': 'opus', pro: 'sonnet' },
        pi: { 'pro-max': 'gw/fast', pro: 'gw/pro' },
      },
    })
    expect(resolveAgentModelRef(cfg, { piConfigured: true, claudeConfigured: true })).toBe('pi/pro-max')
    expect(resolveAgentModelRef(cfg, {
      piConfigured: true, claudeConfigured: true, preferredProvider: 'claude',
    })).toBe('claude/pro')
  })

  it('falls back to the default tier when default_model is absent', () => {
    const cfg = ModelAliasConfigSchema.parse({
      default: 'pro',
      providers: {
        claude: { 'pro-max': 'opus', pro: 'sonnet' },
        pi: { 'pro-max': 'gw/fast', pro: 'gw/pro' },
      },
    })
    expect(resolveAgentModelRef(cfg, { piConfigured: true, claudeConfigured: true })).toBe('pi/pro')
    expect(resolveAgentModelRef(cfg, { piConfigured: false, claudeConfigured: true })).toBe('claude/pro')
    expect(resolveAgentModelRef(cfg, { piConfigured: false, claudeConfigured: false })).toBeUndefined()
  })

  it('keeps a full Pi ref when no tier alias resolves to it', () => {
    const cfg = ModelAliasConfigSchema.parse({
      default: 'pro',
      default_model: 'pi/gzmiyuan/deepseek-v4-flash',
      providers: {
        claude: { 'pro-max': 'opus', pro: 'sonnet' },
        pi: { 'pro-max': 'gzmiyuan/other' },
      },
    })
    expect(resolveAgentModelRef(cfg, { piConfigured: true, claudeConfigured: false }))
      .toBe('pi/gzmiyuan/deepseek-v4-flash')
  })

  it('does not pick an unconfigured provider because of a preferredProvider hint', () => {
    expect(resolveAgentModelRef(base, {
      piConfigured: true, claudeConfigured: false, preferredProvider: 'claude',
    })).toBe('pi/pro-max')
  })
})

describe('loadModelAliasConfig', () => {
  it('returns defaults when no file exists', () => {
    const originalHome = process.env.HOME
    process.env.HOME = '/nonexistent-home-for-test'
    try {
      const config = loadModelAliasConfig({ orgDir: '/nonexistent', globalDir: '/nonexistent2', homeDirs: ['/nonexistent-home-for-test'] })
      expect(config).toEqual(DEFAULT_MODEL_ALIASES)
    } finally {
      if (originalHome === undefined) delete process.env.HOME
      else process.env.HOME = originalHome
    }
  })
})

describe('collectNodeEngines (F-1)', () => {
  it('collects engines from flat nodes', () => {
    const nodes = [
      { id: 'a', type: 'agent', engine: 'pi' },
      { id: 'b', type: 'agent', engine: 'claude' },
      { id: 'c', type: 'agent' },
      { id: 'd', type: 'bash' },
    ]
    const engines = collectNodeEngines(nodes)
    expect(engines).toContain('pi')
    expect(engines).toContain('claude')
    expect(engines.length).toBe(2)
  })

  it('collects engines from swarm experts', () => {
    const nodes = [{
      id: 'swarm1', type: 'swarm',
      experts: [
        { name: 'architect', engine: 'pi' },
        { name: 'reviewer', engine: 'claude' },
      ],
    }]
    const engines = collectNodeEngines(nodes)
    expect(engines).toContain('pi')
    expect(engines).toContain('claude')
  })

  it('returns ["claude"] for empty nodes', () => {
    expect(collectNodeEngines([])).toEqual(['claude'])
  })
})
