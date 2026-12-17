import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  applyContextVariant,
  contextWindowEnv,
  parseAutoCompactPercent,
  parseAutoCompactWindow,
  parseComposerContext,
  parseComposerEffort,
  resolveChatModel,
} from '../routes/agent/composer-options'

const TEST_HOME = path.join(os.tmpdir(), `composer-options-${Date.now()}`)
let previousHome: string | undefined

beforeAll(() => {
  previousHome = process.env.HOME
  process.env.HOME = TEST_HOME
  fs.mkdirSync(path.join(TEST_HOME, '.octopus'), { recursive: true })
  fs.writeFileSync(
    path.join(TEST_HOME, '.octopus', 'models.yaml'),
    [
      'default: pro',
      'providers:',
      '  claude:',
      '    pro-max: E2E_TEST_max',
      '    pro: E2E_TEST_pro',
      '    se: E2E_TEST_se',
      '',
    ].join('\n'),
  )
})

afterAll(() => {
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  try { fs.rmSync(TEST_HOME, { recursive: true, force: true }) } catch { /* non-fatal */ }
})

describe('composer options', () => {
  it('effort 只接受 SDK 支持的五档', () => {
    expect(parseComposerEffort('low')).toBe('low')
    expect(parseComposerEffort('xhigh')).toBe('xhigh')
    expect(parseComposerEffort('max')).toBe('max')
    expect(parseComposerEffort('ultra')).toBeUndefined()
    expect(parseComposerEffort(42)).toBeUndefined()
  })

  it('maxContext 只接受 200k / 1m', () => {
    expect(parseComposerContext('200k')).toBe('200k')
    expect(parseComposerContext('1m')).toBe('1m')
    expect(parseComposerContext('400k')).toBeUndefined()
  })

  it('1M 通过模型名 [1m] 变体启用；200k 回到基础模型', () => {
    expect(applyContextVariant('pro', '1m')).toBe('pro[1m]')
    expect(applyContextVariant('pro[1m]', '200k')).toBe('pro')
    expect(applyContextVariant('qwen3.8-flash[32k]', '1m')).toBe('qwen3.8-flash[1m]')
    expect(applyContextVariant('pro', '200k')).toBe('pro')
    expect(applyContextVariant('pro[1m]', undefined)).toBe('pro[1m]')
    expect(applyContextVariant(undefined, '1m')).toBeUndefined()
  })

  it('聊天模型先按 models.yaml 解析别名，再拼上下文变体', () => {
    expect(resolveChatModel('pro-max', '1m')).toBe('E2E_TEST_max[1m]')
    expect(resolveChatModel('pro', '200k')).toBe('E2E_TEST_pro')
    expect(resolveChatModel('qwen3.8-flash', '1m')).toBe('qwen3.8-flash[1m]')
    // 未知模型选择 → models.yaml default tier（本测试未写 Agent config）
    expect(resolveChatModel(undefined, '1m')).toBe('E2E_TEST_pro[1m]')
  })

  it('未知模型选择时优先 models.yaml default_model，其次 Agent config.yaml 的 model', () => {
    const modelsPath = path.join(TEST_HOME, '.octopus', 'models.yaml')
    const original = fs.readFileSync(modelsPath, 'utf-8')
    const agentDir = path.join(TEST_HOME, '.octopus', 'agent')
    const agentConfig = path.join(agentDir, 'config.yaml')
    try {
      // 1) Agent config fallback（models.yaml 没写 default_model）
      fs.mkdirSync(agentDir, { recursive: true })
      fs.writeFileSync(agentConfig, 'model: claude/pro-max\n')
      expect(resolveChatModel(undefined, '200k')).toBe('E2E_TEST_max')

      // 2) models.yaml default_model 优先于 Agent config
      fs.writeFileSync(modelsPath, original.replace(
        'default: pro',
        'default: pro\ndefault_model:\n  claude: pro\n',
      ))
      expect(resolveChatModel(undefined, '200k')).toBe('E2E_TEST_pro')
    } finally {
      fs.writeFileSync(modelsPath, original)
      try { fs.rmSync(agentConfig, { force: true }) } catch { /* non-fatal */ }
    }
  })

  it('Pi 路径：默认模型按 provider=pi 解析，不拼 Claude 的 [1m] 变体', () => {
    expect(resolveChatModel('max', undefined, undefined, 'pi')).toBe('max')
    expect(resolveChatModel(undefined, '1m', undefined, 'pi')).toBeDefined()
  })

  it('上下文档钉成 SDK 有效窗口 env（200K / 1M）', () => {
    expect(contextWindowEnv('200k')).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' })
    expect(contextWindowEnv('1m')).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' })
    expect(contextWindowEnv(undefined)).toBeUndefined()
  })

  it('自动压缩点（Claude）接受 200K–800K，越界/非数字 → undefined', () => {
    expect(parseAutoCompactWindow(400_000)).toBe(400_000)
    expect(parseAutoCompactWindow('500000')).toBe(500_000)
    expect(parseAutoCompactWindow(200_000)).toBe(200_000)
    expect(parseAutoCompactWindow(800_000)).toBe(800_000)
    expect(parseAutoCompactWindow(199_999)).toBeUndefined()
    expect(parseAutoCompactWindow(900_000)).toBeUndefined()
    expect(parseAutoCompactWindow('abc')).toBeUndefined()
    expect(parseAutoCompactWindow(undefined)).toBeUndefined()
    expect(parseAutoCompactWindow(null)).toBeUndefined()
  })

  it('自动压缩点（Pi）接受 20–80%', () => {
    expect(parseAutoCompactPercent(40)).toBe(40)
    expect(parseAutoCompactPercent('80')).toBe(80)
    expect(parseAutoCompactPercent(20)).toBe(20)
    expect(parseAutoCompactPercent(19)).toBeUndefined()
    expect(parseAutoCompactPercent(81)).toBeUndefined()
    expect(parseAutoCompactPercent(null)).toBeUndefined()
  })

  it('设了自动压缩点时 env 优先于档位映射；未设置才回落', () => {
    // 用户设了 400K：即使档位是 1M，也按 400K 传给 CLI。
    expect(contextWindowEnv('1m', 400_000)).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' })
    expect(contextWindowEnv('200k', 300_000)).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' })
    // 未设置：保持旧的档位映射。
    expect(contextWindowEnv('1m')).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' })
    // 两者都没有：必须完全不传（否则「跟随默认」被钉死）。
    expect(contextWindowEnv(undefined, undefined)).toBeUndefined()
  })
})
