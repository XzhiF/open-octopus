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
import { splitRects, splitTier, type SplitTier } from './split-layout'
import { useSplitFrame } from './split-frame'

export interface SplitSlot {
  /** 在坞里（含放映中被别扇挤掉的情况）。 */
  inDock: boolean
  /** 这一扇正在单格放映。 */
  reel: boolean
  /** 坞内但此刻被收进坞条 chip（别的窗在放映）—— 要 display:none。 */
  hidden: boolean
  /** 格号（1 起）；不在坞为 0。 */
  slotNo: number
  /** 实际渲染几何：坞内 = 格位，坞外 = 窗自己的 rect。 */
  rect: CockpitRect
  tier: SplitTier
  /** 坞内是否可拖格线改比例（有主分割线时）。 */
  draggable: boolean
}

export function useSplitSlot(winId: string, freeRect: CockpitRect): SplitSlot {
  const { split } = useCockpitState()
  const frame = useSplitFrame()

  return useMemo<SplitSlot>(() => {
    const index = split.on ? split.slots.indexOf(winId) : -1
    if (index < 0) {
      return {
        inDock: false,
        reel: false,
        hidden: false,
        slotNo: 0,
        rect: freeRect,
        tier: splitTier(freeRect.w, freeRect.h),
        draggable: false,
      }
    }
    const reel = split.full === winId
    const rects = splitRects(split.layout, frame.area, split.rx, split.ry)
    const rect = reel ? frame.area : rects[index] ?? frame.area
    return {
      inDock: true,
      reel,
      hidden: !!split.full && !reel,
      slotNo: index + 1,
      rect,
      tier: splitTier(rect.w, rect.h),
      draggable: !reel,
    }
  }, [split, frame, winId, freeRect])
}
