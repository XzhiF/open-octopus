// 2026-11-30 用户：最大化聊天窗 → 右栏让位。登记表 + hook 的契约。

import { describe, it, expect, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  anyWindowMaxed,
  resetMaxWindowsForTest,
  setWindowMaxed,
  useAnyWindowMaxed,
} from '../max-windows'

describe('max-windows 登记表', () => {
  beforeEach(() => resetMaxWindowsForTest())

  it('任一窗最大化即为真；最后一个还原才回到假', () => {
    const { result } = renderHook(() => useAnyWindowMaxed())
    expect(result.current).toBe(false)
    expect(anyWindowMaxed()).toBe(false)

    act(() => setWindowMaxed('console', true))
    expect(result.current).toBe(true)

    act(() => setWindowMaxed('win:w1', true))
    expect(result.current).toBe(true)

    act(() => setWindowMaxed('console', false))
    expect(result.current).toBe(true)
    expect(anyWindowMaxed()).toBe(true)

    act(() => setWindowMaxed('win:w1', false))
    expect(result.current).toBe(false)
    expect(anyWindowMaxed()).toBe(false)
  })

  it('重复登记 / 重复注销幂等', () => {
    setWindowMaxed('console', true)
    setWindowMaxed('console', true)
    expect(anyWindowMaxed()).toBe(true)

    setWindowMaxed('console', false)
    setWindowMaxed('console', false)
    expect(anyWindowMaxed()).toBe(false)
  })
})
