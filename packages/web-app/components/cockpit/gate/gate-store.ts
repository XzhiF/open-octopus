'use client'

// 时空隧道（design 37 · 2026-12-01 用户）—— 通道窗极小外部 store。
//
// 不塞进 CockpitState：
//   · 通道窗与本地编队窗是两套独立上限（通道 4 扇 / 本地 5 扇），生命周期也不同
//     （通道关掉不丢消息，重开续聊目标舱主对话）；
//   · 只有 HUD 入口 / WINDOWS 条 / 通道窗 / 快捷键四处读它，外部 store +
//     useSyncExternalStore 足够，不必让整棵 CockpitState 每次开关都重渲染。
//
// 真源仍是服务端：窗里是目标舱主会话（ChatPane 直连 sessionId），这里只持窗口
// 几何 / 收起 / 汇报标注 / 未读这类本地界面状态。

import { useSyncExternalStore } from 'react'
import type { CockpitRect } from '../state/cockpit-state'
import { GATE_LIMIT, type GateMark } from './gate-model'

export interface GateWin {
  id: string
  cabinId: string
  rect: CockpitRect
  /** 收起 = 从桌面消失，WINDOWS 条 chip 仍在。 */
  min: boolean
  mark: GateMark
  unread: number
  /** 刚开：窗头扫光 / 星门环 / 消息逐条落下（2.6s 后由窗口清掉）。 */
  fresh: boolean
  openedAt: number
}

export type OpenGateResult = 'opened' | 'focused' | 'full'

let gates: GateWin[] = []
let seq = 0
let pickerOpen = false
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 聚焦一扇通道窗：恢复最小化 + 清未读 + 广播置顶（z 由窗自己 bump）。 */
export function focusGate(id: string): void {
  let changed = false
  gates = gates.map((gate) => {
    if (gate.id !== id) return gate
    if (gate.min || gate.unread > 0) changed = true
    return { ...gate, min: false, unread: 0 }
  })
  if (changed) emit()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('octopus:gate-focus', { detail: { id } }))
  }
}

/** 开一扇通道窗；同舱已开 → 聚焦；满 4 扇 → 返回 'full'（调用方 toast）。 */
export function openGateWindow(cabinId: string, rect: CockpitRect): OpenGateResult {
  const hit = gates.find((gate) => gate.cabinId === cabinId)
  if (hit) {
    focusGate(hit.id)
    return 'focused'
  }
  if (gates.length >= GATE_LIMIT) return 'full'
  const id = `g${++seq}`
  gates = [...gates, {
    id,
    cabinId,
    rect,
    min: false,
    mark: '编队汇报',
    unread: 0,
    fresh: true,
    openedAt: Date.now(),
  }]
  emit()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('octopus:gate-focus', { detail: { id } }))
  }
  return 'opened'
}

export function closeGate(id: string): void {
  const next = gates.filter((gate) => gate.id !== id)
  if (next.length === gates.length) return
  gates = next
  emit()
}

/** 换入口舱时整层清空 —— 通道窗绑的是「本舱桌面」，不该跟到另一个舱上。 */
export function closeAllGates(): void {
  if (gates.length === 0) return
  gates = []
  emit()
}

export function setGateMin(id: string, min: boolean): void {
  let changed = false
  gates = gates.map((gate) => {
    if (gate.id !== id || gate.min === min) return gate
    changed = true
    return { ...gate, min }
  })
  if (changed) emit()
}

export function patchGateRect(id: string, rect: CockpitRect): void {
  let changed = false
  gates = gates.map((gate) => {
    if (gate.id !== id) return gate
    if (gate.rect.x === rect.x && gate.rect.y === rect.y && gate.rect.w === rect.w && gate.rect.h === rect.h) {
      return gate
    }
    changed = true
    return { ...gate, rect }
  })
  if (changed) emit()
}

export function setGateMark(id: string, mark: GateMark): void {
  let changed = false
  gates = gates.map((gate) => {
    if (gate.id !== id || gate.mark === mark) return gate
    changed = true
    return { ...gate, mark }
  })
  if (changed) emit()
}

export function clearGateFresh(id: string): void {
  let changed = false
  gates = gates.map((gate) => {
    if (gate.id !== id || !gate.fresh) return gate
    changed = true
    return { ...gate, fresh: false }
  })
  if (changed) emit()
}

export function bumpGateUnread(id: string): void {
  let changed = false
  gates = gates.map((gate) => {
    if (gate.id !== id) return gate
    changed = true
    return { ...gate, unread: gate.unread + 1 }
  })
  if (changed) emit()
}

export function clearGateUnread(id: string): void {
  let changed = false
  gates = gates.map((gate) => {
    if (gate.id !== id || gate.unread === 0) return gate
    changed = true
    return { ...gate, unread: 0 }
  })
  if (changed) emit()
}

// ── 星门选择器开合（HUD 入口 / ⌥T）────────────────────────────────────

export function setGatePickerOpen(open: boolean): void {
  if (pickerOpen === open) return
  pickerOpen = open
  emit()
}

export function toggleGatePicker(): void {
  setGatePickerOpen(!pickerOpen)
}

/** 选择器当前开合（非渲染读口）。 */
export function gatePickerOpenSnapshot(): boolean {
  return pickerOpen
}

/** 是否有任意一扇通道窗（含收起）。 */
export function hasGateWindows(): boolean {
  return gates.length > 0
}

/** 当前快照（React 用 useGateWins；测试与非渲染逻辑用这一口）。 */
export function gateWinsSnapshot(): GateWin[] {
  return gates
}

// ── React 读口 ────────────────────────────────────────────────────────

export function useGateWins(): GateWin[] {
  return useSyncExternalStore(subscribe, () => gates, () => gates)
}

export function useGatePickerOpen(): boolean {
  return useSyncExternalStore(subscribe, () => pickerOpen, () => false)
}

/** 测试用：清空状态与订阅。 */
export function resetGateStoreForTests(): void {
  gates = []
  seq = 0
  pickerOpen = false
  listeners.clear()
}
