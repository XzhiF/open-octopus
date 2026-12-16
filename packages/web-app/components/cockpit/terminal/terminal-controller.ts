// 全舱终端控制器（右栏「终端」/ 底部停靠条 / 终端小窗共用状态）
//
// 状态契约与原型一致（docs/cabin-design/cockpit-terminal.html）：
//   · 多标签页（tabs）：每个 tab = 一条独立的 PTY 会话（服务端 node-pty）；
//   · 最小化（minimized）= 窗口隐藏 + 底部停靠条，**所有会话保持运行**；
//   · 关闭标签页 = 右键标签页 → 右键菜单「关闭标签页」（只结束该 tab 的会话）；
//     右键菜单同时提供「重命名标签页」（后面可继续扩展菜单项）；
//   · 最后一个 tab 关掉 → 窗口与停靠条一起消失（everOpened 保持 true，「新」角标不再回来）。
//
// 不存 xterm 实例 / 输出缓冲：那些在 TerminalTabPane 的组件实例里（窗口隐藏时仍挂载），
// 服务端另有 256KB ring buffer 供 WS 重连回放。

import { useSyncExternalStore } from 'react'
import {
  createTerminalSession,
  DEFAULT_TERMINAL_SHELL,
  deleteTerminalSession,
  type TerminalShellId,
} from '@/lib/terminal-api'

export type TerminalTabStatus = 'connecting' | 'ready' | 'exited' | 'error'

export interface TerminalTab {
  /** 仅前端使用的本地 id（WS 会话 id 在 sessionId）。 */
  id: string
  name: string
  shell: TerminalShellId
  sessionId: string | null
  status: TerminalTabStatus
  error: string | null
  exitCode: number | null
  /** 服务端解析的 cwd（展示在新建 tab 的第一行提示，可缺省）。 */
  cwd?: string
}

export interface TerminalUIState {
  cabinId: string | null
  open: boolean
  minimized: boolean
  everOpened: boolean
  tabs: TerminalTab[]
  activeId: string | null
}

const INITIAL: TerminalUIState = {
  cabinId: null,
  open: false,
  minimized: false,
  everOpened: false,
  tabs: [],
  activeId: null,
}

let state: TerminalUIState = INITIAL
const listeners = new Set<() => void>()
let tabSeq = 0
let nameSeq = 0

function emit(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener()
    } catch {
      // 单个订阅者出错不影响其它人
    }
  }
}

function patch(next: Partial<TerminalUIState>): void {
  state = { ...state, ...next }
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): TerminalUIState {
  return state
}

export function getTerminalState(): TerminalUIState {
  return state
}

export function useTerminalState(): TerminalUIState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function updateTab(tabId: string, updater: (tab: TerminalTab) => TerminalTab): void {
  if (!state.tabs.some((tab) => tab.id === tabId)) return
  patch({
    tabs: state.tabs.map((tab) => (tab.id === tabId ? updater(tab) : tab)),
  })
}

/** 绑定当前舱（进舱调用）；换舱 / 离开时清空并结束该舱所有终端会话。 */
export function bindTerminalCabin(cabinId: string): void {
  if (state.cabinId === cabinId) return
  disposeTerminalSessions()
  tabSeq = 0
  nameSeq = 0
  state = {
    cabinId,
    open: false,
    minimized: false,
    everOpened: false,
    tabs: [],
    activeId: null,
  }
  emit()
}

/** 离开全舱 / 换舱：结束所有标签页会话并复位（不保留已死 tab）。 */
export function disposeTerminalSessions(keepalive = false): void {
  for (const tab of state.tabs) {
    if (tab.sessionId) void deleteTerminalSession(tab.sessionId, { keepalive })
  }
}

/** 页面关闭 / 刷新（pagehide）：用 keepalive DELETE 把会话收尾，避免留孤儿 PTY。 */
export function terminateTerminalsOnPageHide(): void {
  disposeTerminalSessions(true)
}

/** 组件卸载时调用：杀掉会话 + 复位（下次进舱是全新开始）。 */
export function resetTerminalOnUnmount(): void {
  disposeTerminalSessions()
  tabSeq = 0
  nameSeq = 0
  state = INITIAL
  emit()
}

/** 新建标签页（并激活）。Windows 默认 cmd，其它平台默认 bash。 */
export async function createTerminalTab(shell: TerminalShellId = DEFAULT_TERMINAL_SHELL): Promise<void> {
  const cabinId = state.cabinId
  if (!cabinId) return
  tabSeq += 1
  nameSeq += 1
  const tab: TerminalTab = {
    id: `term-tab-${tabSeq}`,
    name: `终端 ${nameSeq}`,
    shell,
    sessionId: null,
    status: 'connecting',
    error: null,
    exitCode: null,
  }
  patch({
    tabs: [...state.tabs, tab],
    activeId: tab.id,
    open: true,
    minimized: false,
    everOpened: true,
  })
  try {
    const meta = await createTerminalSession({ cabinId, shell, cols: 80, rows: 24 })
    updateTab(tab.id, (t) => ({
      ...t,
      sessionId: meta.id,
      status: meta.alive ? 'ready' : 'exited',
      exitCode: meta.exitCode,
      cwd: meta.cwd,
    }))
  } catch (err) {
    const message = err instanceof Error ? err.message : '启动终端会话失败'
    updateTab(tab.id, (t) => ({ ...t, status: 'error', error: message }))
  }
}

export function switchTerminalTab(tabId: string): void {
  if (!state.tabs.some((tab) => tab.id === tabId)) return
  patch({ activeId: tabId, open: true, minimized: false })
}

/** 重命名标签页（仅前端显示名；空名忽略、限长 32）。 */
export function renameTerminalTab(tabId: string, name: string): void {
  const trimmed = name.trim().replace(/\s+/g, ' ').slice(0, 32)
  if (!trimmed) return
  updateTab(tabId, (tab) => ({ ...tab, name: trimmed }))
}

/** 关闭指定标签页 —— 只结束这一条会话；最后一个关掉则收起窗口。 */
export function closeTerminalTab(tabId?: string): void {
  const id = tabId ?? state.activeId
  if (!id) return
  const index = state.tabs.findIndex((tab) => tab.id === id)
  if (index < 0) return
  const closing = state.tabs[index]
  if (closing.sessionId) void deleteTerminalSession(closing.sessionId)
  const tabs = state.tabs.filter((tab) => tab.id !== id)
  if (tabs.length === 0) {
    tabSeq = 0
    nameSeq = 0
    patch({ tabs: [], activeId: null, open: false, minimized: false })
    return
  }
  const activeId = state.activeId === id
    ? tabs[Math.min(index, tabs.length - 1)].id
    : state.activeId
  patch({ tabs, activeId })
}

/** — 收起：缩成底部停靠条，所有会话保持运行。 */
export function minimizeTerminal(): void {
  if (state.tabs.length === 0) return
  patch({ open: false, minimized: true })
}

/** 展开（保留所有 tab 与画面）。没有 tab 时新建一个默认 shell（Windows=cmd）。 */
export function expandTerminal(): void {
  if (state.tabs.length === 0) {
    void createTerminalTab(DEFAULT_TERMINAL_SHELL)
    return
  }
  patch({ open: true, minimized: false })
}

/** 右栏「终端」/ 底部停靠条 / 快捷键：开合入口。 */
export function toggleTerminal(): void {
  if (state.open) {
    minimizeTerminal()
    return
  }
  expandTerminal()
}

export function markTerminalTabExited(tabId: string, exitCode: number): void {
  updateTab(tabId, (t) => ({
    ...t,
    status: 'exited',
    exitCode,
    error: null,
  }))
}

export function markTerminalTabError(tabId: string, message: string): void {
  updateTab(tabId, (t) => (t.status === 'exited' ? t : { ...t, status: 'error', error: message }))
}
