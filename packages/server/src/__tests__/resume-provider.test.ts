import { describe, it, expect } from 'vitest'
import { resumeIdForProvider, usableResumeId } from '../services/agent/resume'

// The resume gate must be provider-aware: Claude pre-validates its transcript
// (a dead id hard-fails the SDK), while Pi rebuilds its own session and
// degrades to a fresh one. Treating a Pi id like a Claude id cleared it every
// turn and broke multi-turn context.

describe('resumeIdForProvider', () => {
  it('trusts a stored Pi session id even without a Claude transcript', () => {
    expect(resumeIdForProvider('pi', '/no/such/cwd', 'pi-abc')).toBe('pi-abc')
  })

  it('still pre-validates Claude ids against the local transcript', () => {
    expect(resumeIdForProvider('claude', '/no/such/cwd', 'sdk-abc')).toBeUndefined()
    expect(usableResumeId('/no/such/cwd', 'sdk-abc')).toBeUndefined()
  })

  it('returns undefined for an empty id regardless of provider', () => {
    expect(resumeIdForProvider('pi', '/x', null)).toBeUndefined()
    expect(resumeIdForProvider('claude', '/x', undefined)).toBeUndefined()
  })
})
