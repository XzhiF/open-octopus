import { afterEach, beforeEach, describe, expect, it } from "vitest"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTreeScopeResolver } from "../tree-scope"
import {
  ensureNodePtySpawnHelperExecutable,
  findNodePtyRoot,
  resetTerminalManagerForTests,
  resolveClinkLauncher,
  resolveTerminalShell,
  setTerminalSpawnerForTests,
  TERMINAL_BUFFER_MAX,
  TERMINAL_DEFAULT_SHELL,
  TerminalError,
  TerminalManager,
  type PtyProcess,
  type PtySpawnOptions,
  type TerminalSocket,
} from "../terminal"
import { createTerminalRoutes, isAllowedTerminalOrigin } from "../../routes/terminal"

class FakePty implements PtyProcess {
  readonly pid = 0 // 0 → killSession 不调 taskkill（单测不碰真实进程）
  cols: number
  rows: number
  written: string[] = []
  resized: Array<{ cols: number; rows: number }> = []
  killed = false
  private dataCb: ((data: string) => void) | null = null
  private exitCb: ((event: { exitCode: number }) => void) | null = null
  constructor(options: PtySpawnOptions) {
    this.cols = options.cols
    this.rows = options.rows
  }
  onData(cb: (data: string) => void) {
    this.dataCb = cb
    return { dispose: () => { this.dataCb = null } }
  }
  onExit(cb: (event: { exitCode: number }) => void) {
    this.exitCb = cb
    return { dispose: () => { this.exitCb = null } }
  }
  write(data: string) { this.written.push(data) }
  resize(cols: number, rows: number) { this.resized.push({ cols, rows }) }
  kill() { this.killed = true }
  emitData(data: string) { this.dataCb?.(data) }
  emitExit(exitCode: number) { this.exitCb?.({ exitCode }) }
}

class FakeSocket implements TerminalSocket {
  readyState = 1
  sent: string[] = []
  closed = false
  send(data: string) { this.sent.push(data) }
  close() { this.closed = true; this.readyState = 3 }
  messages(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)
  }
}

describe("TerminalManager（node-pty 会话托管）", () => {
  let tmpDir: string
  let lastSpawn: { file: string; args: string[]; options: PtySpawnOptions } | null
  let lastPty: FakePty | null

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-term-"))
    lastSpawn = null
    lastPty = null
    setTreeScopeResolver({
      findWorkspacePath: () => null,
      findCabinPath: (id) => (id === "cabin-1" ? tmpDir : null),
      findRepoRoot: () => null,
      findTaskHome: () => null,
      isWritableRoot: () => true,
    })
    setTerminalSpawnerForTests((file, args, options) => {
      lastSpawn = { file, args, options }
      lastPty = new FakePty(options)
      return lastPty
    })
  })

  afterEach(() => {
    setTerminalSpawnerForTests(null)
    setTreeScopeResolver(null)
    resetTerminalManagerForTests()
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  })

  it("macOS/Linux：spawn-helper 丢失可执行位时自动补 0755（posix_spawnp failed 根因）", () => {
    if (process.platform === "win32") return
    expect(findNodePtyRoot()).toBeTruthy()
    const helper = ensureNodePtySpawnHelperExecutable().helper
    expect(helper).toBeTruthy()
    try {
      fs.chmodSync(helper!, 0o644)
      const fixed = ensureNodePtySpawnHelperExecutable()
      expect(fixed.error).toBeUndefined()
      fs.accessSync(helper!, fs.constants.X_OK)
    } finally {
      fs.chmodSync(helper!, 0o755)
    }
  })

  it("创建会话：默认 cwd = 用户 home 目录；Windows 默认 cmd，其它平台默认 bash", async () => {
    const manager = new TerminalManager()
    const meta = await manager.createSession({ cabinId: "cabin-1" })
    expect(meta.alive).toBe(true)
    expect(meta.cwd).toBe(path.resolve(os.homedir()))
    expect(meta.shell).toBe(TERMINAL_DEFAULT_SHELL)
    expect(meta.shell).toBe(process.platform === "win32" ? "cmd" : "bash")
    expect(meta.cols).toBe(80)
    expect(meta.rows).toBe(24)
    expect(lastSpawn).not.toBeNull()
    expect(lastSpawn!.options.cwd).toBe(path.resolve(os.homedir()))
    expect(lastSpawn!.options.env.TERM).toBe("xterm-256color")
    if (process.platform === "win32") {
      const clink = resolveClinkLauncher()
      if (clink) {
        expect(lastSpawn!.args).toEqual(["/K", clink.wrapper])
        expect(lastSpawn!.options.env.WT_SESSION).toBe("0")
        expect(meta.shellName).toContain("Clink")
      } else {
        expect(lastSpawn!.args).toEqual(["/K", "chcp 65001>nul"])
      }
    }
  })

  it("cmd：默认走随包 Clink；OCTOPUS_TERMINAL_NO_CLINK=1 回退 stock cmd", () => {
    if (process.platform !== "win32") return
    const prev = process.env.OCTOPUS_TERMINAL_NO_CLINK
    try {
      process.env.OCTOPUS_TERMINAL_NO_CLINK = "1"
      const stock = resolveTerminalShell("cmd")
      expect(stock?.args).toEqual(["/K", "chcp 65001>nul"])
      expect(stock?.env).toBeUndefined()

      delete process.env.OCTOPUS_TERMINAL_NO_CLINK
      const resolved = resolveTerminalShell("cmd")
      expect(resolved?.args[0]).toBe("/K")
      expect(resolved?.args[1]).toMatch(/run-clink\.cmd$/i)
      expect(resolved?.env).toEqual({ WT_SESSION: "0" })
    } finally {
      if (prev === undefined) delete process.env.OCTOPUS_TERMINAL_NO_CLINK
      else process.env.OCTOPUS_TERMINAL_NO_CLINK = prev
    }
  })

  it("cmd 打包兜底：extras 缺失时仍能从 resources/server/resources/clink 找到 Clink", () => {
    if (process.platform !== "win32") return
    const arch =
      process.arch === "x64" ? "x64"
        : process.arch === "arm64" ? "arm64"
          : process.arch === "ia32" ? "x86"
            : ""
    if (!arch) return
    const clinkDir = path.join(tmpDir, "server", "resources", "clink")
    fs.mkdirSync(clinkDir, { recursive: true })
    for (const file of ["run-clink.cmd", `clink_${arch}.exe`, `clink_dll_${arch}.dll`]) {
      fs.writeFileSync(path.join(clinkDir, file), "")
    }
    const prevCwd = process.cwd()
    const prevNoClink = process.env.OCTOPUS_TERMINAL_NO_CLINK
    const prevClinkDir = process.env.OCTOPUS_CLINK_DIR
    try {
      delete process.env.OCTOPUS_TERMINAL_NO_CLINK
      delete process.env.OCTOPUS_CLINK_DIR
      process.chdir(tmpDir)
      const launcher = resolveClinkLauncher()
      expect(launcher?.wrapper).toBe(path.join(clinkDir, "run-clink.cmd"))
    } finally {
      process.chdir(prevCwd)
      if (prevNoClink === undefined) delete process.env.OCTOPUS_TERMINAL_NO_CLINK
      else process.env.OCTOPUS_TERMINAL_NO_CLINK = prevNoClink
      if (prevClinkDir === undefined) delete process.env.OCTOPUS_CLINK_DIR
      else process.env.OCTOPUS_CLINK_DIR = prevClinkDir
    }
  })

  it("显式 shell：Windows powershell 带 UTF-8 预置参数，macOS/Linux 走 bash --login", async () => {
    const manager = new TerminalManager()
    if (process.platform === "win32") {
      const meta = await manager.createSession({ cabinId: "cabin-1", shell: "powershell" })
      expect(meta.shell).toBe("powershell")
      expect(lastSpawn!.args).toContain("-NoLogo")
    } else {
      const meta = await manager.createSession({ cabinId: "cabin-1", shell: "bash" })
      expect(meta.shell).toBe("bash")
      expect(lastSpawn!.file).toMatch(/(^|\/)bash$/)
      expect(lastSpawn!.args).toEqual(["--login", "-i"])
    }
  })

  it("attachClient 先回放 ready{buffer}，随后广播实时输出", async () => {
    const manager = new TerminalManager()
    const meta = await manager.createSession({ cabinId: "cabin-1" })
    lastPty!.emitData("hello ")
    const socket = new FakeSocket()
    manager.attachClient(meta.id, socket)
    const [ready] = socket.messages()
    expect(ready.type).toBe("ready")
    expect(ready.buffer).toBe("hello ")
    lastPty!.emitData("world")
    const msgs = socket.messages()
    expect(msgs[1]).toEqual({ type: "data", data: "world" })
  })

  it("输出缓冲上限裁剪（保留尾部）", async () => {
    const manager = new TerminalManager()
    const meta = await manager.createSession({ cabinId: "cabin-1" })
    const big = "x".repeat(TERMINAL_BUFFER_MAX)
    lastPty!.emitData(big)
    lastPty!.emitData("TAIL-MARK")
    const socket = new FakeSocket()
    manager.attachClient(meta.id, socket)
    const ready = socket.messages()[0]
    const buffer = String(ready.buffer)
    expect(buffer.length).toBe(TERMINAL_BUFFER_MAX)
    expect(buffer.endsWith("TAIL-MARK")).toBe(true)
  })

  it("write/resize 正常，进程退出后拒绝 resize 并广播 exit", async () => {
    const manager = new TerminalManager()
    const meta = await manager.createSession({ cabinId: "cabin-1", cols: 100, rows: 30 })
    expect(manager.write(meta.id, "echo hi\r")).toBe(true)
    expect(lastPty!.written).toEqual(["echo hi\r"])
    expect(manager.resize(meta.id, 120, 40)).toBe(true)
    expect(lastPty!.resized).toEqual([{ cols: 120, rows: 40 }])
    expect(manager.getSession(meta.id)?.cols).toBe(120)

    const socket = new FakeSocket()
    manager.attachClient(meta.id, socket)
    lastPty!.emitExit(7)
    expect(manager.getSession(meta.id)?.alive).toBe(false)
    expect(manager.getSession(meta.id)?.exitCode).toBe(7)
    expect(manager.resize(meta.id, 90, 20)).toBe(false)
    expect(manager.write(meta.id, "late")).toBe(false)
    const exitMsg = socket.messages().find((m) => m.type === "exit")
    expect(exitMsg).toMatchObject({ type: "exit", exitCode: 7 })
  })

  it("killSession 调 pty.kill、关闭客户端、从表中移除；重复 kill 返回 false", async () => {
    const manager = new TerminalManager()
    const meta = await manager.createSession({ cabinId: "cabin-1" })
    const socket = new FakeSocket()
    manager.attachClient(meta.id, socket)
    expect(await manager.killSession(meta.id)).toBe(true)
    expect(lastPty!.killed).toBe(true)
    expect(socket.closed).toBe(true)
    expect(manager.getSession(meta.id)).toBeNull()
    expect(await manager.killSession(meta.id)).toBe(false)
  })

  it("错误路径：未知舱 404 / 不支持的 shell 400", async () => {
    const manager = new TerminalManager()
    await expect(manager.createSession({ cabinId: "nope" })).rejects.toMatchObject({
      status: 404,
      code: "unknown_cabin",
    })
    await expect(
      manager.createSession({ cabinId: "cabin-1", shell: "zsh" as never }),
    ).rejects.toBeInstanceOf(TerminalError)
    await expect(
      manager.createSession({ cabinId: "cabin-1", shell: "zsh" as never }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_shell" })
  })

  it("detachClient 后仍保留会话（最小化 / 短暂掉线不杀进程）", async () => {
    const manager = new TerminalManager()
    const meta = await manager.createSession({ cabinId: "cabin-1" })
    const socket = new FakeSocket()
    manager.attachClient(meta.id, socket)
    manager.detachClient(meta.id, socket)
    expect(manager.getSession(meta.id)?.alive).toBe(true)
    expect(lastPty!.killed).toBe(false)
  })
})

describe("terminal HTTP routes", () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-term-route-"))
    setTreeScopeResolver({
      findWorkspacePath: () => null,
      findCabinPath: (id) => (id === "cabin-1" ? tmpDir : null),
      findRepoRoot: () => null,
      findTaskHome: () => null,
      isWritableRoot: () => true,
    })
    resetTerminalManagerForTests()
    setTerminalSpawnerForTests((_file, _args, options) => new FakePty(options))
  })

  afterEach(() => {
    setTerminalSpawnerForTests(null)
    setTreeScopeResolver(null)
    resetTerminalManagerForTests()
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  })

  it("POST 创建 201 → DELETE 200 → 再 DELETE 404", async () => {
    const app = createTerminalRoutes()
    const created = await app.request("/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cabinId: "cabin-1", shell: "cmd" }),
    })
    expect(created.status).toBe(201)
    const body = await created.json() as { session: { id: string; shell: string } }
    expect(body.session.shell).toBe("cmd")
    expect(body.session.id).toBeTruthy()

    const deleted = await app.request(`/sessions/${body.session.id}`, { method: "DELETE" })
    expect(deleted.status).toBe(200)
    const again = await app.request(`/sessions/${body.session.id}`, { method: "DELETE" })
    expect(again.status).toBe(404)
  })

  it("参数校验：非 JSON / 缺 cabinId / 未知 shell 都 400", async () => {
    const app = createTerminalRoutes()
    const badJson = await app.request("/sessions", { method: "POST", body: "not-json" })
    expect(badJson.status).toBe(400)
    const noCabin = await app.request("/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })
    expect(noCabin.status).toBe(400)
    const badShell = await app.request("/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cabinId: "cabin-1", shell: "zsh" }),
    })
    expect(badShell.status).toBe(400)
  })

  it("GET /sessions 列出元数据", async () => {
    const app = createTerminalRoutes()
    await app.request("/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cabinId: "cabin-1" }),
    })
    const res = await app.request("/sessions")
    expect(res.status).toBe(200)
    const body = await res.json() as { sessions: unknown[] }
    expect(body.sessions.length).toBe(1)
  })
})

describe("isAllowedTerminalOrigin（WS 升级 Origin 闸）", () => {
  it("同源 / 回环 dev / 无 Origin 放行；外部网页拒绝", () => {
    expect(isAllowedTerminalOrigin({ host: "localhost:3001", origin: "http://localhost:3001" })).toBe(true)
    // Vite dev 页面在 3000 连 3001：Origin 仍是回环
    expect(isAllowedTerminalOrigin({ host: "localhost:3001", origin: "http://localhost:3000" })).toBe(true)
    expect(isAllowedTerminalOrigin({ host: "127.0.0.1:3001", origin: "http://127.0.0.1:5173" })).toBe(true)
    // 同一主机的 LAN / Tailscale IP，dev 端口不同也必须放行（2026-12-16 终端启动失败）
    expect(isAllowedTerminalOrigin({ host: "100.104.28.35:3001", origin: "http://100.104.28.35:3000" })).toBe(true)
    expect(isAllowedTerminalOrigin({ host: "10.0.0.5:3001", origin: "http://10.0.0.5:3001" })).toBe(true)
    expect(isAllowedTerminalOrigin({ host: "localhost:3001" })).toBe(true) // 非浏览器客户端
    expect(isAllowedTerminalOrigin({ host: "100.104.28.35:3001", origin: "http://100.104.28.36:3000" })).toBe(false)
    expect(isAllowedTerminalOrigin({ host: "localhost:3001", origin: "https://evil.example" })).toBe(false)
    expect(isAllowedTerminalOrigin({ host: "localhost:3001", origin: "not a url" })).toBe(false)
  })
})
