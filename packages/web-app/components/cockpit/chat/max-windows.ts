'use client'

// 2026-11-30 用户：最大化的聊天窗 = 全幅工作面 —— 右栏（inbox chip / 下指令）
// 必须让到浮窗下面。
//
// 真实应用里右栏是固定 z-index 160（rightrail.css：「右栏与浮层永远可点」），
// 聊天浮窗走共享 z 栈 nextZ()（从 101 起），最大化后仍被右栏压着。原型 v22 里
// 右栏是 22、最大化通讯台是 40，天然盖住 —— 这里补一个登记表，让右栏在有窗
// 最大化时主动降到栈下（见 RIGHT_RAIL_BEHIND_MAX_Z），面板 / 便签等模态不动。
//
// 主通讯台与编队 chat 窗共用：谁进入最大化谁登记，还原 / 卸载即注销。

import { useSyncExternalStore } from 'react'

/** 右栏让位层级：低于共享 z 栈（nextZ 起点 100），高于左栏（20）/ 舞台（2）。 */
export const RIGHT_RAIL_BEHIND_MAX_Z = 90

const maxed = new Set<string>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

/** 登记 / 注销一个窗口的最大化状态（key 在窗口生命周期内唯一即可）。 */
export function setWindowMaxed(key: string, on: boolean): void {
  if (on === maxed.has(key)) return
  if (on) maxed.add(key)
  else maxed.delete(key)
  emit()
}

export function anyWindowMaxed(): boolean {
  return maxed.size > 0
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 任一聊天窗正处于最大化（主通讯台或编队 chat 窗）。 */
export function useAnyWindowMaxed(): boolean {
  return useSyncExternalStore(subscribe, anyWindowMaxed, anyWindowMaxed)
}

/** 测试用：清空登记表（生产代码不调用）。 */
export function resetMaxWindowsForTest(): void {
  maxed.clear()
  emit()
}
