// 定期对账（2026-12-04）：chokidar 漏事件后 doc 与磁盘漂移的自愈。
//
// 不变量：
//   1. doc 与磁盘一致 → 不重建（别为了对账把整树打散）；
//   2. doc 有幽灵 / 磁盘有新文件 → 重建后消失 / 出现；
//   3. 多人在看（conns > 1）→ 绝不重建；
//   4. 刚扫过 → 不重复扫。

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as Y from 'yjs'
import { populateFromDisk } from '../services/yjs'
import { maybeResyncRoom } from '../routes/yjs-ws'

type Room = Parameters<typeof maybeResyncRoom>[0]

let root = ''
let doc: Y.Doc

const OLD = 60 * 60_000

function makeRoom(conns: number, lastPopulate: number): Room {
  const map = new Map()
  for (let i = 0; i < conns; i += 1) map.set({ readyState: 1 }, new Set())
  return {
    doc,
    awareness: null,
    conns: map,
    scope: 'workspace:test',
    target: {
      scope: 'workspace:test',
      kind: 'workspace',
      root,
      rootKey: 't:test',
      writable: true,
      mode: 'full',
    },
    lastPopulate,
    resyncTimer: null,
  } as unknown as Room
}

const names = (map: Y.Map<unknown>): string[] => [...map.keys()].sort()

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'octo-tree-resync-'))
  fs.mkdirSync(path.join(root, 'docs'))
  fs.writeFileSync(path.join(root, 'docs', 'a.md'), 'a')
  fs.writeFileSync(path.join(root, 'b.md'), 'b')
  doc = new Y.Doc()
  populateFromDisk(root, doc.getMap('fileTree'), { includeContent: true })
})

afterEach(() => {
  doc.destroy()
  try {
    fs.rmSync(root, { recursive: true, force: true })
  } catch {
    // 清理失败不影响断言
  }
})

describe('maybeResyncRoom · 漂移自愈', () => {
  it('一致时不重建（返回 false，doc 原样）', () => {
    const room = makeRoom(1, Date.now() - OLD)
    const tree = doc.getMap('fileTree')
    const before = tree.get('docs')
    expect(maybeResyncRoom(room)).toBe(false)
    // 节点对象没被替换 = 真的没重建
    expect(tree.get('docs')).toBe(before)
  })

  it('doc 有幽灵节点（磁盘已删、chokidar 漏了 unlink）→ 重建后消失', () => {
    fs.rmSync(path.join(root, 'b.md'))
    const tree = doc.getMap('fileTree')
    expect(names(tree)).toContain('b.md')

    const room = makeRoom(1, Date.now() - OLD)
    expect(maybeResyncRoom(room)).toBe(true)
    expect(names(tree)).not.toContain('b.md')
  })

  it('磁盘有新文件（chokidar 漏了 add）→ 重建后出现', () => {
    fs.writeFileSync(path.join(root, 'c.md'), 'c')
    const tree = doc.getMap('fileTree')
    expect(names(tree)).not.toContain('c.md')

    const room = makeRoom(1, Date.now() - OLD)
    expect(maybeResyncRoom(room)).toBe(true)
    expect(names(tree)).toContain('c.md')
  })

  it('多人在看（conns > 1）→ 绝不重建', () => {
    fs.rmSync(path.join(root, 'b.md'))
    const tree = doc.getMap('fileTree')
    const room = makeRoom(2, Date.now() - OLD)
    expect(maybeResyncRoom(room)).toBe(false)
    expect(names(tree)).toContain('b.md') // 幽灵还在，但没被打散
  })

  it('刚扫过（未到周期）→ 不重复扫', () => {
    fs.rmSync(path.join(root, 'b.md'))
    const room = makeRoom(1, Date.now())
    expect(maybeResyncRoom(room)).toBe(false)
  })

  it('没人连（conns = 0）→ 不重建', () => {
    fs.rmSync(path.join(root, 'b.md'))
    const room = makeRoom(0, Date.now() - OLD)
    expect(maybeResyncRoom(room)).toBe(false)
  })

  it('重建后刷新 lastPopulate，避免下一轮又扫', () => {
    fs.rmSync(path.join(root, 'b.md'))
    const room = makeRoom(1, Date.now() - OLD)
    const now = Date.now()
    expect(maybeResyncRoom(room, now)).toBe(true)
    expect(room.lastPopulate).toBe(now)
    // 立刻再来一次：周期未到 → 不扫
    expect(maybeResyncRoom(room, now + 1000)).toBe(false)
  })
})
