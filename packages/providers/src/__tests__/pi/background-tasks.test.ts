import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BackgroundTaskManager, toTaskInfo } from '../../pi/background-tasks'
import { createBackgroundTasksExtension } from '../../pi/extensions/background-tasks-tool'

function waitForEnded(manager: BackgroundTaskManager, taskId: string, timeoutMs = 15000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`task ${taskId} did not finish in ${timeoutMs}ms`)), timeoutMs)
    const onEnded = (event: any) => {
      if (event?.task?.id !== taskId) return
      clearTimeout(timer)
      manager.off('ended', onEnded)
      resolve(event.task)
    }
    manager.on('ended', onEnded)
  })
}

describe('BackgroundTaskManager', () => {
  let cwd: string
  let manager: BackgroundTaskManager

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'octo-bg-'))
    manager = new BackgroundTaskManager()
  })

  afterEach(() => {
    manager.dispose()
    try { fs.rmSync(cwd, { recursive: true, force: true }) } catch { /* windows lock */ }
  })

  it('runs a command to completion and captures output', async () => {
    const record = manager.start({ cwd, sessionId: 's1', command: 'node -e "console.log(\'hello-bg\')"', name: 'greet' })
    expect(record.status).toBe('running')
    expect(manager.hasRunning('s1')).toBe(true)

    const ended = await waitForEnded(manager, record.id)
    expect(ended.status).toBe('completed')
    expect(ended.exitCode).toBe(0)
    expect(manager.hasRunning('s1')).toBe(false)

    const tail = manager.readOutput('s1', record.id)
    expect(tail.output).toContain('hello-bg')
    expect(manager.get('other-session', record.id)).toBeUndefined()
  })

  it('marks non-zero exits as failed', async () => {
    const record = manager.start({ cwd, sessionId: 's1', command: 'node -e "process.exit(3)"' })
    const ended = await waitForEnded(manager, record.id)
    expect(ended.status).toBe('failed')
    expect(ended.exitCode).toBe(3)
  })

  it('stops a running task', async () => {
    const record = manager.start({ cwd, sessionId: 's1', command: 'node -e "setTimeout(()=>{},60000)"', name: 'long' })
    expect(manager.hasRunning('s1')).toBe(true)

    const endedPromise = waitForEnded(manager, record.id)
    expect(manager.stop('s1', record.id, 'test stop')).toBe(true)
    const ended = await endedPromise
    expect(ended.status).toBe('stopped')
    expect(manager.hasRunning('s1')).toBe(false)
  })

  it('makes the log tail plain text: ANSI colors stripped, CRLF → LF', () => {
    const esc = String.fromCharCode(27)
    const record = manager.start({ cwd, sessionId: 's1', command: 'node -e "0"' })
    fs.appendFileSync(record.outputPath, `${esc}[32mok${esc}[0m\r\nline2\r\n`)
    const tail = manager.readOutput('s1', record.id)
    expect(tail.output).toContain('ok\nline2\n')
    expect(tail.output.includes(esc)).toBe(false)
    expect(tail.output.includes('\r')).toBe(false)
    manager.stop('s1', record.id)
  })

  it('maps records to the host BackgroundTaskInfo shape', () => {
    const record = manager.start({ cwd, sessionId: 's1', command: 'node -e "0"', name: 'builder' })
    const info = toTaskInfo(record)
    expect(info.id).toBe(record.id)
    expect(info.description).toBe('builder: node -e "0"')
    expect(info.taskType).toBe('background_bash')
    manager.stop('s1', record.id)
  })

  it('restores persisted task records after a restart', async () => {
    const record = manager.start({ cwd, sessionId: 's1', command: 'node -e "console.log(1)"' })
    await waitForEnded(manager, record.id)

    const revived = new BackgroundTaskManager()
    revived.restoreFromCwd(cwd)
    const restored = revived.get('s1', record.id)
    expect(restored?.status).toBe('completed')
    expect(restored?.restored).toBe(true)
    expect(revived.list('s1')).toHaveLength(1)

    // Second restore must not duplicate the record.
    revived.restoreFromCwd(cwd)
    expect(revived.list('s1')).toHaveLength(1)
    revived.dispose()
  })

  it('closes a restored running record whose process is gone', () => {
    const dir = path.join(cwd, '.pi', 'bg-tasks', 's1')
    fs.mkdirSync(dir, { recursive: true })
    const ghost = {
      id: 'deadbeef',
      sessionId: 's1',
      name: 'ghost',
      command: 'echo ghost',
      status: 'running',
      pid: 999999,
      startedAt: Date.now(),
      outputPath: path.join(dir, 'deadbeef.log'),
    }
    fs.writeFileSync(path.join(dir, 'deadbeef.json'), JSON.stringify(ghost))

    manager.restoreFromCwd(cwd)
    const restored = manager.get('s1', 'deadbeef')
    expect(restored?.status).toBe('stopped')
    expect(restored?.restored).toBe(true)
    expect(restored?.summary).toContain('restarted')
  })
})

describe('background task tools', () => {
  it('registers bg_run/status/logs/kill and wakes the model on completion', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'octo-bg-ext-'))
    const manager = new BackgroundTaskManager()
    const tools = new Map<string, any>()
    const sent: any[] = []

    const factory = createBackgroundTasksExtension(manager)
    ;(factory as any)({
      registerTool: (tool: any) => tools.set(tool.name, tool),
      sendMessage: (message: any, options: any) => sent.push({ message, options }),
      events: { on() {}, emit() {} },
    })

    expect([...tools.keys()].sort()).toEqual(['bg_kill', 'bg_logs', 'bg_run', 'bg_status'])

    const ctx = {
      cwd,
      sessionManager: { getSessionId: () => 'sess-1' },
    }
    const started = await tools.get('bg_run').execute('call-1', { command: 'node -e "console.log(42)"', name: 'answer' }, undefined, undefined, ctx)
    const text = started.content[0].text as string
    const taskId = /Started background task ([0-9a-f]+)/.exec(text)?.[1]
    expect(taskId).toBeTruthy()

    await waitForEnded(manager, taskId!)
    await new Promise((resolve) => setTimeout(resolve, 50))

    const wake = sent.find((entry) => entry.message?.customType === 'octopus-background-task')
    expect(wake).toBeTruthy()
    expect(wake.options).toEqual({ triggerTurn: true })
    expect(wake.message.content).toContain('<status>completed</status>')

    const status = await tools.get('bg_status').execute('call-2', {}, undefined, undefined, ctx)
    expect(status.content[0].text).toContain(taskId)

    const logs = await tools.get('bg_logs').execute('call-3', { taskId }, undefined, undefined, ctx)
    expect(logs.content[0].text).toContain('42')

    manager.dispose()
    try { fs.rmSync(cwd, { recursive: true, force: true }) } catch { /* windows lock */ }
  })
})
