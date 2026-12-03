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
})
