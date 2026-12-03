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
})
