// 2026-12-04：收轮那一帧若有排队消息（done 后会自动发出），未答提问卡先不画 ——
// 否则卡片会闪一帧，随即被自动发出消息的 user 行顶掉。

import { render, fireEvent, screen } from "@testing-library/react"
import { describe, it, expect, vi } from "vitest"
import { ChatArea } from "../ChatArea"
import type { AgentMessage, ToolCallRecord } from "@/lib/agent/types"

const baseProps = {
  messages: [] as AgentMessage[],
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

const QUESTIONS = {
  questions: [
    {
      question: "ags_ 表怎么处理？",
      header: "ags_ 残留",
      multiSelect: false,
      options: [
        { label: "删掉", description: "DROP 那 13 张表" },
        { label: "保留", description: "先不动" },
      ],
    },
  ],
}

const askMsg: AgentMessage = {
  id: "a-ask",
  session_id: "s1",
  role: "assistant",
  content: "先回滚。",
  created_at: "2026-12-04T05:33:14.000Z",
  is_summary: false,
  is_compressed: false,
  is_edited: false,
  tool_calls: [
    { id: "ask-1", name: "AskUserQuestion", input: QUESTIONS, status: "start" } as ToolCallRecord,
  ],
}

function typeAndKey(container: HTMLElement, text: string) {
  const ta = container.querySelector("textarea")!
  fireEvent.change(ta, { target: { value: text } })
  fireEvent.keyDown(ta, { key: "Enter", shiftKey: true })
}

describe("ChatArea — 未答提问卡的边界（2026-12-04）", () => {
  it("收轮时队列还有积压（即将自动发出）→ 先不画卡", () => {
    const steerActiveRef = { current: true } // 挡住自动 flush，让队列停在收轮这一帧
    const props = { ...baseProps, tui: true, streaming: true, messages: [askMsg], steerActiveRef }
    const { container, rerender } = render(<ChatArea {...props} />)
    typeAndKey(container, "先发这条")
    expect(container.querySelector("[data-tui-queue]")?.textContent).toContain("先发这条")

    rerender(<ChatArea {...props} streaming={false} />)
    expect(screen.queryByText("提交答案")).toBeNull()
  })

  it("队列为空 → 收轮后正常出卡（对照）", () => {
    const { rerender } = render(
      <ChatArea {...baseProps} tui streaming messages={[askMsg]} />,
    )
    rerender(<ChatArea {...baseProps} tui streaming={false} messages={[askMsg]} />)
    expect(screen.queryByText("提交答案")).not.toBeNull()
    expect(screen.getByText("ags_ 表怎么处理？")).toBeInTheDocument()
  })
})

// design 41 把作者提问卡（镜像卡）落到提问者自己的会话 —— 同一提问在转录里
// 已有 AuthorAskCard，底部恢复卡不能再画一张（2026-12-14 用户实机：两张卡）。
const mirrorMsg: AgentMessage = {
  id: "mirror-1",
  session_id: "s1",
  role: "user",
  content: "[任务提问 · 待回答] 可用工具一览 在问你",
  created_at: "2026-12-04T05:33:15.000Z",
  is_summary: false,
  is_compressed: false,
  is_edited: false,
  displayType: "event",
  activity: {
    status: "awaiting_input",
    payload: {
      authorAsk: true,
      authorSessionId: "s1",
      askMessageId: "a-ask",
      taskName: "可用工具一览",
      questions: QUESTIONS,
    },
  },
} as AgentMessage

describe("ChatArea — 镜像提问卡去重（2026-12-14）", () => {
  it("转录里已有镜像卡 → 底部恢复卡不再画（只留 AuthorAskCard 一张）", () => {
    const { container } = render(
      <ChatArea {...baseProps} tui messages={[askMsg, mirrorMsg]} />,
    )
    expect(container.querySelectorAll('[data-testid="author-ask-card"]')).toHaveLength(1)
    expect(screen.getAllByText("ags_ 表怎么处理？")).toHaveLength(1)
  })

  it("没有镜像卡 → 照旧由底部恢复卡兜底", () => {
    const { container } = render(<ChatArea {...baseProps} tui messages={[askMsg]} />)
    expect(container.querySelectorAll('[data-testid="author-ask-card"]')).toHaveLength(0)
    expect(screen.getAllByText("ags_ 表怎么处理？")).toHaveLength(1)
  })

  it("流式期已落镜像卡 → timeline 里的 disabled 预览卡不再重复", () => {
    const { container } = render(
      <ChatArea
        {...baseProps}
        tui
        streaming
        messages={[mirrorMsg]}
        toolCalls={[{ id: "ask-1", name: "AskUserQuestion", input: QUESTIONS, status: "start" } as ToolCallRecord]}
        streamTimeline={[{ kind: "tool", id: "ask-1" }]}
      />,
    )
    expect(container.querySelectorAll('[data-testid="author-ask-card"]')).toHaveLength(1)
    expect(screen.getAllByText("ags_ 表怎么处理？")).toHaveLength(1)
  })
})
