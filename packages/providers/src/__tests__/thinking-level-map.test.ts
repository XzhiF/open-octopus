/**
 * efforts → pi thinkingLevelMap 的收敛规则 + 注册链路。
 *
 * 背景（2026-12-07）：models.yaml 的 `efforts` 原本只喂给 UI（/models/available），
 * providers 层从来没消费过 —— 用户能在界面上看到 low/high/max，选了却只会把
 * pi 的档位名（minimal/medium/xhigh…）原样发给上游，GLM 这类只认三档的模型直接 400。
 * 这里锁住「永不向上游发送模型没声明过的值」这条不变量。
 */
import { describe, it, expect } from 'vitest'
import { effortsToThinkingLevelMap, ensureCustomProvidersRegistered } from '../pi/pi-sdk-adapter'

describe('effortsToThinkingLevelMap', () => {
  it('把 5 个 pi 档位压到 3 档模型上（GLM: low/high/max）', () => {
    expect(effortsToThinkingLevelMap(['low', 'high', 'max'])).toEqual({
      off: null,
      minimal: 'low',
      low: 'low',
      medium: 'high',
      high: 'high',
      xhigh: 'max',
    })
  })

  it('未声明 off → off 映射 null（关不掉，clamp 到最低档）', () => {
    expect(effortsToThinkingLevelMap(['low', 'max'])!.off).toBeNull()
  })

  it('显式声明 off → off 映射成该值（可关闭思考）', () => {
    // ladder 只剩 2 档（low/max）：5 个 pi 档位按位置向下取整分配，低位扎堆最低档。
    expect(effortsToThinkingLevelMap(['off', 'low', 'max'])).toEqual({
      off: 'off',
      minimal: 'low',
      low: 'low',
      medium: 'low',
      high: 'low',
      xhigh: 'max',
    })
  })

  it('单档模型：所有 pi 档位都落到那一档', () => {
    const map = effortsToThinkingLevelMap(['high'])!
    expect(new Set(Object.values(map).filter(v => v !== null))).toEqual(new Set(['high']))
  })

  it('永不造出上游没声明过的值', () => {
    const map = effortsToThinkingLevelMap(['low', 'high', 'max'])!
    const declared = new Set(['low', 'high', 'max'])
    for (const v of Object.values(map)) {
      if (v === null) continue
      expect(declared.has(v)).toBe(true)
    }
  })

  it('大小写/空格归一', () => {
    expect(effortsToThinkingLevelMap([' LOW ', 'High', 'MAX '])).toEqual(
      effortsToThinkingLevelMap(['low', 'high', 'max']),
    )
  })

  it('未配 / 空数组 / 只有 off → undefined（不生成映射，交给 pi 直传）', () => {
    expect(effortsToThinkingLevelMap(undefined)).toBeUndefined()
    expect(effortsToThinkingLevelMap([])).toBeUndefined()
    expect(effortsToThinkingLevelMap(['off'])).toBeUndefined()
  })
})

describe('ensureCustomProvidersRegistered 把 efforts / thinking_format 落到 pi 模型定义', () => {
  const capture = (models: unknown[], thinkingFormat?: string) => {
    let captured: any
    const registry = {
      getAll: () => [],
      registerProvider: (_name: string, cfg: any) => { captured = cfg },
    }
    const providerModels = models.map((m: any) => m)
    ensureCustomProvidersRegistered(
      registry,
      { GZMIYUAN_API_KEY: 'test-key' },
      {
        gzmiyuan: {
          base_url: 'https://example.test/v1',
          env_key: 'GZMIYUAN_API_KEY',
          models: providerModels,
        },
      },
    )
    void thinkingFormat
    return captured
  }

  it('带 efforts 的模型拿到 thinkingLevelMap', () => {
    const cfg = capture([
      { id: 'ZHIPU/GLM-5.3-Flash', reasoning: true, efforts: ['low', 'high', 'max'] },
    ])
    expect(cfg.models[0].thinkingLevelMap).toEqual({
      off: null,
      minimal: 'low',
      low: 'low',
      medium: 'high',
      high: 'high',
      xhigh: 'max',
    })
  })

  it('带 thinking_format 的模型拿到 compat.thinkingFormat', () => {
    const cfg = capture([{ id: 'qwen3.8-flash', reasoning: true, thinking_format: 'qwen' }])
    expect(cfg.models[0].compat).toEqual({ thinkingFormat: 'qwen' })
  })

  it('两者都没配 → 不写这些字段（保持 pi 自动探测）', () => {
    const cfg = capture([{ id: 'deepseek-v4-flash', reasoning: true }])
    expect(cfg.models[0].thinkingLevelMap).toBeUndefined()
    expect(cfg.models[0].compat).toBeUndefined()
  })
})
