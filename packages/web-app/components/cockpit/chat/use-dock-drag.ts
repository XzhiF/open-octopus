'use client'

// v22-split：拖窗头 = 换格位（design 40 §9）。
//
// 坞内窗头不再移动窗口（位置由版式算），拖它 = 把这一格和落点那一格对调。
// 落点用 splitRects 数学判定（不用 elementFromPoint —— 被拖的窗自己会挡住）。
//
// 与自由拖拽的关系：坞内走这里，坞外还是 moveCockpitRect 那套。

import { useCallback, useRef } from 'react'
import type React from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { setDockDrag, endDockDrag } from './split-drag'
import { useSplitFrame } from './split-frame'
import { splitRects } from './split-layout'
import type { SplitSlot } from './use-split-slot'

export interface DockDragHandlers {
  onPointerDown(event: React.PointerEvent<HTMLElement>): void
  onPointerMove(event: React.PointerEvent<HTMLElement>): void
  onPointerUp(event: React.PointerEvent<HTMLElement>): void
  onPointerCancel(event: React.PointerEvent<HTMLElement>): void
}

export function useDockDrag(winId: string, slot: SplitSlot): DockDragHandlers {
  const { split } = useCockpitState()
  const frame = useSplitFrame()
  const active = useRef<{ pointerId: number; x: number; y: number; moved: boolean } | null>(null)
  const targetRef = useRef<number | null>(null)

  /** 点 (x,y) 落在第几格（0 起）；不在任何格返回 null。 */
  const hit = useCallback((x: number, y: number): number | null => {
    const rects = splitRects(split.layout, frame.area, split.rx, split.ry).slice(0, split.slots.length)
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i]
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return i
    }
    return null
  }, [split.layout, split.slots.length, split.rx, split.ry, frame.area])

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!slot.inDock || slot.reel) return
    if ((event.target as HTMLElement).closest('button, input, textarea')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    active.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
    targetRef.current = slot.slotNo - 1
  }, [slot.inDock, slot.reel, slot.slotNo])

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const drag = active.current
    if (!drag || drag.pointerId !== event.pointerId) return
    // 4px 内不算拖（避免点窗头时误换位）。
    if (!drag.moved && Math.abs(event.clientX - drag.x) < 4 && Math.abs(event.clientY - drag.y) < 4) return
    drag.moved = true
    const next = hit(event.clientX, event.clientY)
    targetRef.current = next
    setDockDrag({ from: winId, to: next == null ? null : next + 1 })
  }, [hit, winId])

  const finish = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const drag = active.current
    active.current = null
    if (!drag || drag.pointerId !== event.pointerId) return
    const to = targetRef.current
    targetRef.current = null
    endDockDrag()
    if (!drag.moved || to == null) return
    const other = split.slots[to]
    if (other && other !== winId) split.swap(winId, other)
  }, [split, winId])

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: finish,
    onPointerCancel: finish,
  }
}
