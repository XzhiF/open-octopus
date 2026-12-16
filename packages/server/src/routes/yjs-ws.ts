import http from "http"
import fs from "fs"
import path from "path"
import os from "os"
import WebSocket, { WebSocketServer } from "ws"
import * as Y from "yjs"
import * as encoding from "lib0/encoding"
import * as decoding from "lib0/decoding"
import * as syncProtocol from "y-protocols/sync"
import * as awarenessProtocol from "y-protocols/awareness"
import { WorkspaceDAO } from "../db/dao"
import { populateFromDisk, startWatch, closeWorkspace, watchedRoots, type TreeRoomStats } from "../services/yjs"
import { isPrunedForYjs } from "../services/tree-prune"
import {
  resolveTreeScope,
  parseScope,
  rootKeyFor,
  type TreeScopeTarget,
} from "../services/tree-scope"

const messageSync = 0
const messageAwareness = 1
const messageQueryAwareness = 3

interface Room {
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  conns: Map<WebSocket, Set<number>>
  /** 原始 scope（诊断展示用；doc 的主键是 rootKey）。 */
  scope: string
  target: TreeScopeTarget
  /** 上一次全量重建的时间戳（定期对账用）。 */
  lastPopulate: number
  /** 定期对账的定时器（房间创建时装，销毁时清）。 */
  resyncTimer: NodeJS.Timeout | null
}

/**
 * 定期对账（2026-12-04）：chokidar 在 Windows 上会漏事件（rename / 批量 checkout /
 * 目录过深 / 队列溢出），漏了就永久漂移。房间挂着连接时每 RESYNC_EVERY_MS 体检
 * 一次，发现 doc 节点数与磁盘不一致就整树重建。
 *
 * 只在「房间里只有 1 个连接」时重建 —— 多人在看时重建会让所有人看到树清空再填回。
 * 注意：房间随连接销毁，所以「关窗再开」本来就重新扫盘；这条治的是
 * 「一直开着窗、期间 watcher 漏了事件」。
 */
const RESYNC_EVERY_MS = 5 * 60_000

/** 比对 disk 与 doc 的节点数；不一致就重建。返回是否重建了。 */
export function maybeResyncRoom(room: Room, now = Date.now()): boolean {
  if (room.conns.size !== 1) return false
  if (now - room.lastPopulate < RESYNC_EVERY_MS) return false
  const root = room.target.root
  if (!root) return false
  try {
    const tree = room.doc.getMap("fileTree")
    const docNodes = countDocNodes(tree)
    const diskNodes = countDiskNodes(root)
    room.lastPopulate = now
    if (docNodes === diskNodes) return false
    let stats: import("../services/yjs").PopulateStats | null = null
    room.doc.transact(() => {
      stats = populateFromDisk(root, tree, { includeContent: room.target.mode === "full" })
    })
    if (stats) writeTreeMeta(room.doc, stats)
    console.warn(
      `[yjs] tree drift repaired (${room.scope}): doc=${docNodes} disk=${diskNodes}`,
    )
    return true
  } catch (err) {
    console.warn("[yjs] resync failed:", (err as Error)?.message ?? err)
    return false
  }
}

function countDocNodes(tree: Y.Map<unknown>): number {
  let total = 0
  for (const value of tree.values()) {
    // 目录树里的子节点一定是 Y.Map；文件节点内部装的是 size / extension / 内容，不往下数
    if (!(value instanceof Y.Map)) continue
    total += 1
    if (!value.has("size") && !value.has("extension")) total += countDocNodes(value)
  }
  return total
}

/** 与 populate 同一剪枝口径（tree-prune），否则会把剪掉的重目录算成差异。 */
function countDiskNodes(root: string): number {
  let total = 0
  const walk = (dir: string, depth: number): void => {
    if (depth > 22) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (isPrunedForYjs(entry.name)) continue
      total += 1
      if (entry.isDirectory()) walk(path.join(dir, entry.name), depth + 1)
    }
  }
  walk(root, 0)
  return total
}

/** 活跃目录树房间的统计（actuator 诊断用）。 */
export function treeRoomStats(): TreeRoomStats {
  let connections = 0
  for (const room of docs.values()) connections += room.conns.size
  return { rooms: docs.size, connections, watchers: watchedRoots().length }
}

/** doc / watcher 的主键是 rootKey —— 同一根的两个入口共用一份。 */
const docs = new Map<string, Room>()

let _workspaceDAO: WorkspaceDAO | null = null

export function setYjsWorkspaceDAO(dao: WorkspaceDAO): void {
  _workspaceDAO = dao
}

/**
 * scope → 根。优先走已装配的 tree-scope resolver（能解析舱 / 项目）；
 * 未装配（启动早期 / 单测）时退化成「只认 workspace:<id> 的旧行为」。
 */
function resolveScope(scope: string): TreeScopeTarget | null {
  const resolved = resolveTreeScope(scope)
  if (resolved) return resolved

  const parsed = parseScope(scope)
  if (parsed?.kind !== "workspace" || !_workspaceDAO) return null
  const wsPath = _workspaceDAO.findPathById(parsed.workspaceId!)
  if (!wsPath) return null
  const abs = path.resolve(wsPath.replace(/^~/, os.homedir()))
  return {
    scope,
    kind: "workspace",
    root: abs,
    rootKey: rootKeyFor(abs),
    // 旧行为：classic 工作区一直有内容 + 编辑器。
    writable: true,
    mode: "full",
  }
}

/** 首连时把磁盘灌进 doc（structure 模式只搬结构）。
 *  灌完把「装了多少 / 是否截断」写进 doc 的 treeMeta —— 前端随 doc 同步自带，
 *  不用另开诊断接口（2026-12-07 内存护栏）。 */
function initTreeRoom(target: TreeScopeTarget, doc: Y.Doc): void {
  try {
    const includeContent = target.mode === "full"
    const tree = doc.getMap("fileTree")
    if (tree.size === 0) {
      const stats = populateFromDisk(target.root, tree, { includeContent })
      writeTreeMeta(doc, stats)
      startWatch(target.rootKey, target.root, doc, {
        includeContent,
        initialContentBytes: stats.contentBytes,
      })
    } else {
      startWatch(target.rootKey, target.root, doc, { includeContent })
    }
  } catch (err) {
    // 根不存在 / 无权限：留一个空 doc，别把服务打挂（首连会看到空树 + connected）。
    console.warn(`[yjs] init room failed for ${target.scope}:`, (err as Error)?.message ?? err)
  }
}

/** 截断状态写进 doc：treeMeta 是标量 map，不进 fileTree，不影响树渲染。 */
function writeTreeMeta(doc: Y.Doc, stats: import("../services/yjs").PopulateStats): void {
  doc.transact(() => {
    const meta = doc.getMap("treeMeta")
    meta.set("nodes", stats.nodes)
    meta.set("contentBytes", stats.contentBytes)
    meta.set("nodesTruncated", stats.nodesTruncated)
    meta.set("contentTruncated", stats.contentTruncated)
    meta.set("at", Date.now())
  })
}

function getRoom(scope: string, pre?: TreeScopeTarget | null): Room {
  const target = pre !== undefined ? pre : resolveScope(scope)
  // 解析不出来时用 scope 本身当 key（仍能拿到一个空 doc）；连接侧会主动拒连。
  const key = target?.rootKey ?? `raw:${scope}`
  let room = docs.get(key)
  if (!room) {
    const doc = new Y.Doc()
    const awareness = new awarenessProtocol.Awareness(doc)
    awareness.setLocalState(null)
    const conns = new Map<WebSocket, Set<number>>()

    const resolvedTarget: TreeScopeTarget =
      target ?? {
        scope,
        kind: "workspace",
        root: "",
        rootKey: key,
        writable: false,
        mode: "structure",
      }
    if (target) initTreeRoom(target, doc)

    doc.on("update", (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, messageSync)
      syncProtocol.writeUpdate(encoder, update)
      const msg = encoding.toUint8Array(encoder)
      for (const [conn] of room!.conns) {
        if (conn !== origin && conn.readyState === WebSocket.OPEN) {
          send(conn, msg)
        }
      }
    })

    const awarenessChangeHandler = ({ added, updated, removed }: any, conn: unknown) => {
      const current = room!
      const changedClients = added.concat(updated, removed)
      if (conn !== null) {
        const controlled = current.conns.get(conn as WebSocket)
        if (controlled) {
          for (const id of added) controlled.add(id)
          for (const id of removed) controlled.delete(id)
        }
      }
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, messageAwareness)
      encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients))
      const msg = encoding.toUint8Array(encoder)
      for (const [c] of current.conns) {
        if (c !== conn && c.readyState === WebSocket.OPEN) {
          send(c, msg)
        }
      }
    }

    awareness.on("update", awarenessChangeHandler)

    room = { doc, awareness, conns, scope, target: resolvedTarget, lastPopulate: Date.now(), resyncTimer: null }
    // 定期对账（见 maybeResyncRoom）：房间活着期间每 5 分钟体检一次。
    // unref：定时器不阻挠进程退出。
    room.resyncTimer = setInterval(() => {
      if (room) maybeResyncRoom(room)
    }, RESYNC_EVERY_MS)
    room.resyncTimer.unref?.()
    docs.set(key, room)
  }
  return room
}

function send(conn: WebSocket, msg: Uint8Array): void {
  if (conn.readyState === WebSocket.OPEN) {
    try {
      conn.send(msg)
    } catch {
      // ignore
    }
  }
}

export interface TreeRoomInfo {
  scope: string
  rootKey: string
  root: string
  writable: boolean
  mode: "full" | "structure"
  connections: number
}

/** 诊断：当前活着的 doc / watcher（验收「同一根只有一份」用）。 */
export function listTreeRooms(): TreeRoomInfo[] {
  return [...docs.entries()].map(([rootKey, room]) => ({
    scope: room.scope,
    rootKey,
    root: room.target.root,
    writable: room.target.writable,
    mode: room.target.mode,
    connections: room.conns.size,
  }))
}

export function createYjsWebSocketServer(
  server: http.Server,
  authorize?: (req: http.IncomingMessage) => boolean,
): void {
  // 2026-12-16：改成 noServer + 手动分流，让 /api/terminal/ws/* 归终端 WS 处理。
  // （原来 WebSocketServer({ server }) 会接管所有 upgrade，把终端握手也当成 yjs 房间。）
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 100 * 1024 * 1024,
  })

  const onUpgrade = (
    req: http.IncomingMessage,
    socket: import("stream").Duplex,
    head: Buffer,
  ) => {
    let pathname = ""
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname
    } catch {
      return
    }
    if (pathname.startsWith("/api/terminal/")) return
    // M3：远程的 WS 升级也要令牌（HTTP 中间件管不到 upgrade 请求）。
    // 没给 authorize（单测 / 旧装配）就保持原行为。
    if (authorize) {
      let ok = false
      try {
        ok = authorize(req)
      } catch {
        ok = false
      }
      if (!ok) {
        try {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
        } catch {}
        try { socket.destroy() } catch {}
        return
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req)
    })
  }
  server.on("upgrade", onUpgrade)
  wss.on("close", () => {
    server.off("upgrade", onUpgrade)
  })

  wss.on("connection", (ws: WebSocket, req: http.IncomingMessage) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    const roomName = decodeURIComponent(url.pathname.slice(1) || "default")

    // 根只能由服务端解析（前端不能自造路径）；解析不出来直接拒连。
    const target = resolveScope(roomName)
    if (!target) {
      closeQuietly(ws, 1008, "unknown tree scope")
      return
    }

    const room = getRoom(roomName, target)
    room.conns.set(ws, new Set())

    // Send sync step 1
    const syncEncoder = encoding.createEncoder()
    encoding.writeVarUint(syncEncoder, messageSync)
    syncProtocol.writeSyncStep1(syncEncoder, room.doc)
    send(ws, encoding.toUint8Array(syncEncoder))

    // Send existing awareness states
    const awarenessStates = room.awareness.getStates()
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder()
      encoding.writeVarUint(awarenessEncoder, messageAwareness)
      encoding.writeVarUint8Array(awarenessEncoder, awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(awarenessStates.keys())))
      send(ws, encoding.toUint8Array(awarenessEncoder))
    }

    ws.on("message", (data: WebSocket.Data) => {
      try {
        const buf = Buffer.isBuffer(data) ? new Uint8Array(data) : new Uint8Array(data as ArrayBuffer)
        const messageEncoder = encoding.createEncoder()
        const decoder = decoding.createDecoder(buf)
        const messageType = decoding.readVarUint(decoder)

        switch (messageType) {
          case messageSync: {
            encoding.writeVarUint(messageEncoder, messageSync)
            syncProtocol.readSyncMessage(decoder, messageEncoder, room.doc, ws)
            break
          }
          case messageAwareness: {
            awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), ws)
            break
          }
          case messageQueryAwareness: {
            encoding.writeVarUint(messageEncoder, messageAwareness)
            encoding.writeVarUint8Array(messageEncoder, awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(room.awareness.getStates().keys())))
            break
          }
        }

        const reply = encoding.toUint8Array(messageEncoder)
        if (reply.byteLength > 1) {
          send(ws, reply)
        }
      } catch (err) {
        console.error("[yjs] message error:", err)
      }
    })

    ws.on("close", () => {
      const controlledIds = room.conns.get(ws)
      room.conns.delete(ws)
      if (controlledIds && controlledIds.size > 0) {
        awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(controlledIds), null)
      }
      if (room.conns.size === 0) {
        if (room.resyncTimer) {
          clearInterval(room.resyncTimer)
          room.resyncTimer = null
        }
        closeWorkspace(room.target.rootKey)
        room.doc.destroy()
        docs.delete(room.target.rootKey)
      }
    })
  })
}

function closeQuietly(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason)
  } catch {
    try { ws.terminate() } catch { /* ignore */ }
  }
}

export function getOrCreateYDoc(roomName: string): Y.Doc {
  return getRoom(roomName).doc
}

/**
 * 只读看一眼「现有房间」的 doc —— 不存在就返回 null，**绝不会新建房间**。
 *
 * 用于 /api/tree/refresh：老实现用的是 getOrCreateYDoc，于是在没有活跃连接的根上
 * 会造出一个 conns.size === 0 的房间 —— 那个房间永远不会走到 ws.on("close") 的回收
 * 分支（没有连接可断），doc + chokidar watcher 就常驻到进程重启。
 */
export function peekYDoc(roomName: string): Y.Doc | null {
  const target = resolveScope(roomName)
  if (!target) return null
  return docs.get(target.rootKey)?.doc ?? null
}
