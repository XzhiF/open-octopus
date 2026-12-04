import { describe, it, expect } from 'vitest'
import { buildProviderMessage } from '../services/agent/prompt-reminder'

// 2026-12-03 用户实机：Pi 会话里发 /clear，模型收到的是普通正文。
// 原因是舱内每轮都会在用户消息后追加 <system-reminder>（舱摘要 / playbook /
// 角色卡），命令被包装后 provider 认不出。命令必须原样发。

describe('buildProviderMessage', () => {
  it('keeps the reminder for ordinary messages', () => {
    expect(buildProviderMessage('你好', { provider: 'pi', reminder: '舱摘要' }))
      .toBe('你好\n\n<system-reminder>\n舱摘要\n</system-reminder>')
    expect(buildProviderMessage('你好', { provider: 'claude' })).toBe('你好')
  })

  it('prepends the handoff preamble for a fresh engine switch', () => {
    expect(buildProviderMessage('继续', { provider: 'claude', handoffPreamble: '摘要', reminder: 'r' }))
      .toBe('摘要\n\n继续\n\n<system-reminder>\nr\n</system-reminder>')
  })

  it('sends Pi local commands bare — no handoff preamble, no reminder', () => {
    expect(buildProviderMessage('/clear', {
      provider: 'pi', handoffPreamble: '摘要', reminder: '舱里 2 个任务待验收',
    })).toBe('/clear')
    expect(buildProviderMessage('/compact 保留接口说明', { provider: 'pi', reminder: '舱摘要' }))
      .toBe('/compact 保留接口说明')
  })

  it('does not strip wrappers for Claude (the CLI parses its own commands)', () => {
    expect(buildProviderMessage('/clear', { provider: 'claude', reminder: 'r' }))
      .toBe('/clear\n\n<system-reminder>\nr\n</system-reminder>')
  })
})
