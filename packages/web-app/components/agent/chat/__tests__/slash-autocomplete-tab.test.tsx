import { fireEvent, render } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import {
  SlashCommandAutocomplete,
  type SlashCommand,
} from "../SlashCommandAutocomplete"

const COMMANDS: SlashCommand[] = [
  { name: "compact", description: "压缩会话上下文", kind: "builtin" },
  { name: "octo-wiki", kind: "skill" },
  { name: "octo-guide", kind: "skill" },
]

function renderAutocomplete(onSelect = vi.fn()) {
  render(
    <SlashCommandAutocomplete
      inputValue="/octo"
      commands={COMMANDS}
      onSelect={onSelect}
      onOpenChange={vi.fn()}
    />,
  )
  return onSelect
}

describe("斜杠命令补全（Tab / Enter）", () => {
  it("Tab 插入当前高亮项，与点击同义", () => {
    const onSelect = renderAutocomplete()
    fireEvent.keyDown(document, { key: "Tab" })
    expect(onSelect).toHaveBeenCalledWith("octo-wiki")
  })

  it("↓ 换高亮后 Tab 插入第二项", () => {
    const onSelect = renderAutocomplete()
    fireEvent.keyDown(document, { key: "ArrowDown" })
    fireEvent.keyDown(document, { key: "Tab" })
    expect(onSelect).toHaveBeenCalledWith("octo-guide")
  })

  it("Enter 与 Tab 同义：补全当前高亮项（2026-12-02 用户）", () => {
    const onSelect = renderAutocomplete()
    fireEvent.keyDown(document, { key: "Enter" })
    expect(onSelect).toHaveBeenCalledWith("octo-wiki")
  })

  it("↓ 换高亮后 Enter 插入第二项", () => {
    const onSelect = renderAutocomplete()
    fireEvent.keyDown(document, { key: "ArrowDown" })
    fireEvent.keyDown(document, { key: "Enter" })
    expect(onSelect).toHaveBeenCalledWith("octo-guide")
  })

  it("输入法组合中的 Enter 不触发补全", () => {
    const onSelect = renderAutocomplete()
    fireEvent.keyDown(document, { key: "Enter", isComposing: true })
    expect(onSelect).not.toHaveBeenCalled()
  })
})
