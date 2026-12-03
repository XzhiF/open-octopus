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
    try {
      const buf = Buffer.alloc(length)
      fs.readSync(fd, buf, 0, length, start)
      return {
        output: buf.toString('utf8'),
        total_bytes: stat.size,
        truncated: start > 0,
      }
    } finally {
      fs.closeSync(fd)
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
    for (const [id, record] of [...this.tasks]) {
      if (record.sessionId === sessionId) this.tasks.delete(id)
    }
  }

  dispose(): void {
    const sessions = new Set([...this.tasks.values()].map((record) => record.sessionId))
    for (const sessionId of sessions) this.disposeSession(sessionId)
    this.removeAllListeners()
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
