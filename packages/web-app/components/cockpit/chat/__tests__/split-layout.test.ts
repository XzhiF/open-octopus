// v22-split：分屏坞纯几何 / 可用性 / 档位（design 40）。
//
// 这些是「放映 → 回原格」「退出分屏 → 回原位」的地基：几何只由
// 版式 + 坞区 + 格位下标算出，不读窗自己的 rect，因此这里把每条不变式钉住。

import { describe, it, expect } from 'vitest'
import {
  SPLIT_GAP,
  SPLIT_LAYOUT_BY_ID,
  SPLIT_LAYOUTS,
  SPLIT_MAX,
  SPLIT_RX_MAX,
  SPLIT_RX_MIN,
  clampSplitRatio,
  splitAvail,
  splitCapacity,
  splitDefaultLayout,
  splitRects,
  splitTier,
  splitWhy,
} from '../split-layout'

/** 1600×1000 的坞（原型实测 1278×838；这里用近似的 1278×796 内容区）。 */
const BIG = { x: 210, y: 114, w: 1278, h: 796 }
/** 980×760 的坞：788×556 —— 两格 / 田字可以，三列、四列不行（2026-12-09 第 9 轮 4g 放宽到 760×420）。 */
const SMALL = { x: 180, y: 114, w: 788, h: 556 }

function overlaps(a: { x: number; y: number; w: number; h: number }, b: typeof a): boolean {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)
}

describe('splitRects', () => {
  for (const layout of SPLIT_LAYOUTS) {
    it(`${layout.id} 出 ${layout.n} 格：不重叠、都在坞内、铺满`, () => {
      const rects = splitRects(layout.id, BIG)
      expect(rects).toHaveLength(layout.n)
      for (const rect of rects) {
        expect(rect.x).toBeGreaterThanOrEqual(BIG.x)
        expect(rect.y).toBeGreaterThanOrEqual(BIG.y)
        expect(rect.x + rect.w).toBeLessThanOrEqual(BIG.x + BIG.w + 1)
        expect(rect.y + rect.h).toBeLessThanOrEqual(BIG.y + BIG.h + 1)
      }
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          expect(overlaps(rects[i], rects[j])).toBe(false)
        }
      }
      const area = rects.reduce((sum, rect) => sum + rect.w * rect.h, 0)
      expect(area).toBeGreaterThan(BIG.w * BIG.h * 0.9)
    })
  }

  it('2v：左格比右格宽（默认 0.58），中间留缝', () => {
    const [left, right] = splitRects('2v', BIG)
    expect(left.w).toBeGreaterThan(right.w)
    expect(right.x - (left.x + left.w)).toBe(SPLIT_GAP)
    expect(left.h).toBe(BIG.h)
  })

  it('2s：左 2 : 右 1（第 2 个 2 格版式，不再是和 2v 一样的 1:1）', () => {
    const [a, b] = splitRects('2s', BIG)
    const inner = BIG.w - SPLIT_GAP
    expect(a.w).toBe(Math.round(inner * 2 / 3))
    expect(b.w).toBe(inner - a.w)
    // 左格明显更宽（2:1 而不是 1:1）
    expect(a.w / b.w).toBeGreaterThan(1.9)
    expect(a.w / b.w).toBeLessThan(2.1)
    expect(b.x - (a.x + a.w)).toBe(SPLIT_GAP)
    expect(a.h).toBe(BIG.h)
    expect(b.h).toBe(BIG.h)
    // 2:1 是固定比例（不参与拖格线，与对称版式同一口径）
    expect(SPLIT_LAYOUT_BY_ID['2s'].grip).toBeNull()
  })

  it('4g：两行两列（田字）', () => {
    const [a, b, c, d] = splitRects('4g', BIG)
    expect(a.y).toBe(b.y)
    expect(a.x).toBe(c.x)
    expect(c.y).toBeGreaterThan(a.y)
    expect(b.x).toBeGreaterThan(a.x)
    expect(d.y).toBe(c.y)
  })

  it('3c / 4v：等分', () => {
    const trio = splitRects('3c', BIG)
    const widths = trio.map((rect) => rect.w)
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1)
    const quad = splitRects('4v', BIG)
    const qw = quad.map((rect) => rect.w)
    expect(Math.max(...qw) - Math.min(...qw)).toBeLessThanOrEqual(1)
  })

  it('比例可拖：rx 变大左格变宽；越界被夹回', () => {
    const narrow = splitRects('2v', BIG, 0.3)[0]
    const wide = splitRects('2v', BIG, 0.75)[0]
    expect(wide.w).toBeGreaterThan(narrow.w)
    const clamped = splitRects('2v', BIG, 0.99)[0]
    expect(clamped.w).toBe(splitRects('2v', BIG, SPLIT_RX_MAX)[0].w)
    expect(clampSplitRatio('rx', 0.01)).toBe(SPLIT_RX_MIN)
  })
})

describe('可用性', () => {
  it('1600 宽的坞：七种全开', () => {
    const avail = SPLIT_LAYOUTS.filter((layout) => splitAvail(layout.id, BIG)).map((l) => l.id)
    expect(avail).toEqual(['2v', '2s', '2h', '3l', '3t', '3c', '4g', '4v'])
  })

  it('980 宽的坞：只剩 2 格', () => {
    const avail = SPLIT_LAYOUTS.filter((layout) => splitAvail(layout.id, SMALL)).map((l) => l.id)
    // 4g 门槛 760×420 后，788×556 的坞开得了田字（每格 ~390×275，正文够）
    expect(avail).toEqual(['2v', '2s', '2h', '4g'])
    expect(splitWhy('4v', SMALL)).toContain('放不下')
    expect(splitWhy('2v', SMALL)).toContain('并排看两条')
  })

  it('默认版式按格数挑，放不下就降级', () => {
    // 默认「每格一样大」：4 格 = **四列 1:1:1:1（4v）** / 3c 左中右 / 2v 左右（用户第 10 轮）
    expect(splitDefaultLayout(4, BIG)).toBe('4v')
    expect(splitDefaultLayout(3, BIG)).toBe('3c')
    expect(splitDefaultLayout(2, BIG)).toBe('2v')
    // 480 高的坞仍开得了四列；320 高才退成 3c。
    expect(splitDefaultLayout(4, { ...BIG, h: 480 })).toBe('4v')
    // 矮到 300：四列 / 田字 / 三列都开不了 → 只剩 2v
    expect(splitDefaultLayout(4, { ...BIG, h: 300 })).toBe('2v')
    // 788 宽开不了四列（要 1100）→ 掉到田字；再窄到 700 就只剩 2v。
    expect(splitDefaultLayout(4, SMALL)).toBe('4g')
    expect(splitDefaultLayout(4, { ...SMALL, w: 700 })).toBe('2v')
    // 降级链 4v → 4g → 3c → 2v：1050 宽 + 340 高 → 四列要 1100、田字要 420，落 3c
    expect(splitDefaultLayout(4, { ...BIG, w: 1050, h: 340 })).toBe('3c')
  })

  it('坞上限 4 格', () => {
    expect(SPLIT_MAX).toBe(4)
    expect(splitCapacity('4g')).toBe(4)
    expect(splitCapacity('3l')).toBe(3)
  })
})

describe('splitTier（格窗头 / 正文档位）', () => {
  it('窗头按格宽：full ≥740 / mid 480–739 / slim <480', () => {
    expect(splitTier(1280, 838).head).toBe('full')
    expect(splitTier(739, 838).head).toBe('mid')
    expect(splitTier(535, 432).head).toBe('mid')
    expect(splitTier(479, 400).head).toBe('slim')
    expect(splitTier(315, 838).head).toBe('slim')
  })

  it('正文按格高：normal / tight <420 / micro <340', () => {
    expect(splitTier(700, 466).body).toBe('normal')
    expect(splitTier(700, 419).body).toBe('tight')
    expect(splitTier(700, 339).body).toBe('micro')
  })
})
