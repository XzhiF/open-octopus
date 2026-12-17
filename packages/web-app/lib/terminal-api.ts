// 终端 API client（全舱 · 右栏「终端」）
//
// 服务端：packages/server/src/routes/terminal.ts
//   POST   /api/terminal/sessions        → 新建 PTY 会话
//   DELETE /api/terminal/sessions/:id    → 结束会话
//   WS     /api/terminal/ws/:sessionId   → 输出/输入/resize
//
// 鉴权走全局 device-auth 中间件（本机直连免令牌；远程需要设备令牌，与 yjs 同口径）。

import { getServerUrl } from '@/lib/server-config'

export type TerminalShellId = 'powershell' | 'pwsh' | 'cmd' | 'bash'

export interface TerminalShellOption {
  id: TerminalShellId
  label: string
  hint: string
}

const WINDOWS_SHELL_OPTIONS: readonly TerminalShellOption[] = [
  { id: 'cmd', label: 'cmd.exe', hint: '>_' },
  { id: 'powershell', label: 'PowerShell 5.1', hint: 'PS' },
  { id: 'pwsh', label: 'PowerShell 7', hint: 'P7' },
  { id: 'bash', label: 'Git Bash', hint: '⌘' },
]

const POSIX_SHELL_OPTIONS: readonly TerminalShellOption[] = [
  { id: 'bash', label: 'bash', hint: '$' },
]

/** 客户端平台判断：Windows 默认 cmd，其它平台默认 bash（与服务端 TERMINAL_DEFAULT_SHELL 一致）。 */
export function isWindowsClient(): boolean {
  if (typeof navigator === 'undefined') return false
  const plat = navigator.platform || ''
  const ua = navigator.userAgent || ''
  return /Win/i.test(plat) || /Windows/i.test(ua)
}

export const TERMINAL_SHELL_OPTIONS: readonly TerminalShellOption[] =
  isWindowsClient() ? WINDOWS_SHELL_OPTIONS : POSIX_SHELL_OPTIONS

export const DEFAULT_TERMINAL_SHELL: TerminalShellId = isWindowsClient() ? 'cmd' : 'bash'

export interface TerminalSessionMeta {
  id: string
  cabinId: string
  shell: TerminalShellId
  shellName: string
  cwd: string
  cols: number
  rows: number
  alive: boolean
  exitCode: number | null
  createdAt: number
}

export interface CreateTerminalSessionInput {
  cabinId: string
  shell?: TerminalShellId
  cols?: number
  rows?: number
}

export async function createTerminalSession(
  input: CreateTerminalSessionInput,
): Promise<TerminalSessionMeta> {
  const res = await fetch(`${getServerUrl()}/api/terminal/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    let message = `创建终端会话失败（HTTP ${res.status}）`
    try {
      const data = await res.json() as { message?: string; error?: string }
      if (data?.message) message = data.message
      else if (data?.error) message = data.error
    } catch {
      // 非 JSON 响应：保留默认文案
    }
    throw new Error(message)
  }
  const data = await res.json() as { session: TerminalSessionMeta }
  return data.session
}

export async function deleteTerminalSession(
  id: string,
  options?: { keepalive?: boolean },
): Promise<void> {
  try {
    await fetch(`${getServerUrl()}/api/terminal/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      keepalive: options?.keepalive === true,
    })
  } catch {
    // 结束会话是尽力而为：服务端有 30 分钟空闲 TTL 兜底
  }
}

export function terminalWsUrl(sessionId: string): string {
  const serverUrl = getServerUrl()
  const protocol = serverUrl.startsWith('https') ? 'wss' : 'ws'
  const base = serverUrl.replace(/^https?/, protocol)
  return `${base}/api/terminal/ws/${encodeURIComponent(sessionId)}`
}
