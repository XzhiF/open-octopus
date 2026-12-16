// v25 左舷船员归属（2026-12-16 用户）：主对话收起后剩一扇浮窗时，左舷该是那扇窗的
// 船员，而不是退回汐音。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'

const h = vi.hoisted(() => ({
  activeWin: null as string | null,
  state: {
    split: { on: false },
    chatWindow: { open: true, mini: false, docked: false },
    duo: {
      panes: { left: 'main', right: null as string | null, single: true },
    },
    wins: {
      windows: [
        { id: 'w1', min: false },
        { id: 'w2', min: false },
      ],
    },
  },
}))

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => h.state,
}))
vi.mock('../../chat/active-win', () => ({
  useActiveWin: () => h.activeWin,
}))

const { useActiveCrew } = await import('../use-active-crew')

beforeEach(() => {
  h.activeWin = null
  h.state.split.on = false
  h.state.chatWindow = { open: true, mini: false, docked: false }
  h.state.duo.panes = { left: 'main', right: null, single: true }
  h.state.wins.windows = [{ id: 'w1', min: false }, { id: 'w2', min: false }]
})

describe('useActiveCrew', () => {
  it('主对话可见且无焦点窗 → 汐音', () => {
    expect(renderHook(() => useActiveCrew()).result.current).toBe('xiyin')
  })

  it('激活第 1 / 第 2 扇浮窗 → 青柠 / 紫苑', () => {
    h.activeWin = 'w1'
    expect(renderHook(() => useActiveCrew()).result.current).toBe('qingning')
    h.activeWin = 'w2'
    expect(renderHook(() => useActiveCrew()).result.current).toBe('ziyuan')
  })

  it('主对话收起、只剩青柠那扇窗（single）→ 青柠而不是汐音', () => {
    h.state.chatWindow = { open: true, mini: false, docked: true }
    h.state.duo.panes = { left: 'w1', right: null, single: true }
    expect(renderHook(() => useActiveCrew()).result.current).toBe('qingning')
    // 焦点停在 'main'（点过主台）同样按剩下的窗取人。
    h.activeWin = 'main'
    expect(renderHook(() => useActiveCrew()).result.current).toBe('qingning')
  })

  it('主对话收起、两扇非主窗并排 → 取右栏当前窗的船员', () => {
    h.state.chatWindow = { open: true, mini: false, docked: true }
    h.state.duo.panes = { left: 'w1', right: 'w2', single: false }
    expect(renderHook(() => useActiveCrew()).result.current).toBe('ziyuan')
  })

  it('分屏时左舷固定汐音', () => {
    h.state.split.on = true
    h.activeWin = 'w1'
    expect(renderHook(() => useActiveCrew()).result.current).toBe('xiyin')
  })
})
