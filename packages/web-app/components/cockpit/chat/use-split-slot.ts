'use client'

// v22-split：一扇窗在坞里的位置 / 档位。
//
// 三条不变量（design 40）：
//   1. 坞内几何**由 版式 + 坞区 + 格位下标**现算，绝不写回 win.rect ——
//      所以「放映 → 还原」「退出分屏」天然回到原位，不靠快照；
//   2. 放映（full）只换这一扇的几何，slots 顺序一个都不动；
//   3. 别的窗在放映时收进坞条（hidden），不卸载、不丢草稿。

import { useMemo } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import type { CockpitRect } from '../state/cockpit-state'
import { splitIsStack, splitRects, splitTier, SPLIT_STACK_SLOT, type SplitTier } from './split-layout'
import { useSplitFrame } from './split-frame'
import { duoRectOf } from './duo-layout'
import { defaultConsoleRect } from './open-fleet-window'

export interface SplitSlot {
  /** 在坞里（含放映中被别扇挤掉的情况）。 */
  inDock: boolean
  /** 这一扇正在单格放映。 */
  reel: boolean
  /** 坞内但此刻被收进坞条 chip（别的窗在放映）—— 要 display:none。 */
  hidden: boolean
  /**
   * 被第 4 格的「后台卡片堆」收着（2026-12-09 第 11 轮）：
   * 这时**整扇窗不渲染**（卡片层只画定格卡，激活了才挂载 ChatPane）——
   * 用户明确要求「后台不实时渲染内容，激活了之后再要」。
   */
  stackParked: boolean
  /**
   * 它是「从卡片栈里被点开、正占着第 4 格」的那一扇（2026-12-09 第 15 轮）。
   * 窗头据此给一个「⤺ 后台」按钮 —— 用户：「激活了一个之后，没有选项能回去那个后台」。
   */
  stackActive: boolean
  /** 格号（1 起）；不在坞为 0。 */
  slotNo: number
  /** 实际渲染几何：坞内 = 格位，坞外 = 窗自己的 rect。 */
  rect: CockpitRect
  tier: SplitTier
  /** 坞内是否可拖格线改比例（有主分割线时）。 */
  draggable: boolean
}

export function useSplitSlot(winId: string, freeRect: CockpitRect): SplitSlot {
  const { split, duo } = useCockpitState()
  const frame = useSplitFrame()

  return useMemo<SplitSlot>(() => {
    const index = split.on ? split.slots.indexOf(winId) : -1
    if (index < 0) {
      /* v25-duo（2026-12-11 用户）：并排态 —— 右栏那扇吃右半，其余在后台（不渲染，
         由右栏顶上的 tab 条代管）。基线同样取「通讯台默认几何」，跟左栏对齐。

         时空隧道的通道窗（`gate:xxx`）**现在也进这套**（用户 2026-12-11：「时空隧道
         如果打开的话也是去他们分屏的第二个栏目那里」）—— duo 的 id 就是普通字符串，
         `gate:g1` 和 `w1` 一样能被 place/swap/drop，只是渲染时去 gate-store 里找。 */
      if (duo.on && !split.on) {
        const base = defaultConsoleRect()
        const rect = base ? duoRectOf(base, duo.panes, winId) : null
        if (!rect) {
          return {
            inDock: false,
            reel: false,
            hidden: true,
            stackParked: false,
            stackActive: false,
            slotNo: 0,
            rect: freeRect,
            tier: splitTier(freeRect.w, freeRect.h),
            draggable: false,
          }
        }
        // 主对话收起时两栏也可以是两条非主对话（左 1 / 右 2）；只剩一扇则吃满。
        return {
          inDock: false,
          reel: false,
          hidden: false,
          stackParked: false,
          stackActive: false,
          slotNo: duo.panes.left === winId ? 1 : 2,
          rect,
          tier: splitTier(rect.w, rect.h),
          draggable: false,
        }
      }
      return {
        inDock: false,
        reel: false,
        hidden: false,
        stackParked: false,
        stackActive: false,
        slotNo: 0,
        rect: freeRect,
        tier: splitTier(freeRect.w, freeRect.h),
        draggable: false,
      }
    }
    const reel = split.full === winId
    /* 第 4 格是卡片堆时：第 4 格起的所有窗都先「挂在卡片上」——
       只有被点开（stackOpen）的那一扇才真正渲染成会话。 */
    const stack = splitIsStack(split.layout, split.slots.length)
    /* 2026-12-09 第 14 轮修：以前只有 index===3 那扇解 park —— 点开卡片栈里第 2、3 张
       （index 4/5）永远不渲染，用户看到「点了没用」。现在谁被激活谁就接管第 4 格。 */
    const stackActive = stack && split.stackOpen === winId
    const stackParked = stack && index >= SPLIT_STACK_SLOT && !stackActive
    // 只有一扇窗时占满坞区：坞是「开关」语义（点 WINDOWS 就进分屏），
    // 1 扇也必须有明确的可视结果，不能只画左半格、右边空着。
    const alone = split.slots.length === 1
    const rects = splitRects(split.layout, frame.area, split.rx, split.ry)
    // 版式格数不够时（3 扇窗切成 2 格版式），多出来的收进坞条 chip，
    // 不给 area（那会整块盖住别人）；切回大版式就回到自己的格。
    const fits = stackParked ? false : index < rects.length
    const rect = reel || (alone && fits)
      ? frame.area
      : stackActive
        ? rects[SPLIT_STACK_SLOT] ?? freeRect
        : fits ? rects[index] : freeRect
    if (stackParked) {
      // 卡片层代绘：几何给那一格（不会真渲染），tier 按格宽高算。
      const stackRect = rects[SPLIT_STACK_SLOT] ?? freeRect
      return {
        inDock: true,
        reel: false,
        hidden: true,
        stackParked: true,
        stackActive: false,
        slotNo: index + 1,
        rect: stackRect,
        tier: splitTier(stackRect.w, stackRect.h),
        draggable: false,
      }
    }
    return {
      inDock: true,
      reel,
      // 卡片栈里被激活的那扇用第 4 格：格号也报 4（窗头上的 ①②③④ 才对得上）
      hidden: stackActive ? false : !reel && (!fits || !!split.full),
      stackParked: false,
      stackActive,
      slotNo: stackActive ? SPLIT_STACK_SLOT + 1 : index + 1,
      rect,
      tier: splitTier(rect.w, rect.h),
      draggable: !reel && fits,
    }
  }, [split, duo, frame, winId, freeRect])
}
