import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { resolveMoaSpaceDir } from '../services/chat/moa-space'

let octopusHome: string
const prevHome = process.env.OCTOPUS_HOME
const tmpDirs: string[] = []

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function makeDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE cabins (id TEXT PRIMARY KEY, path TEXT NOT NULL, deleted_at TEXT);
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, path TEXT NOT NULL);
  `)
  return db
}

beforeAll(() => {
  octopusHome = tmp('moa-home-')
  process.env.OCTOPUS_HOME = octopusHome
})

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

afterAll(() => {
  if (prevHome === undefined) delete process.env.OCTOPUS_HOME
  else process.env.OCTOPUS_HOME = prevHome
})

describe('resolveMoaSpaceDir', () => {
  it('prefers the cabin path when the session belongs to a cabin', () => {
    const db = makeDb()
    const cabinPath = tmp('moa-cabin-')
    db.prepare('INSERT INTO cabins (id, path) VALUES (?, ?)').run('c1', cabinPath)

    const res = resolveMoaSpaceDir({
      db,
      session: { cabin_id: 'c1', cwd: '/not/used' },
      thread: null,
    })
    expect(res.kind).toBe('cabin')
    expect(res.dir).toBe(cabinPath)
    expect(res.fallback).toBe(false)
    expect(fs.existsSync(path.join(cabinPath, '.octopus', 'moa', 'runs'))).toBe(true)
  })

  it('uses task home next', () => {
    const taskHome = tmp('moa-task-')
    const res = resolveMoaSpaceDir({
      db: makeDb(),
      session: { cwd: '/not/used' },
      thread: { task: { taskHome } },
    })
    expect(res.kind).toBe('task')
    expect(res.dir).toBe(taskHome)
  })

  it('falls back to the workspace', () => {
    const db = makeDb()
    const wsPath = tmp('moa-ws-')
    db.prepare('INSERT INTO workspaces (id, path) VALUES (?, ?)').run('w1', wsPath)
    const res = resolveMoaSpaceDir({ db, session: { workspace_id: 'w1' }, thread: null })
    expect(res.kind).toBe('workspace')
    expect(res.dir).toBe(wsPath)
  })

  it('uses session.cwd for free chats', () => {
    const cwd = tmp('moa-cwd-')
    const res = resolveMoaSpaceDir({ db: makeDb(), session: { cwd }, thread: null })
    expect(res.kind).toBe('cwd')
    expect(res.dir).toBe(cwd)
  })

  it('falls back to the agent dir with fallback=true when nothing else is writable', () => {
    const res = resolveMoaSpaceDir({
      db: makeDb(),
      session: { cwd: '/dev/null/not-a-dir' },
      thread: null,
    })
    expect(res.kind).toBe('agent')
    expect(res.fallback).toBe(true)
    expect(res.dir).toBe(path.join(octopusHome, 'agent'))
  })
})
