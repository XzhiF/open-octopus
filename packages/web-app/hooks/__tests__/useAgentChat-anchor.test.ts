// packages/web-app/hooks/__tests__/useAgentChat-anchor.test.ts
//
// 2026-12-08 用户：对话索引要跳「还没载入转录」的一轮（1 万轮会话里的 #3）。
// 锁四条：
//   1. 会话详情透出的 turn_count = 权威轮数，与加载窗口无关；
//   2. loadAround 只按锚取一屏（before/after），一次请求，不连翻页；
//   3. 锚定期间轮末补拉不把窗口拉回最新（用户刚跳过去的历史不能凭空消失）；
//   4. backToLatest 回最新一页并丢掉锚定窗口。
import { describe, it, expect, vi } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { useAgentChat, ANCHOR_PAGE, MESSAGE_PAGE_SIZE, type UseAgentChatApiOverride } from "../useAgentChat"
import type { AgentMessage } from "@/lib/agent/types"

const SESSION_ID = "s-anchor-1"

function msg(id: string, minute: number, role: "user" | "assistant" = "user"): AgentMessage {
  return {
    id,
    session_id: SESSION_ID,
    role,
    content: id,
    created_at: `2026-12-01T00:${String(minute).padStart(2, "0")}:00.000Z`,
    is_summary: false,
    is_compressed: false,
    is_edited: false,
  }
}

function page(items: AgentMessage[], opts?: { hasMore?: boolean; hasNewer?: boolean; turnCount?: number }) {
  return {
    session: { id: SESSION_ID } as never,
    messages: {
      items,
      total: items.length,
      has_more: opts?.hasMore ?? false,
      has_newer: opts?.hasNewer ?? false,
      next_cursor: null,
    },
    turn_count: opts?.turnCount,
  }
}

describe("useAgentChat — 权威轮数 + 锚定跳转", () => {
  it("会话详情里的 turn_count 透成 turnTotal（与页内条数无关）", async () => {
    const getSession = vi.fn().mockResolvedValue(page([msg("m-101", 50)], { turnCount: 8732 }))
    const api = { getSession } as unknown as UseAgentChatApiOverride
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))

    await act(async () => { await result.current.loadMessages() })

    expect(result.current.turnTotal).toBe(8732)
    expect(result.current.messages.map((m) => m.id)).toEqual(["m-101"])
  })

  it("loadAround：按锚取前后各一屏，一次请求", async () => {
    const window = [msg("m-9", 9, "assistant"), msg("m-10", 10), msg("m-11", 11, "assistant")]
    const getSession = vi
      .fn()
      .mockResolvedValueOnce(page([msg("m-900", 50)], { turnCount: 8732 }))
      .mockResolvedValueOnce(page(window, { hasMore: true, hasNewer: true, turnCount: 8732 }))
    const api = { getSession } as unknown as UseAgentChatApiOverride
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))

    await act(async () => { await result.current.loadMessages() })
    await act(async () => { await result.current.loadAround("m-10") })

    expect(getSession).toHaveBeenLastCalledWith(SESSION_ID, {
      anchor: "m-10", before: ANCHOR_PAGE, after: ANCHOR_PAGE,
    })
    expect(getSession).toHaveBeenCalledTimes(2)
    expect(result.current.messages.map((m) => m.id)).toEqual(["m-9", "m-10", "m-11"])
    expect(result.current.hasNewerMessages).toBe(true)
    expect(result.current.hasMoreMessages).toBe(true)
  })

  it("锚定期间补拉不把窗口拉回最新；backToLatest 才回", async () => {
    const latest = [msg("m-900", 50)]
    const window = [msg("m-10", 10), msg("m-11", 11, "assistant")]
    const getSession = vi
      .fn()
      .mockResolvedValueOnce(page(latest, { turnCount: 8732 }))
      .mockResolvedValueOnce(page(window, { hasMore: true, hasNewer: true, turnCount: 8732 }))
      .mockResolvedValueOnce(page(latest, { turnCount: 8732 }))
    const api = { getSession } as unknown as UseAgentChatApiOverride
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))

    await act(async () => { await result.current.loadMessages() })
    await act(async () => { await result.current.loadAround("m-10") })

    // 轮末补拉 / 外部同步：锚定态下直接跳过（不算一次请求）。
    await act(async () => { await result.current.loadMessages() })
    expect(getSession).toHaveBeenCalledTimes(2)
    expect(result.current.messages.map((m) => m.id)).toEqual(["m-10", "m-11"])

    await act(async () => { await result.current.backToLatest() })
    expect(getSession).toHaveBeenLastCalledWith(SESSION_ID, { limit: MESSAGE_PAGE_SIZE })
    expect(result.current.messages.map((m) => m.id)).toEqual(["m-900"])
    expect(result.current.hasNewerMessages).toBe(false)
  })
})
