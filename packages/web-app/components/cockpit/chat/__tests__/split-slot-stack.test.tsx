// 接线契约：坞里 >4 扇时，第 4 格起交给卡片栈（2026-12-09 第 11 轮）
//
// 这一层最容易「组件写了却没接上」：
//   · index <  3  → 正常格，照常渲染
//   · index == 3  → 只有被点开（stackOpen）的那扇渲染，其余挂着当卡片
//   · index >  3  → 全部挂着当卡片（不挂 ChatPane，用户：激活了再要）

import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const state = {
  split: {
    on: true,
    pinned: false,
    layout: '4v' as const,
    slots: ['main', 'w1', 'w2', 'w3', 'w4', 'w5'],
    full: null,
    rx: 0.5,
    ry: 0.5,
    stackCur: 'w3',
    stackOpen: null as string | null,
  },
}

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => state,
}))

vi.mock('../split-frame', () => ({
  useSplitFrame: () => ({ frame: { x: 12, y: 72, w: 1476, h: 870 }, area: { x: 12, y: 72, w: 1476, h: 870 } }),
}))

const { useSplitSlot } = await import('../use-split-slot')

const FREE = { x: 100, y: 100, w: 400, h: 300 }

function slotOf(id: string) {
  return renderHook(() => useSplitSlot(id, FREE)).result.current
}

describe('useSplitSlot · 第 4 格卡片栈', () => {
  it('前 3 格照常渲染（一格一扇）', () => {
    for (const id of ['main', 'w1', 'w2']) {
      const s = slotOf(id)
      expect(s.inDock).toBe(true)
      expect(s.stackParked).toBe(false)
      expect(s.hidden).toBe(false)
    }
  })

  it('第 4 格起默认都「挂在卡片上」——stackParked，不挂 ChatPane', () => {
    expect(slotOf('w3').stackParked).toBe(true)
    expect(slotOf('w4').stackParked).toBe(true)
    expect(slotOf('w5').stackParked).toBe(true)
    // 挂着的时候不给独占几何（否则会盖住第 4 格那层卡片）
    expect(slotOf('w4').hidden).toBe(true)
  })

  it('点开第 4 格里那一扇（stackOpen）→ 它不再 parked，接管第 4 格', () => {
    state.split.stackOpen = 'w3'
    const s = slotOf('w3')
    expect(s.stackParked).toBe(false)
    expect(s.slotNo).toBe(4)
    // 第 5 扇仍然挂着
    expect(slotOf('w4').stackParked).toBe(true)
    state.split.stackOpen = null
  })

  it('被激活的那扇报 stackActive（窗头据此给「⤺ 后台」）', () => {
    state.split.stackOpen = 'w5'
    expect(slotOf('w5').stackActive).toBe(true)
    expect(slotOf('w5').stackParked).toBe(false)
    expect(slotOf('w4').stackActive).toBe(false)
    expect(slotOf('w1').stackActive).toBe(false)
    state.split.stackOpen = null
    expect(slotOf('w5').stackActive).toBe(false)
  })

  it('点开卡片栈里第 2、3 张（index 4/5）也能接管第 4 格 —— 第 14 轮修的 bug', () => {
    state.split.stackOpen = 'w4'
    const s4 = slotOf('w4')
    expect(s4.stackParked).toBe(false)
    expect(s4.slotNo).toBe(4)
    expect(s4.hidden).toBe(false)
    // 第 5 扇还是挂着，不会跟它抢
    expect(slotOf('w5').stackParked).toBe(true)
    state.split.stackOpen = 'w5'
    expect(slotOf('w5').stackParked).toBe(false)
    expect(slotOf('w3').stackParked).toBe(true)
    state.split.stackOpen = null
  })

  it('不满 5 扇时没有卡片栈（4 扇就是 4 格）', () => {
    const before = state.split.slots
    state.split.slots = ['main', 'w1', 'w2', 'w3']
    expect(slotOf('w3').stackParked).toBe(false)
    state.split.slots = before
  })

  it('3 格版式不启用卡片栈（多出来的走底部条）', () => {
    const before = { slots: state.split.slots, layout: state.split.layout }
    state.split.slots = ['main', 'w1', 'w2', 'w3']
    // 4v 才有 4 格；3c 的 capacity 是 3
    state.split.layout = '3c' as never
    expect(slotOf('w3').stackParked).toBe(false)
    state.split.slots = before.slots
    state.split.layout = before.layout
  })
})
