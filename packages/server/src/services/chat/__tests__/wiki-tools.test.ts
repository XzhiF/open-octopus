// packages/server/src/services/chat/__tests__/wiki-tools.test.ts
//
// 知识库写侧工具（2026-12-08 · IT4）。
//
// 钉住的是「记一条 wiki 不需要第二个身份」这条产品决定：
//   · 工具集在普通对话上可用，名字是 ingest_to_wiki（与 main-agent 路由同名单源）
//   · 投喂走 SessionCurationService（唯一写闸），**不在工具层自己写文件**
//   · 冲突裁决一次一条，action 只收 adopt / ignore
//
// 另一个隐性约定：instructions 里必须写明「不要派子代理去做」。
// 这是旧行为的矫正器——模型以前真的会为这件事起一个 archive 子代理。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { createWikiCurationToolServer, setWikiToolsProvider } from "../wiki-tools"
import type { CurationInput } from "../../knowledge/session-curation"

function makeService() {
  return {
    curate: vi.fn(async (input: CurationInput) => ({
      mode: input.mode,
      deduped: false,
      raw: { path: "raw/inbox/x.md", bytes: 42, hash: "abc123", origin: `chat:${input.sessionId}` },
      title: input.title ?? "x",
      compileTask: { taskId: "task-1", status: "queued" },
      cardsPosted: true,
    })),
    listFindings: vi.fn(() => [
      { id: "f-1", kind: "contradicts", title: "超时口径不一", status: "open", oldClaim: "30s", newClaim: "60s", pages: ["topics/a.md"] },
    ]),
    resolveFinding: vi.fn((id: string, action: string) => ({ findingId: id, status: action === "adopt" ? "adopted" : "ignored" })),
  }
}

/** 从包装后的 MCP server 里掏出原始工具定义（@octopus/providers 的 `__octopusTools`）。 */
function toolsOf(server: unknown): Array<{ name: string; description: string; handler: (input: any) => Promise<any> }> {
  return ((server as any)?.__octopusTools ?? []) as any
}

describe("wiki 写侧工具（octopus-wiki）", () => {
  let svc: ReturnType<typeof makeService>

  beforeEach(() => {
    svc = makeService()
    setWikiToolsProvider(() => svc as never)
  })
  afterEach(() => {
    setWikiToolsProvider(null)
  })

  it("注册三个工具：投喂 / 列冲突 / 裁决", () => {
    const names = toolsOf(createWikiCurationToolServer("s-1")).map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(["ingest_to_wiki", "list_wiki_findings", "resolve_wiki_finding"]))
  })

  it("ingest_to_wiki 的描述把「批量才派分身」说清楚（不是一刀切禁止）", () => {
    const ingest = toolsOf(createWikiCurationToolServer("s-1")).find(t => t.name === "ingest_to_wiki")!
    // 单条直调
    expect(ingest.description).toContain("直接调本工具")
    // 批量 / 用户要求 → 可以派子代理（子代理本就是异步的）
    expect(ingest.description).toContain("派子代理")
  })

  it("投喂带上 sessionId（raw 的 origin 要能溯源回这轮对话）", async () => {
    const ingest = toolsOf(createWikiCurationToolServer("s-42")).find(t => t.name === "ingest_to_wiki")!
    await ingest.handler({ mode: "text", text: "要记住的话" })
    expect(svc.curate).toHaveBeenCalledTimes(1)
    expect(svc.curate.mock.calls[0][0]).toMatchObject({ sessionId: "s-42", mode: "text", text: "要记住的话" })
  })

  it("工具层不自己写文件：落盘只经 curate（唯一写闸）", async () => {
    const ingest = toolsOf(createWikiCurationToolServer("s-1")).find(t => t.name === "ingest_to_wiki")!
    const res = await ingest.handler({ mode: "file", path: "C:/tmp/a.md" })
    expect(svc.curate).toHaveBeenCalledTimes(1)
    // 回执只报 raw 指针 + 编译任务，不含任何文件写入动作
    expect(JSON.parse(res.content[0].text)).toMatchObject({
      status: "frozen",
      rawPath: "raw/inbox/x.md",
      compileTask: { taskId: "task-1", status: "queued" },
    })
  })

  it("裁决收发 adopt / ignore，透传给 FindingOps", async () => {
    const resolve = toolsOf(createWikiCurationToolServer("s-1")).find(t => t.name === "resolve_wiki_finding")!
    const res = await resolve.handler({ finding_id: "f-1", action: "adopt" })
    expect(svc.resolveFinding).toHaveBeenCalledWith("f-1", "adopt")
    expect(JSON.parse(res.content[0].text)).toMatchObject({ findingId: "f-1", status: "adopted" })
  })
})
