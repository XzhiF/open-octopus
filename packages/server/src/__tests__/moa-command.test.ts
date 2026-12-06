import { describe, expect, it } from 'vitest'
import { parseMoaCommand, buildMoaReminder } from '../services/chat/moa-command'

describe('parseMoaCommand', () => {
  it('parses a plain topic', () => {
    expect(parseMoaCommand('/moa 设计离线优先的笔记同步方案')).toEqual({
      topic: '设计离线优先的笔记同步方案',
    })
  })

  it('parses --models and --count flags', () => {
    const cmd = parseMoaCommand(
      '/moa --models=miyuanai/deepseek-v4-flash,miyuanai/qwen3.8-flash --count=2 设计同步方案',
    )
    expect(cmd).toEqual({
      topic: '设计同步方案',
      models: ['miyuanai/deepseek-v4-flash', 'miyuanai/qwen3.8-flash'],
      count: 2,
    })
  })

  it('keeps multi-line topics', () => {
    const cmd = parseMoaCommand('/moa 第一行\n第二行')
    expect(cmd?.topic).toBe('第一行\n第二行')
  })

  it('parses cancel', () => {
    expect(parseMoaCommand('/moa cancel')).toEqual({ topic: '', cancel: true })
  })

  it('returns an empty topic for a bare /moa', () => {
    expect(parseMoaCommand('/moa')).toEqual({ topic: '' })
    expect(parseMoaCommand('/moa   ')).toEqual({ topic: '' })
  })

  it('strips a trailing system-reminder', () => {
    const cmd = parseMoaCommand('/moa 需求\n<system-reminder>ctx</system-reminder>')
    expect(cmd?.topic).toBe('需求')
  })

  it('does not match /moax or ordinary text', () => {
    expect(parseMoaCommand('/moax 需求')).toBeNull()
    expect(parseMoaCommand('请用 moa 做一下')).toBeNull()
  })
})

describe('buildMoaReminder', () => {
  const pending = {
    sessionId: 's1',
    topic: '设计同步方案',
    runId: 'r1',
    space: { dir: '/tmp/x', kind: 'cwd' as const, fallback: false },
    modelsConfirmed: false,
    userTurns: 0,
    createdAt: 0,
    expiresAt: 0,
  }
  const config = { max_models: 5 } as any

  it('mentions the system gate and the model list tool', () => {
    const text = buildMoaReminder(pending, config, true)
    expect(text).toContain('moa_list_models')
    expect(text).toContain('AskUserQuestion')
    expect(text).toContain('moa_run')
    expect(text).toContain('系统闸门')
  })

  it('tells the agent to run directly on the confirmation turn', () => {
    expect(buildMoaReminder(pending, config, false)).toContain('不要重复提问')
  })

  it('includes command-specified models', () => {
    const text = buildMoaReminder({ ...pending, models: ['miyuanai/a', 'miyuanai/b'] }, config, true)
    expect(text).toContain('用户已在命令里指定模型')
  })
})
