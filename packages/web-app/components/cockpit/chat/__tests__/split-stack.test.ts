// 第 4 格「后台卡片堆」的几何契约（2026-12-09 第 10~13 轮）
//
// 用户口径：坞里最多 3 个正常格 + 第 4 格是手机式卡片栈；超过 4 扇会话全进那一格，
// 不再把窗挤到底部条；卡片只画定格快照，激活了才渲染整条会话。

import { describe, expect, it } from 'vitest'
import {
  SPLIT_STACK_SLOT,
  splitIsStack,
  splitRects,
  splitStackIds,
  type SplitArea,
} from '../split-layout'

const AREA: SplitArea = { x: 12, y: 72, w: 1476, h: 870 }

describe('splitIsStack', () => {
  it('4 格版式 + 超过 4 扇 → 第 4 格变卡片堆', () => {
    expect(splitIsStack('4v', 4)).toBe(false)
    expect(splitIsStack('4v', 5)).toBe(true)
    expect(splitIsStack('4g', 6)).toBe(true)
  })

  it('3 格版式永远不是卡片堆（一格一扇，多的进底部条）', () => {
    expect(splitIsStack('3c', 5)).toBe(false)
    expect(splitIsStack('2v', 9)).toBe(false)
  })
})

describe('splitStackIds', () => {
  it('卡片堆装的是第 4 格起的所有窗', () => {
    const slots = ['main', 'w1', 'w2', 'w3', 'w4', 'w5']
    expect(splitStackIds(slots, '4v')).toEqual(['w3', 'w4', 'w5'])
  })

  it('不到 5 扇时卡片堆为空（前 4 扇各占一格）', () => {
    expect(splitStackIds(['main', 'w1', 'w2', 'w3'], '4v')).toEqual([])
  })

  it('3 格版式下没有卡片堆', () => {
    expect(splitStackIds(['main', 'w1', 'w2', 'w3', 'w4'], '3c')).toEqual([])
  })
})

describe('卡片堆那一格的几何', () => {
  it('第 4 格就是四列的最后一列（SPLIT_STACK_SLOT = 3）', () => {
    expect(SPLIT_STACK_SLOT).toBe(3)
    const rects = splitRects('4v', AREA, 0.5, 0.5)
    expect(rects).toHaveLength(4)
    const last = rects[3]
    // 贴着坞区右缘
    expect(last.x + last.w).toBe(AREA.x + AREA.w)
    // 与前几列等宽（1:1:1:1）
    expect(Math.abs(last.w - rects[0].w)).toBeLessThanOrEqual(2)
  })

  it('不管坞里多少扇，卡片堆都在第 4 格（不会把第 4 格撑大）', () => {
    const rects = splitRects('4v', AREA, 0.5, 0.5)
    const total = rects.reduce((sum, r) => sum + r.w, 0)
    expect(total).toBeLessThanOrEqual(AREA.w)
    expect(Math.max(...rects.map((r) => r.w)) - Math.min(...rects.map((r) => r.w))).toBeLessThanOrEqual(2)
  })
})
