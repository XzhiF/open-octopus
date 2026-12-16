import { describe, it, expect } from 'vitest'
import { formatStatusForSSE, formatRetryDelay, sanitizeRetryReason } from '../agent/status-sse'

describe('formatStatusForSSE', () => {
  it('retry with reason → message carries the 502 reason + structured retry', () => {
    const out = formatStatusForSSE({
      status: 'requesting',
      retry: { attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: '502 Bad Gateway' },
    })
    expect(out).toEqual({
      status: 'requesting',
      message: '模型请求失败（502 Bad Gateway），2s后重试（1/3）',
      retry: { attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: '502 Bad Gateway' },
    })
  })

  it('retry without reason keeps the busy/rate-limit fallback wording', () => {
    const out = formatStatusForSSE({
      status: 'requesting',
      retry: { attempt: 2, maxAttempts: 3, delayMs: 4000 },
    })
    expect(out.message).toBe('模型请求失败（模型繁忙或限流），4s后重试（2/3）')
    expect(out.retry).toEqual({ attempt: 2, maxAttempts: 3, delayMs: 4000 })
  })

  it('delayMs=0 (retry request already started) → 正在重试 line', () => {
    const out = formatStatusForSSE({
      status: 'requesting',
      retry: { attempt: 2, maxAttempts: 3, delayMs: 0, errorMessage: '502 Bad Gateway' },
    })
    expect(out.message).toBe('模型请求失败（502 Bad Gateway），正在重试（2/3）')
  })

  it('compacting without retry → 上下文压缩中…', () => {
    expect(formatStatusForSSE({ status: 'compacting' })).toEqual({
      status: 'compacting',
      message: '上下文压缩中…',
    })
  })

  it('compacting with retry → 上下文压缩失败（…），Ns后重试（N/M）', () => {
    const out = formatStatusForSSE({
      status: 'compacting',
      retry: { attempt: 1, maxAttempts: 3, delayMs: 8000, errorMessage: '429 Too Many Requests' },
    })
    expect(out.message).toBe('上下文压缩失败（429 Too Many Requests），8s后重试（1/3）')
    expect(out.retry).toMatchObject({ attempt: 1, maxAttempts: 3, delayMs: 8000 })
  })

  it('status null with no retry → empty message (clears the status line)', () => {
    expect(formatStatusForSSE({ status: null })).toEqual({ status: null, message: '' })
  })

  it('sanitizes HTML / whitespace / overlong gateway bodies and strips secrets', () => {
    const raw = `<html>\n<body>502 Bad Gateway\n${'x'.repeat(300)}\n</body></html>`
    const reason = sanitizeRetryReason(raw)!
    expect(reason).not.toContain('<')
    expect(reason).not.toContain('\n')
    expect(reason.length).toBeLessThanOrEqual(161) // 160 + ellipsis
    expect(reason.startsWith('502 Bad Gateway x')).toBe(true)
    expect(sanitizeRetryReason('Bearer ghost-secret-token')).not.toContain('ghost-secret-token')
    expect(sanitizeRetryReason(undefined)).toBeUndefined()
    expect(sanitizeRetryReason('   ')).toBeUndefined()
  })

  it('formatRetryDelay formats seconds / ms / invalid values', () => {
    expect(formatRetryDelay(2000)).toBe('2s')
    expect(formatRetryDelay(1500)).toBe('1.5s')
    expect(formatRetryDelay(500)).toBe('500ms')
    expect(formatRetryDelay(0)).toBe('稍')
    expect(formatRetryDelay(Number.NaN)).toBe('稍')
  })
})
