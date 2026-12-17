// 终端会话服务（node-pty · ConPTY / forkpty）
//
// 设计与原型一致（docs/cabin-design/cockpit-terminal.html）：
//   · 每个标签页 = 一条独立 PTY 会话，由本服务托管；
//   · 会话生命周期 = 关闭标签页（DELETE /api/terminal/sessions/:id）才结束；
//     WS 断开（窗口收起 / 短暂掉线）不杀进程 —— 留 30 分钟空闲 TTL 兜底；
//   · 会话保留 256KB 输出缓冲：重连时先回放，再接着收实时输出；
//   · 结束会话时在 Windows 上用 taskkill /T /F 清理进程树（ConPTY 子进程不
//     会跟着 pty.kill() 一起走干净），其它平台发 SIGHUP → 超时 SIGKILL。
//
// 安全：cwd 只由服务端解析，默认是当前用户 home 目录（os.homedir()），
// 前端不能传任意路径；cabin 仍做存在性校验（终端归属当前舱）。
// shell 走白名单；WS 升级鉴权在 routes/terminal.ts（本机回环 / 设备令牌 + Origin）。

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFile } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { resolveTreeScope } from "./tree-scope"

export type TerminalShellId = "powershell" | "pwsh" | "cmd" | "bash"

export const TERMINAL_SHELL_IDS: readonly TerminalShellId[] = [
  "powershell",
  "pwsh",
  "cmd",
  "bash",
]

export const TERMINAL_SHELL_LABELS: Record<TerminalShellId, string> = {
  powershell: "Windows PowerShell 5.1",
  pwsh: "PowerShell 7",
  cmd: "cmd.exe",
  bash: "Git Bash",
}

export const TERMINAL_DEFAULT_SHELL: TerminalShellId =
  process.platform === "win32" ? "cmd" : "bash"

/** 输出缓冲上限（字符）。重连回放全部缓冲，超出只保留尾部。 */
export const TERMINAL_BUFFER_MAX = 256 * 1024
/** 单舱最多同时存活的终端会话数。 */
export const TERMINAL_MAX_SESSIONS = 12
/** 无 WS 客户端时，会话最多保留这么久（毫秒）。 */
export const TERMINAL_IDLE_TTL_MS = 30 * 60_000
const TERMINAL_DEFAULT_COLS = 80
const TERMINAL_DEFAULT_ROWS = 24

export class TerminalError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = "TerminalError"
    this.status = status
    this.code = code
  }
}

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

/** node-pty 的最小接口（也供单测注入假实现）。 */
export interface PtyProcess {
  readonly pid: number
  onData(listener: (data: string) => void): { dispose(): void }
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void }
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

export interface PtySpawnOptions {
  name: string
  cols: number
  rows: number
  cwd: string
  env: Record<string, string>
}

export type PtySpawner = (file: string, args: string[], options: PtySpawnOptions) => PtyProcess

let testSpawner: PtySpawner | null = null

/** 单测注入点：替换 node-pty 的真实 spawn。 */
export function setTerminalSpawnerForTests(spawner: PtySpawner | null): void {
  testSpawner = spawner
}

function moduleDirOfCurrentFile(): string | null {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    if (dir) return dir
  } catch {
    // CJS 构建里 import.meta.url 被 esbuild 置空，走下面的 __dirname
  }
  try {
    if (typeof __dirname === "string" && __dirname) return __dirname
  } catch {
    // ignore
  }
  return null
}

/** 定位 node-pty 包根目录（打包态 / dev / 单测都适用）。 */
export function findNodePtyRoot(): string | null {
  const bases: string[] = []
  const modDir = moduleDirOfCurrentFile()
  if (modDir) bases.push(path.join(modDir, "index.js"))
  bases.push(path.join(process.cwd(), "index.js"))
  for (const base of bases) {
    try {
      const req = createRequire(base)
      return path.dirname(req.resolve("node-pty/package.json"))
    } catch {
      // 换下一个基准目录
    }
  }
  // 兜底：打包态 cwd = resources，依赖在 resources/server/node_modules
  const direct = [
    path.join(process.cwd(), "server", "node_modules", "node-pty"),
    path.join(process.cwd(), "node_modules", "node-pty"),
    path.join(process.cwd(), "packages", "server", "node_modules", "node-pty"),
  ]
  for (const dir of direct) {
    try {
      if (fs.existsSync(path.join(dir, "package.json"))) return dir
    } catch {
      // skip
    }
  }
  return null
}

/**
 * macOS / Linux 兜底：node-pty 通过 posix_spawnp 拉起随包 `spawn-helper`，
 * 一旦没有可执行位（pnpm 安装、打包拷贝丢 mode）就报
 * `posix_spawnp failed.`。spawn 前确保 chmod 0755。
 */
export function ensureNodePtySpawnHelperExecutable(): { helper: string | null; error?: string } {
  if (process.platform === "win32") return { helper: null }
  const root = findNodePtyRoot()
  if (!root) return { helper: null }
  const helper = firstExisting([
    path.join(root, "build", "Release", "spawn-helper"),
    path.join(root, "build", "Debug", "spawn-helper"),
    path.join(root, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
  ])
  if (!helper) return { helper: null }
  try {
    fs.accessSync(helper, fs.constants.X_OK)
    return { helper }
  } catch {
    // 不可执行 → 补权限
  }
  try {
    fs.chmodSync(helper, 0o755)
    return { helper }
  } catch (err) {
    return { helper, error: (err as Error)?.message ?? String(err) }
  }
}

async function spawnPty(file: string, args: string[], options: PtySpawnOptions): Promise<PtyProcess> {
  if (testSpawner) return testSpawner(file, args, options)
  ensureNodePtySpawnHelperExecutable()
  const mod = await import("node-pty")
  return mod.spawn(file, args, {
    name: options.name,
    cols: options.cols,
    rows: options.rows,
    cwd: options.cwd,
    env: options.env,
  }) as unknown as PtyProcess
}

/** 挂在 PTY 上的 WS 客户端最小面（ws.WebSocket 天然满足）。 */
export interface TerminalSocket {
  readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
}

const WS_OPEN = 1

interface TerminalSession {
  meta: TerminalSessionMeta
  pty: PtyProcess
  buffer: string
  clients: Set<TerminalSocket>
  dataSub: { dispose(): void } | null
  exitSub: { dispose(): void } | null
  idleTimer: NodeJS.Timeout | null
  killing: boolean
}

function clampInt(value: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.max(lo, Math.min(hi, n))
}

export function isTerminalShellId(value: unknown): value is TerminalShellId {
  return typeof value === "string" && (TERMINAL_SHELL_IDS as readonly string[]).includes(value)
}

function firstExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // 忽略不可访问路径
    }
  }
  return null
}

function findOnPath(bin: string): string | null {
  const raw = process.env.PATH ?? process.env.Path ?? ""
  const dirs = raw.split(path.delimiter).filter(Boolean)
  const exts = process.platform === "win32"
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
    : [""]
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin.endsWith(ext.toLowerCase()) ? bin : bin + ext)
      try {
        if (fs.existsSync(candidate)) return candidate
      } catch {
        // skip
      }
    }
  }
  return null
}

export interface ResolvedShell {
  file: string
  args: string[]
  name: string
  /** 该 shell 额外注入的环境变量（如 Clink 的 WT_SESSION=0） */
  env?: Record<string, string>
}

export interface ClinkLauncher {
  dir: string
  wrapper: string
}

function clinkArchSuffix(): string | null {
  if (process.arch === "x64") return "x64"
  if (process.arch === "arm64") return "arm64"
  if (process.arch === "ia32") return "x86"
  return null
}

/**
 * 找随包 Clink（Windows cmd 的行内编辑 / 补全 / 语法高亮 / 自动建议）。
 * 资源目录按「打包后 → dev → 单测 cwd」顺序探测；架构二进制或包装脚本缺失
 * 时返回 null，调用方回退 stock cmd（保证终端总能打开）。
 */
export function resolveClinkLauncher(): ClinkLauncher | null {
  if (process.platform !== "win32") return null
  if (process.env.OCTOPUS_TERMINAL_NO_CLINK === "1") return null
  const arch = clinkArchSuffix()
  if (!arch) return null
  const candidates = [
    (process.env.OCTOPUS_CLINK_DIR ?? "").trim(),
    // 桌面端打包后 cwd = resources，prepare-resources 把 clink 放到 resources/extras/clink
    path.join(process.cwd(), "extras", "clink"),
    // 打包兜底：pnpm deploy 会把 packages/server/resources 一起带进
    // resources/server/resources/clink，旧安装包即使没 extras 也能命中。
    path.join(process.cwd(), "server", "resources", "clink"),
    // dev / 单测：cwd 是 packages/server，或仓库根
    path.join(process.cwd(), "resources", "clink"),
    path.join(process.cwd(), "packages", "server", "resources", "clink"),
  ]
  const exeName = `clink_${arch}.exe`
  const dllName = `clink_dll_${arch}.dll`
  for (const dir of candidates) {
    if (!dir) continue
    try {
      const wrapper = path.join(dir, "run-clink.cmd")
      if (
        fs.existsSync(wrapper) &&
        fs.existsSync(path.join(dir, exeName)) &&
        fs.existsSync(path.join(dir, dllName))
      ) {
        return { dir, wrapper }
      }
    } catch {
      // skip inaccessible candidate
    }
  }
  return null
}

/**
 * 解析 shell 可执行文件（白名单）。
 * 返回 null = 这台机器没装这个 shell（路由转成 400 + 明确提示）。
 */
export function resolveTerminalShell(shell: TerminalShellId): ResolvedShell | null {
  if (shell === "powershell") {
    const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows"
    const candidates = process.platform === "win32"
      ? [
          path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          findOnPath("powershell.exe") ?? "",
        ]
      : [findOnPath("pwsh") ?? ""]
    const file = firstExisting(candidates) ?? (process.platform === "win32" ? "powershell.exe" : "")
    if (!file) return null
    return {
      file,
      // 先钉 UTF-8，再落回交互提示符，避免中文乱码。
      args: process.platform === "win32"
        ? ["-NoLogo", "-NoExit", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8"]
        : ["-NoLogo"],
      name: process.platform === "win32" ? TERMINAL_SHELL_LABELS.powershell : "PowerShell",
    }
  }
  if (shell === "pwsh") {
    const file = firstExisting([
      findOnPath("pwsh.exe") ?? "",
      findOnPath("pwsh") ?? "",
      process.platform === "win32" ? "C:\\Program Files\\PowerShell\\7\\pwsh.exe" : "",
    ])
    if (!file) return null
    return {
      file,
      args: ["-NoLogo", "-NoExit", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8"],
      name: TERMINAL_SHELL_LABELS.pwsh,
    }
  }
  if (shell === "cmd") {
    const systemRoot = process.env.SystemRoot || "C:\\Windows"
    const envComspec = (process.env.ComSpec || process.env.COMSPEC || "").trim()
    const file = firstExisting([
      envComspec,
      path.join(systemRoot, "System32", "cmd.exe"),
      "cmd.exe",
    ]) ?? "cmd.exe"
    const clink = resolveClinkLauncher()
    if (clink) {
      return {
        file,
        // 包装脚本做 chcp 65001 + clink inject --quiet；单参数传给 /K 避免
        // cmd 处理内嵌引号的歧义（路径里有空格也兼容）。
        args: ["/K", clink.wrapper],
        name: `${TERMINAL_SHELL_LABELS.cmd} (Clink)`,
        // Tabby 同款：让 Clink 不要自己模拟 ANSI（由 xterm 渲染）。
        env: { WT_SESSION: "0" },
      }
    }
    return {
      file,
      args: ["/K", "chcp 65001>nul"],
      name: TERMINAL_SHELL_LABELS.cmd,
    }
  }
  // bash
  const localAppData = process.env.LOCALAPPDATA ?? ""
  const candidates = process.platform === "win32"
    ? [
        "C:\\Program Files\\Git\\bin\\bash.exe",
        "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
        path.join(localAppData, "Programs", "Git", "bin", "bash.exe"),
        findOnPath("bash.exe") ?? "",
      ]
    : [findOnPath("bash") ?? "", "/bin/bash", "/usr/bin/bash"]
  const file = firstExisting(candidates)
  if (!file) return null
  return {
    file,
    args: ["--login", "-i"],
    name: process.platform === "win32" ? TERMINAL_SHELL_LABELS.bash : "bash",
  }
}

function buildEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value
  }
  env.TERM = "xterm-256color"
  env.COLORTERM = "truecolor"
  return env
}

function metaOf(session: TerminalSession): TerminalSessionMeta {
  return { ...session.meta }
}

function sendJson(client: TerminalSocket, payload: unknown): void {
  if (client.readyState !== WS_OPEN) return
  try {
    client.send(JSON.stringify(payload))
  } catch {
    // 客户端已断：由 close 事件清理
  }
}

function broadcast(session: TerminalSession, payload: unknown): void {
  for (const client of session.clients) sendJson(client, payload)
}

export class TerminalManager {
  private sessions = new Map<string, TerminalSession>()

  private countAll(): number {
    return this.sessions.size
  }

  async createSession(input: {
    cabinId: string
    shell?: TerminalShellId | string
    cols?: number
    rows?: number
  }): Promise<TerminalSessionMeta> {
    const cabinId = typeof input.cabinId === "string" ? input.cabinId.trim() : ""
    if (!cabinId) throw new TerminalError(400, "invalid_cabin", "缺少 cabinId")

    const target = resolveTreeScope(`cabin:${cabinId}`)
    if (!target || !target.root) {
      throw new TerminalError(404, "unknown_cabin", "舱不存在或未绑定工作目录")
    }

    // 默认工作目录 = 用户 home 目录（Windows: %USERPROFILE%；其它平台: $HOME）。
    // 若 home 不可用再回退到舱目录，保证 PTY 总能起来。
    const home = os.homedir()
    let cwd = target.root
    if (home) {
      try {
        if (fs.statSync(home).isDirectory()) cwd = home
      } catch {
        // home 不可访问：回退舱目录
      }
    }
    let stat: fs.Stats
    try {
      stat = fs.statSync(cwd)
    } catch {
      throw new TerminalError(404, "cwd_missing", `终端工作目录不存在：${cwd}`)
    }
    if (!stat.isDirectory()) {
      throw new TerminalError(400, "cwd_invalid", `终端工作目录不是目录：${cwd}`)
    }

    const shell: TerminalShellId = input.shell === undefined
      ? TERMINAL_DEFAULT_SHELL
      : isTerminalShellId(input.shell)
        ? input.shell
        : (() => { throw new TerminalError(400, "invalid_shell", "不支持的 Shell") })()

    // 同一舱上限（跨舱合计上限更宽松，这里按舱数算更贴合「每个舱一扇终端窗」）。
    const cabinCount = Array.from(this.sessions.values()).filter((s) => s.meta.cabinId === cabinId).length
    if (cabinCount >= TERMINAL_MAX_SESSIONS) {
      throw new TerminalError(429, "too_many_sessions", `本舱终端会话已达上限（${TERMINAL_MAX_SESSIONS}）`)
    }

    const resolved = resolveTerminalShell(shell)
    if (!resolved) {
      throw new TerminalError(400, "shell_unavailable", `本机未安装 ${TERMINAL_SHELL_LABELS[shell]}`)
    }

    const cols = clampInt(input.cols, 2, 400, TERMINAL_DEFAULT_COLS)
    const rows = clampInt(input.rows, 2, 200, TERMINAL_DEFAULT_ROWS)

    let ptyProc: PtyProcess
    try {
      ptyProc = await spawnPty(resolved.file, resolved.args, {
        name: "xterm-256color",
        cols,
        rows,
        cwd,
        env: { ...buildEnv(), ...(resolved.env ?? {}) },
      })
    } catch (err) {
      const message = (err as Error)?.message ?? String(err)
      throw new TerminalError(500, "spawn_failed", `启动终端失败：${message}`)
    }

    const id = crypto.randomUUID()
    const session: TerminalSession = {
      meta: {
        id,
        cabinId,
        shell,
        shellName: resolved.name,
        cwd,
        cols,
        rows,
        alive: true,
        exitCode: null,
        createdAt: Date.now(),
      },
      pty: ptyProc,
      buffer: "",
      clients: new Set(),
      dataSub: null,
      exitSub: null,
      idleTimer: null,
      killing: false,
    }

    session.dataSub = ptyProc.onData((data) => {
      if (!data) return
      if (session.buffer.length + data.length > TERMINAL_BUFFER_MAX) {
        session.buffer = (session.buffer + data).slice(-TERMINAL_BUFFER_MAX)
      } else {
        session.buffer += data
      }
      broadcast(session, { type: "data", data })
    })

    session.exitSub = ptyProc.onExit((event) => {
      const exitCode = typeof event.exitCode === "number" ? event.exitCode : 0
      session.meta.alive = false
      session.meta.exitCode = exitCode
      broadcast(session, { type: "exit", exitCode })
      for (const client of Array.from(session.clients)) {
        try { client.close(1000, "process exited") } catch {}
      }
      session.clients.clear()
      this.clearIdleTimer(session)
      // 进程已退：留 60s 让客户端收尾（重连仍可拿到 exit），之后从表里摘掉，
      // 避免死会话在 map 里越积越多。
      const reap = setTimeout(() => {
        if (this.sessions.get(id) === session) this.sessions.delete(id)
      }, 60_000)
      reap.unref?.()
    })

    this.sessions.set(id, session)
    this.scheduleIdleKill(session)
    return metaOf(session)
  }

  getSession(id: string): TerminalSessionMeta | null {
    const session = this.sessions.get(id)
    return session ? metaOf(session) : null
  }

  listSessions(): TerminalSessionMeta[] {
    return Array.from(this.sessions.values()).map(metaOf)
  }

  /** 当前存活的会话数（actuator / 测试用）。 */
  activeCount(): number {
    return this.countAll()
  }

  write(id: string, data: string): boolean {
    const session = this.sessions.get(id)
    if (!session || !session.meta.alive) return false
    if (typeof data !== "string" || data.length === 0) return false
    try {
      session.pty.write(data)
      return true
    } catch {
      return false
    }
  }

  resize(id: string, cols: number, rows: number): boolean {
    const session = this.sessions.get(id)
    if (!session || !session.meta.alive) return false
    const c = clampInt(cols, 2, 400, session.meta.cols)
    const r = clampInt(rows, 2, 200, session.meta.rows)
    if (c === session.meta.cols && r === session.meta.rows) return true
    // 已退出 / 正在退出时 resize 会抛 "Cannot resize a pty that has already exited"
    if (session.killing || !session.meta.alive) return false
    try {
      session.pty.resize(c, r)
      session.meta.cols = c
      session.meta.rows = r
      return true
    } catch {
      return false
    }
  }

  attachClient(id: string, client: TerminalSocket): TerminalSessionMeta | null {
    const session = this.sessions.get(id)
    if (!session) return null
    session.clients.add(client)
    this.clearIdleTimer(session)
    sendJson(client, {
      type: "ready",
      session: metaOf(session),
      buffer: session.buffer,
    })
    if (!session.meta.alive) {
      sendJson(client, { type: "exit", exitCode: session.meta.exitCode ?? 0 })
    }
    return metaOf(session)
  }

  detachClient(id: string, client: TerminalSocket): void {
    const session = this.sessions.get(id)
    if (!session) return
    session.clients.delete(client)
    if (session.clients.size === 0 && session.meta.alive) {
      this.scheduleIdleKill(session)
    }
  }

  async killSession(id: string): Promise<boolean> {
    const session = this.sessions.get(id)
    if (!session) return false
    this.sessions.delete(id)
    this.clearIdleTimer(session)
    session.killing = true
    session.meta.alive = false
    try { session.dataSub?.dispose() } catch {}
    try { session.exitSub?.dispose() } catch {}

    // 先通知客户端会话关闭（若已由 onExit 发过 exit，这里不重复发也安全）。
    for (const client of Array.from(session.clients)) {
      sendJson(client, { type: "exit", exitCode: session.meta.exitCode ?? 0, reason: "closed" })
      try { client.close(1000, "closed") } catch {}
    }
    session.clients.clear()

    const pid = session.pty.pid
    if (process.platform === "win32" && pid > 0) {
      await new Promise<void>((resolve) => {
        execFile(
          "taskkill",
          ["/PID", String(pid), "/T", "/F"],
          { windowsHide: true },
          () => resolve(),
        )
      })
    }
    try { session.pty.kill() } catch {}
    return true
  }

  /** 进程退出 / 服务关停：尽力结束所有 PTY（不等待 taskkill 的回包）。 */
  disposeAll(): void {
    for (const session of Array.from(this.sessions.values())) {
      this.clearIdleTimer(session)
      session.killing = true
      session.meta.alive = false
      try { session.dataSub?.dispose() } catch {}
      try { session.exitSub?.dispose() } catch {}
      try { session.pty.kill() } catch {}
      if (process.platform === "win32" && session.pty.pid > 0) {
        try {
          execFile("taskkill", ["/PID", String(session.pty.pid), "/T", "/F"], { windowsHide: true }, () => {})
        } catch {}
      }
    }
    this.sessions.clear()
  }

  private clearIdleTimer(session: TerminalSession): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer)
      session.idleTimer = null
    }
  }

  private scheduleIdleKill(session: TerminalSession): void {
    this.clearIdleTimer(session)
    session.idleTimer = setTimeout(() => {
      if (session.meta.alive && session.clients.size === 0) {
        void this.killSession(session.meta.id)
      }
    }, TERMINAL_IDLE_TTL_MS)
    session.idleTimer.unref?.()
  }
}

let manager: TerminalManager | null = null

export function getTerminalManager(): TerminalManager {
  if (!manager) manager = new TerminalManager()
  return manager
}

/** 单测：换一个干净的 manager。 */
export function resetTerminalManagerForTests(): TerminalManager {
  manager?.disposeAll()
  manager = new TerminalManager()
  return manager
}
