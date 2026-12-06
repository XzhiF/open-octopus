import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextZ, nextZAbove, resetZForTest } from '../z-order'
import { useFloatingZ } from '../use-window-z'

describe('z-order · treewin 与共享栈', () => {
  beforeEach(() => resetZForTest())

  it('nextZAbove 取号后仍排在最近一次 nextZ 之上', () => {
    let last = 0
    for (let i = 0; i < 150; i += 1) last = nextZ() // chat 多次点击，早已越过 202
    expect(last).toBeGreaterThan(202)
    expect(nextZAbove(202)).toBeGreaterThan(last)
  })

  it('treewin 打开即压过已抬高的 chat；再点 chat 又能抬回来', () => {
    let chatZ = 0
    for (let i = 0; i < 150; i += 1) chatZ = nextZ()

    const { result } = renderHook(() => useFloatingZ(true))
    expect(result.current.z).toBeGreaterThan(chatZ)

    const treeZ = result.current.z
    expect(nextZ()).toBeGreaterThan(treeZ)
  })

  it('常驻但关闭的窗不取号：不能把共享计数器抬高（2026-12-06 用户）', () => {
    const closed = renderHook(() => useFloatingZ(false))
    expect(closed.result.current.z).toBe(202)
    // 关闭窗挂载后，主 chat 第一次取号仍是 101（右栏 160 依然压得住它）。
    expect(nextZ()).toBe(101)
  })
})
