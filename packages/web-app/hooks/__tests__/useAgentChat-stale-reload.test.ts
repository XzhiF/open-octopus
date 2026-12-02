// 回归：回合进行中看不到刚发的消息，收口后才出现。

import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useAgentChat, type UseAgentChatApiOverride } from "../useAgentChat"
import type { AgentMessage } from "@/lib/agent/types"
import type { AgentSSEConnection } from "@/lib/agent/api"

const SESSION_ID = "s-stale-reload-1"

function row(id: string, role: "user" | "assistant", content: string, createdAt: string): AgentMessage {
  return {
    id, session_id: SESSION_ID, role, content, created_at: createdAt,
    is_summary: false, is_compressed: false, is_edited: false,
  } as AgentMessage
}

function page(items: AgentMessage[], lastMessageAt: string | null = null) {
  return {
    session: { id: SESSION_ID, last_message_at: lastMessageAt } as never,
    messages: { items, total: items.length, has_more: false, next_cursor: null },
  }
}

function makeHarness() {
  const state = {
    items: [] as AgentMessage[],
    lastMessageAt: null as string | null,
  }
  const getSession = vi.fn(async () => page(state.items, state.lastMessageAt))
  const chatStream = vi.fn(() => ({
    reader: { read: () => new Promise(() => {}) } as unknown as ReadableStreamDefaultReader<Uint8Array>,
    abort: vi.fn(),
  } as unknown as AgentSSEConnection))
  const checkRunning = vi.fn(async () => ({
    running: false,
    partial: false,
    last_message_at: state.lastMessageAt,
  }))
  const api: UseAgentChatApiOverride = { getSession, chatStream, checkRunning }
  return { api, state, getSession, checkRunning }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => { vi.restoreAllMocks() })

describe("useAgentChat 旧快照不再冲掉刚发的乐观行", () => {
  it("发送前取、发送后才回来的补拉：乐观行仍在转录里", { timeout: 15000 }, async () => {
    const { api, state, getSession } = makeHarness()
    state.items = [row("u1", "user", "hi", "2026-12-02T03:00:00.000Z")]
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await act(async () => { await result.current.loadMessages() })
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(["u1"]))

    // 一个在飞的补拉：请求已发出，快照还是发送前的旧页 —— response 迟迟不回。
    const stale = deferred<ReturnType<typeof page>>()
    getSession.mockImplementationOnce(() => stale.promise)
    let staleLoad!: Promise<void>
    await act(async () => {
      staleLoad = result.current.loadMessages()
      await new Promise((r) => setTimeout(r, 0))
    })

    // 此刻用户按下回车。
    await act(async () => { void result.current.sendMessage("abcd开始吧") })
    expect(result.current.messages.some((m) => m.content === "abcd开始吧")).toBe(true)

    // 旧快照回来了：完整一页，但没有这条新消息。
    await act(async () => {
      stale.resolve(page(state.items))
      await staleLoad
    })

    // 不能被套用（否则 mergeLatestPage 会把 temp- 行丢掉，整轮看不到）。
    expect(result.current.messages.some((m) => m.content === "abcd开始吧")).toBe(true)
    expect(result.current.streaming).toBe(true)
  })
})

describe("useAgentChat 外部同步探针不空转", () => {
  it("last_message_at（收口时刻）比助理行 created_at 新：ACK 后不再反复补拉", { timeout: 15000 }, async () => {
    const { api, state, getSession } = makeHarness()
    state.items = [
      row("u1", "user", "上一句", "2026-12-02T03:00:00.000Z"),
      // partial 行在开轮时创建；收口时 last_message_at 被刷成更晚的时刻。
      row("a1", "assistant", "回复", "2026-12-02T03:00:05.000Z"),
    ]
    state.lastMessageAt = "2026-12-02T03:00:10.000Z"
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await act(async () => { await result.current.loadMessages() })
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(["u1", "a1"]))
    // ACK 吸收这一拍水位之后，探针（2.5s 一拍）不应再为同一个值补拉。
    const calls = getSession.mock.calls.length
    await new Promise((r) => setTimeout(r, 3200))
    expect(getSession.mock.calls.length).toBe(calls)
  })
})
