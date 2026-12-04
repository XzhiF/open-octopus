"use client"

// Yjs room registry（2026-12-03 目录统一）
//
// 以前每个组件自己 `new Y.Doc()` + `new WebsocketProvider()`：同一份目录被两套 UI
// 同时打开就有两份 doc、两条 ws、两次 sync。这里按 **rootKey** 做引用计数共享：
//   · classic（workspace:<id>）与全舱（cabin:<id>）解析到同一个 rootKey → 同一个 provider；
//   · 窗口开关只是 refs ±1，最后一个使用者走 5s 宽限再真正断开
//     （扛住 StrictMode 双挂载 / 快速切窗）。
//
// 连接用的 room 名仍是「第一个建它的人给的 scope」—— 服务端按 root 归一，
// 谁先连都连到同一个 doc。

import * as Y from "yjs"
import { WebsocketProvider } from "y-websocket"
import { getServerUrl } from "@/lib/server-config"

/** 最后一个使用者离开后再撑一会儿（React StrictMode / 快速切窗不重建连接）。 */
const LINGER_MS = 5_000

export interface YjsRoomHandle {
  roomKey: string
  /** 建连时用的 scope（room 名）。 */
  scope: string
  doc: Y.Doc
  provider: WebsocketProvider
  connected: boolean
  synced: boolean
}

interface RoomEntry extends YjsRoomHandle {
  refs: number
  listeners: Set<() => void>
  disposeTimer: ReturnType<typeof setTimeout> | null
}

const rooms = new Map<string, RoomEntry>()

function getWsUrl(): string {
  const serverUrl = getServerUrl()
  const protocol = serverUrl.startsWith("https") ? "wss" : "ws"
  return serverUrl.replace(/^https?/, protocol)
}

function notify(entry: RoomEntry): void {
  for (const listener of entry.listeners) {
    try {
      listener()
    } catch {
      // 单个订阅者出错不能影响其它人
    }
  }
}

function createEntry(roomKey: string, scope: string): RoomEntry {
  const doc = new Y.Doc()
  const provider = new WebsocketProvider(getWsUrl(), scope, doc)
  const entry: RoomEntry = {
    roomKey,
    scope,
    doc,
    provider,
    connected: false,
    synced: false,
    refs: 0,
    listeners: new Set(),
    disposeTimer: null,
  }
  provider.on("status", (event: { status: string }) => {
    const next = event.status === "connected"
    if (next === entry.connected) return
    entry.connected = next
    notify(entry)
  })
  provider.on("sync", (isSynced: boolean) => {
    if (isSynced === entry.synced) return
    entry.synced = isSynced
    notify(entry)
  })
  rooms.set(roomKey, entry)
  return entry
}

/** 拿一个 room（不存在就建）。同一 rootKey 永远只有一个 doc。 */
export function acquireRoom(roomKey: string, scope: string): YjsRoomHandle {
  let entry = rooms.get(roomKey)
  if (!entry) entry = createEntry(roomKey, scope)
  if (entry.disposeTimer) {
    clearTimeout(entry.disposeTimer)
    entry.disposeTimer = null
  }
  entry.refs += 1
  return entry
}

/** 归还；最后一个使用者离开 → 宽限后断开并销毁。 */
export function releaseRoom(roomKey: string): void {
  const entry = rooms.get(roomKey)
  if (!entry) return
  entry.refs = Math.max(0, entry.refs - 1)
  if (entry.refs > 0 || entry.disposeTimer) return
  entry.disposeTimer = setTimeout(() => {
    if (entry.refs > 0) {
      entry.disposeTimer = null
      return
    }
    try {
      entry.provider.disconnect()
      entry.provider.destroy()
      entry.doc.destroy()
    } catch {
      // 已断开的连接重复销毁会抛，忽略
    }
    rooms.delete(roomKey)
  }, LINGER_MS)
}

export function subscribeRoom(roomKey: string, listener: () => void): () => void {
  const entry = rooms.get(roomKey)
  if (!entry) return () => {}
  entry.listeners.add(listener)
  return () => {
    entry.listeners.delete(listener)
  }
}

export function peekRoom(roomKey: string | null | undefined): YjsRoomHandle | null {
  if (!roomKey) return null
  const entry = rooms.get(roomKey)
  if (!entry) return null
  return {
    roomKey: entry.roomKey,
    scope: entry.scope,
    doc: entry.doc,
    provider: entry.provider,
    connected: entry.connected,
    synced: entry.synced,
  }
}

/** 诊断 / 测试：当前活着的 room 数（断言「两套 UI 只有一份」）。 */
export function liveRoomCount(): number {
  return rooms.size
}

export function resetRoomsForTest(): void {
  for (const entry of rooms.values()) {
    if (entry.disposeTimer) clearTimeout(entry.disposeTimer)
    try {
      entry.provider.destroy()
      entry.doc.destroy()
    } catch {
      // ignore
    }
  }
  rooms.clear()
}
