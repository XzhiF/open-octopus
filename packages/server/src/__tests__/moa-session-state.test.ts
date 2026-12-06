import { describe, expect, it } from 'vitest'
import { MoaSessionState, newMoaRunId } from '../services/chat/moa-session-state'

const pendingInput = {
  sessionId: 's1',
  topic: 'topic',
  runId: 'run-1',
  space: { dir: '/tmp/x', kind: 'cwd' as const, fallback: false },
  modelsConfirmed: false,
  userTurns: 0,
}

describe('MoaSessionState', () => {
  it('begins, reads and notes user turns', () => {
    const state = new MoaSessionState()
    state.begin(pendingInput)
    expect(state.get('s1')?.topic).toBe('topic')
    state.noteUserTurn('s1')
    expect(state.get('s1')?.userTurns).toBe(1)
  })

  it('completes only for the matching runId', () => {
    const state = new MoaSessionState()
    state.begin(pendingInput)
    state.complete('s1', 'other-run')
    expect(state.get('s1')).not.toBeNull()
    state.complete('s1', 'run-1')
    expect(state.get('s1')).toBeNull()
  })

  it('cancels', () => {
    const state = new MoaSessionState()
    state.begin(pendingInput)
    state.cancel('s1')
    expect(state.get('s1')).toBeNull()
  })

  it('expires after the TTL', async () => {
    const state = new MoaSessionState({ ttlMs: 5 })
    state.begin(pendingInput)
    await new Promise((r) => setTimeout(r, 12))
    expect(state.get('s1')).toBeNull()
  })
})

describe('newMoaRunId', () => {
  it('is timestamp + random and unique', () => {
    const a = newMoaRunId(new Date(2026, 11, 6, 15, 30, 12))
    expect(a).toMatch(/^20261206-153012-[0-9a-f]{6}$/)
    expect(newMoaRunId()).not.toBe(newMoaRunId())
  })
})
