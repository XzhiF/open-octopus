import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it } from "vitest"
import { rememberComposerSessionModel, useComposerSettings } from "../useComposerSettings"

beforeEach(() => {
  window.localStorage.clear()
})

describe("useComposerSettings", () => {
  it("每个模型独立保存 effort/context，切换模型显示自己的 preset", async () => {
    const { result } = renderHook(() => useComposerSettings("claude"))
    await waitFor(() => expect(result.current.model).toBe("pro"))
    expect(result.current.effort).toBe("high")
    expect(result.current.context).toBe("200k")

    act(() => result.current.setModel("pro-max"))
    expect(result.current.effort).toBe("high")
    expect(result.current.context).toBe("1m")

    act(() => result.current.setEffort("max"))
    act(() => result.current.setContext("200k"))
    expect(result.current.presets["pro-max"]).toMatchObject({ effort: "max", context: "200k" })

    act(() => result.current.setModel("pro"))
    expect(result.current.effort).toBe("high")
    expect(result.current.context).toBe("200k")

    act(() => result.current.setModel("pro-max"))
    expect(result.current.effort).toBe("max")
    expect(result.current.context).toBe("200k")
  })

  it("claude / pi 各记各的模型，切引擎不会顶掉另一边的选择", async () => {
    const { result, rerender } = renderHook(
      ({ provider }: { provider: "claude" | "pi" }) => useComposerSettings(provider),
      { initialProps: { provider: "claude" as "claude" | "pi" } },
    )
    await waitFor(() => expect(result.current.model).toBe("pro"))

    act(() => result.current.setModel("opus"))
    rerender({ provider: "pi" })
    expect(result.current.model).toBe("pro")

    act(() => result.current.setModel("gzmiyuan/deepseek-v4-flash"))
    rerender({ provider: "claude" })
    expect(result.current.model).toBe("opus")

    rerender({ provider: "pi" })
    expect(result.current.model).toBe("gzmiyuan/deepseek-v4-flash")

    const stored = JSON.parse(window.localStorage.getItem("octopus.composer.settings.v3") ?? "{}")
    expect(stored.models).toMatchObject({
      claude: "opus",
      pi: "gzmiyuan/deepseek-v4-flash",
    })
  })

  it("同一页面的多个实例共享状态（分屏 / 舱聊 / 指挥舱）", async () => {
    const a = renderHook(() => useComposerSettings("claude"))
    const b = renderHook(() => useComposerSettings("claude"))
    await waitFor(() => expect(a.result.current.model).toBe("pro"))

    act(() => a.result.current.setModel("opus"))
    await waitFor(() => expect(b.result.current.model).toBe("opus"))

    act(() => b.result.current.setEffort("max"))
    await waitFor(() => expect(a.result.current.effort).toBe("max"))
  })

  it("v2 老数据迁移：带 / 的模型归 pi，其余归 claude", async () => {
    window.localStorage.setItem(
      "octopus.composer.settings.v2",
      JSON.stringify({
        model: "gzmiyuan/deepseek-v4-flash",
        presets: { "gzmiyuan/deepseek-v4-flash": { effort: "max", context: "200k" } },
      }),
    )
    const { result } = renderHook(() => useComposerSettings("pi"))
    await waitFor(() => expect(result.current.model).toBe("gzmiyuan/deepseek-v4-flash"))
    expect(result.current.effort).toBe("max")

    const claude = renderHook(() => useComposerSettings("claude"))
    expect(claude.result.current.model).toBe("pro")
  })

  it("自动压缩点：默认 null（跟随默认），设置后按模型记住，可清空", async () => {
    const { result } = renderHook(() => useComposerSettings("claude"))
    await waitFor(() => expect(result.current.model).toBe("pro"))
    expect(result.current.autoCompactWindow).toBeNull()
    expect(result.current.autoCompactPercent).toBeNull()

    act(() => result.current.setAutoCompactWindow(400_000))
    expect(result.current.autoCompactWindow).toBe(400_000)
    expect(result.current.presets["pro"]?.autoCompactWindow).toBe(400_000)

    // 切到另一个模型：它自己的值仍是跟随默认。
    act(() => result.current.setModel("pro-max"))
    expect(result.current.autoCompactWindow).toBeNull()

    act(() => result.current.setAutoCompactWindow(600_000))
    act(() => result.current.setModel("pro"))
    expect(result.current.autoCompactWindow).toBe(400_000)

    // null = 显式清空（跟随默认）。
    act(() => result.current.setAutoCompactWindow(null))
    expect(result.current.autoCompactWindow).toBeNull()

    // 越界输入按区间夹取。
    act(() => result.current.setAutoCompactWindow(999_999))
    expect(result.current.autoCompactWindow).toBe(800_000)
  })

  it("Pi 百分比：设置后按模型记住，越界夹取 20–80", async () => {
    const { result } = renderHook(() => useComposerSettings("pi"))
    await waitFor(() => expect(result.current.model).toBe("pro"))
    act(() => result.current.setAutoCompactPercent(40))
    expect(result.current.autoCompactPercent).toBe(40)
    act(() => result.current.setAutoCompactPercent(5))
    expect(result.current.autoCompactPercent).toBe(20)
    act(() => result.current.setAutoCompactPercent(120))
    expect(result.current.autoCompactPercent).toBe(80)
  })
})

describe("useComposerSettings · 会话级模型记忆", () => {
  it("不同会话各记各的模型，切回原会话恢复原模型", async () => {
    const { result, rerender } = renderHook(
      ({ sid }: { sid: string }) => useComposerSettings("pi", sid),
      { initialProps: { sid: "sess-a" } },
    )
    await waitFor(() => expect(result.current.model).toBe("pro"))

    act(() => result.current.setModel("miyuanai/qwen3.8-flash"))
    expect(result.current.model).toBe("miyuanai/qwen3.8-flash")

    rerender({ sid: "sess-b" })
    // 新会话回落到默认，不继承 A 的模型
    expect(result.current.model).toBe("pro")
    act(() => result.current.setModel("miyuanai/deepseek-v4-flash"))
    expect(result.current.model).toBe("miyuanai/deepseek-v4-flash")

    rerender({ sid: "sess-a" })
    expect(result.current.model).toBe("miyuanai/qwen3.8-flash")
  })

  it("同时挂载的两个会话互不串模型（指挥舱多窗）", async () => {
    const a = renderHook(() => useComposerSettings("pi", "win-a"))
    const b = renderHook(() => useComposerSettings("pi", "win-b"))
    await waitFor(() => expect(a.result.current.model).toBe("pro"))
    expect(b.result.current.model).toBe("pro")

    act(() => a.result.current.setModel("miyuanai/qwen3.8-flash"))
    await waitFor(() => expect(a.result.current.model).toBe("miyuanai/qwen3.8-flash"))
    expect(b.result.current.model).toBe("pro")

    act(() => b.result.current.setModel("miyuanai/deepseek-v4-flash"))
    await waitFor(() => expect(b.result.current.model).toBe("miyuanai/deepseek-v4-flash"))
    expect(a.result.current.model).toBe("miyuanai/qwen3.8-flash")
  })

  it("会话内改思考强度作用于本会话模型，不被别的会话的全局最近选择带偏", async () => {
    const { result, rerender } = renderHook(
      ({ sid }: { sid: string }) => useComposerSettings("pi", sid),
      { initialProps: { sid: "sess-a" } },
    )
    await waitFor(() => expect(result.current.model).toBe("pro"))
    act(() => result.current.setModel("miyuanai/qwen3.8-flash"))

    rerender({ sid: "sess-b" })
    act(() => result.current.setModel("miyuanai/deepseek-v4-flash"))

    rerender({ sid: "sess-a" })
    act(() => result.current.setEffort("max"))
    expect(result.current.presets["miyuanai/qwen3.8-flash"]?.effort).toBe("max")
  })

  it("新建会话时用 rememberComposerSessionModel 接住草稿选择", async () => {
    const { result, rerender } = renderHook(
      ({ sid }: { sid: string | null }) => useComposerSettings("pi", sid),
      { initialProps: { sid: null as string | null } },
    )
    await waitFor(() => expect(result.current.model).toBe("pro"))
    act(() => result.current.setModel("miyuanai/qwen3.8-flash"))

    // 草稿发送 → 新会话建好：先把草稿模型钉到新会话，再切 sessionId。
    act(() => rememberComposerSessionModel("new-sess", "pi", "miyuanai/qwen3.8-flash"))
    rerender({ sid: "new-sess" })
    expect(result.current.model).toBe("miyuanai/qwen3.8-flash")
  })
})
