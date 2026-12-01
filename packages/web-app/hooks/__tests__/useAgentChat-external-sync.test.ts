// packages/web-app/hooks/__tests__/useAgentChat-external-sync.test.ts
//
// 2026-12-01 用户：手机上对主 chat 发令，回合很快收口；回到桌面端要手动
// reload 才看得到。这条回合的 SSE 只在发起设备上，`runningAgents` 的 2s 采样
// 又在收口之后才轮到（快照里已经没它了）—— 桌面没有任何线索。
//
// 修复口径与手机端 idle watchdog 一致：`/running` 带 last_message_at 当轻量
// 版本号，空闲时轮询，比本地最新一行新就补拉一页；别端还在跑就接上尾随。

import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useAgentChat, type UseAgentChatApiOverride } from "../useAgentChat"
import type { AgentMessage } from "@/lib/agent/types"
import type { AgentSSEConnection } from "@/lib/agent/api"

const SESSION_ID = "s-external-1"

function row(id: string, role: "user" | "assistant", content: string, createdAt: string): AgentMessage {
  return {
    id, session_id: SESSION_ID, role, content, created_at: createdAt,
    is_summary: false, is_compressed: false, is_edited: false,
  } as AgentMessage
}

function makeHarness(initial: AgentMessage[]) {
  const state = {
    items: initial,
    running: false,
    lastMessageAt: null as string | null,
  }
  const getSession = vi.fn(async () => ({
    session: { id: SESSION_ID } as never,
    messages: { items: state.items, total: state.items.length, has_more: false, next_cursor: null },
  }))
  const chatStream = vi.fn(() => ({
    reader: { read: () => new Promise(() => {}) } as unknown as ReadableStreamDefaultReader<Uint8Array>,
    abort: vi.fn(),
  } as unknown as AgentSSEConnection))
  const checkRunning = vi.fn(async () => ({
    running: state.running,
    partial: false,
    last_message_at: state.lastMessageAt,
  }))
  const api: UseAgentChatApiOverride = { getSession, chatStream, checkRunning }
  return { api, state, getSession, checkRunning }
}

beforeEach(() => { vi.restoreAllMocks() })

describe("useAgentChat 外部设备同步（last_message_at 水位）", () => {
  it("别端收口的一轮：水位前移 → 自动补拉，不用 F5", { timeout: 12000 }, async () => {
    const { api, state, getSession } = makeHarness([
      row("u1", "user", "hi", "2026-12-01T06:00:00.000Z"),
    ])
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))

    // 宿主（ChatPane）在选中会话时先拉一页；这里直接调 hook 的入口。
    await act(async () => { await result.current.loadMessages() })
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(["u1"]))
    const callsAfterMount = getSession.mock.calls.length

    // 手机端起了一轮并收口：桌面没有这条 SSE，也没有 running 快照可看。
    state.lastMessageAt = "2026-12-01T06:11:01.000Z"
    state.items = [
      row("u1", "user", "hi", "2026-12-01T06:00:00.000Z"),
      row("a2", "assistant", "手机那边跑完了", "2026-12-01T06:11:01.000Z"),
    ]

    await waitFor(
      () => expect(result.current.messages.some((m) => m.id === "a2")).toBe(true),
      { timeout: 6000 },
    )
    expect(getSession.mock.calls.length).toBeGreaterThan(callsAfterMount)
    // 水位已被这轮补拉吸收：不会再重复补拉（下一拍比较相等）。
    const callsAfterSync = getSession.mock.calls.length
    await new Promise((r) => setTimeout(r, 3000))
    expect(getSession.mock.calls.length).toBe(callsAfterSync)
  })

  it("没有 last_message_at（旧服务端 / 旧 clone API）→ 不额外补拉", { timeout: 8000 }, async () => {
    const { api, getSession } = makeHarness([
      row("u1", "user", "hi", "2026-12-01T06:00:00.000Z"),
    ])
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))

    await act(async () => { await result.current.loadMessages() })
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(["u1"]))
    const callsAfterMount = getSession.mock.calls.length
    await new Promise((r) => setTimeout(r, 3000))
    expect(getSession.mock.calls.length).toBe(callsAfterMount)
  })
})
