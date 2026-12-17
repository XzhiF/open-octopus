import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { ContextUsageData } from "@/lib/agent/types"
import { ChatArea } from "../ChatArea"

const baseProps = {
  messages: [],
  streaming: false,
  streamContent: "",
  streamThinking: "",
  isThinking: false,
  toolCalls: [],
  pendingConfirm: null,
  error: null,
  statusMessage: "",
  onSend: vi.fn(),
  onStop: vi.fn(),
  onConfirm: vi.fn(),
  hasSession: false,
  currentModel: "pro",
  onModelChange: vi.fn(),
  tui: true,
}

const CTX = {
  categories: [
    { name: "系统提示", tokens: 12000, color: "#D2A8FF" },
    { name: "线程历史", tokens: 42000, color: "#4FD1D9" },
  ],
  totalTokens: 84000,
  maxTokens: 200000,
  rawMaxTokens: 200000,
  percentage: 42,
  model: "pro",
} as ContextUsageData

describe("composer model / ctx 弹层", () => {
  it("model 弹层选别名后回调，弹层保持打开", () => {
    const onModelChange = vi.fn()
    render(<ChatArea {...baseProps} onModelChange={onModelChange} />)

    fireEvent.click(screen.getByRole("button", { name: "模型" }))
    fireEvent.click(screen.getByText("pro-max"))

    expect(onModelChange).toHaveBeenCalledWith("pro-max")
    expect(screen.getByText("思考强度")).toBeInTheDocument()
  })

  it("模型列表直接展示每个模型自己的预设", () => {
    render(
      <ChatArea
        {...baseProps}
        modelPresets={{
          "pro-max": { effort: "high", context: "1m" },
          pro: { effort: "high", context: "200k" },
          se: { effort: "low", context: "200k" },
        }}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "模型" }))

    expect(screen.getByText("高 · 1M")).toBeInTheDocument()
    expect(screen.getByText("高 · 200K")).toBeInTheDocument()
    expect(screen.getByText("低 · 200K")).toBeInTheDocument()
  })

  it("模型弹层可调思考强度与最大上下文", () => {
    const onEffortChange = vi.fn()
    const onMaxContextChange = vi.fn()
    render(
      <ChatArea
        {...baseProps}
        effort="high"
        maxContext="200k"
        onEffortChange={onEffortChange}
        onMaxContextChange={onMaxContextChange}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "模型" }))
    fireEvent.click(screen.getByRole("button", { name: /^最大$/ }))
    fireEvent.click(screen.getByRole("button", { name: /^1M/ }))

    expect(onEffortChange).toHaveBeenCalledWith("max")
    expect(onMaxContextChange).toHaveBeenCalledWith("1m")
  })

  it("ctx 弹层展示占用明细", () => {
    render(<ChatArea {...baseProps} contextUsage={CTX} />)

    fireEvent.click(screen.getByRole("button", { name: /84\.0K \/ 200K · 42\.0%/ }))

    expect(screen.getByText("上下文占用")).toBeInTheDocument()
    expect(screen.getByText("系统提示")).toBeInTheDocument()
    expect(screen.getByText("线程历史")).toBeInTheDocument()
  })

  it("自动压缩点：200K 档位禁用，切到 1M 后可勾选（默认 400K）", () => {
    const onAutoCompactWindowChange = vi.fn()
    const { rerender } = render(
      <ChatArea
        {...baseProps}
        maxContext="200k"
        autoCompactWindow={null}
        onAutoCompactWindowChange={onAutoCompactWindowChange}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "模型" }))
    expect(screen.getByText("自动压缩点")).toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "启用自动压缩点" })).toBeDisabled()
    expect(screen.getByText("先切到 1M")).toBeInTheDocument()

    rerender(
      <ChatArea
        {...baseProps}
        maxContext="1m"
        autoCompactWindow={null}
        onAutoCompactWindowChange={onAutoCompactWindowChange}
      />,
    )
    fireEvent.click(screen.getByRole("checkbox", { name: "启用自动压缩点" }))
    expect(onAutoCompactWindowChange).toHaveBeenCalledWith(400_000)
  })

  it("自动压缩点已设置：滑块出现（200K–800K），同一行", () => {
    render(
      <ChatArea {...baseProps} maxContext="1m" autoCompactWindow={400_000} />,
    )
    fireEvent.click(screen.getByRole("button", { name: "模型" }))
    // Radix Popover 渲染在 portal 里，用 document 查而不是 render 容器。
    const slider = document.querySelector('input[type="range"]') as HTMLInputElement
    expect(slider).toBeTruthy()
    expect(slider.min).toBe('200000')
    expect(slider.max).toBe('800000')
    expect(slider.value).toBe('400000')
    // 开关与滑块都在同一个 auto-compact 容器内（同一行）。
    expect(slider.closest('[data-auto-compact]')).toBeTruthy()
  })

  it("只有 Pi 有配置时：不显示双引擎切换和假档位，只列 Pi 模型", () => {
    render(
      <ChatArea
        {...baseProps}
        currentModel="pro"
        displayModel="deepseek-v4-flash"
        provider="pi"
        onProviderChange={vi.fn()}
        availableProviders={['pi']}
        modelOptions={[
          { id: 'gw/deepseek-v4-flash', label: 'DeepSeek V4 Flash', provider: 'gw' },
        ]}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "模型" }))
    expect(screen.queryByText("运行引擎")).not.toBeInTheDocument()
    expect(screen.getByText("DeepSeek V4 Flash")).toBeInTheDocument()
    expect(screen.queryByText("pro-max")).not.toBeInTheDocument()
    expect(screen.queryByText("se")).not.toBeInTheDocument()
  })

  it("两个引擎都没配置时：不回落假档位，显示未配置占位 + 去模型设置", () => {
    render(
      <ChatArea
        {...baseProps}
        provider="claude"
        onProviderChange={vi.fn()}
        availableProviders={[]}
        modelOptions={[]}
      />,
    )

    expect(screen.getByText("未配置模型")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "模型" }))
    expect(screen.getByTestId("composer-model-unconfigured")).toBeInTheDocument()
    expect(screen.queryByText("pro-max")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "去模型设置" })).toBeInTheDocument()
  })

  it("已有会话当前引擎未配置但还有另一个已配置引擎：仍可切过去", () => {
    render(
      <ChatArea
        {...baseProps}
        provider="pi"
        onProviderChange={vi.fn()}
        availableProviders={['claude']}
        modelOptions={[]}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "模型" }))
    expect(screen.getByText("Claude SDK")).toBeInTheDocument()
    expect(screen.queryByText("Pi SDK")).not.toBeInTheDocument()
  })

  it("ctx 角标分母跟随自动压缩点", () => {
    render(
      <ChatArea
        {...baseProps}
        contextUsage={CTX}
        maxContext="1m"
        autoCompactWindow={400_000}
      />,
    )
    // 84K / 400K → 21.0%
    expect(screen.getByRole("button", { name: /84\.0K \/ 400K · 21\.0%/ })).toBeInTheDocument()
  })
})
