"use client"

// 可写树 API（2026-12-03 目录统一 · P1）
//
// 所有写操作都以 **scope** 定位根，服务端负责「根可写 / 不越界」的最终判定；
// 前端只按 scope 拼路径，不拼磁盘绝对路径。

import { getServerUrl } from "@/lib/server-config"
import { handleResponse } from "@/lib/api-client"

function treeUrl(path: string, scope: string, extra?: Record<string, string>): string {
  const params = new URLSearchParams({ scope })
  for (const [key, value] of Object.entries(extra ?? {})) params.set(key, value)
  return `${getServerUrl()}/api/tree${path}?${params.toString()}`
}

export interface SaveTreeFileResult {
  path?: string
  bytes?: number
  conflict?: boolean
  externalContent?: string
}

/** 保存文件（带 originalContent 冲突检测；force = 无视磁盘直接覆盖）。 */
export async function saveTreeFile(
  scope: string,
  body: { path: string; content: string; originalContent?: string; force?: boolean },
): Promise<SaveTreeFileResult> {
  const res = await fetch(treeUrl("/file", scope), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (res.status === 409) {
    const payload = (await res.json().catch(() => ({}))) as SaveTreeFileResult
    return { ...payload, conflict: true }
  }
  return handleResponse<SaveTreeFileResult>(res)
}

export async function createTreeEntry(
  scope: string,
  body: { path: string; type: "file" | "directory"; content?: string },
): Promise<{ path: string }> {
  const res = await fetch(treeUrl("/entry", scope), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  return handleResponse<{ path: string }>(res)
}

export async function deleteTreeEntry(scope: string, path: string): Promise<{ ok: true; path: string }> {
  const res = await fetch(treeUrl("/entry", scope, { path }), {
    method: "DELETE",
    credentials: "include",
  })
  return handleResponse<{ ok: true; path: string }>(res)
}

export async function renameTreeEntry(
  scope: string,
  path: string,
  newName: string,
): Promise<{ path: string; newPath: string }> {
  const res = await fetch(treeUrl("/rename", scope), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, newName }),
  })
  return handleResponse<{ path: string; newPath: string }>(res)
}

/** 手动重扫磁盘（↻）：Yjs 常态由 chokidar 增量维护，这里只兜底「漏事件」。 */
export async function refreshTree(scope: string): Promise<{ ok: boolean; rebuilt?: boolean }> {
  const res = await fetch(treeUrl("/refresh", scope), {
    method: "POST",
    credentials: "include",
  })
  return handleResponse<{ ok: boolean; rebuilt?: boolean }>(res)
}
