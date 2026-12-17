import { describe, expect, it } from 'vitest'
import yaml from 'js-yaml'
import { ModelAliasConfigSchema } from '@octopus/shared'
import {
  SETUP_SAMPLE_DEFAULTS,
  buildClaudePrompt,
  buildModelsYaml,
  buildPiPrompt,
  promptForTarget,
} from '../setup-prompts'

describe('setup-prompts', () => {
  it('builds a complete models.yaml sample with moa and without cost', () => {
    const text = buildModelsYaml()
    const doc = yaml.load(text) as Record<string, unknown>
    const parsed = ModelAliasConfigSchema.safeParse(doc)
    expect(parsed.success).toBe(true)
    expect(text).not.toMatch(/\bcost\s*:/)
    expect(text).toContain('moa:')
    expect(text).toContain('presets:')
    expect(text).toContain('providers:')
    expect(text).toContain('custom_providers:')
    expect(text).toContain('providers:\n  pi:')
    expect(text).toContain(SETUP_SAMPLE_DEFAULTS.baseUrl)
    expect(text).toContain(SETUP_SAMPLE_DEFAULTS.envKey)
  })

  it('uses form values for example fields', () => {
    const text = buildModelsYaml({
      baseUrl: 'https://my-gateway.example/v1',
      modelId: 'gpt-test-model',
      envKey: 'MY_TEST_API_KEY',
    })
    expect(text).toContain('base_url: https://my-gateway.example/v1')
    expect(text).toContain('env_key: MY_TEST_API_KEY')
    expect(text).toContain('my_gateway/gpt-test-model')
    expect(text).not.toContain('MY_GATEWAY_API_KEY')
    expect(text).not.toMatch(/\bcost\s*:/)
  })

  it('embeds the complete sample in both Claude Code and Pi prompts without cost', () => {
    for (const target of ['claude', 'pi'] as const) {
      const prompt = buildPiPrompt(target)
      expect(prompt).toContain('~/.octopus/models.yaml')
      expect(prompt).toContain('不读取 ~/.pi/agent')
      expect(prompt).toContain('custom_providers:')
      expect(prompt).toContain('moa:')
      expect(prompt).toContain('presets:')
      expect(prompt).not.toMatch(/\bcost\s*:/)
    }
    expect(buildPiPrompt('pi')).toContain('由 Pi coding agent 执行')
    expect(buildPiPrompt('claude')).toContain('由 Claude Code 执行')
  })

  it('builds the Claude fallback prompt and promptForTarget variants', () => {
    expect(buildClaudePrompt()).toContain('~/.claude/settings.json')
    expect(promptForTarget('yaml')).toBe(buildModelsYaml())
    expect(promptForTarget('pi')).toBe(buildPiPrompt('pi'))
    expect(promptForTarget('claude')).toBe(buildPiPrompt('claude'))
  })
})
