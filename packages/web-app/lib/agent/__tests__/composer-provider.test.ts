import { describe, expect, it } from 'vitest'
import { pickConfiguredProvider } from '../composer-provider'
import { configuredProvidersOf } from '@/lib/model-config-api'

describe('pickConfiguredProvider', () => {
  it('keeps the current provider when it is configured', () => {
    expect(pickConfiguredProvider('claude', ['claude', 'pi'])).toBe('claude')
    expect(pickConfiguredProvider('pi', ['pi'])).toBe('pi')
  })

  it('falls back to Pi first when current is not configured', () => {
    expect(pickConfiguredProvider('claude', ['pi'])).toBe('pi')
    expect(pickConfiguredProvider('claude', ['claude', 'pi'])).toBe('claude')
  })

  it('falls back to Claude when only Claude is configured', () => {
    expect(pickConfiguredProvider('pi', ['claude'])).toBe('claude')
  })

  it('keeps current when nothing is configured or catalog is not loaded yet', () => {
    expect(pickConfiguredProvider('pi', [])).toBe('pi')
    expect(pickConfiguredProvider('claude', undefined)).toBe('claude')
  })
})

describe('configuredProvidersOf', () => {
  it('filters out engines with empty model lists', () => {
    expect(configuredProvidersOf({ claude: [], pi: [{ id: 'gw/a', label: 'A', provider: 'gw' }] })).toEqual(['pi'])
    expect(configuredProvidersOf({ claude: [], pi: [] })).toEqual([])
  })

  it('returns undefined when catalog request failed / not loaded (no keys)', () => {
    expect(configuredProvidersOf({})).toBeUndefined()
  })
})
