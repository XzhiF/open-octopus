/**
 * Background shell tasks for `provider=pi`.
 *
 * Claude's SDK ships `run_in_background` on its Bash tool and wakes the model
 * when a task terminates. Pi's bash tool is foreground-only and has no
 * background concept, so pi sessions could never "keep working while a command
 * runs". This manager owns the process side: spawn, output file, status, kill.
 * `extensions/background-tasks-tool.ts` exposes it to the model as `bg_run`
 * (plus status/logs/kill), and the provider keeps the turn's stream open until
 * the registry drains (see `drainBackgroundTasks`).
 *
 * Deliberately smaller than third-party pi-background-tasks: no delegate /
 * fusion / attestation / reload survival. In-memory registry + on-disk output.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { sanitizeLogText } from '@octopus/shared'

export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'stopped'

export interface BackgroundTaskRecord {
  id: string
  sessionId: string
  name: string
  command: string
  status: BackgroundTaskStatus
  pid?: number
  exitCode?: number | null
  startedAt: number
  endedAt?: number
  /** Absolute path to the task's stdout+stderr log. */
  outputPath: string
  /** Last few output lines, captured when the task terminates. */
  summary?: string
  /** Loaded from disk after a provider restart; no live handle to its exit. */
  restored?: boolean
}

export interface StartBackgroundTaskInput {
  cwd: string
  sessionId: string
  command: string
  name?: string
  timeoutSeconds?: number
}

export interface BackgroundTaskOutputTail {
  output: string
  total_bytes: number
  truncated: boolean
}

const MAX_OUTPUT_TAIL_BYTES = 8192
const SUMMARY_LINES = 8
const SUMMARY_LINE_CHARS = 200
const DEFAULT_TIMEOUT_SECONDS = 0

/** Raw record → the wire shape the host already understands (`BackgroundTaskInfo`). */
export function toTaskInfo(record: BackgroundTaskRecord): {
  id: string
  description: string
  taskType?: string
} {
  return {
    id: record.id,
    description: record.name ? `${record.name}: ${record.command}` : record.command,
    taskType: 'background_bash',
  }
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'session'
}

function readTail(filePath: string, maxBytes: number): BackgroundTaskOutputTail {
  try {
    const stat = fs.statSync(filePath)
    const start = Math.max(0, stat.size - maxBytes)
    const length = stat.size - start
    const fd = fs.openSync(filePath, 'r')
    let raw: string
    try {
      const buf = Buffer.alloc(length)
      fs.readSync(fd, buf, 0, length, start)
      raw = buf.toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
    if (start > 0) {
      // 截断点可能落在字节中间：丢掉第一行残片（与 server 的 output_file 兜底同口径）。
      const nl = raw.indexOf('\n')
      if (nl >= 0) raw = raw.slice(nl + 1)
    }
    return {
      // 子进程会带 ANSI 颜色（vitest / maven / pnpm…），UI 的 <pre> 只会显示成乱码。
      output: sanitizeLogText(raw),
      total_bytes: stat.size,
      truncated: start > 0,
    }
  } catch {
    return { output: '', total_bytes: 0, truncated: false }
  }
}

function summarize(filePath: string): string | undefined {
  const tail = readTail(filePath, 4096).output
  if (!tail) return undefined
  const lines = tail
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .slice(-SUMMARY_LINES)
    .map((line) => (line.length > SUMMARY_LINE_CHARS ? `${line.slice(0, SUMMARY_LINE_CHARS)}…` : line))
  return lines.length > 0 ? lines.join('\n') : undefined
}

export class BackgroundTaskManager extends EventEmitter {
  private tasks = new Map<string, BackgroundTaskRecord>()
  private children = new Map<string, ChildProcess>()
  private timeouts = new Map<string, ReturnType<typeof setTimeout>>()
  private restoredPolls = new Map<string, ReturnType<typeof setInterval>>()
  private restoredCwds = new Set<string>()

  /**
   * Load task records persisted under `<cwd>/.pi/bg-tasks/**`. Runs once per
   * cwd. Restored `running` tasks lost their child handle across a provider
   * restart: they are supervised by pid liveness and closed with an honest
   * "unknown exit status" terminal state, without waking the model.
   */
  restoreFromCwd(cwd: string): void {
    const dir = path.join(cwd, '.pi', 'bg-tasks')
    if (this.restoredCwds.has(dir)) return
    this.restoredCwds.add(dir)

    let sessionDirs: fs.Dirent[]
    try {
      sessionDirs = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of sessionDirs) {
      if (!entry.isDirectory()) continue
      const sessionDir = path.join(dir, entry.name)
      let files: string[]
      try {
        files = fs.readdirSync(sessionDir)
      } catch {
        continue
      }
      for (const file of files) {
        if (!file.endsWith('.json')) continue
        const record = this.readPersisted(path.join(sessionDir, file))
        if (!record || this.tasks.has(record.id)) continue
        record.restored = true
        this.tasks.set(record.id, record)
        if (record.status === 'running') this.superviseRestoredTask(record)
      }
    }
  }

  /** Start a shell command in the background. Returns immediately. */
  start(input: StartBackgroundTaskInput): BackgroundTaskRecord {
    const id = randomBytes(4).toString('hex')
    const dir = path.join(input.cwd, '.pi', 'bg-tasks', safeSegment(input.sessionId))
    fs.mkdirSync(dir, { recursive: true })
    const outputPath = path.join(dir, `${id}.log`)
    const fd = fs.openSync(outputPath, 'a')

    const record: BackgroundTaskRecord = {
      id,
      sessionId: input.sessionId,
      name: (input.name ?? '').trim() || input.command.slice(0, 60),
      command: input.command,
      status: 'running',
      startedAt: Date.now(),
      outputPath,
    }

    let child: ChildProcess
    try {
      child = spawn(input.command, {
        cwd: input.cwd,
        env: process.env,
        shell: true,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', fd, fd],
      })
    } catch (err) {
      fs.closeSync(fd)
      record.status = 'failed'
      record.endedAt = Date.now()
      record.summary = err instanceof Error ? err.message : String(err)
      this.tasks.set(id, record)
      this.persist(record)
      this.emit('changed', { sessionId: record.sessionId, tasks: this.list(record.sessionId) })
      this.emit('ended', { sessionId: record.sessionId, task: record })
      return record
    }
    fs.closeSync(fd)

    if (typeof child.pid === 'number') record.pid = child.pid
    this.tasks.set(id, record)
    this.children.set(id, child)
    this.persist(record)

    child.once('error', (err) => {
      this.finish(record, 'failed', null, err instanceof Error ? err.message : String(err))
    })
    child.once('exit', (code, signal) => {
      if (record.status !== 'running') return // already killed/timed out
      if (signal) {
        this.finish(record, 'stopped', code)
      } else {
        this.finish(record, code === 0 ? 'completed' : 'failed', code ?? null)
      }
    })

    const timeoutSeconds = input.timeoutSeconds && input.timeoutSeconds > 0
      ? input.timeoutSeconds
      : DEFAULT_TIMEOUT_SECONDS
    if (timeoutSeconds > 0) {
      const timer = setTimeout(() => {
        this.stop(record.sessionId, record.id, `timed out after ${timeoutSeconds}s`)
      }, timeoutSeconds * 1000)
      timer.unref?.()
      this.timeouts.set(id, timer)
    }

    this.emit('changed', { sessionId: record.sessionId, tasks: this.list(record.sessionId) })
    return record
  }

  get(sessionId: string, taskId: string): BackgroundTaskRecord | undefined {
    const record = this.tasks.get(taskId)
    return record && record.sessionId === sessionId ? record : undefined
  }

  list(sessionId: string): BackgroundTaskRecord[] {
    const out: BackgroundTaskRecord[] = []
    for (const record of this.tasks.values()) {
      if (record.sessionId === sessionId) out.push(record)
    }
    return out.sort((a, b) => a.startedAt - b.startedAt)
  }

  running(sessionId: string): BackgroundTaskRecord[] {
    return this.list(sessionId).filter((record) => record.status === 'running')
  }

  hasRunning(sessionId: string): boolean {
    return this.running(sessionId).length > 0
  }

  readOutput(sessionId: string, taskId: string, maxBytes = MAX_OUTPUT_TAIL_BYTES): BackgroundTaskOutputTail {
    const record = this.get(sessionId, taskId)
    if (!record) return { output: '', total_bytes: 0, truncated: false }
    return readTail(record.outputPath, Math.max(1, maxBytes))
  }

  /** Stop one task (host control or timeout). Returns false if it was not running. */
  stop(sessionId: string, taskId: string, reason?: string): boolean {
    const record = this.get(sessionId, taskId)
    if (!record || record.status !== 'running') return false
    this.killProcess(record)
    this.finish(record, 'stopped', null, reason)
    return true
  }

  /** Stop everything for a session (session disposal / provider shutdown). */
  disposeSession(sessionId: string): void {
    for (const record of this.running(sessionId)) {
      this.killProcess(record)
      this.finish(record, 'stopped', null, 'session closed')
    }
    for (const [id, poll] of [...this.restoredPolls]) {
      const record = this.tasks.get(id)
      if (!record || record.sessionId !== sessionId) continue
      clearInterval(poll)
      this.restoredPolls.delete(id)
    }
    for (const [id, record] of [...this.tasks]) {
      if (record.sessionId === sessionId) this.tasks.delete(id)
    }
  }

  dispose(): void {
    const sessions = new Set([...this.tasks.values()].map((record) => record.sessionId))
    for (const sessionId of sessions) this.disposeSession(sessionId)
    for (const poll of this.restoredPolls.values()) clearInterval(poll)
    this.restoredPolls.clear()
    this.removeAllListeners()
  }

  private readPersisted(filePath: string): BackgroundTaskRecord | undefined {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      if (typeof parsed?.id !== 'string' || typeof parsed?.sessionId !== 'string') return undefined
      if (typeof parsed?.outputPath !== 'string' || typeof parsed?.command !== 'string') return undefined
      const status = parsed.status
      if (status !== 'running' && status !== 'completed' && status !== 'failed' && status !== 'stopped') return undefined
      return {
        id: parsed.id,
        sessionId: parsed.sessionId,
        name: typeof parsed.name === 'string' ? parsed.name : parsed.command,
        command: parsed.command,
        status,
        ...(typeof parsed.pid === 'number' ? { pid: parsed.pid } : {}),
        ...(typeof parsed.exitCode === 'number' ? { exitCode: parsed.exitCode } : {}),
        startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : Date.now(),
        ...(typeof parsed.endedAt === 'number' ? { endedAt: parsed.endedAt } : {}),
        outputPath: parsed.outputPath,
        ...(typeof parsed.summary === 'string' ? { summary: parsed.summary } : {}),
      }
    } catch {
      return undefined
    }
  }

  private superviseRestoredTask(record: BackgroundTaskRecord): void {
    const pid = record.pid
    if (!pid || !this.isPidAlive(pid)) {
      this.finish(record, 'stopped', null, 'provider restarted; exit status unknown')
      return
    }
    const timer = setInterval(() => {
      if (this.isPidAlive(pid)) return
      clearInterval(timer)
      this.restoredPolls.delete(record.id)
      this.finish(record, 'stopped', null, 'exit status unknown (provider restarted)')
    }, 3000)
    timer.unref?.()
    this.restoredPolls.set(record.id, timer)
  }

  private isPidAlive(pid: number): boolean {
    try {
      process.kill(pid, 0)
      return true
    } catch (err: unknown) {
      return (err as NodeJS.ErrnoException)?.code === 'EPERM'
    }
  }

  private killProcess(record: BackgroundTaskRecord): void {
    const child = this.children.get(record.id)
    const pid = record.pid ?? child?.pid
    if (!pid) return
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      } else {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          process.kill(pid, 'SIGKILL')
        }
      }
    } catch {
      // Process already gone.
    }
  }

  private finish(
    record: BackgroundTaskRecord,
    status: Exclude<BackgroundTaskStatus, 'running'>,
    exitCode: number | null,
    summaryOverride?: string,
  ): void {
    if (record.status !== 'running') return
    record.status = status
    record.exitCode = exitCode
    record.endedAt = Date.now()
    record.summary = summaryOverride ?? summarize(record.outputPath)

    const timer = this.timeouts.get(record.id)
    if (timer) {
      clearTimeout(timer)
      this.timeouts.delete(record.id)
    }
    const poll = this.restoredPolls.get(record.id)
    if (poll) {
      clearInterval(poll)
      this.restoredPolls.delete(record.id)
    }
    this.children.delete(record.id)
    this.persist(record)

    this.emit('changed', { sessionId: record.sessionId, tasks: this.list(record.sessionId) })
    this.emit('ended', { sessionId: record.sessionId, task: record })
  }

  private persist(record: BackgroundTaskRecord): void {
    try {
      const base = record.outputPath.replace(/\.log$/, '')
      fs.writeFileSync(`${base}.json`, JSON.stringify(record, null, 2), 'utf8')
    } catch {
      // Best-effort; the in-memory record remains authoritative.
    }
  }
}
