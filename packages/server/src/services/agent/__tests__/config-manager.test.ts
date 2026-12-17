import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import path from 'path'
import os from 'os'

// Isolated temp directory for this test suite
const MOCK_AGENT_DIR = vi.hoisted(() => {
  const p = require('path') as typeof import('path')
  const o = require('os') as typeof import('os')
  return p.join(o.tmpdir(), `octopus-test-config-${process.pid}`)
})

vi.mock('../paths', async () => {
  const p = require('path') as typeof import('path')
  const actual = await vi.importActual<typeof import('../paths')>('../paths')
  return {
    ...actual,
    getAgentDir: () => MOCK_AGENT_DIR,
    getAgentMemoryDir: () => p.join(MOCK_AGENT_DIR, 'memory'),
    getClonesDir: () => p.join(MOCK_AGENT_DIR, 'clones'),
    getCloneDir: (name: string) => p.join(MOCK_AGENT_DIR, 'clones', name),
    getAgentSkillsDir: () => p.join(MOCK_AGENT_DIR, 'skills'),
    getPersonaPath: () => p.join(MOCK_AGENT_DIR, 'persona.md'),
    getAgentConfigPath: () => p.join(MOCK_AGENT_DIR, 'config.yaml'),
    getReportsDir: () => p.join(MOCK_AGENT_DIR, 'reports'),
    getDebugTracesDir: () => p.join(MOCK_AGENT_DIR, 'debug', 'traces'),
    getExperiencesDir: () => p.join(MOCK_AGENT_DIR, 'evolution', 'experiences'),
    getDailyMemoryDir: () => p.join(MOCK_AGENT_DIR, 'memory', 'daily'),
    getLongTermMemoryPath: () => p.join(MOCK_AGENT_DIR, 'memory', 'long-term.md'),
    getNotificationQueueDir: () => p.join(MOCK_AGENT_DIR, 'notification-queue'),
    getOctopusHome: () => p.dirname(MOCK_AGENT_DIR),
  }
})

import { ConfigManager } from '../config-manager'
import { getAgentDir, getAgentConfigPath } from '../paths'
import fs from 'fs'
import yaml from 'js-yaml'

describe('ConfigManager', () => {
  const testOrg = `test-config-${Date.now()}`
  const agentDir = getAgentDir()
  const configPath = getAgentConfigPath()

  let manager: ConfigManager

  beforeEach(() => {
    manager = new ConfigManager()
    fs.mkdirSync(agentDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(MOCK_AGENT_DIR, { recursive: true, force: true })
  })

  it('returns defaults when config file does not exist', () => {
    const result = manager.loadConfig(testOrg)
    expect(result.config.model).toBe('')
    expect(result.config.timeout).toBe(300)
    expect(result.degraded).toBe(true)
    expect(result.warnings.length).toBeGreaterThan(0)
  })

  it('loads valid config.yaml', () => {
    const config = { model: 'pro', timeout: 120, max_clones: 3 }
    fs.writeFileSync(configPath, yaml.dump(config), 'utf-8')

    const result = manager.loadConfig(testOrg)
    expect(result.config.model).toBe('pro')
    expect(result.config.timeout).toBe(120)
    expect(result.config.max_clones).toBe(3)
    expect(result.degraded).toBe(false)
  })

  it('degrades gracefully on corrupt YAML', () => {
    fs.writeFileSync(configPath, '{ invalid yaml [[', 'utf-8')

    const result = manager.loadConfig(testOrg)
    expect(result.config.model).toBe('')
    expect(result.degraded).toBe(true)
    expect(result.warnings.some(w => w.includes('YAML parse error'))).toBe(true)
  })

  it('updates config and writes to file', () => {
    fs.writeFileSync(configPath, yaml.dump({ model: 'se' }), 'utf-8')
    manager.clearCache(testOrg)

    manager.updateConfig(testOrg, { timeout: 600 })
    manager.clearCache(testOrg)

    const result = manager.loadConfig(testOrg)
    expect(result.config.timeout).toBe(600)
    expect(result.config.model).toBe('se')
  })

  it('accepts full Pi provider/model refs and rejects invalid legacy values', () => {
    fs.writeFileSync(
      configPath,
      yaml.dump({ model: 'pi/gzmiyuan/deepseek-v4-flash', timeout: 120 }),
      'utf-8',
    )
    const valid = manager.loadConfig(testOrg)
    expect(valid.degraded).toBe(false)
    expect(valid.config.model).toBe('pi/gzmiyuan/deepseek-v4-flash')

    fs.writeFileSync(configPath, yaml.dump({ model: 'opus[1m]' }), 'utf-8')
    manager.clearCache(testOrg)
    const invalid = manager.loadConfig(testOrg)
    expect(invalid.degraded).toBe(true)
    expect(invalid.config.model).toBe('')
  })

  it('ensureModel fills a missing model and preserves the rest of the file', () => {
    fs.writeFileSync(configPath, '# 保留注释\nmodel: \ntimeout: 444\nmax_clones: 2\n', 'utf-8')

    const changed = manager.ensureModel(testOrg, { resolveDefaultModel: () => 'pi/pro-max' })
    expect(changed).toBe(true)
    const content = fs.readFileSync(configPath, 'utf-8')
    expect(content).toContain('# 保留注释')
    expect(content).toContain('model: pi/pro-max')
    expect(content).toContain('timeout: 444')
    expect(manager.loadConfig(testOrg).config.model).toBe('pi/pro-max')
  })

  it('ensureModel repairs a legacy invalid model (opus[1m])', () => {
    fs.writeFileSync(configPath, 'model: opus[1m]\ntimeout: 120\n', 'utf-8')

    expect(manager.ensureModel(testOrg, { resolveDefaultModel: () => 'pi/pro-max' })).toBe(true)
    expect(fs.readFileSync(configPath, 'utf-8')).toContain('model: pi/pro-max')
    expect(fs.readFileSync(configPath, 'utf-8')).toContain('timeout: 120')
  })

  it('ensureModel never overwrites an existing valid model', () => {
    fs.writeFileSync(configPath, 'model: claude/pro\ntimeout: 120\n', 'utf-8')
    const before = fs.readFileSync(configPath, 'utf-8')

    expect(manager.ensureModel(testOrg, { resolveDefaultModel: () => 'pi/pro-max' })).toBe(false)
    expect(fs.readFileSync(configPath, 'utf-8')).toBe(before)
  })

  it('ensureModel does not touch corrupt YAML or invent a value when none is configured', () => {
    fs.writeFileSync(configPath, '{ invalid yaml [[', 'utf-8')
    expect(manager.ensureModel(testOrg, { resolveDefaultModel: () => 'pi/pro-max' })).toBe(false)
    expect(fs.readFileSync(configPath, 'utf-8')).toBe('{ invalid yaml [[')

    fs.writeFileSync(configPath, 'timeout: 120\n', 'utf-8')
    expect(manager.ensureModel(testOrg, { resolveDefaultModel: () => undefined })).toBe(false)
    expect(fs.readFileSync(configPath, 'utf-8')).toBe('timeout: 120\n')
  })
})
