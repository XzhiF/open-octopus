import { describe, expect, it } from 'vitest'
import {
  MoaConfigSchema,
  ModelAliasConfigSchema,
  DEFAULT_MODEL_ALIASES,
} from '../index'

describe('MoaConfigSchema', () => {
  it('empty object → documented defaults', () => {
    const cfg = MoaConfigSchema.parse({})
    expect(cfg.max_models).toBe(5)
    expect(cfg.default_count).toBe(3)
    expect(cfg.timeout_seconds).toBe(900)
    expect(cfg.artifact_required).toBe(true)
    expect(cfg.max_summary_chars).toBe(1200)
    expect(cfg.models).toEqual([])
    expect(cfg.presets).toEqual([])
  })

  it('rejects max_models above 5 / below 2', () => {
    expect(MoaConfigSchema.safeParse({ max_models: 6 }).success).toBe(false)
    expect(MoaConfigSchema.safeParse({ max_models: 1 }).success).toBe(false)
  })

  it('rejects presets with fewer than 2 models', () => {
    expect(MoaConfigSchema.safeParse({
      presets: [{ label: 'one', models: ['a'] }],
    }).success).toBe(false)
  })

  it('rejects presets with more than 5 models', () => {
    expect(MoaConfigSchema.safeParse({
      presets: [{ label: 'six', models: ['a', 'b', 'c', 'd', 'e', 'f'] }],
    }).success).toBe(false)
  })

  it('accepts the real config shape (moa.models with effort; legacy role is dropped)', () => {
    const cfg = MoaConfigSchema.parse({
      models: [
        { id: 'miyuanai/deepseek-v4-flash', label: 'DeepSeek V4 Flash' },
        // 旧 yaml 可能还写着 role：专家不再分角色（同一题目），解析时静默丢弃。
        { id: 'miyuanai/ZHIPU/GLM-5.3-Flash', label: 'GLM-5.3 Flash', role: '中文视角', effort: 'high' },
      ],
    })
    expect(cfg.models).toHaveLength(2)
    expect(cfg.models[1].effort).toBe('high')
    expect('role' in cfg.models[1]).toBe(false)
  })
})

describe('ModelAliasConfigSchema.moa compatibility', () => {
  it('old yaml without moa still parses with defaults', () => {
    const cfg = ModelAliasConfigSchema.parse({ default: 'pro', providers: {} })
    expect(cfg.moa.max_models).toBe(5)
    expect(cfg.moa.default_count).toBe(3)
  })

  it('DEFAULT_MODEL_ALIASES ships a fully-populated moa block', () => {
    expect(DEFAULT_MODEL_ALIASES.moa.max_models).toBe(5)
    expect(DEFAULT_MODEL_ALIASES.moa.models).toEqual([])
  })
})
