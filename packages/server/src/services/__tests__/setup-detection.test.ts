import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { detectSetup } from '../setup/detection'

const VALID_MODELS_YAML = [
  'default: pro',
  'providers:',
  '  pi:',
  '    pro-max: gw/model-a',
  '    pro: gw/model-b',
  '    se: gw/model-b',
  'custom_providers:',
  '  gw:',
  '    base_url: https://gateway.example/v1',
  '    api: openai-completions',
  '    env_key: GW_API_KEY',
  '    models:',
  '      - id: model-a',
  '        name: Model A',
  '        context_window: 128000',
  '        max_tokens: 8192',
  '        reasoning: true',
  '      - id: model-b',
  '        name: Model B',
  '        context_window: 128000',
  '        max_tokens: 8192',
  '        reasoning: true',
  'moa:',
  '  max_models: 5',
  '  default_count: 3',
  '  models:',
  '    - id: gw/model-a',
  '      label: Model A',
  '    - id: gw/model-b',
  '      label: Model B',
  '  presets:',
  '    - label: Two',
  '      models:',
  '        - gw/model-a',
  '        - gw/model-b',
  '',
].join('\n')

function writeModels(home: string, content: string) {
  const dir = path.join(home, '.octopus')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'models.yaml'), content, 'utf-8')
}

function writeClaudeSettings(home: string, content: unknown) {
  const dir = path.join(home, '.claude')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(content), 'utf-8')
}

function writeClaudeJson(home: string, content: unknown) {
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify(content), 'utf-8')
}

function agent(result: ReturnType<typeof detectSetup>, id: 'pi' | 'claude') {
  return result.agents.find((a) => a.id === id)!
}

describe('setup detection', () => {
  let home: string

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'octopus-setup-detect-'))
  })

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('fresh home: both agents not_configured, recommended is always pi', () => {
    const result = detectSetup({ homeDir: home, env: {}, hasCli: () => false })
    expect(result.recommended).toBe('pi')
    expect(result.agents.map((a) => a.id)).toEqual(['pi', 'claude'])
    expect(agent(result, 'pi').status).toBe('not_configured')
    expect(agent(result, 'claude').status).toBe('not_configured')
    expect(agent(result, 'claude').detected).toBe(false)
    expect(result.paths.modelsYaml).toBe(path.join(home, '.octopus', 'models.yaml'))
    expect(result.paths.claudeSettings).toBe(path.join(home, '.claude', 'settings.json'))
    expect(result.paths.claudeJson).toBe(path.join(home, '.claude.json'))
    expect(result.paths.piAgentDir).toBe(path.join(home, '.pi', 'agent'))
  })

  describe('claude', () => {
    it('detects env credentials without leaking values', () => {
      const result = detectSetup({
        homeDir: home,
        env: { ANTHROPIC_API_KEY: 'sk-ant-super-secret' },
        hasCli: () => false,
      })
      const claude = agent(result, 'claude')
      expect(claude.status).toBe('ready')
      expect(claude.source).toBe('环境变量')
      expect(claude.detail).toContain('ANTHROPIC_API_KEY')
      expect(JSON.stringify(result)).not.toContain('sk-ant-super-secret')
    })

    it('detects credentials from ~/.claude/settings.json env', () => {
      writeClaudeSettings(home, {
        env: {
          ANTHROPIC_AUTH_TOKEN: 'token-secret-value',
          ANTHROPIC_BASE_URL: 'https://gateway.example',
        },
      })
      const result = detectSetup({ homeDir: home, env: {}, hasCli: () => false })
      const claude = agent(result, 'claude')
      expect(claude.status).toBe('ready')
      expect(claude.source).toBe('~/.claude/settings.json')
      expect(JSON.stringify(result)).not.toContain('token-secret-value')
    })

    it('detects ~/.claude.json login state', () => {
      writeClaudeJson(home, { oauthAccount: { emailAddress: 'user@example.com' } })
      const result = detectSetup({ homeDir: home, env: {}, hasCli: () => false })
      const claude = agent(result, 'claude')
      expect(claude.status).toBe('ready')
      expect(claude.source).toBe('~/.claude.json 登录态')
      expect(JSON.stringify(result)).not.toContain('user@example.com')
    })

    it('CLI-only is not ready (auxiliary signal only)', () => {
      const result = detectSetup({ homeDir: home, env: {}, hasCli: (bin) => bin === 'claude' })
      const claude = agent(result, 'claude')
      expect(claude.status).toBe('not_configured')
      expect(claude.detected).toBe(true)
      expect(claude.detail).toContain('claude CLI')
    })

    it('malformed settings.json does not crash detection', () => {
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
      fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{not-json', 'utf-8')
      const result = detectSetup({ homeDir: home, env: {}, hasCli: () => false })
      expect(agent(result, 'claude').status).toBe('not_configured')
    })
  })

  describe('pi', () => {
    it('ready with valid models.yaml + env_key present', () => {
      writeModels(home, VALID_MODELS_YAML)
      const result = detectSetup({
        homeDir: home,
        env: { GW_API_KEY: 'gw-secret-value' },
        hasCli: () => false,
      })
      const pi = agent(result, 'pi')
      expect(pi.status).toBe('ready')
      expect(pi.source).toBe('~/.octopus/models.yaml')
      expect(pi.models).toBe(2)
      expect(pi.detail).toContain('GW_API_KEY')
      expect(JSON.stringify(result)).not.toContain('gw-secret-value')
    })

    it('needs_env when models.yaml exists but env_key missing', () => {
      writeModels(home, VALID_MODELS_YAML)
      const result = detectSetup({ homeDir: home, env: {}, hasCli: () => false })
      const pi = agent(result, 'pi')
      expect(pi.status).toBe('needs_env')
      expect(pi.missingEnvKey).toBe('GW_API_KEY')
      expect(pi.detail).toContain('GW_API_KEY')
    })

    it('invalid on YAML syntax error', () => {
      writeModels(home, 'default: pro\nproviders: [unclosed\n')
      const result = detectSetup({ homeDir: home, env: {}, hasCli: () => false })
      const pi = agent(result, 'pi')
      expect(pi.status).toBe('invalid')
      expect(pi.detail).toContain('models.yaml')
    })

    it('invalid on schema error', () => {
      writeModels(home, 'default: pro\ncustom_providers:\n  gw:\n    models: []\n')
      const result = detectSetup({ homeDir: home, env: {}, hasCli: () => false })
      expect(agent(result, 'pi').status).toBe('invalid')
    })

    it('only ~/.pi/agent is not enough', () => {
      fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true })
      const result = detectSetup({ homeDir: home, env: {}, hasCli: () => false })
      const pi = agent(result, 'pi')
      expect(pi.status).toBe('not_configured')
      expect(pi.detected).toBe(true)
      expect(pi.detail).toContain('~/.pi/agent')
    })

    it('builtin provider env mapping works (dashscope)', () => {
      writeModels(home, [
        'default: pro',
        'providers:',
        '  pi:',
        '    pro: dashscope/qwen3.7-plus',
        'custom_providers: {}',
        '',
      ].join('\n'))
      const result = detectSetup({
        homeDir: home,
        env: { DASHSCOPE_API_KEY: 'ds-key' },
        hasCli: () => false,
      })
      const pi = agent(result, 'pi')
      expect(pi.status).toBe('ready')
      expect(pi.detail).toContain('DASHSCOPE_API_KEY')
    })

    it('models without a resolvable providers.pi alias is not_configured', () => {
      writeModels(home, [
        'default: pro',
        'providers:',
        '  pi:',
        '    pro: gw/missing-model',
        'custom_providers:',
        '  gw:',
        '    base_url: https://gateway.example/v1',
        '    env_key: GW_API_KEY',
        '    models:',
        '      - id: model-a',
        '',
      ].join('\n'))
      const result = detectSetup({ homeDir: home, env: { GW_API_KEY: 'x' }, hasCli: () => false })
      expect(agent(result, 'pi').status).toBe('not_configured')
    })
  })

  it('both ready still recommends pi', () => {
    writeModels(home, VALID_MODELS_YAML)
    writeClaudeSettings(home, { env: { ANTHROPIC_AUTH_TOKEN: 'token' } })
    const result = detectSetup({
      homeDir: home,
      env: { GW_API_KEY: 'gw-key' },
      hasCli: () => true,
    })
    expect(agent(result, 'pi').status).toBe('ready')
    expect(agent(result, 'claude').status).toBe('ready')
    expect(result.recommended).toBe('pi')
  })
})
