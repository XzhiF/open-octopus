"use client"

// Yjs doc/map 的 React 入口（2026-12-03 目录统一）
//
// 传进来的是 **scope**（`workspace:<id>` / `cabin:<id>` / `cabin:<id>:repo:<name>`），
// 不是 workspaceId —— 服务端把三者解析到同一个 rootKey，registry 按 rootKey 共享
// 一份 doc/provider。所以 classic 目录窗与全舱目录窗同时打开时只有一个连接。

import { useEffect, useState } from "react"
import * as Y from "yjs"
import type { WebsocketProvider } from "y-websocket"
import { acquireRoom, peekRoom, releaseRoom, subscribeRoom } from "@/lib/yjs-registry"
import { useTreeScope, type TreeScopeInfo } from "@/lib/tree-scope"

export interface UseYDocResult {
  doc: Y.Doc | null
  provider: WebsocketProvider | null
  connected: boolean
  synced: boolean
  /** 服务端解析结果（根 / 可写 / 模式）；解析失败时 null。 */
  info: TreeScopeInfo | null
  error: string | null
  loading: boolean
}

export function useYDoc(scope: string): UseYDocResult {
  const { info, error, loading } = useTreeScope(scope || null)
  const roomKey = info?.rootKey ?? null
  const [, force] = useState(0)

  useEffect(() => {
    if (!roomKey || !scope) return
    acquireRoom(roomKey, scope)
    // acquire 发生在 effect 里，首帧还看不到 doc —— 主动催一次渲染。
    force((value) => value + 1)
    const off = subscribeRoom(roomKey, () => force((value) => value + 1))
    return () => {
      off()
      releaseRoom(roomKey)
    }
  }, [roomKey, scope])

  const handle = peekRoom(roomKey)
  return {
    doc: handle?.doc ?? null,
    provider: handle?.provider ?? null,
    connected: handle?.connected ?? false,
    synced: handle?.synced ?? false,
    info,
    error,
    loading,
  }
}

export interface UseYMapResult {
  map: Y.Map<unknown> | null
  version: number
}

export function useYMap(doc: Y.Doc | null, name: string): UseYMapResult {
  const [state, setState] = useState<UseYMapResult>({ map: null, version: 0 })

  useEffect(() => {
    if (!doc) {
      setState({ map: null, version: 0 })
      return
    }

    const m = doc.getMap(name)
    setState((prev) => ({ map: m, version: prev.version + 1 }))

    const observer = () => {
      setState((prev) => ({ map: prev.map, version: prev.version + 1 }))
    }

    m.observeDeep(observer)
    return () => m.unobserveDeep(observer)
  }, [doc, name])

  return state
}
