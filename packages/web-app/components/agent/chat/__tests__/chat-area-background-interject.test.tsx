// 2026-11-23 用户 #8：后台任务（dev 服务等）在跑、模型空闲等唤醒时，会话不算
// 「忙」—— 输入不锁，⏎ 直接注进同一条 provider 查询（不打断后台）。
//   1. canInterject：⏎ 走 onInterject，不排队 / 不 steer / 不 stop；
//   2. 进入后台等待时，队里积压的消息自动注入队首；
//   3. 非 TUI 变体输入框同样解锁，⏎ 走 onInterject。

import { render, fireEvent, waitFor, act } from "@testing-library/react"
import { describe, it, expect, vi } from "vitest"
import { ChatArea, type ChatComposerBridge } from "../ChatArea"
import type { AgentMessage, ToolCallRecord } from "@/lib/agent/types"

const baseProps = {
  messages: [],
  streaming: false,
  streamContent: "",
  streamThinking: "",
  isThinking: false,
  toolCalls: [] as ToolCallRecord[],
  pendingConfirm: null,
  error: null,
  statusMessage: "",
  onSend: vi.fn(),
  onStop: vi.fn(),
  onConfirm: vi.fn(),
  hasSession: true,
  currentModel: "pro",
  onModelChange: vi.fn(),
}

const bgTasks = [{ id: "bg-1", description: "bash scripts/dev-up.sh", taskType: "local_bash" }]

function typeAndKey(container: HTMLElement, text: string, key: "Enter" | "Escape", shiftKey = false) {
  const ta = container.querySelector("textarea")!
  fireEvent.change(ta, { target: { value: text } })
  fireEvent.keyDown(ta, { key, shiftKey })
}

const queuedText = (container: HTMLElement) =>
  container.querySelector("[data-tui-queue]")?.textContent ?? ""

describe("ChatArea — 后台等待期可以直接说话（#8）", () => {
  it("canInterject：⏎ 注入同一条查询，不排队、不 steer、不 stop", () => {
    const onInterject = vi.fn()
    const onSteer = vi.fn()
    const onStop = vi.fn()
    const { container } = render(
      <ChatArea
        {...baseProps}
        tui
        streaming
        canInterject
        onInterject={onInterject}
        onSteer={onSteer}
        onStop={onStop}
        backgroundTasks={bgTasks}
      />,
    )
    typeAndKey(container, "服务起来了吗？", "Enter")
    expect(onInterject).toHaveBeenCalledWith("服务起来了吗？")
    expect(onSteer).not.toHaveBeenCalled()
    expect(onStop).not.toHaveBeenCalled()
    expect(queuedText(container)).toBe("")
  })

  // 2026-12-04 用户实机（舱事项 IT-2）：后台等待期从 UI 投递「事项」时，以前
  // 一律被塞进队列等本轮收口 —— 而 pi 有常驻后台任务时那一轮根本不收口，
  // 事项永远吊着（界面上像「一直在激活」）。现在 meta 跟着注入一起走，
  // 服务端落 via/items 并把事项标成 delivered。
  it("事项投递（带 meta）在后台等待期走注入，不再排队（IT-2）", () => {
    const onInterject = vi.fn()
    const bridgeRef: { current: ChatComposerBridge | null } = { current: null }
    const { container } = render(
      <ChatArea
        {...baseProps}
        tui
        streaming
        canInterject
        onInterject={onInterject}
        backgroundTasks={bgTasks}
        composerBridgeRef={bridgeRef}
      />,
    )

    act(() => {
      bridgeRef.current!.submit("看看这个事项", { via: "items", itemIds: ["ci-1"] })
    })

    expect(onInterject).toHaveBeenCalledWith("看看这个事项", {
      meta: { via: "items", itemIds: ["ci-1"] },
    })
    // 没有落进排队区（否则等不到收口就永远发不出去）
    expect(queuedText(container)).toBe("")
  })

  it("进入后台等待：队里积压的消息自动注入队首", () => {
    const onInterject = vi.fn()
    const props = {
      ...baseProps,
      tui: true,
      streaming: true,
      backgroundTasks: bgTasks,
      onInterject,
    }
    // 生成中先排一条（canInterject=false → 只排队）
    const { container, rerender } = render(<ChatArea {...props} />)
    typeAndKey(container, "起来了吗？", "Enter", true)
    expect(queuedText(container)).toContain("起来了吗？")
    expect(onInterject).not.toHaveBeenCalled()

    // 模型空闲、进入后台等待 → 队首注入，不打断后台
    rerender(<ChatArea {...props} canInterject />)
    expect(onInterject).toHaveBeenCalledWith("起来了吗？")
    expect(queuedText(container)).toBe("")
  })

  it("非 TUI：后台等待期输入框不锁，⏎ 走 onInterject", () => {
    const onInterject = vi.fn()
    const onSend = vi.fn()
    const { container } = render(
      <ChatArea
        {...baseProps}
        streaming
        canInterject
        onInterject={onInterject}
        onSend={onSend}
        backgroundTasks={bgTasks}
      />,
    )
    const ta = container.querySelector("textarea") as HTMLTextAreaElement
    expect(ta.disabled).toBe(false)
    typeAndKey(container, "服务起来了吗？", "Enter")
    expect(onInterject).toHaveBeenCalledWith("服务起来了吗？")
    expect(onSend).not.toHaveBeenCalled()
  })

  it("没有注入通道时输入框保持锁定（生成中）", () => {
    const { container } = render(
      <ChatArea {...baseProps} streaming backgroundTasks={bgTasks} />,
    )
    const ta = container.querySelector("textarea") as HTMLTextAreaElement
    expect(ta.disabled).toBe(true)
  })

  // 2026-11-24 用户 #2：注入失败（本地相位过期 / 服务端正好收轮）原来被静默
  // 吞掉 —— 乐观行撤掉、输入框清空，用户的话凭空消失。失败必须转排队，可见。
  it("注入失败（同步 false）→ 消息转排队并在输入框上方可见", () => {
    const onInterject = vi.fn(() => false)
    const { container } = render(
      <ChatArea
        {...baseProps}
        tui
        streaming
        canInterject
        onInterject={onInterject}
        backgroundTasks={bgTasks}
      />,
    )
    typeAndKey(container, "服务起来了吗？", "Enter")
    expect(onInterject).toHaveBeenCalledWith("服务起来了吗？")
    expect(queuedText(container)).toContain("服务起来了吗？")
  })

  it("注入失败（异步 false）→ 消息回到队列，不丢", async () => {
    const onInterject = vi.fn(async () => false)
    const { container } = render(
      <ChatArea
        {...baseProps}
        tui
        streaming
        canInterject
        onInterject={onInterject}
        backgroundTasks={bgTasks}
      />,
    )
    typeAndKey(container, "还在吗？", "Enter")
    await waitFor(() => expect(queuedText(container)).toContain("还在吗？"))
  })

  it("后台等待时队首注入失败 → 队首放回队列", async () => {
    const onInterject = vi.fn(async () => false)
    const props = {
      ...baseProps,
      tui: true,
      streaming: true,
      backgroundTasks: bgTasks,
      onInterject,
    }
    const { container, rerender } = render(<ChatArea {...props} />)
    typeAndKey(container, "起来了吗？", "Enter", true)
    expect(queuedText(container)).toContain("起来了吗？")

    rerender(<ChatArea {...props} canInterject />)
    expect(onInterject).toHaveBeenCalledWith("起来了吗？")
    await waitFor(() => expect(queuedText(container)).toContain("起来了吗？"))
  })

  // 2026-12-03 用户：相位一直停在 background-wait、服务端却没有注入通道
  // （Pi provider 早期实现）时，队首「注入失败 → 放回 → 再注入」会 409 死循环，
  // 转录里的乐观行跟着一闪一闪。失败必须落闸，等新一次后台等待再重试。
  it("队首注入失败后不再无限重试；相位重新进入后台等待才再试一次", async () => {
    const onInterject = vi.fn(async () => false)
    const props = {
      ...baseProps,
      tui: true,
      streaming: true,
      backgroundTasks: bgTasks,
      onInterject,
    }
    const { container, rerender } = render(<ChatArea {...props} />)
    typeAndKey(container, "起来了吗？", "Enter", true)

    rerender(<ChatArea {...props} canInterject />)
    await waitFor(() => expect(onInterject).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    expect(onInterject).toHaveBeenCalledTimes(1)
    expect(queuedText(container)).toContain("起来了吗？")

    rerender(<ChatArea {...props} />)
    rerender(<ChatArea {...props} canInterject />)
    await waitFor(() => expect(onInterject).toHaveBeenCalledTimes(2))
  })

  it("非 TUI 注入失败（没有排队区）→ 原文放回输入框", async () => {
    const onInterject = vi.fn(async () => false)
    const { container } = render(
      <ChatArea
        {...baseProps}
        streaming
        canInterject
        onInterject={onInterject}
        backgroundTasks={bgTasks}
      />,
    )
    typeAndKey(container, "服务起来了吗？", "Enter")
    await waitFor(() => {
      const ta = container.querySelector("textarea") as HTMLTextAreaElement
      expect(ta.value).toBe("服务起来了吗？")
    })
  })

  // 2026-12-01 用户：后台等待期注入的输入（/compact / 进度）看不见 —— 注入行
  // 只进历史区末尾，被本轮已很高的直播块顶出视口。现在按到达位置画进直播流；
  // 历史区同 id 行在直播期抑制，收口 timeline 清空后恢复正常。
  const injectedRow = {
    id: "temp-inject-1",
    session_id: "s-bg",
    role: "user",
    content: "/compact",
    created_at: "2026-12-01T08:39:47.000Z",
    is_summary: false,
    is_compressed: false,
    is_edited: false,
  } as AgentMessage

  it("注入行画在直播区（按到达位置），历史区同 id 行直播期不重复", () => {
    const { container } = render(
      <ChatArea
        {...baseProps}
        tui
        streaming
        messages={[injectedRow]}
        streamTimeline={[
          { kind: "text", id: "tx-1", text: "构建中…" },
          { kind: "inject", id: "temp-inject-1", text: "/compact" },
        ]}
      />,
    )
    // 用户行只画一条：直播区里那一条（历史区被抑制）。
    expect(container.querySelectorAll('[data-tui-msg="user"]')).toHaveLength(1)
    const live = container.querySelector('[data-tui-inject="temp-inject-1"]')
    expect(live).toBeTruthy()
    expect(live!.textContent).toContain("/compact")
    expect(live!.textContent).toContain("已注入本轮")
  })

  it("回合收口（timeline 清空）后，历史区的注入行恢复正常显示", () => {
    const { container } = render(
      <ChatArea
        {...baseProps}
        tui
        streaming={false}
        messages={[injectedRow]}
        streamTimeline={[]}
      />,
    )
    const row = container.querySelector('[data-tui-msg="user"]')
    expect(row).toBeTruthy()
    expect(row!.textContent).toContain("/compact")
  })
})
