// v22-split：分屏坞纯几何 / 可用性 / 档位（design 40）。
//
// 这些是「放映 → 回原格」「退出分屏 → 回原位」的地基：几何只由
// 版式 + 坞区 + 格位下标算出，不读窗自己的 rect，因此这里把每条不变式钉住。

import { describe, it, expect } from 'vitest'
import {
  pickSplitLayout,
  mergeSplitSlots,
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
/** 980×760 的坞：788×556 —— 只有两格放得下（三列要 1010、四列要 1100）。 */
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

  it('版式全是左右排列（2026-12-09 第 18 轮：上下排已下线）', () => {
    // 2h / 3l / 3t / 4g 撤掉后，剩下四种都必须「同一行、纯竖切」：
    // 每个 rect 的 y 一律等于坞顶、h 一律等于坞高（不再有上下叠加的格子）。
    for (const layout of SPLIT_LAYOUTS) {
      const rects = splitRects(layout.id, BIG)
      for (const rect of rects) {
        expect(rect.y).toBe(BIG.y)
        expect(rect.h).toBe(BIG.h)
      }
      expect(layout.grip).not.toBe('h')
      expect(layout.grip).not.toBe('both')
    }
    expect(SPLIT_LAYOUTS.map((l) => l.id)).toEqual(['2v', '2s', '3c', '4v'])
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
  it('1600 宽的坞：四种全开', () => {
    const avail = SPLIT_LAYOUTS.filter((layout) => splitAvail(layout.id, BIG)).map((l) => l.id)
    expect(avail).toEqual(['2v', '2s', '3c', '4v'])
  })

  it('980 宽的坞：只剩 2 格', () => {
    const avail = SPLIT_LAYOUTS.filter((layout) => splitAvail(layout.id, SMALL)).map((l) => l.id)
    expect(avail).toEqual(['2v', '2s'])
    expect(splitWhy('4v', SMALL)).toContain('放不下')
    expect(splitWhy('2v', SMALL)).toContain('并排看两条')
  })

  it('默认版式按格数挑，放不下就降级', () => {
    // 默认「每格一样大」：4 格 = **四列 1:1:1:1（4v）** / 3c 左中右 / 2v 左右（用户第 10 轮）
    expect(splitDefaultLayout(4, BIG)).toBe('4v')
    expect(splitDefaultLayout(3, BIG)).toBe('3c')
    expect(splitDefaultLayout(2, BIG)).toBe('2v')
    // 480 高的坞仍开得了四列。
    expect(splitDefaultLayout(4, { ...BIG, h: 480 })).toBe('4v')
    // 2026-12-09 第 15 轮（用户：「5 个的时候总有一个落到底部」）：
    // 4 扇以上**不许掉到 3c / 2v** —— 格子比窗少就会把窗甩到坞条。
    // 第 18 轮撤掉田字后 4 格只剩 4v，量不出来也硬上（宁可列窄，不让窗落底）。
    expect(splitDefaultLayout(4, SMALL)).toBe('4v')
    expect(splitDefaultLayout(4, { ...SMALL, w: 700 })).toBe('4v')
    expect(splitDefaultLayout(4, { ...BIG, h: 300 })).toBe('4v')
    expect(splitDefaultLayout(4, { ...BIG, w: 1050, h: 340 })).toBe('4v')
    // 5、6 扇都按 4 格算（第 5 扇起进第 4 格的卡片栈）。
    expect(splitDefaultLayout(5, BIG)).toBe('4v')
    expect(splitDefaultLayout(6, { ...SMALL, w: 700 })).toBe('4v')
  })

  it('退坞期间新开的窗，再进坞要补进格位（第 16 轮的 bug）', () => {
    // 用户路径：3 扇 → 分屏（快照 = 3）→ 关分屏 → 编队再开 1 扇 → 再分屏
    const alive = ['main', 'w1', 'w2']
    expect(mergeSplitSlots(alive, ['main', 'w1', 'w2', 'w3'])).toEqual(['main', 'w1', 'w2', 'w3'])
    expect(mergeSplitSlots(alive, ['main', 'w1', 'w2', 'w3', 'w4', 'w5']))
      .toEqual(['main', 'w1', 'w2', 'w3', 'w4', 'w5'])
    // 旧顺序优先（用户摆过的格位不重排）；关掉的窗不在 open 里 → 不复活
    expect(mergeSplitSlots(['main', 'w2', 'w1'], ['main', 'w1', 'w3'])).toEqual(['main', 'w2', 'w1', 'w3'])
    // 没有快照时全靠当前窗
    expect(mergeSplitSlots([], ['main', 'w1'])).toEqual(['main', 'w1'])
    expect(mergeSplitSlots(['main'], ['main'])).toEqual(['main'])
  })

  it('手选版式只在装得下时生效（换更多扇数会自动升格）', () => {
    // 用户在第 15 轮前点过「2v」→ pinned；再开第 3 扇时不能还按 2 格排。
    const pinned2v = { pinned: true, layout: '2v' as const }
    expect(pickSplitLayout(pinned2v, 2, BIG)).toBe('2v')   // 2 扇：听用户的
    expect(pickSplitLayout(pinned2v, 3, BIG)).toBe('3c')   // 3 扇：2v 装不下 → 升
    expect(pickSplitLayout(pinned2v, 5, BIG)).toBe('4v')   // 5 扇：4 格 + 卡片栈
    // 手选 4v 且够用 → 保持（用户偏好优先）
    expect(pickSplitLayout({ pinned: true, layout: '4v' }, 4, BIG)).toBe('4v')
    expect(pickSplitLayout({ pinned: true, layout: '4v' }, 6, { ...BIG, w: 800 })).toBe('4v')
    // 没 pinned：按扇数挑
    expect(pickSplitLayout({ pinned: false, layout: '2v' }, 3, BIG)).toBe('3c')
    expect(pickSplitLayout({ pinned: false, layout: '3c' }, 6, BIG)).toBe('4v')
  })

  it('坞上限 4 格', () => {
    expect(SPLIT_MAX).toBe(4)
    expect(splitCapacity('4v')).toBe(4)
    expect(splitCapacity('3c')).toBe(3)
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
