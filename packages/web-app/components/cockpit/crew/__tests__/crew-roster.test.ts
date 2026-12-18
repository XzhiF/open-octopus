// v27（2026-12-17 事项 #11）：窗口绑定船员的分配 / 查找规则。
import { describe, expect, it } from 'vitest'
import { crewOfWindowId, crewOfWin, pickFloatingCrew } from '../crew-roster'

describe('crew-roster · 浮窗船员分配', () => {
  it('空闲池顺序：青柠 → 紫苑；池空（第 3 扇起）回落汐音', () => {
    expect(pickFloatingCrew([])).toBe('qingning')
    expect(pickFloatingCrew(['qingning'])).toBe('ziyuan')
    expect(pickFloatingCrew(['qingning', 'ziyuan'])).toBe('xiyin')
    expect(pickFloatingCrew(['ziyuan'])).toBe('qingning')
    expect(pickFloatingCrew([undefined, null])).toBe('qingning')
  })

  it('按窗口 id 取绑定船员；main / 未知 / 未绑都回落汐音', () => {
    const windows = [
      { id: 'w1', crew: 'qingning' as const },
      { id: 'w2', crew: 'ziyuan' as const },
      { id: 'w3' },
    ]
    expect(crewOfWindowId(windows, 'w1')).toBe('qingning')
    expect(crewOfWindowId(windows, 'w2')).toBe('ziyuan')
    expect(crewOfWindowId(windows, 'w3')).toBe('xiyin')
    expect(crewOfWindowId(windows, 'main')).toBe('xiyin')
    expect(crewOfWindowId(windows, 'w99')).toBe('xiyin')
    expect(crewOfWindowId(windows, null)).toBe('xiyin')
    expect(crewOfWin(undefined)).toBe('xiyin')
  })
})
