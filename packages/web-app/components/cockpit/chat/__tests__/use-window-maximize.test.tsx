// 2026-11-30 用户：编队 chat 窗最大化 / 还原 —— 几何、还原点、resize 跟随、
// 以及「最大化算一次聚焦」（onRaise）的契约。

import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { CockpitRect, CockpitWindowsApi } from '../../state/cockpit-state'
import { cockpitMaxRect } from '../geometry'
import { anyWindowMaxed, resetMaxWindowsForTest } from '../max-windows'
import { useWindowMaximize } from '../use-window-maximize'

const ORIGINAL = { width: window.innerWidth, height: window.innerHeight }

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

afterEach(() => {
  setViewport(ORIGINAL.width, ORIGINAL.height)
  resetMaxWindowsForTest()
})

function fakeWins() {
  const patchWindowRect = vi.fn()
  const wins = { patchWindowRect } as unknown as CockpitWindowsApi
  return { wins, patchWindowRect }
}

const RECT: CockpitRect = { x: 120, y: 66, w: 560, h: 520 }

describe('useWindowMaximize', () => {
  it('最大化 → 视口满幅；还原 → 回到原几何；两次都算一次聚焦', () => {
    setViewport(1024, 768)
    const { wins, patchWindowRect } = fakeWins()
    const onRaise = vi.fn()
    const { result, rerender } = renderHook(
      (props: { rect: CockpitRect }) => useWindowMaximize('w1', wins, props.rect, onRaise),
      { initialProps: { rect: RECT } },
    )

    act(() => result.current.toggleMax())
    expect(result.current.maxed).toBe(true)
    expect(patchWindowRect).toHaveBeenLastCalledWith('w1', cockpitMaxRect({ width: 1024, height: 768 }))
    // 最大化登记 → 右栏让位（CockpitRightRail 读同一份表）。
    expect(anyWindowMaxed()).toBe(true)

    // 宿主把 rect 更新成最大化后的几何再渲染 —— 还原点仍是原来的 RECT。
    rerender({ rect: cockpitMaxRect({ width: 1024, height: 768 }) })
    act(() => result.current.toggleMax())
    expect(result.current.maxed).toBe(false)
    expect(patchWindowRect).toHaveBeenLastCalledWith('w1', RECT)
    expect(anyWindowMaxed()).toBe(false)

    expect(onRaise).toHaveBeenCalledTimes(2)
  })

  it('最大化期间跟随视口 resize', () => {
    setViewport(1024, 768)
    const { wins, patchWindowRect } = fakeWins()
    const { result } = renderHook(() => useWindowMaximize('w1', wins, RECT, () => {}))

    act(() => result.current.toggleMax())
    patchWindowRect.mockClear()

    setViewport(1200, 900)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(patchWindowRect).toHaveBeenCalledWith('w1', cockpitMaxRect({ width: 1200, height: 900 }))
  })
})
