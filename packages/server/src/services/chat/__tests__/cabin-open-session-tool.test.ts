// cabin_open_session（2026-12-14 用户）：汐音在舱主对话里替人新开一条普通会话。
// 钉住三件事：参数怎么透传、回执必须带真实 id / 句柄、失败不许假装已开。

import { describe, it, expect, afterEach, vi } from "vitest"
import { createCabinToolServer, setCabinToolsProvider } from "../cabin-tools"

function toolsOf(server: unknown): Array<{ name: string; description: string; handler: (input: any) => Promise<any> }> {
  return ((server as any)?.__octopusTools ?? []) as any
}

function findTool() {
  return toolsOf(createCabinToolServer("c1")).find((t) => t.name === "cabin_open_session")!
}

describe("cabin_open_session（汐音开普通会话）", () => {
  afterEach(() => setCabinToolsProvider(null))

  it("参数透传；回执带 session_id / handle / started", async () => {
    const openSession = vi.fn(() => ({ sessionId: "s-new", row: { id: "d-1", title: "让分身看方案" } }))
    setCabinToolsProvider(() => ({
      service: { listWorkView: () => [{ kind: "delegation", id: "d-1", handle: "D1" }] },
      comm: {},
      delegations: { openSession },
    }) as never)

    const res = await findTool().handler({ title: "让分身看方案", clone: "workspace", first_message: "看一下" })
    expect(openSession).toHaveBeenCalledWith("c1", {
      title: "让分身看方案", clone: "workspace", firstMessage: "看一下",
    })
    expect(JSON.parse(res.content[0].text)).toMatchObject({
      status: "opened", session_id: "s-new", delegation_id: "d-1", handle: "D1", started: true,
    })
  })

  it("省略参数 → null；失败原样回传，不假装已开", async () => {
    const openSession = vi.fn(() => { throw new Error("未知分身：nope") })
    setCabinToolsProvider(() => ({
      service: { listWorkView: () => [] },
      comm: {},
      delegations: { openSession },
    }) as never)

    const res = await findTool().handler({})
    expect(openSession).toHaveBeenCalledWith("c1", { title: null, clone: null, firstMessage: null })
    expect(JSON.parse(res.content[0].text)).toMatchObject({ status: "rejected", error: "未知分身：nope" })
  })

  it("工具描述写明「只在用户明确要求时开」", () => {
    const description = findTool().description
    expect(description).toContain("开个会话")
    expect(description).toContain("不要自行扩张编队")
  })
})
