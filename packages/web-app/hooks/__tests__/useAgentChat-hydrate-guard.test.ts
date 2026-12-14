// 2026-12-14 用户：classic 会话收口后正文显示不完整，再发一句才看全。
//
// 直播中可能有一次补拉（session_updated → loadMessages）。服务端 streaming
// partial 受 500ms 节流、静默期还会落后——把它回填进直播缓冲会吞掉已收到的
// 正文，收口就成了半截。契约：本地实时流存在时 partial 不参与回填；
// 尾随他端（resume，没有本地流）仍以 partial 为唯一来源。

import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useAgentChat, type UseAgentChatApiOverride } from "../useAgentChat"
import type { AgentMessage, AgentSession } from "@/lib/agent/types"
import type { AgentSSEConnection } from "@/lib/agent/api"

const SESSION_ID = "s-hydrate-guard-1"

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

/** 服务端落后一步的 streaming partial（只到「甲」）。
 *  created_at 比本轮发送晚 —— 否则 loadMessages 的「在飞乐观行」护栏会直接返回，
 *  测不到回填；真机上 partial 行本来就创建在用户消息之后。 */
function stalePartial(): AgentMessage {
  return {
    id: "a-partial",
    session_id: SESSION_ID,
    role: "assistant",
    content: "甲",
    created_at: new Date(Date.now() + 10_000).toISOString(),
    is_summary: false,
    is_compressed: false,
    is_edited: false,
    streaming: true,
  }
}

beforeEach(() => { vi.restoreAllMocks() })

describe("useAgentChat — 直播缓冲不被落后的 partial 回填", () => {
  it("补拉到的 partial 更短时不回填；后续增量接续，收口正文完整", async () => {
    const stream = controllableStream()
    const getSession = vi.fn(async () => ({
      session: { id: SESSION_ID } as unknown as AgentSession,
      messages: {
        items: [stalePartial()],
        total: 1,
        has_more: false,
        next_cursor: null,
      },
    }))
    const api: UseAgentChatApiOverride = {
      getSession,
      chatStream: () => stream.connection,
      checkRunning: vi.fn(async () => ({ running: false, partial: false })),
    }

    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await act(async () => { await result.current.sendMessage("继续") })

    stream.push("text_delta", { delta: "甲" })
    stream.push("text_delta", { delta: "乙" })
    await waitFor(() => expect(result.current.streamContent).toBe("甲乙"))

    // 直播中的补拉：服务端还停在「甲」——不得把缓冲截回去。
    await act(async () => { await result.current.loadMessages() })
    expect(result.current.streamContent).toBe("甲乙")

    stream.push("text_delta", { delta: "丙" })
    stream.push("done", { session_id: SESSION_ID, message_id: "a-1" })
    await waitFor(() => expect(result.current.messages.some((m) => m.id === "a-1")).toBe(true))
    expect(result.current.messages.find((m) => m.id === "a-1")?.content).toBe("甲乙丙")
  })
})
