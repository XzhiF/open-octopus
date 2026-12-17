import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ModelAliasConfigSchema } from '@octopus/shared'
import { detectConfiguredProviders, resolveAgentDefaultModel } from '../default-model'

const modelConfig = ModelAliasConfigSchema.parse({
  default: 'pro',
  default_model: 'pi/gzmiyuan/deepseek-v4-flash',
  providers: {
    claude: { 'pro-max': 'opus', pro: 'sonnet', se: 'haiku' },
    pi: { 'pro-max': 'gzmiyuan/deepseek-v4-flash', pro: 'gzmiyuan/qwen3.8-flash' },
  },
})

describe('resolveAgentDefaultModel', () => {
  it('stores the engine/tier alias matching default_model on a Pi machine', () => {
    expect(resolveAgentDefaultModel({
      modelConfig,
      piConfigured: true,
      claudeConfigured: false,
    })).toBe('pi/pro-max')
  })

  it('honors preferredProvider only when that provider is configured', () => {
    const both = ModelAliasConfigSchema.parse({
      default: 'pro',
      default_model: { claude: 'sonnet', pi: 'gw/fast' },
      providers: {
        claude: { 'pro-max': 'opus', pro: 'sonnet' },
        pi: { 'pro-max': 'gw/fast' },
      },
    })
    expect(resolveAgentDefaultModel({
      modelConfig: both,
      piConfigured: true,
      claudeConfigured: true,
      preferredProvider: 'claude',
    })).toBe('claude/pro')
    expect(resolveAgentDefaultModel({
      modelConfig: both,
      piConfigured: true,
      claudeConfigured: false,
      preferredProvider: 'claude',
    })).toBe('pi/pro-max')
  })

  it('returns undefined when neither provider is configured', () => {
    expect(resolveAgentDefaultModel({
      modelConfig,
      piConfigured: false,
      claudeConfigured: false,
    })).toBeUndefined()
  })
})

describe('detectConfiguredProviders', () => {
  it('treats models.yaml Pi models (even needs_env) as configured and ignores missing Claude', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'octopus-default-model-'))
    try {
      const dir = path.join(home, '.octopus')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'models.yaml'), [
        'default: pro',
        'default_model: pi/gw/fast',
        'providers:',
        '  pi:',
        '    pro-max: gw/fast',
        'custom_providers:',
        '  gw:',
        '    base_url: https://gateway.example/v1',
        '    env_key: TEST_DEFAULT_MODEL_KEY',
        '    models:',
        '      - id: fast',
        '',
      ].join('\n'))
      const env: NodeJS.ProcessEnv = { PATH: process.env.PATH }
      expect(detectConfiguredProviders({ env, homeDir: home })).toEqual({
        pi: true,
        claude: false,
      })
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
