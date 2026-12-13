// v25-duo（2026-12-11 用户）：双窗并排的几何 + 槽位契约。
//
// 三条不变量：
//   1. 两栏等宽并排，缝固定（不做可拖比例 —— 用户「位置别变，没有复位功能」）；
//   2. 右栏那扇吃右半；不并排／在后台的窗必须 hidden（否则会整扇盖上来）；
//   3. 后台按打开顺序排，点哪张换内容、卡片本身不重排。

import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { duoRects, duoPairRects, duoStackShown, duoTabOrder, duoTabRect, DUO_GAP, DUO_STACK_VISIBLE, DUO_TAB_H } from '../duo-layout'

describe('duoRects', () => {
  const area = { x: 625, y: 66, w: 875, h: 828 }

  it('左右各半，中间留缝', () => {
    const [l, r] = duoRects(area)
    expect(l.x).toBe(625)
    expect(l.y).toBe(66)
    expect(l.h).toBe(828)
    expect(r.x).toBe(l.x + l.w + DUO_GAP)
    // 两边加起来 + 缝 = 区宽（允许 1px 取整误差）
    expect(Math.abs(l.w + r.w + DUO_GAP - area.w)).toBeLessThanOrEqual(1)
    expect(Math.abs(l.w - r.w)).toBeLessThanOrEqual(1)
  })

  it('宽度极小也不返回负数', () => {
    const [l, r] = duoRects({ x: 0, y: 0, w: 4, h: 10 })
    expect(l.w).toBeGreaterThanOrEqual(0)
    expect(r.w).toBeGreaterThanOrEqual(0)
  })
})

describe('duoStackShown', () => {
  it(`最多显示 ${DUO_STACK_VISIBLE} 张，取最新的那几张`, () => {
    expect(duoStackShown(['a', 'b'])).toEqual(['a', 'b'])
    expect(duoStackShown(['a', 'b', 'c', 'd', 'e'])).toEqual(['c', 'd', 'e'])
  })
})

// ── useSplitSlot 在并排态的分支 ───────────────────────────────────────────
const state = {
  split: { on: false, pinned: false, layout: '2s' as const, slots: [], full: null, rx: 0.5, ry: 0.5, stackCur: null, stackOpen: null },
  duo: {
    withWin: 'w1' as string | null,
    stack: [] as string[],
    // 只有一扇 → order 一条 → 不出 tab 条
    order: ['w1'] as string[],
    on: true,
    mainSide: 'left' as const,
    flipSides: vi.fn(),
    place: vi.fn(),
    swap: vi.fn(),
    exit: vi.fn(),
    drop: vi.fn(),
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
const slotOf = (id: string) => renderHook(() => useSplitSlot(id, FREE)).result.current

describe('useSplitSlot · duo', () => {
  it('右栏那扇：占右半、格号 2、可见', () => {
    const s = slotOf('w1')
    expect(s.inDock).toBe(false)
    expect(s.hidden).toBe(false)
    expect(s.slotNo).toBe(2)
    // 不写死像素：jsdom 视口宽度和生产不同，只验「是右半区」这条契约
    expect(s.rect.w).toBeGreaterThan(100)
    expect(s.rect.x).toBeGreaterThan(FREE.x)
  })

  it('其它窗在并排态一律 hidden（它们要么在后台卡片里、要么还没分配）', () => {
    const s = slotOf('w2')
    expect(s.hidden).toBe(true)
  })
})

describe('duoPairRects · 左右换边', () => {
  const area = { x: 625, y: 66, w: 875, h: 828 }

  it('默认主台在左、会话窗在右', () => {
    const [l, r] = duoRects(area)
    const p = duoPairRects(area)
    expect(p.main).toEqual(l)
    expect(p.side).toEqual(r)
  })

  it('换边后完全对调（用户：「左右换位置，这个能行」）', () => {
    const p = duoPairRects(area, 'right')
    const [l, r] = duoRects(area)
    expect(p.main).toEqual(r)
    expect(p.side).toEqual(l)
  })

  it('两栏加起来仍然铺满（换边不动几何）', () => {
    for (const side of ['left', 'right'] as const) {
      const p = duoPairRects(area, side)
      expect(Math.abs(p.main.w + p.side.w + DUO_GAP - area.w)).toBeLessThanOrEqual(1)
    }
  })
})

describe('useSplitSlot · duo 的 tab 条不占高度', () => {
  it('多一扇只多出 tab，不改变右栏几何（左右两栏严格等高）', () => {
    const solo = slotOf('w1')
    state.duo.order = ['w1', 'w2'] as string[]
    const withTabs = slotOf('w1')
    state.duo.order = ['w1'] as string[]
    expect(solo.hidden).toBe(false)
    expect(withTabs.hidden).toBe(false)
    expect(withTabs.rect.y).toBe(solo.rect.y)
    expect(withTabs.rect.h).toBe(solo.rect.h)
  })
})

describe('duoTabRect', () => {
  const side = { x: 1068, y: 66, w: 432, h: 828 }

  it('贴在窗顶之上，底边与窗顶齐平（用户：切换太往上挪一点）', () => {
    const bar = duoTabRect(side)
    expect(bar.x).toBe(side.x)
    expect(bar.w).toBe(side.w)
    expect(bar.h).toBe(DUO_TAB_H)
    expect(bar.y + bar.h).toBe(side.y)
  })

  it('顶到视口边上时不跑成负数', () => {
    expect(duoTabRect({ x: 0, y: 4, w: 100, h: 100 }).y).toBe(0)
  })
})

describe('duoTabOrder', () => {
  it('就是打开顺序，点谁都不重排（用户：「点击激活不要改变顺序」）', () => {
    expect(duoTabOrder(['w1', 'w2', 'w3'])).toEqual(['w1', 'w2', 'w3'])
    expect(duoTabOrder([])).toEqual([])
  })
})
