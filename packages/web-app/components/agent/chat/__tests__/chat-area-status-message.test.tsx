// 状态行（context compacting / pi agent 级 auto-retry）：
// 2026-12-16 —— 重试期间前端要有可见提示（此前是灰斜体一行、入口漏转发时全静默）。

import { render } from "@testing-library/react"
import { describe, it, expect, vi } from "vitest"
import { ChatArea } from "../ChatArea"
import type { ToolCallRecord } from "@/lib/agent/types"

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
  tui: true,
}

describe("ChatArea 状态行", () => {
  it("流式进行中且有 statusMessage → 可见提示（带 data-testid + role=status）", () => {
    const { container } = render(
      <ChatArea
        {...baseProps}
        streaming
        statusMessage="模型请求失败（502 Bad Gateway），2s后重试（1/3）"
      />,
    )
    const row = container.querySelector('[data-testid="chat-status-message"]') as HTMLElement | null
    expect(row).toBeTruthy()
    expect(row!.getAttribute("role")).toBe("status")
    expect(row!.textContent).toContain("502 Bad Gateway")
    expect(row!.textContent).toContain("2s后重试（1/3）")
  })

  it("非流式 / 空 statusMessage → 不渲染状态行", () => {
    const { container } = render(
      <ChatArea {...baseProps} streaming={false} statusMessage="模型请求失败（502 Bad Gateway）" />,
    )
    expect(container.querySelector('[data-testid="chat-status-message"]')).toBeNull()
    const { container: c2 } = render(<ChatArea {...baseProps} streaming statusMessage="" />)
    expect(c2.querySelector('[data-testid="chat-status-message"]')).toBeNull()
  })
})
