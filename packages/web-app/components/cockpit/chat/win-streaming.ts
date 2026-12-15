'use client'

// 按窗口 id 记 chat streaming 的最小外部 store（分屏瓦片的「回复中」状态源）。
// 窗口 ChatPane 的 streaming 原本只在各自组件里；走这里避免塞进 CockpitState
// 引发整树重渲染（照 active-win.ts 的 useSyncExternalStore 写法）。

import { useSyncExternalStore } from 'react'

const streaming = new Map<string, boolean>()
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function setWinStreaming(winId: string, on: boolean): void {
  if (on === (streaming.get(winId) === true)) return
  if (on) streaming.set(winId, true)
  else streaming.delete(winId)
  emit()
}

export function useWinStreaming(winId: string | null | undefined): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    () => (winId ? streaming.get(winId) === true : false),
    () => false,
  )
}

/** 测试用：清空状态与订阅。 */
export function resetWinStreamingForTest(): void {
  streaming.clear()
  listeners.clear()
}
