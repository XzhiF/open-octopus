import { describe, it, expect } from 'vitest'
import { parseLocalCommand } from '../../pi/local-commands'

// Claude's CLI executes /clear and /compact internally; Pi does not, so the
// provider intercepts these two before prompting. Everything else is a normal
// prompt.

describe('parseLocalCommand', () => {
  it('recognizes /clear', () => {
    expect(parseLocalCommand('/clear')).toEqual({ kind: 'clear' })
    expect(parseLocalCommand('  /clear  ')).toEqual({ kind: 'clear' })
  })

  it('recognizes /compact with and without instructions', () => {
    expect(parseLocalCommand('/compact')).toEqual({ kind: 'compact' })
    expect(parseLocalCommand('/compact keep the API notes')).toEqual({
      kind: 'compact',
      instructions: 'keep the API notes',
    })
  })

  it('leaves normal prompts alone', () => {
    expect(parseLocalCommand('hello')).toBeNull()
    expect(parseLocalCommand('/compactx')).toBeNull()
    expect(parseLocalCommand('/context')).toBeNull()
    expect(parseLocalCommand('/clear please')).toBeNull()
  })

  // 2026-12-03 用户实机：舱内每轮都会在用户消息后追加 <system-reminder>
  // （舱摘要 / 任务 playbook / 角色卡）。命令必须穿透这层包装才算数 ——
  // 否则 /clear 会以纯文本交给模型。
  it('recognizes commands followed by a trailing system-reminder block', () => {
    const reminder = '\n\n<system-reminder>\n舱内 2 个任务待验收\n</system-reminder>'
    expect(parseLocalCommand(`/clear${reminder}`)).toEqual({ kind: 'clear' })
    expect(parseLocalCommand(`  /compact keep the API notes${reminder}`)).toEqual({
      kind: 'compact',
      instructions: 'keep the API notes',
    })
  })

  it('still rejects prose that merely mentions the tags', () => {
    expect(parseLocalCommand('/clear\n\n</system-reminder> says the log')).toBeNull()
    expect(parseLocalCommand('/clear\n\n<system-reminder>a</system-reminder>\nmore text')).toBeNull()
  })
})
