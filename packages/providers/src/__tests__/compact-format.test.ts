import { describe, it, expect } from 'vitest'
import { formatCompactTokens } from '../compact-format'

describe('formatCompactTokens — 压缩回执的 token 单位', () => {
  it('千位以下保持原数字', () => {
    expect(formatCompactTokens(0)).toBe('0')
    expect(formatCompactTokens(200)).toBe('200')
    expect(formatCompactTokens(999)).toBe('999')
  })

  it('K / M 单位，保留一位小数并去掉 .0', () => {
    expect(formatCompactTokens(1_000)).toBe('1K')
    expect(formatCompactTokens(16_148)).toBe('16.1K')
    expect(formatCompactTokens(50_500)).toBe('50.5K')
    expect(formatCompactTokens(504_200)).toBe('504.2K')
    expect(formatCompactTokens(1_000_000)).toBe('1M')
    expect(formatCompactTokens(1_250_000)).toBe('1.3M')
  })
})
