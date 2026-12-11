// 自动压缩点的纯函数（2026-12-11 用户原型）：
// Claude 绝对值夹取 200K–800K、阈值 −33K；Pi 百分比夹取 20–maxPct、换算 reserveTokens。

import { describe, expect, it } from 'vitest'
import {
  CLAUDE_AUTO_COMPACT_HEADROOM,
  CLAUDE_AUTO_COMPACT_MAX,
  CLAUDE_AUTO_COMPACT_MIN,
  PI_AUTO_COMPACT_MAX_PCT,
  PI_AUTO_COMPACT_MIN_PCT,
  clampClaudeAutoCompactWindow,
  clampPiAutoCompactPercent,
  percentToReserveTokens,
  percentToTokens,
  piAutoCompactMaxPercent,
  tokensToPercent,
} from '../composer-settings'

describe('Claude 自动压缩点', () => {
  it('夹取在 200K–800K', () => {
    expect(clampClaudeAutoCompactWindow(100_000)).toBe(CLAUDE_AUTO_COMPACT_MIN)
    expect(clampClaudeAutoCompactWindow(900_000)).toBe(CLAUDE_AUTO_COMPACT_MAX)
    expect(clampClaudeAutoCompactWindow(400_000)).toBe(400_000)
    expect(clampClaudeAutoCompactWindow(Number.NaN)).toBe(400_000)
  })

  it('CLI 预留 33K（实际触发 = 设定值 − 33K）', () => {
    expect(CLAUDE_AUTO_COMPACT_HEADROOM).toBe(33_000)
  })
})

describe('Pi 自动压缩点', () => {
  it('百分比夹取 20–80；1M 窗口 40% = 419K（1,048,576 的真实换算）', () => {
    expect(clampPiAutoCompactPercent(10)).toBe(PI_AUTO_COMPACT_MIN_PCT)
    expect(clampPiAutoCompactPercent(95)).toBe(PI_AUTO_COMPACT_MAX_PCT)
    expect(percentToTokens(40, 1_048_576)).toBe(419_430)
  })

  it('小窗口按 keepRecent 收紧上限，但不低于 20%', () => {
    // 32K 窗口：(32768−20000)/32768 ≈ 38.9% → 上限 38
    expect(piAutoCompactMaxPercent(32_768)).toBe(38)
    // 1M 窗口仍封顶 80
    expect(piAutoCompactMaxPercent(1_048_576)).toBe(80)
    // 极小窗口不会低于 20
    expect(piAutoCompactMaxPercent(20_000)).toBe(PI_AUTO_COMPACT_MIN_PCT)
  })

  it('百分比 → reserveTokens = 窗口 − 压缩点', () => {
    expect(percentToReserveTokens(40, 1_048_576)).toBe(1_048_576 - 419_430)
    // 小窗口：80% 被上限收紧到 20%，余量 = 10000 − 2000。
    expect(percentToReserveTokens(80, 10_000)).toBe(8_000)
  })

  it('token → 百分比换算可逆（同窗口内）', () => {
    expect(tokensToPercent(500_000, 1_048_576)).toBe(48)
    expect(tokensToPercent(500_000, undefined)).toBeNull()
  })
})
