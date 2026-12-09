// 2026-11-23 用户 #8：后台等待期（turn_phase=background-wait）不锁输入 ——
//   · SSE 的 turn_phase 落到 hook 的 waitPhase（ChatArea 据此解锁输入框）；
//   · interject 走 /chat/inject，乐观消息进转录、不开新 SSE 回合；
//   · 回合真正收口（done）后 phase 清空。
// 全程 api override，不碰网络。

import { describe, it, expect, vi } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useAgentChat, type StreamTimelineItem, type UseAgentChatApiOverride } from "../useAgentChat"
import type { AgentMessage, AgentSession } from "@/lib/agent/types"
import type { AgentSSEConnection } from "@/lib/agent/api"

const SESSION_ID = "s-bg-inject-1"

function makeSse() {
  let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null
  const stream = new ReadableStream<Uint8Array>({
    start(c) { ctrl = c },
  })
  const reader = stream.getReader()
  const encoder = new TextEncoder()
  return {
    conn: { reader, abort: vi.fn() } as unknown as AgentSSEConnection,
    emit(event: string, data: unknown) {
      ctrl!.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
    },
  }
}

function makeHarness() {
  const sse = makeSse()
  const state = { running: false }
  const getSession = vi.fn(async () => ({
    session: { id: SESSION_ID } as unknown as AgentSession,
    messages: { items: [] as AgentMessage[], total: 0, has_more: false, next_cursor: null },
  }))
  const chatStream = vi.fn(() => sse.conn)
  const stopChat = vi.fn(async () => ({ success: true }))
  const checkRunning = vi.fn(async () => ({ running: state.running, partial: state.running }))
  const injectChat = vi.fn(async () => ({ injected: true, session_id: SESSION_ID }))
  const api: UseAgentChatApiOverride = { getSession, chatStream, stopChat, checkRunning, injectChat }
  return { api, sse, state, getSession, chatStream, injectChat }
}

describe("useAgentChat — 后台等待期注入（#8）", () => {
  it("turn_phase 落到 waitPhase；interject 调 /chat/inject 并乐观入流；done 清空", async () => {
    const { api, sse, injectChat } = makeHarness()
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 30)) // mount probe settles

    act(() => { void result.current.sendMessage("起个服务") })
    expect(result.current.streaming).toBe(true)

    act(() => {
      sse.emit("background_tasks", { tasks: [{ id: "bg-1", description: "dev server" }] })
      sse.emit("turn_phase", { phase: "background-wait" })
    })
    await waitFor(() => expect(result.current.waitPhase).toBe("background-wait"))

    let injected = false
    await act(async () => {
      injected = await result.current.interject("服务起来了吗？")
    })
    expect(injected).toBe(true)
    // 第三参 = 事项投递的 meta（ef0fe393 起 injectChat 收 meta，注入才能落
    // via/items 并把事项标 delivered）。没有来源时它明确是 undefined —— 这里
    // 逐个参数钉住，别让它悄悄变成「不传第三参」。
    expect(injectChat).toHaveBeenCalledWith(SESSION_ID, "服务起来了吗？", undefined)
    expect(result.current.messages.some((m) => m.content === "服务起来了吗？")).toBe(true)
    // 注入不新开回合：仍是同一条 SSE，流保持打开。
    expect(result.current.streaming).toBe(true)

    act(() => {
      sse.emit("turn_phase", { phase: "generating" })
      sse.emit("done", { session_id: SESSION_ID, message_id: "a-1" })
    })
    await waitFor(() => expect(result.current.streaming).toBe(false))
    expect(result.current.waitPhase).toBeNull()
  })

  // 2026-12-01 用户：后台等待期发 /compact / 「进度」，输入没显示 —— 注入行
  // 原来只 append 到历史区末尾，被本轮已很高的直播块顶出视口。现在注入成功
  // 时按到达顺序进 streamTimeline（kind='inject'），收口不写进助手 timeline。
  it("注入行按到达顺序进直播 timeline；收口后不写进助手 timeline", async () => {
    const { api, sse } = makeHarness()
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 30)) // mount probe settles

    act(() => { void result.current.sendMessage("起个服务") })
    act(() => { sse.emit("text_delta", { delta: "构建中…", content: "构建中…" }) })
    await waitFor(() =>
      expect(result.current.streamTimeline.some((it) => it.kind === "text")).toBe(true))

    let injected = false
    await act(async () => { injected = await result.current.interject("/compact") })
    expect(injected).toBe(true)

    expect(result.current.streamTimeline.map((it) => it.kind)).toEqual(["text", "inject"])
    const injectItems = result.current.streamTimeline.filter(
      (it): it is Extract<StreamTimelineItem, { kind: "inject" }> => it.kind === "inject",
    )
    expect(injectItems).toHaveLength(1)
    expect(injectItems[0].text).toBe("/compact")
    // 直播行与历史区乐观行共用同一个 id（ChatArea 据此抑制重复）。
    const row = result.current.messages.find((m) => m.content === "/compact")
    expect(injectItems[0].id).toBe(row?.id)

    act(() => { sse.emit("done", { session_id: SESSION_ID, message_id: "a-9" }) })
    await waitFor(() => expect(result.current.streaming).toBe(false))
    const assistant = result.current.messages.find((m) => m.role === "assistant")
    expect(assistant?.timeline?.map((e) => e.kind)).toEqual(["text"])
  })

  // 事项投递：带上 meta 时它必须原样透传到 injectChat（否则舱事项永远卡在 todo 不
  // 标 delivered —— ef0fe393 的回归锁）。
  it("事项投递的 meta 原样透传到 injectChat", async () => {
    const { api, sse, injectChat } = makeHarness()
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 30))

    act(() => { void result.current.sendMessage("起个服务") })
    act(() => {
      sse.emit("background_tasks", { tasks: [{ id: "bg-1", description: "dev server" }] })
      sse.emit("turn_phase", { phase: "background-wait" })
    })
    await waitFor(() => expect(result.current.waitPhase).toBe("background-wait"))

    await act(async () => {
      await result.current.interject("带上这两条事项", {
        meta: { via: "items", itemIds: ["IT-2", "IT-7"] },
      })
    })
    expect(injectChat).toHaveBeenCalledWith(SESSION_ID, "带上这两条事项", {
      via: "items", itemIds: ["IT-2", "IT-7"],
    })
  })

  it("inject 失败 → 返回 false 并撤掉乐观行", async () => {
    const { api, injectChat } = makeHarness()
    injectChat.mockImplementation(async () => { throw Object.assign(new Error("busy"), { code: "STREAM_IN_PROGRESS" }) })
    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 30))
    act(() => { void result.current.sendMessage("起个服务") })

    let injected = true
    await act(async () => { injected = await result.current.interject("插一句") })
    expect(injected).toBe(false)
    expect(result.current.messages.some((m) => m.content === "插一句")).toBe(false)
  })

  // 2026-11-30 用户：停止后队列里的消息立即发出，撞上仍在收尾的 background-wait
  // 回合（409 带 phase），注入又没成功 —— 这条消息必须留在转录里标「排队中」，
  // 而不是像以前一样先撤行、补发前什么都看不见。
  it("409 background-wait + 注入失败 → 乐观行留在转录里标 pendingSend，收口后补发一次", { timeout: 15000 }, async () => {
    const { api, state, chatStream, injectChat } = makeHarness()
    // 第一次发送被并发闸弹回（带 phase）；补发时正常入流（never-resolving reader）。
    chatStream.mockImplementationOnce(() => ({
      reader: {
        read: () => Promise.reject(Object.assign(
          new Error("该会话上一轮回复仍在生成中"),
          { code: "STREAM_IN_PROGRESS", details: { phase: "background-wait" } },
        )),
      } as unknown as ReadableStreamDefaultReader<Uint8Array>,
      abort: vi.fn(),
    } as unknown as AgentSSEConnection))
    // 注入通道也关了（回合正好开始收尾）—— 客户端应退回尾随 + 补发。
    injectChat.mockImplementation(async () => { throw new Error("busy") })

    const { result } = renderHook(() => useAgentChat(SESSION_ID, { api }))
    await new Promise((r) => setTimeout(r, 50)) // mount probe settles (running=false)

    state.running = true // 上一轮还在服务端收尾
    act(() => { void result.current.sendMessage("补发") })

    await waitFor(() =>
      expect(result.current.messages.some((m) => m.content === "补发" && m.pendingSend)).toBe(true))
    await new Promise((r) => setTimeout(r, 1800)) // ≥1 个补拉周期：行不能被冲掉
    expect(result.current.messages.filter((m) => m.content === "补发")).toHaveLength(1)

    state.running = false
    await waitFor(() => expect(chatStream).toHaveBeenCalledTimes(2), { timeout: 5000 })
    expect(chatStream.mock.calls[1]).toEqual([SESSION_ID, "补发", expect.anything()])
    // 补发时先撤「排队中」那行再正常发送 —— 转录里只能有一条。
    const rows = result.current.messages.filter((m) => m.content === "补发")
    expect(rows).toHaveLength(1)
    expect(rows[0].pendingSend).toBeFalsy()
  })
})
