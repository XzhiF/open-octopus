// 目录统一（2026-12-03）：scope → room 的预检接口
//
// 前端先说清楚自己要打开哪个根（workspace:<id> / cabin:<id> / cabin:<id>:repo:<name>），
// 服务端解析成 room 名 + 根 + 可写/模式，前端据此决定连哪个 room、是否显示「只读」。
// 真正的授权仍在 WS 升级 + 每个写请求里独立校验 —— 这个接口只是让 UI 别猜。

import { Hono } from "hono"
import { resolveTreeScope } from "../services/tree-scope"
import { listTreeRooms } from "./yjs-ws"

export function createYjsRoomRoutes(): Hono {
  const router = new Hono()

  /** GET /api/yjs/room?scope=cabin:<id> */
  router.get("/room", (c) => {
    const scope = c.req.query("scope")
    if (!scope) return c.json({ error: "scope query required" }, 400)
    const target = resolveTreeScope(scope)
    if (!target) return c.json({ error: "unknown tree scope" }, 404)
    return c.json({
      room: target.scope,
      kind: target.kind,
      root: target.root,
      rootKey: target.rootKey,
      writable: target.writable,
      mode: target.mode,
    })
  })

  /** GET /api/yjs/rooms —— 诊断：当前活着的 doc（验收「同一根只有一份」）。 */
  router.get("/rooms", (c) => c.json({ rooms: listTreeRooms() }))

  return router
}
