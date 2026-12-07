// 可写文件树（2026-12-03 目录统一 · P1）
//
// 一个入口管所有「根」：scope 决定根与写权（D1=A：舱 cwd / 舱内工作树 / 带任务的
// workspace 可写；项目 main_path 等一律只读）。
//
// 写链路刻意不走 doc：PUT 落盘 → chokidar → 回灌 Y.Doc（带 selfWrite 抑制）。
// 这样写权的唯一真相仍是磁盘，Y.Doc 只负责「两端看到同一份」；
// 代价是结构变化有 chokidar 的 50ms 批量延迟，换来的是一致性与可审计性。

import fs from "fs"
import path from "path"
import os from "os"
import { Hono } from "hono"
import { resolveTreeScope, type TreeScopeTarget } from "../services/tree-scope"
import { FileService } from "../services/file-service"
import { markSelfWrite, populateFromDisk, type PopulateStats } from "../services/yjs"
import { peekYDoc } from "./yjs-ws"

/** 写请求的统一守卫：根可解析 + 可写 + 目标不越界。 */
function requireWritableTarget(scope: string | undefined): { target: TreeScopeTarget } | { error: string; status: 400 | 403 | 404 } {
  if (!scope) return { error: "scope required", status: 400 }
  const target = resolveTreeScope(scope)
  if (!target) return { error: "unknown tree scope", status: 404 }
  if (!target.writable) return { error: "tree is read-only", status: 403 }
  if (!fs.existsSync(target.root)) return { error: "root does not exist", status: 404 }
  return { target }
}

function absWithin(root: string, relPath: string): string | null {
  const abs = path.resolve(root, relPath.replace(/^[/\\]+/, ""))
  const base = path.resolve(root)
  if (abs !== base && !abs.startsWith(base.endsWith(path.sep) ? base : base + path.sep)) return null
  return abs
}

export function createTreeRoutes(): Hono {
  const router = new Hono()

  const service = (root: string): FileService => new FileService(root.replace(/^~/, os.homedir()))

  /** PUT /api/tree/file?scope=...&path=... —— 保存（带冲突检测）。 */
  router.put("/file", async (c) => {
    const guard = requireWritableTarget(c.req.query("scope"))
    if ("error" in guard) return c.json({ error: guard.error }, guard.status)
    const { target } = guard

    const body = await c.req.json<{
      path: string
      content: string
      originalContent?: string
      force?: boolean
    }>()
    if (!body?.path) return c.json({ error: "path required" }, 400)

    const abs = absWithin(target.root, body.path)
    if (!abs) return c.json({ error: "path escapes tree root" }, 403)

    const fsvc = service(target.root)
    const rel = body.path.replace(/^[/\\]+/, "")

    try {
      let diskContent = ""
      let exists = true
      try {
        diskContent = fs.readFileSync(abs, "utf-8")
      } catch {
        exists = false
      }

      if (!exists) {
        if (!body.force) return c.json({ error: "file not found" }, 404)
        // force = 落一个新文件（调用方明确知道它不在）
        fsvc.createFile(rel, body.content ?? "")
        markSelfWrite(abs, body.content ?? "")
        return c.json({ path: rel, bytes: Buffer.byteLength(body.content ?? "", "utf-8") })
      }

      if (exists && !body.force && diskContent !== body.content) {
        // 有 originalContent 且与磁盘一致 → 说明是"我基于这一版改的"，放行。
        if (body.originalContent === undefined || body.originalContent !== diskContent) {
          return c.json({ conflict: true, path: rel, externalContent: diskContent }, 409)
        }
      }

      fsvc.saveFile(rel, body.content ?? "")
      // 自写抑制：紧接着的 chokidar change 不回灌，避免覆盖仍在进行的编辑。
      markSelfWrite(abs, body.content ?? "")
      return c.json({ path: rel, bytes: Buffer.byteLength(body.content ?? "", "utf-8") })
    } catch (err) {
      const message = err instanceof Error ? err.message : "save failed"
      return c.json({ error: message }, 400)
    }
  })

  /** POST /api/tree/entry —— 新建文件 / 目录。 */
  router.post("/entry", async (c) => {
    const guard = requireWritableTarget(c.req.query("scope"))
    if ("error" in guard) return c.json({ error: guard.error }, guard.status)
    const { target } = guard

    const body = await c.req.json<{ path: string; type: "file" | "directory"; content?: string }>()
    if (!body?.path || !body?.type) return c.json({ error: "path and type required" }, 400)

    const abs = absWithin(target.root, body.path)
    if (!abs) return c.json({ error: "path escapes tree root" }, 403)
    if (fs.existsSync(abs)) return c.json({ error: "already exists" }, 409)

    try {
      const rel = body.path.replace(/^[/\\]+/, "")
      const fsvc = service(target.root)
      return c.json(
        body.type === "directory" ? fsvc.createDirectory(rel) : fsvc.createFile(rel, body.content ?? ""),
        201,
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : "create failed"
      return c.json({ error: message }, 400)
    }
  })

  /** DELETE /api/tree/entry?scope=&path= —— 删除文件或空目录。 */
  router.delete("/entry", async (c) => {
    const guard = requireWritableTarget(c.req.query("scope"))
    if ("error" in guard) return c.json({ error: guard.error }, guard.status)
    const { target } = guard

    const relPath = c.req.query("path")
    if (!relPath) return c.json({ error: "path query required" }, 400)
    const abs = absWithin(target.root, relPath)
    if (!abs) return c.json({ error: "path escapes tree root" }, 403)
    if (!fs.existsSync(abs)) return c.json({ error: "not found" }, 404)
    // 根自己不能删。
    if (path.resolve(abs) === path.resolve(target.root)) return c.json({ error: "cannot delete root" }, 400)

    try {
      const st = fs.statSync(abs)
      if (st.isDirectory()) {
        if (fs.readdirSync(abs).length > 0) return c.json({ error: "directory not empty" }, 409)
        fs.rmdirSync(abs)
      } else {
        fs.unlinkSync(abs)
      }
      return c.json({ ok: true, path: relPath })
    } catch (err) {
      const message = err instanceof Error ? err.message : "delete failed"
      return c.json({ error: message }, 400)
    }
  })

  /** POST /api/tree/rename —— 重命名（同目录内）。 */
  router.post("/rename", async (c) => {
    const guard = requireWritableTarget(c.req.query("scope"))
    if ("error" in guard) return c.json({ error: guard.error }, guard.status)
    const { target } = guard

    const body = await c.req.json<{ path: string; newName: string }>()
    if (!body?.path || !body?.newName) return c.json({ error: "path and newName required" }, 400)
    // 只允许同目录改名：newName 里不能带分隔符 / 不能是 . ..
    if (/[\\/]/.test(body.newName) || body.newName === "." || body.newName === "..") {
      return c.json({ error: "invalid new name" }, 400)
    }

    const abs = absWithin(target.root, body.path)
    if (!abs) return c.json({ error: "path escapes tree root" }, 403)
    if (!fs.existsSync(abs)) return c.json({ error: "not found" }, 404)

    const nextAbs = path.join(path.dirname(abs), body.newName)
    const nextWithin = absWithin(target.root, path.relative(target.root, nextAbs))
    if (!nextWithin) return c.json({ error: "path escapes tree root" }, 403)
    if (fs.existsSync(nextAbs)) return c.json({ error: "target exists" }, 409)

    try {
      fs.renameSync(abs, nextAbs)
      const nextRel = path.relative(path.resolve(target.root), nextAbs).split(path.sep).join("/")
      return c.json({ path: body.path, newPath: nextRel })
    } catch (err) {
      const message = err instanceof Error ? err.message : "rename failed"
      return c.json({ error: message }, 400)
    }
  })

  /**
   * POST /api/tree/refresh?scope=... —— 手动重扫磁盘（↻ 的兜底）。
   *
   * 只重生「已经存在的房间」。没有人在看这棵树时（无活跃 WS 连接）直接回 no-op：
   * 连接建立时本来就会全量重建。这里绝不能新建房间 —— getOrCreateYDoc 造出的
   * 无连接房间永远不会进回收分支（没有连接可断），doc + watcher 常驻到重启。
   */
  router.post("/refresh", (c) => {
    const scope = c.req.query("scope")
    if (!scope) return c.json({ error: "scope required" }, 400)
    const target = resolveTreeScope(scope)
    if (!target) return c.json({ error: "unknown tree scope" }, 404)
    if (!fs.existsSync(target.root)) return c.json({ error: "root does not exist" }, 404)
    const doc = peekYDoc(scope)
    if (!doc) return c.json({ ok: true, rebuilt: false })
    try {
      let stats: PopulateStats | null = null
      doc.transact(() => {
        stats = populateFromDisk(target.root, doc.getMap("fileTree"), {
          includeContent: target.mode === "full",
        })
      })
      // 重建后刷新截断状态（大仓↻ 后才能看到「已截断」提示）。
      if (stats) {
        doc.transact(() => {
          const meta = doc.getMap("treeMeta")
          meta.set("nodes", stats!.nodes)
          meta.set("contentBytes", stats!.contentBytes)
          meta.set("nodesTruncated", stats!.nodesTruncated)
          meta.set("contentTruncated", stats!.contentTruncated)
          meta.set("at", Date.now())
        })
      }
      return c.json({ ok: true, rebuilt: true, ...(stats ?? {}) })
    } catch (err) {
      const message = err instanceof Error ? err.message : "refresh failed"
      return c.json({ error: message }, 400)
    }
  })

  return router
}
