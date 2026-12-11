'use client'

// v22-split：坞内拖拽的共享状态（拖窗头换格位 / 拖格线改比例）。
//
// 只有一处写者（use-dock-drag / CockpitSplitDock 的格线），多处读者
// （坞条画落点高亮 / 被拖的窗半透明）。用 useSyncExternalStore 而不是把
// 状态提到 provider —— 拖拽是瞬态视觉，不该进全局状态机。

import { useSyncExternalStore } from 'react'

export interface DockDragState {
  /** 正在拖的窗 id。 */
  from: string | null
  /** 落点格号（1 起）；null = 没落在任何格上。 */
  to: number | null
}

let state: DockDragState = { from: null, to: null }
const listeners = new Set<() => void>()

export function setDockDrag(next: DockDragState): void {
  if (next.from === state.from && next.to === state.to) return
  state = next
  for (const listener of listeners) listener()
}

export function endDockDrag(): void {
  setDockDrag({ from: null, to: null })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const getSnapshot = (): DockDragState => state
const getServerSnapshot = (): DockDragState => state

export function useDockDragState(): DockDragState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
