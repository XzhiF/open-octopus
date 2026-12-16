// v25-duo（2026-12-11 用户）：双窗并排 —— 「更轻的分屏」。
//
//   需求原文：「我点开了一个新的窗口，无论从左边的编队点开、还是从时空隧道、还是从
//   右边的 box 点开一个新窗口的话，默认就会将我的那个窗口左右排列。但这跟分屏那个
//   是不一样的 —— 我左边还是有人物的、有编队，只是在中间+右边这一块区域，让它左右
//   分成了两个屏。如果是超过了两个对话窗，那我右边的那一个窗口就是像现在分屏模式
//   一样的一个后台切换。这个模式我只给他显示两个就可以了。另外因为左边的人物形象
//   是一直存在的，所以他就不需要像分屏模式一样把那个人物内嵌到信息流里。」
//
// 与 split（坞）的根本区别：
//   split → 编队收起 + 人物内嵌进每格当瓦片，最多 4 格，是为了「同时盯 4 条会话」
//   duo   → 左舷（编队 + 人物）原封不动，只有对话区一分为二，最多 2 栏，
//           是为了「一边看主通讯、一边跟进一条会话」—— 轻量、不搬家
//
// 因为左舷人物一直在，duo 不需要 CockpitCrewTiles 那套按格位出人的机制。

import type { CockpitRect } from '../state/cockpit-state'
import { SPLIT_MAIN_ID, type SplitArea } from './split-layout'

/** 两栏之间的缝。比分屏的 6px 宽一点 —— 这里只有两栏，缝是唯一的视觉分界。 */
export const DUO_GAP = 10

/** 后台卡片同时显示几张（再多就往后堆，标题栏仍写总张数）。 */
export const DUO_STACK_VISIBLE = 3

/**
 * 两栏几何：对话区左右各半。
 *
 * 不做可拖比例（用户 2026-12-11：「对话框的位置最好是不要让它变了……我没有一个
 * 复位功能」）—— 位置固定、无拖拽、无复位，点了激活也不重排。
 */
export function duoRects(area: SplitArea): [CockpitRect, CockpitRect] {
  const g = DUO_GAP
  const x = Math.round(area.x)
  const y = Math.round(area.y)
  const w = Math.max(1, Math.round(area.w))
  const h = Math.max(1, Math.round(area.h))
  // 视口极窄时 (w - g) / 2 会算出负数宽 —— 两栏都不能小于 1px，
  // 否则 CSS 收到负 width 会直接忽略，整扇窗塌掉。
  const left = Math.max(1, Math.round((w - g) / 2))
  const right = Math.max(1, w - left - g)
  return [
    { x, y, w: left, h },
    { x: x + left + g, y, w: right, h },
  ]
}

/** 主通讯台在并排里的哪一侧（用户 2026-12-11：「左右换位置，这个能行」）。 */
export type DuoSide = 'left' | 'right'

/**
 * 两栏分派：主通讯台一侧 + 会话窗另一侧。
 *
 * 用户问「顶掉是什么意思，拖动过来吗？左右换位置吗？我觉得这个能行」—— 所以
 * duo 支持**整栏互换**：主台在左（默认）或换到右，会话窗跟着到对面。
 * 注意这是「换边」不是「换内容」：左栏永远是主通讯台，右栏永远是那扇会话窗。
 */
export function duoPairRects(
  area: SplitArea,
  mainSide: DuoSide = 'left',
): { main: CockpitRect; side: CockpitRect } {
  const [l, r] = duoRects(area)
  return mainSide === 'left' ? { main: l, side: r } : { main: r, side: l }
}

/**
 * 并排态此刻占着两栏的是谁（2026-12-16 用户）：
 *   · 主对话可见 → 主对话默认在左（mainSide 可换边），非主对话占另一栏；
 *   · 主对话收起 / 停靠 → 两栏可以给两条非主对话（取后台最后一扇 + 当前右栏那扇）；
 *   · 只剩一扇可见 → 它吃满整块对话区（single）。
 */
export interface DuoPanes {
  /** 左栏窗 id；null = 空。 */
  left: string | null
  /** 右栏窗 id；null = 空。 */
  right: string | null
  /** 只有一扇（吃满整块对话区）时为 true；那时它在 left。 */
  single: boolean
}

export interface DuoPaneInput {
  mainVisible: boolean
  mainSide: DuoSide
  withWin: string | null
  stack: readonly string[]
}

export function duoPanes(input: DuoPaneInput): DuoPanes {
  const { mainVisible, mainSide, withWin, stack } = input
  if (mainVisible) {
    if (!withWin) return { left: SPLIT_MAIN_ID, right: null, single: true }
    return mainSide === 'left'
      ? { left: SPLIT_MAIN_ID, right: withWin, single: false }
      : { left: withWin, right: SPLIT_MAIN_ID, single: false }
  }
  if (!withWin) return { left: null, right: null, single: false }
  // 主对话不在：后台最后一扇（早于 withWin 打开的那扇）补左栏。
  const companion = stack.length > 0 ? stack[stack.length - 1] : null
  if (!companion) return { left: withWin, right: null, single: true }
  return { left: companion, right: withWin, single: false }
}

/** 窗在并排里的栏号：1 / 2；不在并排为 0。 */
export function duoPaneNo(panes: DuoPanes, winId: string): 0 | 1 | 2 {
  if (panes.left === winId) return 1
  if (panes.right === winId) return 2
  return 0
}

/** 某扇窗在并排里的实际几何；不在并排 / 不可见 → null。 */
export function duoRectOf(area: SplitArea, panes: DuoPanes, winId: string): CockpitRect | null {
  if (panes.single) {
    return panes.left === winId
      ? {
          x: Math.round(area.x),
          y: Math.round(area.y),
          w: Math.max(1, Math.round(area.w)),
          h: Math.max(1, Math.round(area.h)),
        }
      : null
  }
  const [l, r] = duoRects(area)
  if (panes.left === winId) return l
  if (panes.right === winId) return r
  return null
}

/**
 * 后台卡片该显示哪几张：按**打开顺序**取最后 N 张（最新的离右栏最近）。
 * 顺序只由「什么时候进的栈」决定，不因点击重排 —— 与 WinBar 那条同一条纪律。
 */
export function duoStackShown(stack: readonly string[]): string[] {
  if (stack.length <= DUO_STACK_VISIBLE) return [...stack]
  return stack.slice(stack.length - DUO_STACK_VISIBLE)
}

/**
 * 后台切换 tab 条的高度（2026-12-11 用户改版 · 第二版）。
 *
 * 第一版把 tab 放在右栏**内部**顶上，右栏窗因此矮 30px —— 用户：「跟左右两边有点
 * 不对称，有点违和……做到左右两个对话框规格高度是一样的，就是那个切换太往上挪一点」。
 *
 * 所以 tab 条改成**从右栏窗顶向上凸出**（像浏览器 tab），右栏窗几何原样不动，
 * 跟左栏严格等高。高度取 24：实测右上角那排状态图标（▤ 22.0M ¥ 3.08 ✎ 便签）
 * 底部在 y=41，右栏顶在 y=66，向上只有 25px 可用，24 是能塞下且不撞的安全值。
 */
export const DUO_TAB_H = 24

/**
 * tab 条位置：贴在右栏窗顶**之上**（底部与窗顶齐平，视觉上连成一体）。
 * 越靠近视口顶时会自动收住，不往 `y<0` 跑。
 */
export function duoTabRect(side: CockpitRect): CockpitRect {
  return {
    x: side.x,
    y: Math.max(0, side.y - DUO_TAB_H),
    w: side.w,
    h: DUO_TAB_H,
  }
}

/** 右栏窗体几何：与左栏严格等高（tab 已挪到窗顶之外，不再吃高度）。 */
export function duoSideBody(side: CockpitRect): CockpitRect {
  return side
}

/** tab 显示顺序：就是**打开顺序**，点谁都不重排（跟窗口条同一条纪律）。 */
export function duoTabOrder(order: readonly string[]): string[] {
  return [...order]
}
