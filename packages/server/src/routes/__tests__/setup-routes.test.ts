import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { createSetupRoutes } from '../setup'
import { getConfigManager } from '../../services/agent/config-manager'

const AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'DASHSCOPE_API_KEY',
  'OPENAI_API_KEY',
]

describe('Setup Routes — /api/setup', () => {
  let tmpDir: string
  let savedEnv: Record<string, string | undefined> = {}

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'octopus-setup-routes-'))
    savedEnv = {}
    for (const key of ['OCTOPUS_SETUP_HOME', 'OCTOPUS_DESKTOP_SETUP', 'OCTOPUS_BRANCH', 'HOME', 'OCTOPUS_HOME', ...AUTH_ENV_KEYS]) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    process.env.OCTOPUS_SETUP_HOME = tmpDir
    process.env.OCTOPUS_HOME = path.join(tmpDir, '.octopus')
    process.env.HOME = tmpDir
    process.env.OCTOPUS_BRANCH = 'desktop'
    getConfigManager().clearCache()
  })

  afterEach(() => {
    getConfigManager().clearCache()
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const app = createSetupRoutes()
  const statePath = () => path.join(tmpDir, '.octopus', 'desktop-setup.json')

  it('GET /status returns state, detection and active flag', async () => {
    const res = await app.request('/status')
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.active).toBe(true)
    expect(data.completed).toBe(false)
    expect(data.skipped).toBe(false)
    expect(data.preferredAgent).toBe('pi')
    expect(data.wizardVersion).toBe(1)
    expect(data.recommended).toBe('pi')
    expect(Array.isArray(data.agents)).toBe(true)
    expect(data.agents.map((a: { id: string }) => a.id)).toEqual(['pi', 'claude'])
    expect(data.paths.modelsYaml).toBe(path.join(tmpDir, '.octopus', 'models.yaml'))
    expect(typeof data.checkedAt).toBe('string')
  })

  it('active is false in dev unless OCTOPUS_DESKTOP_SETUP=1', async () => {
    delete process.env.OCTOPUS_BRANCH
    let res = await app.request('/status')
    expect((await res.json()).active).toBe(false)

    process.env.OCTOPUS_DESKTOP_SETUP = '1'
    res = await app.request('/status')
    expect((await res.json()).active).toBe(true)
  })

  it('POST /complete persists completed + preferredAgent', async () => {
    const res = await app.request('/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'completed', preferredAgent: 'cli' }),
    })
    // invalid preferredAgent is rejected
    expect(res.status).toBe(400)

    const okRes = await app.request('/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'completed', preferredAgent: 'pi' }),
    })
    expect(okRes.status).toBe(200)
    const data = await okRes.json()
    expect(data.ok).toBe(true)
    expect(data.state).toMatchObject({ completed: true, skipped: false, preferredAgent: 'pi' })
    expect(data.state.completedAt).toBeTruthy()
    expect(fs.existsSync(statePath())).toBe(true)

    const status = await (await app.request('/status')).json()
    expect(status.completed).toBe(true)
    expect(status.skipped).toBe(false)
    expect(status.preferredAgent).toBe('pi')
  })

  it('POST /complete with skipped records skipped', async () => {
    const res = await app.request('/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'skipped', preferredAgent: 'claude' }),
    })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.state).toMatchObject({ completed: true, skipped: true, preferredAgent: 'claude' })

    const stateRes = await app.request('/state')
    const state = await stateRes.json()
    expect(state).toMatchObject({ active: true, completed: true, skipped: true, preferredAgent: 'claude' })
  })

  it('POST /complete backfills agent config model when missing (pure Pi)', async () => {
    const modelsDir = path.join(tmpDir, '.octopus')
    fs.mkdirSync(modelsDir, { recursive: true })
    fs.writeFileSync(path.join(modelsDir, 'models.yaml'), [
      'default: pro',
      'default_model: pi/gw/fast',
      'providers:',
      '  pi:',
      '    pro-max: gw/fast',
      'custom_providers:',
      '  gw:',
      '    base_url: https://gateway.example/v1',
      '    env_key: TEST_SETUP_ROUTE_KEY',
      '    models:',
      '      - id: fast',
      '',
    ].join('\n'))
    const agentDir = path.join(modelsDir, 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    const configPath = path.join(agentDir, 'config.yaml')
    fs.writeFileSync(configPath, 'timeout: 123\n')

    const res = await app.request('/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'completed', preferredAgent: 'pi' }),
    })
    expect(res.status).toBe(200)
    const content = fs.readFileSync(configPath, 'utf-8')
    expect(content).toContain('model: pi/pro-max')
    expect(content).toContain('timeout: 123')

    // 已有合法值不再被覆盖
    const before = fs.readFileSync(configPath, 'utf-8')
    await app.request('/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'completed', preferredAgent: 'claude' }),
    })
    expect(fs.readFileSync(configPath, 'utf-8')).toBe(before)
  })

  it('POST /complete rejects invalid body', async () => {
    const badJson = await app.request('/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json',
    })
    expect(badJson.status).toBe(400)

    const badEnum = await app.request('/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'unknown' }),
    })
    expect(badEnum.status).toBe(400)
  })

  it('POST /reset clears state', async () => {
    await app.request('/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'completed', preferredAgent: 'pi' }),
    })
    expect(fs.existsSync(statePath())).toBe(true)

    const res = await app.request('/reset', { method: 'POST' })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.ok).toBe(true)
    expect(data.state).toMatchObject({ completed: false, skipped: false, preferredAgent: 'pi', completedAt: null, wizardVersion: 1 })
    expect(fs.existsSync(statePath())).toBe(false)

    const status = await (await app.request('/status')).json()
    expect(status.completed).toBe(false)
  })

  it('never leaks env secret values in status/state responses', async () => {
    const modelsDir = path.join(tmpDir, '.octopus')
    fs.mkdirSync(modelsDir, { recursive: true })
    fs.writeFileSync(path.join(modelsDir, 'models.yaml'), [
      'default: pro',
      'providers:',
      '  pi:',
      '    pro: gw/model-a',
      'custom_providers:',
      '  gw:',
      '    base_url: https://gateway.example/v1',
      '    env_key: TEST_SETUP_SECRET_KEY',
      '    models:',
      '      - id: model-a',
      '',
    ].join('\n'))
    process.env.TEST_SETUP_SECRET_KEY = 'super-secret-value'
    try {
      const status = await app.request('/status')
      const text = await status.text()
      expect(text).toContain('TEST_SETUP_SECRET_KEY')
      expect(text).not.toContain('super-secret-value')
      const data = JSON.parse(text)
      const pi = data.agents.find((a: { id: string }) => a.id === 'pi')
      expect(pi.status).toBe('ready')
    } finally {
      delete process.env.TEST_SETUP_SECRET_KEY
    }
  })
})
