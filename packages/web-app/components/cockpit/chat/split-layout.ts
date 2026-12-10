// v22-split（2026-12-09 用户）—— 会话分屏坞的纯几何。
//
// 口径来自 docs/cabin-design/design/40-cockpit-v22-split.md + 原型
// docs/cabin-design/cockpit-v22-split.html：
//   · 坞只吃作战面：左编队右沿 → 右栏左沿，上贴 HUD、下让 WINDOWS 条；
//   · 格位是**算出来的**，绝不写回窗自己的 rect —— 所以「放映 → 还原回原格」
//     「退出分屏 → 回原浮窗位置」是几何天然成立的，不靠快照；
//   · 七种版式按坞实测尺寸判可用，放不下的置灰并给原因，不硬挤窄条。
//
// 本文件无 React、无副作用（只有 read/split 两类读取函数用 DOM 量尺寸），
// 几何与可用性都能在 node 环境里单测。

import type { CockpitRect } from '../state/cockpit-state'

/** 坞里最多几格（用户口径：最多能看 4 个）。 */
export const SPLIT_MAX = 4
/** 格与格的缝（px）。 */
export const SPLIT_GAP = 6
/** 坞条高度（版式选择 / 当前格 chip / 退出）。 */
/**
 * 2026-12-09 用户第 3 轮：顶部那条坞条退役 —— 版式选项搬到底部 WINDOWS 条那一行，
 * 格子直接从坞区顶部开始，与左侧编队栏同一条水平线。所以这里不再有任何下移量。
 */
export const SPLIT_HEAD = 0

/**
 * 主通讯台在坞里的槽位 id（2026-12-09 用户第 5 轮：主对话是最重的一扇，
 * 分屏时它要在最核心、面积大的位置 —— 默认就是第 1 格；拖窗头可以把它换到别的格，
 * 「拖拽 = 切换它的分屏区域」）。
 */
export const SPLIT_MAIN_ID = 'main'

export type SplitLayoutId = '2v' | '2s' | '2h' | '3l' | '3t' | '3c' | '4g' | '4v'

export interface SplitLayout {
  id: SplitLayoutId
  /** 格数。 */
  n: number
  /** 坞条上的标题（也是置灰时的原因说明主语）。 */
  label: string
  /** 一句话场景。 */
  hint: string
  /** 版式小网格：行 × 列里哪些格子被占（1 = 有窗），给坞条画预览用。 */
  art: string
  /** 最小坞宽 / 高（px）。 */
  minW: number
  minH: number
  /** 可拖的主分割线：v = 竖向（rx）、h = 横向（ry）、both = 田字两条。 */
  grip: 'v' | 'h' | 'both' | null
}

export const SPLIT_LAYOUTS: readonly SplitLayout[] = [
  {
    id: '2v', n: 2, label: '左右分屏', hint: '并排看两条', art: '11',
    minW: 620, minH: 320, grip: 'v',
  },
  {
    // 2026-12-09 用户第 8 轮：原来 2s 和 2v 都是 1:1（两个一样，看着重复），
    // 第 2 个 2 格改成 **2:1 左右**（左宽右窄，主次分明），并支持拖格线调比例。
    id: '2s', n: 2, label: '左 2 : 右 1', hint: '左宽右窄，主次分明', art: '211',
    minW: 620, minH: 320, grip: null,
  },
  {
    id: '2h', n: 2, label: '上下分屏', hint: '行宽留给长回答', art: '1|1',
    minW: 400, minH: 400, grip: 'h',
  },
  {
    id: '3l', n: 3, label: '左主右二', hint: '主会话给宽', art: '1|1 2|1 2',
    minW: 840, minH: 440, grip: 'both',
  },
  {
    id: '3t', n: 3, label: '上主下二', hint: '上面看全', art: '1 1|2 3',
    minW: 840, minH: 440, grip: 'h',
  },
  {
    id: '3c', n: 3, label: '三列', hint: '竖条速览', art: '123',
    minW: 1010, minH: 320, grip: null,
  },
  {
    // 2026-12-09 用户第 9 轮：minH 600 → 420 —— 田字每格正文仍 ≥150px，
    // 但 1366×768 / 1440×900 这类视口点得动了（原来坞高 <600 时 4 格永远置灰）。
    id: '4g', n: 4, label: '四格田字', hint: '一眼四条', art: '1 2|3 4',
    minW: 760, minH: 420, grip: 'both',
  },
  {
    id: '4v', n: 4, label: '四列', hint: '超宽屏才给', art: '1234',
    minW: 1100, minH: 320, grip: null,
  },
] as const

export const SPLIT_LAYOUT_BY_ID: Record<SplitLayoutId, SplitLayout> =
  Object.fromEntries(SPLIT_LAYOUTS.map((l) => [l.id, l])) as Record<SplitLayoutId, SplitLayout>

/** 主分割线比例的合法区间（拖到边会把格压成细条）。 */
export const SPLIT_RX_MIN = 0.2
export const SPLIT_RX_MAX = 0.8
export const SPLIT_RY_MIN = 0.18
export const SPLIT_RY_MAX = 0.82

export interface SplitArea {
  x: number
  y: number
  w: number
  h: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function clampSplitRatio(axis: 'rx' | 'ry', value: number): number {
  if (!Number.isFinite(value)) return axis === 'rx' ? 0.58 : 0.56
  const [min, max] = axis === 'rx' ? [SPLIT_RX_MIN, SPLIT_RX_MAX] : [SPLIT_RY_MIN, SPLIT_RY_MAX]
  return clamp(value, min, max)
}

/**
 * 版式几何：返回每一格在坞内的矩形（含缝）。默认比例与原型一致。
 * 始终返回版式声明的 n 个格，调用方按 slots 长度自行取前 k 个。
 */
export function splitRects(
  layout: SplitLayoutId,
  area: SplitArea,
  rx = 0.58,
  ry = 0.56,
): CockpitRect[] {
  const g = SPLIT_GAP
  const x = Math.round(area.x)
  const y = Math.round(area.y)
  const w = Math.max(1, Math.round(area.w))
  const h = Math.max(1, Math.round(area.h))
  const vx = clampSplitRatio('rx', rx)
  const vy = clampSplitRatio('ry', ry)

  /** 竖向切：左宽 = w·rx - g/2。 */
  const vSplit = () => Math.round(w * vx) - Math.round(g / 2)
  /** 横向切：上高 = h·ry - g/2。 */
  const hSplit = () => Math.round(h * vy) - Math.round(g / 2)

  switch (layout) {
    case '2v': {
      const left = vSplit()
      const right = w - left - g
      return [
        { x, y, w: left, h },
        { x: x + left + g, y, w: right, h },
      ]
    }
    // 左右对称：对半切，不吃 rx（拖格线在这种版式下没有主分割线）。
    case '2s': {
      // 2:1 左右（grip='v' 时可以拖）
      const inner = w - g
      const left = Math.round(inner * (2 / 3))
      return [
        { x, y, w: left, h },
        { x: x + left + g, y, w: inner - left, h },
      ]
    }
    case '2h': {
      const top = hSplit()
      const bottom = h - top - g
      return [
        { x, y, w, h: top },
        { x, y: y + top + g, w, h: bottom },
      ]
    }
    case '3l': {
      const left = vSplit()
      const right = w - left - g
      const top = hSplit()
      const bottom = h - top - g
      return [
        { x, y, w: left, h },
        { x: x + left + g, y, w: right, h: top },
        { x: x + left + g, y: y + top + g, w: right, h: bottom },
      ]
    }
    case '3t': {
      const top = hSplit()
      const bottom = h - top - g
      const half = Math.round((w - g) / 2)
      return [
        { x, y, w, h: top },
        { x, y: y + top + g, w: half, h: bottom },
        { x: x + half + g, y: y + top + g, w: w - half - g, h: bottom },
      ]
    }
    case '3c': {
      const each = Math.round((w - g * 2) / 3)
      return [
        { x, y, w: each, h },
        { x: x + each + g, y, w: each, h },
        { x: x + each * 2 + g * 2, y, w: w - each * 2 - g * 2, h },
      ]
    }
    case '4g': {
      const left = vSplit()
      const right = w - left - g
      const top = hSplit()
      const bottom = h - top - g
      return [
        { x, y, w: left, h: top },
        { x: x + left + g, y, w: right, h: top },
        { x, y: y + top + g, w: left, h: bottom },
        { x: x + left + g, y: y + top + g, w: right, h: bottom },
      ]
    }
    case '4v': {
      const each = Math.round((w - g * 3) / 4)
      return [
        { x, y, w: each, h },
        { x: x + each + g, y, w: each, h },
        { x: x + each * 2 + g * 2, y, w: each, h },
        { x: x + each * 3 + g * 3, y, w: w - each * 3 - g * 3, h },
      ]
    }
    default:
      return [{ x, y, w, h }]
  }
}

/** 格号字形（下标 = 格号，0 不用）。坞条 / 窗头 / WINDOWS 条共用一套。 */
export const SPLIT_SLOT_MARK = ['', '①', '②', '③', '④'] as const

/** 这一档在这么小的坞里放得下吗。 */
export function splitAvail(layout: SplitLayoutId, area: SplitArea): boolean {
  const meta = SPLIT_LAYOUT_BY_ID[layout]
  if (!meta) return false
  return area.w >= meta.minW && area.h >= meta.minH
}

/** 放不下的人话原因（坞条 title / 置灰提示）。 */
export function splitWhy(layout: SplitLayoutId, area: SplitArea): string {
  const meta = SPLIT_LAYOUT_BY_ID[layout]
  if (!meta) return '未知版式'
  if (splitAvail(layout, area)) return `${meta.label} · ${meta.hint}`
  const need: string[] = []
  if (area.w < meta.minW) need.push(`要 ${meta.minW}px 宽（现在 ${Math.round(area.w)}）`)
  if (area.h < meta.minH) need.push(`要 ${meta.minH}px 高（现在 ${Math.round(area.h)}）`)
  return `${meta.label} 放不下：${need.join('，')}`
}

/** 窗数 → 首选版式（放不下就顺次降级到能用的最大格数版式）。 */
/**
 * 默认版式：**每一格一样大**（2026-12-09 第 10 轮口径）。
 *   2 格 → 左右 1:1（2v）· 3 格 → 左中右 1:1:1（3c）· 4 格 → **四列 1:1:1:1（4v）**
 * 想要主次分明（左大右二 / 左 2:1 / 田字）再点底部选择器换 3l / 3t / 2s / 4g。
 */
export function splitDefaultLayout(want: number, area: SplitArea): SplitLayoutId {
  // 2026-12-09 第 15 轮修（用户：「5 个的时候总有一个落到底部」）：
  // 以前 want>=4 会一路降级到 3c / 2v —— 格子比窗少，多出来的窗就被挤到坞条上。
  // 现在 4 扇以上**只在这两个 4 格版式里挑**，实在量不出来就硬上 4g（门槛最低 760×420）：
  // 宁可格子窄一点，也绝不把窗甩到底部条。
  const order: SplitLayoutId[] = want >= 4
    ? ['4v', '4g']
    : want === 3
      ? ['3c', '2v']
      : ['2v']
  for (const id of order) if (splitAvail(id, area)) return id
  if (want >= 4) return '4g'
  if (want === 3) return '3c'
  return '2v'
}

/**
 * 进坞时的格位清单（2026-12-09 第 16 轮）。
 *
 * 退坞故意保留上一次的 slots 顺序（再点 WINDOWS 要还原那个布局），但退坞期间
 * 新开的窗不在快照里 —— 用户：「3 个 → 分屏 → 关掉分屏 → 编队再开一个 → 再分屏还是 3 个」。
 * 规则：旧顺序当基序，把「活着但不在快照里」的窗按窗口序补到末尾。
 * 已关掉的窗由调用方先滤掉（alive）。
 */
export function mergeSplitSlots(alive: string[], openIds: readonly string[]): string[] {
  const seen = new Set(alive)
  return [...alive, ...openIds.filter((id) => !seen.has(id))]
}

/**
 * 该用哪个版式（2026-12-09 第 15 轮）：**手选过的版式只在装得下时才生效**。
 *
 * 用户点过版式组后 `pinned = true`，此后版本一直是它 —— 于是「2 格分屏下再开一扇」
 * 会继续按 2 格排，第 3 扇被甩到坞条；开满 5 扇也只是 2 格 + 一堆落底的窗。
 * 这里把「容量」写进判定：pinned 的版式容量必须 ≥ 需要的格数，否则按窗数重挑。
 */
export function pickSplitLayout(
  prev: { pinned: boolean; layout: SplitLayoutId },
  need: number,
  area: SplitArea,
): SplitLayoutId {
  // 4 格是上限：第 5 扇起进第 4 格的卡片栈，不再加格。
  const want = Math.min(Math.max(need, 1), 4)
  const keep = prev.pinned
    && splitAvail(prev.layout, area)
    && splitCapacity(prev.layout) >= want
  return keep ? prev.layout : splitDefaultLayout(want, area)
}

/**
 * 「后台卡片堆」从第几格开始（0-based）。
 * 2026-12-09 第 11 轮用户：坞里最多 3 个正常格 + 第 4 格是手机式卡片栈，
 * 超过 4 扇会话全进那一格，不再把窗挤到底部条。
 */
export const SPLIT_STACK_SLOT = 3

/** 这一档是不是「3 格 + 卡片堆」形态：4 格版式且坞里超过 4 扇。 */
export function splitIsStack(layout: SplitLayoutId, slots: number): boolean {
  return splitCapacity(layout) >= 4 && slots > 4
}

/** 卡片堆里装的是哪些窗（第 4 格起）。 */
export function splitStackIds(slots: string[], layout: SplitLayoutId): string[] {
  return splitIsStack(layout, slots.length) ? slots.slice(SPLIT_STACK_SLOT) : []
}

/** 版式能容纳的格数（切版式时用来判断要不要把多出来的窗挤出坞）。 */
export function splitCapacity(layout: SplitLayoutId): number {
  return SPLIT_LAYOUT_BY_ID[layout]?.n ?? 1
}

// ── 尺寸档位：窗头 / 正文按格宽高分档（原型 full/mid/slim + tight/micro）────

export interface SplitTier {
  /** 窗头档：full = 全遥测；mid = 合芯片；slim = 只留标题。 */
  head: 'full' | 'mid' | 'slim'
  /** 正文档：tight 收起「当前行」块；micro 再压选项与输入。 */
  body: 'normal' | 'tight' | 'micro'
}

export function splitTier(w: number, h: number): SplitTier {
  // 生产窗头比原型多三项（身份 / ✎ 改名 / ▦ 详情 / ⛶ 放映），所以 full 门槛
  // 抬到 740：实测 739 宽仍会把「改名 + 详情 + 放映 + 收起」挤出右缘。
  const head = w >= 740 ? 'full' : w >= 480 ? 'mid' : 'slim'
  const body = h < 340 ? 'micro' : h < 420 ? 'tight' : 'normal'
  return { head, body }
}

// ── 坞区读取（只在浏览器里用；SSR / 测试环境给兜底常量）──────────────────

/** 内容区上下留白：上贴 HUD（左栏同 top 72），下让 WINDOWS 条。 */
const SPLIT_TOP = 72
const SPLIT_BOTTOM_GAP = 10
const SPLIT_SIDE_GAP = 12

function rectOf(selector: string): DOMRect | null {
  if (typeof document === 'undefined') return null
  const el = document.querySelector<HTMLElement>(selector)
  if (!el) return null
  const rect = el.getBoundingClientRect()
  // 抽屉态（display:none / 零宽）不参与让位。
  if (rect.width < 2 || rect.height < 2) return null
  return rect
}

export interface SplitFrame {
  /** 整个可用矩形（= area：顶部不再有坞条占位）。 */
  frame: SplitArea
  /** 内容区。与 frame 同值，保留字段让调用方语义清晰。 */
  area: SplitArea
}

/**
 * 量一次坞：左让编队、右让右栏、下让 WINDOWS 条。
 * 顶部**取左编队栏的实测 top**（生产约 72），所以格子顶与左栏永远同一条水平线。
 * 每次渲染都要重算 —— 左栏会收成抽屉、右栏会因断点变窄。
 */
export function readSplitFrame(viewport?: { w: number; h: number }): SplitFrame {
  const vw = viewport?.w ?? (typeof window === 'undefined' ? 1440 : window.innerWidth)
  const vh = viewport?.h ?? (typeof window === 'undefined' ? 900 : window.innerHeight)
  // 2026-12-09 第 17 轮：分屏时左栏根本不挂在左边 —— 它被搬进「⬡ 编队 N ▾」下拉面板里
  // （`.ck12-rail.is-in-pop`，浮在 HUD 正中）。它**不是**让位的那条左栏，量进来会把
  // 坞区左边界算成面板的 x（~913），整坞塌掉。这里只认左边那条。
  const rail = rectOf('.ck12-rail:not(.is-in-pop)')
  const right = rectOf('.ck12-rightrail')
  const bar = rectOf('.ck12-winbar')

  // 2026-12-09 第 10 轮：分屏时左编队栏收起（编队改到顶部 SCENE 条），
  // 量不到左栏就直接从左边距起 —— 整坞多出 ~198px。
  const left = rail ? rail.right + SPLIT_SIDE_GAP : SPLIT_SIDE_GAP
  const rightEdge = right ? right.left - SPLIT_SIDE_GAP : vw - SPLIT_SIDE_GAP
  const top = rail ? Math.round(rail.top) : SPLIT_TOP
  const bottom = bar ? bar.top - SPLIT_BOTTOM_GAP : vh - 58

  const frame: SplitArea = {
    x: Math.round(left),
    y: Math.round(top),
    w: Math.max(320, Math.round(rightEdge - left)),
    h: Math.max(240, Math.round(bottom - top)),
  }
  return { frame, area: frame }
}
