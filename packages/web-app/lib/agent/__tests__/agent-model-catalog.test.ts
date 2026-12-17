import { describe, expect, it } from 'vitest'
import { parseAgentModelCatalog, canonicalAgentModel } from '../agent-model-catalog'

const YAML = `
default: pro
default_model: pi/gzmiyuan/deepseek-v4-flash
providers:
  pi:
    pro-max: gzmiyuan/deepseek-v4-flash
    pro: gzmiyuan/qwen3.8-flash
  claude:
    pro-max: opus
    pro: sonnet
`

describe('agent model catalog', () => {
  it('lists engine/alias options and maps default full ref to its alias', () => {
    const catalog = parseAgentModelCatalog(YAML)
    expect(catalog.options).toEqual([
      'pi/pro-max',
      'pi/pro',
      'claude/pro-max',
      'claude/pro',
    ])
    expect(catalog.aliasIndex['pi/gzmiyuan/deepseek-v4-flash']).toBe('pi/pro-max')
    expect(canonicalAgentModel('pi/gzmiyuan/deepseek-v4-flash', catalog)).toBe('pi/pro-max')
    expect(canonicalAgentModel('claude/pro', catalog)).toBe('claude/pro')
  })

  it('keeps a full ref when no alias resolves to it, and adds default_model as fallback option', () => {
    const catalog = parseAgentModelCatalog(`
default: pro
default_model: pi/gzmiyuan/deepseek-v4-flash
providers:
  pi:
    pro: gzmiyuan/qwen3.8-flash
`)
    expect(catalog.options).toEqual(['pi/pro', 'pi/gzmiyuan/deepseek-v4-flash'])
    expect(canonicalAgentModel('pi/gzmiyuan/deepseek-v4-flash', catalog))
      .toBe('pi/gzmiyuan/deepseek-v4-flash')
  })

  it('remaps real model refs through aliases even when default_model is a map', () => {
    const catalog = parseAgentModelCatalog(`
default_model:
  claude: opus
  pi: gw/fast
providers:
  pi:
    pro-max: gw/fast
  claude:
    pro-max: opus
`)
    expect(catalog.options).toEqual(['pi/pro-max', 'claude/pro-max'])
    expect(canonicalAgentModel('claude/opus', catalog)).toBe('claude/pro-max')
    expect(canonicalAgentModel('', catalog)).toBe('')
  })

  it('returns empty catalog on invalid YAML', () => {
    expect(parseAgentModelCatalog('{ invalid')).toEqual({ options: [], aliasIndex: {} })
  })
})
