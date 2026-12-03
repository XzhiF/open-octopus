// 2026-12-05 用户：切引擎时摘要要几秒，chat 里要有流式反馈，不能压完直接弹结果。
// handoff_start → 运行行；handoff_progress → 摘要正文边压边显；handoff_done →
// 运行行收成统计卡 + 切引擎分隔线（最终形态与旧版一致）。

import { describe, it, expect, vi } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useAgentChat, type UseAgentChatApiOverride } from "../useAgentChat"
import type { AgentMessage, AgentSession, HandoffMeta } from "@/lib/agent/types"
import type { AgentSSEConnection } from "@/lib/agent/api"

const SESSION_ID = "s-handoff-live-1"

const HANDOFF: HandoffMeta = {
  from: "claude",
  to: "pi",
  fallback: false,
  summary: "目标：M2 结算对账收口",
  model: "old-model",
  tokens: { inputTokens: 12, outputTokens: 6, cacheReadTokens: 0, cacheCreationTokens: 0 },
  costUsd: 0.001,
  durationMs: 2100,
  messageCount: 8,
}

/** 手推帧的假流：push 一帧，read 才吐一帧（帧间状态可断言）。 */
function controllableStream() {
  const queue: string[] = []
  let resolveNext: ((r: { done: boolean; value?: Uint8Array }) => void) | null = null
  const push = (event: string, data: unknown) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    if (resolveNext) {
      const resolve = resolveNext
      resolveNext = null
      resolve({ done: false, value: new TextEncoder().encode(chunk) })
    } else {
      queue.push(chunk)
    }
  }
  const connection = {
    reader: {
      read: () => {
        const next = queue.shift()
        if (next) return Promise.resolve({ done: false, value: new TextEncoder().encode(next) })
        return new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => { resolveNext = resolve })
      },
    },
    abort: vi.fn(),
  } as unknown as AgentSSEConnection
  return { connection, push }
}

function handoffRow(): AgentMessage {
  return {
    id: "hx-persisted",
    session_id: SESSION_ID,
    role: "system",
    content: HANDOFF.summary,
    created_at: new Date().toISOString(),
    is_summary: false,
    is_compressed: false,
    is_edited: false,
    displayType: "handoff",
    handoff: HANDOFF,
  }
}

describe("useAgentChat — 引擎交接流式反馈", () => {
  it("start 画运行行 → progress 流摘要 → done 收成统计卡，运行行清空", async () => {
    const getSession = vi.fn(async () => ({
      session: { id: SESSION_ID } as unknown as AgentSession,
      messages: {
        items: [handoffRow()] as AgentMessage[],
        total: 1,
        has_more: false,
        next_cursor: null,
      },
    }))
    const stream = controllableStream()
    const api: UseAgentChatApiOverride = {
      getSession,
      chatStream: vi.fn(() => stream.connection),
      stopChat: vi.fn(async () => ({ success: true })),
      checkRunning: vi.fn(async () => ({ running: false, partial: false })),
    }

    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    act(() => { void result.current.sendMessage("继续") })

    await act(async () => { stream.push("handoff_start", { from: "claude", to: "pi" }) })
    await waitFor(() => {
      expect(result.current.handoffLive).toMatchObject({ from: "claude", to: "pi", text: "" })
    })

    await act(async () => {
      stream.push("handoff_progress", { from: "claude", to: "pi", text: "目标：M2 结算对账" })
    })
    await waitFor(() => {
      expect(result.current.handoffLive?.text).toBe("目标：M2 结算对账")
    })

    await act(async () => { stream.push("handoff_done", HANDOFF) })
    await waitFor(() => expect(result.current.handoffLive).toBeNull())
    expect(result.current.messages.some((m) => m.displayType === "handoff")).toBe(true)
  })
})
