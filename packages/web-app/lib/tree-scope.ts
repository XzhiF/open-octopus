"use client"

// scope → 根 / 可写 / 模式（2026-12-03 目录统一）
//
// 前端不知道「这个 scope 指向哪个磁盘根、能不能写」—— 一律问服务端
// （GET /api/yjs/room?scope=...），并按 scope 缓存。可写性只用于 UI 展示，
// 真正的拒绝发生在 WS 与写接口。

import { useEffect, useState } from "react"
import { getServerUrl } from "@/lib/server-config"

export interface TreeScopeInfo {
  room: string
  kind: "workspace" | "cabin" | "cabin-repo" | "task"
  root: string
  rootKey: string
  writable: boolean
  mode: "full" | "structure"
}

const inflight = new Map<string, Promise<TreeScopeInfo>>()
const resolved = new Map<string, TreeScopeInfo>()

export function peekTreeScope(scope: string | null | undefined): TreeScopeInfo | null {
  if (!scope) return null
  return resolved.get(scope) ?? null
}

export function fetchTreeScope(scope: string): Promise<TreeScopeInfo> {
  const cached = resolved.get(scope)
  if (cached) return Promise.resolve(cached)
  const existing = inflight.get(scope)
  if (existing) return existing

  const request = fetch(`${getServerUrl()}/api/yjs/room?scope=${encodeURIComponent(scope)}`)
    .then(async (res) => {
      if (!res.ok) {
        let message = `无法解析目录根（${res.status}）`
        try {
          const body = (await res.json()) as { error?: string }
          if (body?.error) message = body.error
        } catch {
          // 非 JSON 响应 —— 用默认文案
        }
        throw new Error(message)
      }
      const info = (await res.json()) as TreeScopeInfo
      resolved.set(scope, info)
      return info
    })
    .finally(() => {
      inflight.delete(scope)
    })

  inflight.set(scope, request)
  return request
}

/** 只读/可写变了（例如任务刚开工作树）—— 抛掉缓存重新问。 */
export function invalidateTreeScope(scope: string): void {
  resolved.delete(scope)
  inflight.delete(scope)
}

export interface UseTreeScopeState {
  info: TreeScopeInfo | null
  loading: boolean
  error: string | null
}

export function useTreeScope(scope: string | null): UseTreeScopeState {
  const [state, setState] = useState<UseTreeScopeState>(() => ({
    info: peekTreeScope(scope),
    loading: !!scope && !peekTreeScope(scope),
    error: null,
  }))

  useEffect(() => {
    if (!scope) {
      setState({ info: null, loading: false, error: null })
      return
    }
    const cached = peekTreeScope(scope)
    if (cached) {
      setState({ info: cached, loading: false, error: null })
      return
    }
    let alive = true
    setState({ info: null, loading: true, error: null })
    fetchTreeScope(scope)
      .then((info) => {
        if (!alive) return
        setState({ info, loading: false, error: null })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setState({
          info: null,
          loading: false,
          error: err instanceof Error ? err.message : "无法解析目录根",
        })
      })
    return () => {
      alive = false
    }
  }, [scope])

  return state
}

/** 目录 scope 的唯一拼法（workspace:<id> / cabin:<id> / cabin:<id>:repo:<name> / task:<id>）。 */
export function cabinTreeScope(cabinId: string, repoName?: string | null): string {
  return repoName ? `cabin:${cabinId}:repo:${encodeURIComponent(repoName)}` : `cabin:${cabinId}`
}

/** 作业详情「文件」页签：task home 作为根（2026-12-07 目录统一收口）。 */
export function taskTreeScope(taskId: string): string {
  return `task:${taskId}`
}

export function workspaceTreeScope(workspaceId: string): string {
  return `workspace:${workspaceId}`
}
