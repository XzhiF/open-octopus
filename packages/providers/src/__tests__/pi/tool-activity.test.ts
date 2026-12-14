// packages/providers/src/__tests__/pi/tool-activity.test.ts
//
// 2026-12-14：pi 的 tool_execution_start/end 圈出前台工具执行窗口，
// 看门狗在窗口内改用工具预算（模型此时没有事件）。

import { describe, it, expect } from 'vitest'
import { piDeclaredToolTimeoutMs, trackPiToolEvent } from '../../pi/tool-activity'
import { DEFAULT_TOOL_WAIT_TIMEOUT_MS, ToolActivityTracker } from '../../idle-watchdog'

describe('pi tool activity', () => {
  it('bash 的 timeout 单位是秒 → 换算成毫秒；其它工具不声明', () => {
    expect(piDeclaredToolTimeoutMs({ toolName: 'bash', args: { timeout: 600 } })).toBe(600_000)
    expect(piDeclaredToolTimeoutMs({ toolName: 'powershell', input: { timeout: 30 } })).toBe(30_000)
    expect(piDeclaredToolTimeoutMs({ toolName: 'read', args: { timeout: 600 } })).toBeUndefined()
  })

  it('start/end 切换在途状态与预算', () => {
    const tracker = new ToolActivityTracker()
    trackPiToolEvent(
      { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: { timeout: 600 } },
      tracker,
      { floorMs: 300_000 },
    )
    expect(tracker.running).toBe(true)
    expect(tracker.budgetMs).toBe(660_000)

    trackPiToolEvent({ type: 'tool_execution_end', toolCallId: 'c1', toolName: 'bash' }, tracker, {})
    expect(tracker.running).toBe(false)
  })

  it('无自报 timeout → 默认工具预算', () => {
    const tracker = new ToolActivityTracker()
    trackPiToolEvent(
      { type: 'tool_execution_start', toolCallId: 'c2', toolName: 'read' },
      tracker,
      {},
    )
    expect(tracker.budgetMs).toBe(DEFAULT_TOOL_WAIT_TIMEOUT_MS)
  })
})
