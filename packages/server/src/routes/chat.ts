// packages/server/src/routes/chat.ts
//
// 工作空间会话历史（**只读**）。
//
// 2026-12-08 用户：本路由的「发消息 / 建会话 / 删会话 / 改名」全部删掉 —— 它们服务的是
// 旧的工作空间聊天面板（`/api/workspaces/:id/chat`），前端入口早已不存在
// （唯一的调用方 `useChatStream` 只被调度页用来打 `/api/chat/global`，且调度页
// 的聊天在本次一并下线）。
//
// 只有读面留下：`GET /sessions/:sessionId` 仍被任务端消费 ——
// `tasks-api.ts#getDoerChatHistory` 读 doer 会话的 raw 行（票01 契约末句），
// 这是「任务详情里看执行者聊了什么」的唯一数据源。
//
// 新增会话请走 `/api/clones/:cloneName/sessions`（分身会话）或
// `/api/agent/*`（主 Agent）；本文件不再提供写入口。

import { Hono } from "hono"
import { ChatService } from "../services/chat"

export function chatRoutes(chatService: ChatService): Hono {
  const chatRoutes = new Hono()

  /** 会话历史（含消息）。`limit` = 最近 N 条；`before` = 往前翻页的游标时间戳。 */
  chatRoutes.get("/sessions/:sessionId", (c) => {
    const sessionId = c.req.param("sessionId")
    const limit = Number(c.req.query("limit") ?? "0") || undefined
    const before = c.req.query("before") || undefined  // cursor timestamp for "load more"
    const session = chatService.getSession(sessionId, limit, before)
    if (!session) return c.json({ error: "not found" }, 404)
    return c.json(session)
  })

  return chatRoutes
}
