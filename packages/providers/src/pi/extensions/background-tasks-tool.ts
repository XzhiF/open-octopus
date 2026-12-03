/**
 * Pi custom tools for background shell tasks (parity with Claude's
 * `Bash(run_in_background)`).
 *
 * Pi's built-in bash tool is foreground-only, so the model had no way to start
 * a long job and keep going. These tools expose `BackgroundTaskManager`:
 *
 * - `bg_run`    start a shell command, return a task id immediately
 * - `bg_status` list this session's tasks
 * - `bg_logs`   read the tail of a task's log
 * - `bg_kill`   stop a running task
 *
 * When a task terminates the extension sends a custom message with
 * `triggerTurn: true`, which wakes the model for a follow-up turn — the same
 * "terminal notification wakes you" contract as Claude's background Bash.
 */

import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import type { BackgroundTaskManager, BackgroundTaskRecord } from '../background-tasks'

const BG_RUN_PARAMETERS = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'Shell command to run in the background (cwd = workspace root).' },
    name: { type: 'string', description: 'Short human label, e.g. "dev server" or "mvn build".' },
    timeoutSeconds: {
      type: 'integer',
      description: 'Optional hard timeout. When it fires the task is stopped and you get a notification.',
    },
  },
  required: ['command'],
}

const BG_STATUS_PARAMETERS = {
  type: 'object',
  properties: {},
}

const BG_LOGS_PARAMETERS = {
  type: 'object',
  properties: {
    taskId: { type: 'string', description: 'Task id returned by bg_run.' },
    maxBytes: { type: 'integer', description: 'Tail size in bytes (default 8192).' },
  },
  required: ['taskId'],
}

const BG_KILL_PARAMETERS = {
  type: 'object',
  properties: {
    taskId: { type: 'string', description: 'Task id returned by bg_run.' },
  },
  required: ['taskId'],
}

function textResult(text: string, details: Record<string, unknown> = {}): any {
  return { content: [{ type: 'text', text }], details }
}

function statusLine(record: BackgroundTaskRecord): string {
  const parts = [`${record.id} [${record.status}] ${record.name}`]
  if (record.pid) parts.push(`pid=${record.pid}`)
  if (typeof record.exitCode === 'number') parts.push(`exit=${record.exitCode}`)
  parts.push(`log=${record.outputPath}`)
  return parts.join('  ')
}

function notificationText(record: BackgroundTaskRecord): string {
  const lines = [
    '<background-task-notification>',
    `  <task-id>${record.id}</task-id>`,
    `  <task-name>${record.name}</task-name>`,
    `  <command>${record.command}</command>`,
    `  <status>${record.status}</status>`,
  ]
  if (typeof record.exitCode === 'number') lines.push(`  <exit-code>${record.exitCode}</exit-code>`)
  lines.push(`  <output-file>${record.outputPath}</output-file>`)
  if (record.summary) lines.push(`  <summary>\n${record.summary}\n  </summary>`)
  lines.push('</background-task-notification>')
  return lines.join('\n')
}

export function createBackgroundTasksExtension(manager: BackgroundTaskManager): ExtensionFactory {
  return (pi) => {
    /** Session that owns this extension instance; captured on first tool call. */
    let sessionId: string | undefined

    manager.on('ended', (event: { sessionId: string; task: BackgroundTaskRecord }) => {
      if (!sessionId || event.sessionId !== sessionId) return
      // Tasks recovered from disk after a provider restart have no live child;
      // report them in the UI/registry but do not fabricate a wake turn.
      if (event.task.restored) return
      // Wake the model for a follow-up turn. `display: false` keeps the raw
      // notification out of the transcript; the host renders its own row from
      // the `background_task_ended` chunk.
      try {
        pi.sendMessage(
          {
            customType: 'octopus-background-task',
            content: notificationText(event.task),
            display: false,
            details: {
              taskId: event.task.id,
              status: event.task.status,
              exitCode: event.task.exitCode,
              outputFile: event.task.outputPath,
            },
          },
          { triggerTurn: true },
        )
      } catch {
        // Session may already be disposed; nothing left to wake.
      }
    })

    pi.registerTool({
      name: 'bg_run',
      label: 'Background Run',
      description:
        'Run a shell command in the background and return immediately with a task id. ' +
        'Use this for long-running jobs (dev servers, builds, test suites, watchers). ' +
        'Do NOT sleep or poll to wait for it: when the task finishes you are automatically ' +
        'woken with a <background-task-notification> containing status and the log path. ' +
        'Then report the result to the user and, if needed, call bg_logs for details.',
      parameters: BG_RUN_PARAMETERS,
      execute: async (_toolCallId: string, params: any, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: any) => {
        sessionId = ctx?.sessionManager?.getSessionId?.() ?? sessionId
        const command = typeof params?.command === 'string' ? params.command.trim() : ''
        if (!command) return textResult('bg_run requires a non-empty `command`.')
        if (!sessionId) return textResult('bg_run is unavailable: no active pi session.')

        const record = manager.start({
          cwd: String(ctx?.cwd ?? process.cwd()),
          sessionId,
          command,
          name: typeof params?.name === 'string' ? params.name : undefined,
          timeoutSeconds: typeof params?.timeoutSeconds === 'number' ? params.timeoutSeconds : undefined,
        })

        if (record.status !== 'running') {
          return textResult(`Background task ${record.id} failed to start: ${record.summary ?? 'unknown error'}`)
        }
        return textResult(
          `Started background task ${record.id} (pid ${record.pid ?? '?'}).\n` +
          `Command: ${command}\n` +
          `Log: ${record.outputPath}\n` +
          'You will be woken automatically when it finishes — do not poll.',
          { taskId: record.id, pid: record.pid, outputPath: record.outputPath },
        )
      },
    })

    pi.registerTool({
      name: 'bg_status',
      label: 'Background Status',
      description: 'List this session\'s background tasks and their status (running/completed/failed/stopped).',
      parameters: BG_STATUS_PARAMETERS,
      execute: async (_toolCallId: string, _params: any, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: any) => {
        sessionId = ctx?.sessionManager?.getSessionId?.() ?? sessionId
        if (!sessionId) return textResult('No active pi session.')
        const all = manager.list(sessionId)
        if (all.length === 0) return textResult('No background tasks in this session.')
        return textResult(all.map(statusLine).join('\n'), { tasks: all.map((record) => record.id) })
      },
    })

    pi.registerTool({
      name: 'bg_logs',
      label: 'Background Logs',
      description: 'Read the tail of a background task\'s output log.',
      parameters: BG_LOGS_PARAMETERS,
      execute: async (_toolCallId: string, params: any, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: any) => {
        sessionId = ctx?.sessionManager?.getSessionId?.() ?? sessionId
        const taskId = typeof params?.taskId === 'string' ? params.taskId : ''
        if (!sessionId || !taskId) return textResult('bg_logs requires a taskId.')
        const record = manager.get(sessionId, taskId)
        if (!record) return textResult(`Unknown background task: ${taskId}`)
        const maxBytes = typeof params?.maxBytes === 'number' ? params.maxBytes : undefined
        const tail = manager.readOutput(sessionId, taskId, maxBytes)
        if (!tail.output) return textResult(`Task ${taskId} has no output yet (${record.status}).`)
        const truncated = tail.truncated ? `\n[truncated: showing last ${tail.output.length} of ${tail.total_bytes} bytes]` : ''
        return textResult(`Task ${taskId} (${record.status}) log tail:${truncated}\n${tail.output}`)
      },
    })

    pi.registerTool({
      name: 'bg_kill',
      label: 'Background Kill',
      description: 'Stop a running background task. You are notified when it terminates.',
      parameters: BG_KILL_PARAMETERS,
      execute: async (_toolCallId: string, params: any, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: any) => {
        sessionId = ctx?.sessionManager?.getSessionId?.() ?? sessionId
        const taskId = typeof params?.taskId === 'string' ? params.taskId : ''
        if (!sessionId || !taskId) return textResult('bg_kill requires a taskId.')
        const record = manager.get(sessionId, taskId)
        if (!record) return textResult(`Unknown background task: ${taskId}`)
        if (record.status !== 'running') return textResult(`Task ${taskId} is already ${record.status}.`)
        manager.stop(sessionId, taskId, 'stopped by agent')
        return textResult(`Stopped background task ${taskId}.`)
      },
    })
  }
}
