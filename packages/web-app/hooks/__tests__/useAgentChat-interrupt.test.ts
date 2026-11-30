// packages/web-app/hooks/__tests__/useAgentChat-interrupt.test.ts
//
// 2026-10-29 用户 bug：「中断 agent 输出后，被中断的会话全都不见了」——
// 本地流按停止时，客户端只拿 refs 拼一条 partial（思考阶段停下时连 refs 都是
// 空的），server 已落库的 interrupted 行从不回读；冷加载时残留的
// metadata.streaming 行也不显示「本轮被截断」。
//
// 现在：
//   I1  停止本地流 → stopChat 后重拉实录，服务端 interrupted 行成为正史
//   I2  冷加载的孤儿 streaming 行（没有人在跑）→ 落成「已中断」
//   I3  冷加载的 streaming 行 + 服务端仍在跑 → 不判截断，转尾随接着输出
//   I4  探针说不在跑、但快照里还有 streaming 行（finalize 竞态）→ 重取快照，
//       拿到收口行，不误判截断
//
// 2026-11-30 用户：切出去 / 刷新时 agent 还在输出，界面却先甩一行红字
// 「（本轮被截断）」，下一段输出到了又复原 —— 判截断前必须先问服务端运行态。
//
// 全程走 api override，不碰网络。

import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useAgentChat, type UseAgentChatApiOverride } from "../useAgentChat"
import type { AgentMessage, AgentSession } from "@/lib/agent/types"
import type { AgentSSEConnection } from "@/lib/agent/api"

const SESSION_ID = "s-interrupt-1"

function row(partial: Partial<AgentMessage> & { id: string; role: AgentMessage["role"] }): AgentMessage {
  return {
    session_id: SESSION_ID,
    content: "",
    created_at: new Date().toISOString(),
    is_summary: false,
    is_compressed: false,
    is_edited: false,
    ...partial,
  } as AgentMessage
}

function makeHarness() {
  const getSession = vi.fn(async () => ({
    session: { id: SESSION_ID } as unknown as AgentSession,
    messages: { items: [] as AgentMessage[], total: 0, has_more: false, next_cursor: null },
  }))
  const chatStream = vi.fn(() => ({
    // Never-resolving reader: a live stream nobody completes in-test.
    reader: { read: () => new Promise(() => {}) } as unknown as ReadableStreamDefaultReader<Uint8Array>,
    abort: vi.fn(),
  } as unknown as AgentSSEConnection))
  const stopChat = vi.fn(async () => ({ success: true }))
  const checkRunning = vi.fn(async () => ({ running: false, partial: false }))
  const api: UseAgentChatApiOverride = { getSession, chatStream, stopChat, checkRunning }
  return { api, getSession, chatStream, stopChat, checkRunning }
}

beforeEach(() => { vi.restoreAllMocks() })

describe("useAgentChat interrupt", () => {
  it("I1: 停止本地流 → 重拉实录，服务端 interrupted 行成为正史", async () => {
    const { api, getSession, stopChat } = makeHarness()
    const interrupted = row({ id: "a-int", role: "assistant", content: "写到一半", interrupted: true })
    getSession.mockImplementation(async () => ({
      session: { id: SESSION_ID } as unknown as AgentSession,
      messages: {
        items: [row({ id: "u-1", role: "user", content: "hi" }), interrupted],
        total: 2, has_more: false, next_cursor: null,
      },
    }))

    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 30)) // mount probe settles (running=false)

    act(() => { void result.current.sendMessage("hi") })
    expect(result.current.streaming).toBe(true)

    await act(async () => { await result.current.stopGenerate() })

    expect(stopChat).toHaveBeenCalledWith(SESSION_ID)
    expect(getSession).toHaveBeenCalled()
    await waitFor(() => {
      const hit = result.current.messages.find((m) => m.id === "a-int")
      expect(hit?.interrupted).toBe(true)
    })
    expect(result.current.messages.map((m) => m.id)).toEqual(["u-1", "a-int"])
    expect(result.current.streaming).toBe(false)
  })

  it("I2: 冷加载的孤儿 streaming 行 → 无人在跑时落成「已中断」", async () => {
    const { api, getSession } = makeHarness()
    getSession.mockImplementation(async () => ({
      session: { id: SESSION_ID } as unknown as AgentSession,
      messages: {
        items: [row({ id: "a-orphan", role: "assistant", content: "半截", streaming: true })],
        total: 1, has_more: false, next_cursor: null,
      },
    }))

    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 30))

    await act(async () => { await result.current.loadMessages() })

    const hit = result.current.messages.find((m) => m.id === "a-orphan")
    expect(hit?.interrupted).toBe(true)
    expect(hit?.streaming).toBe(false)
  })

  it("I3: 冷加载 streaming 行 + 服务端仍在跑 → 不判截断，转尾随接着输出", { timeout: 15000 }, async () => {
    const { api, getSession } = makeHarness()
    const state = { running: true }
    getSession.mockImplementation(async () => ({
      session: { id: SESSION_ID } as unknown as AgentSession,
      messages: {
        items: [
          row({ id: "u-1", role: "user", content: "接着干" }),
          row({ id: "a-live", role: "assistant", content: "还在写", streaming: state.running }),
        ],
        total: 2, has_more: false, next_cursor: null,
      },
    }))
    // 真实竞态：挂载探测常常还没回来，loadMessages 先落地 —— 此时无本地流，
    // 旧逻辑会把活跃 partial 判成截断。这里让第一次探测先响「不在跑」，
    // 把冷加载分支真正走到，再让后续探测看到真实运行态。
    let probes = 0
    api.checkRunning = vi.fn(async () => {
      probes++
      if (probes === 1) return { running: false, partial: false }
      return { running: state.running, partial: state.running }
    })

    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 0)) // 挂载探测先落定
    await act(async () => { await result.current.loadMessages() })

    // 转尾随：partial 进流式区接着长，转录里绝不出现「本轮被截断」。
    await waitFor(() => expect(result.current.resumeStreaming).toBe(true))
    expect(result.current.messages.some((m) => m.id === "a-live" && m.interrupted)).toBe(false)
    await waitFor(() => expect(result.current.streamContent).toBe("还在写"))

    // 服务端收口 → 正式行回来，仍不是截断。
    state.running = false
    await waitFor(() => expect(result.current.streaming).toBe(false), { timeout: 4000 })
    const hit = result.current.messages.find((m) => m.id === "a-live")
    expect(hit).toBeTruthy()
    expect(hit?.interrupted).toBeFalsy()
  })

  it("I4: 探针说不在跑、快照却还挂着 streaming（finalize 刚落地）→ 重取快照，不误判截断", async () => {
    const { api, getSession } = makeHarness()
    let calls = 0
    getSession.mockImplementation(async () => {
      calls++
      // 第一次快照赶上 finalize 之前；探针随后看到流已注销 —— 再取一次
      // 就是收口行（不再挂 streaming）。
      const finalized = calls > 1
      return {
        session: { id: SESSION_ID } as unknown as AgentSession,
        messages: {
          items: [row({
            id: "a-race",
            role: "assistant",
            content: "刚写完",
            ...(finalized ? {} : { streaming: true }),
          })],
          total: 1, has_more: false, next_cursor: null,
        },
      }
    })

    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 20)) // 挂载探测落定（running=false）
    await act(async () => { await result.current.loadMessages() })

    expect(calls).toBeGreaterThanOrEqual(2)
    const hit = result.current.messages.find((m) => m.id === "a-race")
    expect(hit?.content).toBe("刚写完")
    expect(hit?.interrupted).toBeFalsy()
    expect(result.current.streaming).toBe(false)
  })
})
