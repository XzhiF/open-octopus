// v20（design 29 §3–§6）状态层锁：线程 tab / 未读 / 本地回执 / 弹出窗上限与聚焦 /
// 停靠 / 面板入参 / 回传 flash。只测状态契约，不测渲染。

import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { CockpitStateProvider, useCockpitState } from '../CockpitStateProvider'
import { COCKPIT_WIN_LIMIT, RECEIPT_TTL_MS } from '../cockpit-state'

function wrapper({ children }: { children: ReactNode }) {
  return <CockpitStateProvider entryCabinId="c1">{children}</CockpitStateProvider>
}

const rect = { x: 120, y: 84, w: 380, h: 440 }

describe('v20 线程未读 / 回执（v22 #5：无线程切换）', () => {
  it('clearUnread 只消未读；状态里不再有切线程 / 关 tab 的入口', () => {
    const { result } = renderHook(() => useCockpitState(), { wrapper })
    act(() => result.current.threads.bumpUnread('job:1', 2))
    expect(result.current.threads.unread['job:1']).toBe(2)

    act(() => result.current.threads.clearUnread('job:1'))
    expect(result.current.threads.unread['job:1']).toBe(0)

    // 主通讯台固定主对话 —— 切换 / 关闭 / 重开线程的 API 已整体撤掉。
    const api = result.current.threads as unknown as Record<string, unknown>
    expect(api.activateThread).toBeUndefined()
    expect(api.closeTab).toBeUndefined()
    expect(api.reopenTab).toBeUndefined()
    expect(api.activeThread).toBeUndefined()
    expect(api.closedTabs).toBeUndefined()
  })

  it('pushReceipt 落本地回执且封顶 40 条', () => {
    const { result } = renderHook(() => useCockpitState(), { wrapper })
    act(() => {
      for (let i = 0; i < 45; i += 1) result.current.threads.pushReceipt('main', `r${i}`)
    })
    const list = result.current.threads.receipts.main
    expect(list).toHaveLength(40)
    expect(list[list.length - 1].text).toBe('r44')
  })

  // 2026-12-08 用户：「✓ D2按「三个全上」交代下去」一直压在输入框上不消失。
  // 回执是一次性同步提示 —— 6s 自动过期，也可以点一下立即清掉。
  it('回执会自动过期（6s），也能点掉', () => {
    vi.useFakeTimers()
    try {
      const { result } = renderHook(() => useCockpitState(), { wrapper })
      act(() => result.current.threads.pushReceipt('main', '✓ D2按「三个全上」交代下去'))
      expect(result.current.threads.receipts.main).toHaveLength(1)

      act(() => { vi.advanceTimersByTime(RECEIPT_TTL_MS - 1) })
      expect(result.current.threads.receipts.main).toHaveLength(1)
      act(() => { vi.advanceTimersByTime(1) })
      expect(result.current.threads.receipts.main).toHaveLength(0)

      // 点掉：立即清空（不等过期）；新回执不受旧定时器影响。
      act(() => result.current.threads.pushReceipt('main', '⌁ 汐音已 relay'))
      act(() => result.current.threads.clearReceipts('main'))
      expect(result.current.threads.receipts.main).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('v20 弹出窗', () => {
  it('同线程再开 = 聚焦不新建；上限 5 拒绝；关闭/最小化恢复', () => {
    const { result } = renderHook(() => useCockpitState(), { wrapper })
    const focus = vi.fn()
    window.addEventListener('octopus:cockpit-win-focus', focus)

    act(() => { expect(result.current.wins.openWindow('job:1', rect)).toBe(true) })
    expect(result.current.wins.windows).toHaveLength(1)
    act(() => { expect(result.current.wins.openWindow('job:1', rect)).toBe(true) })
    expect(result.current.wins.windows).toHaveLength(1)
    expect(focus).toHaveBeenCalled()

    for (let i = 2; i <= COCKPIT_WIN_LIMIT; i += 1) {
      act(() => { expect(result.current.wins.openWindow(`job:${i}`, rect)).toBe(true) })
    }
    act(() => { expect(result.current.wins.openWindow('job:99', rect)).toBe(false) })
    expect(result.current.wins.windows).toHaveLength(COCKPIT_WIN_LIMIT)

    const id = result.current.wins.windows[0].id
    act(() => result.current.wins.setWindowMin(id, true))
    expect(result.current.wins.windows[0].min).toBe(true)
    act(() => result.current.wins.setWindowMin(id, false))
    expect(result.current.wins.windows[0].min).toBe(false)
    act(() => result.current.wins.closeWindow(id))
    expect(result.current.wins.windows.find((w) => w.id === id)).toBeUndefined()
    window.removeEventListener('octopus:cockpit-win-focus', focus)
  })
})

describe('v23 新会话窗', () => {
  it('草稿窗同时只留一扇；bindSession 原地绑成正式会话（不新建窗口）', () => {
    const { result } = renderHook(() => useCockpitState(), { wrapper })
    act(() => { expect(result.current.wins.openDraftWindow(rect)).toBe(true) })
    act(() => { expect(result.current.wins.openDraftWindow(rect)).toBe(true) })
    expect(result.current.wins.windows).toHaveLength(1)
    const win = result.current.wins.windows[0]
    expect(win.threadKey).toBeNull()
    expect(win.sessionId).toBeNull()
    expect(win.title).toBe('新会话')

    act(() => result.current.wins.bindSession(win.id, 's-1', '新会话 A'))
    expect(result.current.wins.windows).toHaveLength(1)
    expect(result.current.wins.windows[0].sessionId).toBe('s-1')
    expect(result.current.wins.windows[0].title).toBe('新会话 A')

    // 同一会话再开 = 聚焦（最小化会被恢复），不会出第二扇 —— 草稿窗
    // 转正后 threadKey 仍为 null，编队行按 sessionId 命中。
    act(() => result.current.wins.setWindowMin(win.id, true))
    act(() => { expect(result.current.wins.openWindow('delegation:d-1', rect, 's-1')).toBe(true) })
    expect(result.current.wins.windows).toHaveLength(1)
    expect(result.current.wins.windows[0].min).toBe(false)
  })
})

describe('v20 停靠 / 面板 / flash', () => {
  it('openWithFocus 清 docked + mini；面板带入参；flash nonce 递增', () => {
    const { result } = renderHook(() => useCockpitState(), { wrapper })
    act(() => result.current.chatWindow.set({ open: true, docked: true, mini: true }))
    act(() => result.current.chatWindow.openWithFocus())
    expect(result.current.chatWindow.docked).toBe(false)
    expect(result.current.chatWindow.mini).toBe(false)
    expect(result.current.chatWindow.open).toBe(true)

    act(() => result.current.openPanel('ws', 'ledger-core'))
    expect(result.current.panel).toBe('ws')
    expect(result.current.panelArg).toBe('ledger-core')
    act(() => result.current.closePanel())
    expect(result.current.panel).toBeNull()

    act(() => result.current.markArrival('job:1'))
    const first = result.current.flash.nonce
    act(() => result.current.markArrival('job:1'))
    expect(result.current.flash.nonce).toBe(first + 1)
    expect(result.current.flash.key).toBe('job:1')
  })
})
