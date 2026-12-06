// packages/server/src/services/chat/moa-space.ts
//
// MoA run 目录跟随「发起会话所属的空间」，这样清理空间时产物一起被清掉，
// 不会留下孤儿目录。
//
// 优先级：作战舱 → 任务 home → 工作区 → session.cwd → agent 目录。
// 每一步都实测可写（真的把 `.octopus/moa/runs` 建出来），不可写就落到下一个。

import fs from 'fs'
import os from 'os'
import path from 'path'
import type Database from 'better-sqlite3'
import { getAgentDir } from '../agent/paths'

export type MoaSpaceKind = 'cabin' | 'task' | 'workspace' | 'cwd' | 'agent'

export interface MoaSpaceResolution {
  dir: string
  kind: MoaSpaceKind
  /** true = 原空间不可写，回退到 agent 目录。 */
  fallback: boolean
}

function expandHome(p: string): string {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2))
  return p
}

function probeWritable(absDir: string): boolean {
  try {
    fs.mkdirSync(path.join(absDir, '.octopus', 'moa', 'runs'), { recursive: true })
    fs.accessSync(absDir, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

export function resolveMoaSpaceDir(input: {
  db: Database.Database
  session: { cabin_id?: string | null; workspace_id?: string | null; cwd?: string | null }
  thread: { task: { taskHome: string } } | null
}): MoaSpaceResolution {
  const candidates: Array<{ dir: string | null; kind: MoaSpaceKind }> = []

  if (input.session.cabin_id) {
    let cabinPath: string | null = null
    try {
      const row = input.db.prepare(
        'SELECT path FROM cabins WHERE id = ? AND deleted_at IS NULL',
      ).get(input.session.cabin_id) as { path?: string } | undefined
      cabinPath = row?.path ?? null
    } catch {
      // 老 DB / cabins 表缺失 —— 落到下一个候选
    }
    candidates.push({ dir: cabinPath, kind: 'cabin' })
  }

  if (input.thread) {
    candidates.push({ dir: input.thread.task.taskHome, kind: 'task' })
  }

  if (input.session.workspace_id) {
    let wsPath: string | null = null
    try {
      const row = input.db.prepare(
        'SELECT path FROM workspaces WHERE id = ?',
      ).get(input.session.workspace_id) as { path?: string } | undefined
      wsPath = row?.path ?? null
    } catch {
      // workspaces 表缺失 —— 落到下一个候选
    }
    candidates.push({ dir: wsPath, kind: 'workspace' })
  }

  if (input.session.cwd) {
    candidates.push({ dir: input.session.cwd, kind: 'cwd' })
  }

  candidates.push({ dir: getAgentDir(), kind: 'agent' })

  for (const c of candidates) {
    if (!c.dir) continue
    let abs: string
    try {
      abs = path.resolve(expandHome(c.dir))
    } catch {
      continue
    }
    if (probeWritable(abs)) {
      return { dir: abs, kind: c.kind, fallback: c.kind === 'agent' }
    }
  }

  // 连 agent 目录都写不进去：仍然返回它，让 moa_run 给出明确错误，而不是在
  // 路由层 500。
  return { dir: path.resolve(getAgentDir()), kind: 'agent', fallback: true }
}
