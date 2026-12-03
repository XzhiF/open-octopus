import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'
import { recordUserMessageCheckpoint, forkSessionAt } from '../../pi/pi-sdk-adapter'

// Pi user messages carry no id of their own, so /rewind rides a custom
// `octopus_msg_map` entry (DB message id → Pi entry id). forkSessionAt() then
// branches the persisted session at that entry (createBranchedSession).

const tempDirs: string[] = []
const origAgentDir = process.env.PI_CODING_AGENT_DIR

afterEach(() => {
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
  else process.env.PI_CODING_AGENT_DIR = origAgentDir
  while (tempDirs.length) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

function tempRoot(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'octo-pi-rewind-'))
  tempDirs.push(dir)
  return dir
}

describe('recordUserMessageCheckpoint', () => {
  it('maps the first user message appended after the start count', () => {
    const appended: any[] = []
    const entries = [
      { id: 'old-a', type: 'message', message: { role: 'assistant' } },
      { id: 'u1', type: 'message', message: { role: 'user' } },
      { id: 'a1', type: 'message', message: { role: 'assistant' } },
    ]
    const session = {
      sessionManager: {
        getEntries: () => entries,
        appendCustomEntry: (type: string, data: any) => {
          appended.push({ type, data })
          return 'c1'
        },
      },
    }

    recordUserMessageCheckpoint(session, 'db-1', 1)

    expect(appended).toEqual([
      { type: 'octopus_msg_map', data: { dbId: 'db-1', entryId: 'u1' } },
    ])
  })

  it('does nothing without a DB id or a matching user message', () => {
    const appended: any[] = []
    const session = {
      sessionManager: {
        getEntries: () => [{ id: 'a', type: 'message', message: { role: 'assistant' } }],
        appendCustomEntry: (...args: any[]) => appended.push(args),
      },
    }
    recordUserMessageCheckpoint(session, undefined, 0)
    recordUserMessageCheckpoint(session, 'db-x', 0)
    expect(appended).toHaveLength(0)
  })
})

describe('forkSessionAt', () => {
  it('branches a persisted session at the recorded user message', async () => {
    const root = tempRoot()
    const cwd = path.join(root, 'work')
    mkdirSync(cwd, { recursive: true })
    process.env.PI_CODING_AGENT_DIR = path.join(root, 'pi-agent')

    const pi: any = await import('@earendil-works/pi-coding-agent')
    const sm: any = pi.SessionManager.create(cwd)
    const u1 = sm.appendMessage({ role: 'user', content: 'first', timestamp: Date.now() })
    sm.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'reply' }],
      timestamp: Date.now(),
    })
    sm.appendMessage({ role: 'user', content: 'second', timestamp: Date.now() })
    sm.appendCustomEntry('octopus_msg_map', { dbId: 'db-first', entryId: u1 })
    const sid = sm.getSessionId()

    const forked = await forkSessionAt(cwd, sid, 'db-first')
    expect(forked.sessionId).toBeTruthy()
    expect(forked.sessionId).not.toBe(sid)

    const file = pi.SessionManager.findById(cwd, forked.sessionId)
    expect(file).toBeTruthy()
    const forkedSm: any = pi.SessionManager.open(file)
    const users = forkedSm
      .getEntries()
      .filter((e: any) => e.type === 'message' && e.message?.role === 'user')
    expect(users).toHaveLength(1)
    expect(users[0].message.content).toBe('first')
  }, 30000)

  it('throws when the checkpoint is not in the transcript', async () => {
    const root = tempRoot()
    const cwd = path.join(root, 'work2')
    mkdirSync(cwd, { recursive: true })
    process.env.PI_CODING_AGENT_DIR = path.join(root, 'pi-agent')

    const pi: any = await import('@earendil-works/pi-coding-agent')
    const sm: any = pi.SessionManager.create(cwd)
    sm.appendMessage({ role: 'user', content: 'only', timestamp: Date.now() })
    const sid = sm.getSessionId()

    await expect(forkSessionAt(cwd, sid, 'missing-db-id')).rejects.toThrow()
  })
})
