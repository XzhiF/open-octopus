// packages/server/src/services/chat/wiki-tools.ts
//
// 知识库写侧工具（2026-12-08）——IT4。
//
// 背景：删掉 archive 分身之前，「记一条 wiki」的唯一路径是**派一个子代理**去
// 读 octo-wiki-curate 手册、找 raw 路径、curl 编译 API。而这件事的实质是
// 「落一个 raw 文件 + 入队」，两次 HTTP 调用，却要起一个新 session、烧一遍
// SCHEMA.md 的上下文 —— 用户的原话是「太扯淡」。
//
// 真正在跑的服务早就有：`SessionCurationService.curate()`（main-agent 路由在用）。
// 这份文件把它包成 MCP 工具，挂到**每一个普通对话**上，于是：
//   落 raw（同步，毫秒级）→ 编译入队（异步，全局串行）→ 回执卡 + diff 卡
// 对话不需要等编译跑完，也不需要第二个身份。
//
// 写权闸门没有因此松动：一切写入仍只走 CompileQueue（全局串行 + wiki 根锁）
// → git commit。模型手里的是「投喂入口」，不是「文件写权」。

import { z } from "zod"
import { createSdkMcpServer, tool } from "@octopus/providers"
import type { CurationInput, CurationReceipt } from "../knowledge/session-curation"

/** finding 的只读投影（与 findingView 同形，只留工具要用的字段）。 */
export interface WikiFindingBrief {
  id: string
  kind: string
  title: string
  status: string
  oldClaim?: string
  newClaim?: string
  pages: string[]
}

export interface WikiToolsService {
  curate: (input: CurationInput) => Promise<CurationReceipt>
  listFindings: () => WikiFindingBrief[]
  resolveFinding: (findingId: string, action: "adopt" | "ignore") => { findingId: string; status: string }
}

let provider: (() => WikiToolsService | null) | null = null

export function setWikiToolsProvider(fn: (() => WikiToolsService | null) | null): void {
  provider = fn
}

function must(): WikiToolsService {
  const svc = provider?.()
  if (!svc) throw new Error("wiki tools not wired")
  return svc
}

/**
 * 知识库工具集：投喂 / 列冲突 / 裁决冲突。
 *
 * `sessionId` 进 origin（`chat:<session>`），让 raw 的 sources 溯源指回这轮对话。
 */
export function createWikiCurationToolServer(sessionId: string) {
  return createSdkMcpServer({
    name: "octopus-wiki",
    version: "1.0.0",
    instructions:
      "知识库写侧工具。用户说「记进 wiki / 存到知识库 / 记一下这个链接」时优先**直接调用** ingest_to_wiki——" +
      "单条投喂是毫秒级的，走工具比走子代理快。要一次投喂多条（十几个链接 / 一整个目录的文档）" +
      "或用户明确说「派个分身去整理」，就派子代理批量做：子代理是异步的，派完你继续做自己的事，" +
      "轮末会把它交的报告送到你面前。落 raw 是同步的，编译在后台队列跑；回执卡和 diff 卡会自动进本会话。" +
      "不要粘贴原始 JSON，也不要自己重实现编译流程。" +
      "冲突（finding）只有用户明确说「采纳 / 修订 / 采纳修订 / 忽略」时才调 resolve_wiki_finding，一次一个，绝不批量。",
    tools: [
      tool(
        "ingest_to_wiki",
        "把一段内容冻结成 wiki 的 raw 源并投递编译（异步）。mode=url 抓网页 / text 粘长文 / file 给本地路径。" +
          "落 raw 立即可见，编译在全局串行队列里跑，结果为回执卡 + 编译 diff 卡。" +
          "单条或几条投喂直接调本工具最快；一次要投多条、或用户要求派分身整理时，可以派子代理批量处理。",
        {
          mode: z.enum(["url", "text", "file"]).describe("投喂形态"),
          url: z.string().optional().describe("mode=url 时的网页地址"),
          text: z.string().optional().describe("mode=text 时的正文（长文粘贴）"),
          path: z.string().optional().describe("mode=file 时的本地文件绝对路径"),
          title: z.string().optional().describe("标题（可选，缺省从内容派生）"),
        },
        async (input) => {
          const receipt = await must().curate({
            sessionId,
            mode: input.mode,
            url: input.url,
            text: input.text,
            path: input.path,
            title: input.title,
          } as CurationInput)
          return {
            content: [{ type: "text" as const, text: JSON.stringify({
              status: "frozen",
              rawPath: receipt.raw?.path,
              bytes: receipt.raw?.bytes,
              hash: receipt.raw?.hash,
              compileTask: receipt.compileTask,
              note: "raw 已冻结；编译在后台队列跑，diff 卡会自动出现在本会话。",
            }) }],
          }
        },
      ),
      tool(
        "list_wiki_findings",
        "列出待裁决的 wiki 冲突（每次编译发现的新旧说法矛盾）。用户问「wiki 有什么冲突 / 待裁决」时调用。",
        {},
        async () => {
          const findings = must().listFindings()
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ total: findings.length, findings }) }],
          }
        },
      ),
      tool(
        "resolve_wiki_finding",
        "裁决一条 wiki 冲突。只在用户明确表态后调用：采纳（adopt，按新说法重写受影响页）或忽略（ignore，只记决定不改页）。一次一条。",
        {
          finding_id: z.string().min(1).describe("冲突 id"),
          action: z.enum(["adopt", "ignore"]).describe("adopt=采纳新说法 / ignore=忽略"),
        },
        async (input) => {
          const res = must().resolveFinding(input.finding_id, input.action)
          return { content: [{ type: "text" as const, text: JSON.stringify(res) }] }
        },
      ),
    ],
    alwaysLoad: false,
  })
}
