// 终端（全舱操作控件 · 右栏「终端」）— HTTP + WebSocket 入口
//
//   POST   /api/terminal/sessions        { cabinId, shell?, cols?, rows? } → 新建 PTY 会话
//   GET    /api/terminal/sessions        诊断：当前会话元数据列表
//   DELETE /api/terminal/sessions/:id    结束会话（Windows: taskkill /T /F 清理进程树）
//   WS     /api/terminal/ws/:sessionId   JSON 帧：ready/data/exit/error ←→ input/resize
//
// 鉴权：
//   · HTTP 走全局 device-auth 中间件（本机直连放行 / 远程要设备令牌）；
//   · WS 升级在 index.ts 传 authorize（与 yjs 同一套 isAllowedUpgrade），
//     外加 Origin 白名单：浏览器同源（页面在另一端口 dev 时：Origin 是回环）或回环；
//     拒绝外部网页拿用户本机资源开终端（跨站 WS 劫持面）。

import http from "node:http"
import type { Duplex } from "node:stream"
import { Hono } from "hono"
import { WebSocketServer, type WebSocket } from "ws"
import { z } from "zod"
import {
  getTerminalManager,
  TerminalError,
  type TerminalShellId,
} from "../services/terminal"

const TERMINAL_WS_PREFIX = "/api/terminal/ws"

const createSessionSchema = z.object({
  cabinId: z.string().min(1),
  shell: z.enum(["powershell", "pwsh", "cmd", "bash"]).optional(),
  cols: z.number().int().min(2).max(400).optional(),
  rows: z.number().int().min(2).max(200).optional(),
})

const wsClientMessageSchema = z.union([
  z.object({ type: z.literal("input"), data: z.string().max(64 * 1024) }),
  z.object({ type: z.literal("resize"), cols: z.number().int().min(2).max(400), rows: z.number().int().min(2).max(200) }),
])

export function createTerminalRoutes(): Hono {
  const router = new Hono()

  router.post("/sessions", async (c) => {
    let raw: unknown
    try {
      raw = await c.req.json()
    } catch {
      return c.json({ error: "invalid_request", message: "请求体必须是 JSON" }, 400)
    }
    const parsed = createSessionSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({
        error: "invalid_request",
        message: parsed.error.issues[0]?.message ?? "参数不合法",
      }, 400)
    }
    try {
      const session = await getTerminalManager().createSession({
        cabinId: parsed.data.cabinId,
        shell: parsed.data.shell as TerminalShellId | undefined,
        cols: parsed.data.cols,
        rows: parsed.data.rows,
      })
      return c.json({ session }, 201)
    } catch (err) {
      if (err instanceof TerminalError) {
        return c.json({ error: err.code, message: err.message }, err.status as 400)
      }
      console.error("[terminal] create session failed:", err)
      return c.json({ error: "terminal_error", message: "创建终端会话失败" }, 500)
    }
  })

  router.get("/sessions", (c) => {
    const sessions = getTerminalManager().listSessions()
    return c.json({ sessions })
  })

  router.delete("/sessions/:id", async (c) => {
    const id = c.req.param("id")
    const ok = await getTerminalManager().killSession(id)
    if (!ok) return c.json({ error: "not_found", message: "终端会话不存在或已结束" }, 404)
    return c.json({ ok: true })
  })

  return router
}

/** 浏览器 WS 的 Origin 闸：同源或回环放行；无 Origin（非浏览器客户端）交给 authorize。 */
export function isAllowedTerminalOrigin(
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const rawOrigin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin
  if (!rawOrigin) return true
  try {
    const origin = new URL(rawOrigin)
    const rawHost = Array.isArray(headers.host) ? headers.host[0] : headers.host
    const host = (rawHost ?? "").trim().toLowerCase()
    if (host) {
      // dev 时页面在 :3000、server 在 :3001，同一主机（包括 Tailscale / 局域网 IP）
      // 端口不同；按 hostname 比较，不能按 host（含端口）——否则 LAN 打开终端
      // WS 握手 403，前端被 onclose 覆盖成「终端会话已结束或不存在」（2026-12-16）。
      if (origin.host.toLowerCase() === host) return true
      try {
        const hostUrl = new URL(`http://${host}`)
        if (origin.hostname.toLowerCase() === hostUrl.hostname.toLowerCase()) return true
      } catch {
        // Host 头不合法时只走回环判断
      }
    }
    return (
      origin.hostname === "localhost" ||
      origin.hostname === "127.0.0.1" ||
      origin.hostname === "[::1]" ||
      origin.hostname === "::1"
    )
  } catch {
    return false
  }
}

function rejectUpgrade(socket: Duplex, status: string): void {
  try {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  } catch {
    // ignore
  }
  try { socket.destroy() } catch {}
}

function parseSessionId(requestUrl: string | undefined): string | null {
  try {
    const url = new URL(requestUrl ?? "/", "http://localhost")
    if (!url.pathname.startsWith(TERMINAL_WS_PREFIX)) return null
    const rest = url.pathname.slice(TERMINAL_WS_PREFIX.length).replace(/^\/+/, "")
    if (!rest) return null
    const id = decodeURIComponent(rest)
    return id.length > 0 ? id : null
  } catch {
    return null
  }
}

/**
 * 创建终端 WS 升级处理。只接管 /api/terminal/ws/* 路径，其余（yjs 等）忽略。
 * authorize 由 index.ts 注入（本机 / 设备令牌），本函数再叠一层 Origin 校验。
 */
export function createTerminalWebSocketServer(
  server: http.Server,
  authorize?: (req: http.IncomingMessage) => boolean,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 })

  const onUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    let pathname = ""
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname
    } catch {
      return
    }
    if (!pathname.startsWith(TERMINAL_WS_PREFIX)) return

    if (!isAllowedTerminalOrigin(req.headers)) {
      rejectUpgrade(socket, "403 Forbidden")
      return
    }
    if (authorize) {
      let allowed = false
      try {
        allowed = authorize(req)
      } catch {
        allowed = false
      }
      if (!allowed) {
        rejectUpgrade(socket, "401 Unauthorized")
        return
      }
    }
    const sessionId = parseSessionId(req.url)
    if (!sessionId) {
      rejectUpgrade(socket, "400 Bad Request")
      return
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, sessionId)
    })
  }

  server.on("upgrade", onUpgrade)
  wss.on("close", () => {
    server.off("upgrade", onUpgrade)
  })

  wss.on("connection", (ws: WebSocket, _req: http.IncomingMessage, sessionId: string) => {
    const manager = getTerminalManager()
    const session = manager.attachClient(sessionId, ws)
    if (!session) {
      try {
        ws.send(JSON.stringify({ type: "error", message: "终端会话不存在或已结束" }))
      } catch {}
      try { ws.close(1008, "session not found") } catch {}
      return
    }

    ws.on("message", (raw) => {
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"))
      } catch {
        return
      }
      const msg = wsClientMessageSchema.safeParse(parsedJson)
      if (!msg.success) return
      if (msg.data.type === "input") {
        manager.write(sessionId, msg.data.data)
      } else {
        manager.resize(sessionId, msg.data.cols, msg.data.rows)
      }
    })
    const detach = () => manager.detachClient(sessionId, ws)
    ws.on("close", detach)
    ws.on("error", detach)
  })

  return wss
}
