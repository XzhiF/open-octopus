// 目录统一后的总量护栏（2026-12-07 内存分析落地）。
//
// 背景：统一到 Yjs 之后，旧的「depth≤14 / 20000 文件」扫描护栏没了 —— 一个超大
// 目录会被整棵装进 doc（实测 45k 节点 ≈ 58MB 堆，且每个客户端再一份）。这里钉住
// 两道闸的语义：
//   1. 节点达上限 → 停止新增节点（结构不全，nodesTruncated）；
//   2. 内容超预算 → 结构照装，后续文件不装 content（contentTruncated）；
//   3. 两者互不干扰：预算超了不该少节点，节点满了自然也不装内容。

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as Y from 'yjs'
import { populateFromDisk } from '../services/yjs'

let root = ''

function writeTree(spec: Record<string, string>): void {
  for (const [rel, content] of Object.entries(spec)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, 'utf-8')
  }
}

/** 数一下 doc 里的节点（目录 + 文件）。 */
function countNodes(tree: Y.Map<unknown>): number {
  let n = 0
  const walk = (m: Y.Map<unknown>): void => {
    for (const v of m.values()) {
      if (!(v instanceof Y.Map)) continue
      n += 1
      if (!v.has('size') && !v.has('extension')) walk(v)
    }
  }
  walk(tree)
  return n
}

/** 数一下真正装了 content 的文件数。 */
function countWithContent(tree: Y.Map<unknown>): number {
  let n = 0
  const walk = (m: Y.Map<unknown>): void => {
    for (const v of m.values()) {
      if (!(v instanceof Y.Map)) continue
      if (v.has('size') || v.has('extension')) {
        if (v.get('content') instanceof Y.Text) n += 1
        continue
      }
      walk(v)
    }
  }
  walk(tree)
  return n
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'octopus-yjs-budget-'))
})

afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

describe('populateFromDisk · 总量护栏', () => {
  it('节点达上限：停止新增，结构不全并报 nodesTruncated', () => {
    // 5 个目录 × 每个 5 个文件 = 30 节点
    writeTree({
      'd1/a.txt': 'a', 'd1/b.txt': 'b', 'd1/c.txt': 'c', 'd1/d.txt': 'd', 'd1/e.txt': 'e',
      'd2/a.txt': 'a', 'd2/b.txt': 'b', 'd2/c.txt': 'c', 'd2/d.txt': 'd', 'd2/e.txt': 'e',
      'd3/a.txt': 'a', 'd3/b.txt': 'b', 'd3/c.txt': 'c', 'd3/d.txt': 'd', 'd3/e.txt': 'e',
      'd4/a.txt': 'a', 'd4/b.txt': 'b', 'd4/c.txt': 'c', 'd4/d.txt': 'd', 'd4/e.txt': 'e',
      'd5/a.txt': 'a', 'd5/b.txt': 'b', 'd5/c.txt': 'c', 'd5/d.txt': 'd', 'd5/e.txt': 'e',
    })
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    const stats = populateFromDisk(root, tree, { maxNodes: 10 })
    expect(stats.nodesTruncated).toBe(true)
    expect(stats.nodes).toBeGreaterThanOrEqual(10)
    // 装进去的节点数与上报一致（不是「报了截断却装全」）
    expect(countNodes(tree)).toBe(stats.nodes)
    expect(countNodes(tree)).toBeLessThan(30)
  })

  it('内容超预算：结构照装全，只有部分文件带 content', () => {
    const body = 'x'.repeat(1000)
    writeTree({
      'a.txt': body, 'b.txt': body, 'c.txt': body, 'd.txt': body, 'e.txt': body,
    })
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    // 预算 2.5KB → 只装得下 2 个
    const stats = populateFromDisk(root, tree, { includeContent: true, contentBudget: 2500 })
    expect(stats.contentTruncated).toBe(true)
    expect(stats.nodesTruncated).toBe(false)
    // 结构一个不少
    expect(countNodes(tree)).toBe(5)
    expect(countWithContent(tree)).toBe(2)
    expect(stats.contentBytes).toBeLessThanOrEqual(2500)
  })

  it('structure 模式：不装内容，也不该报 contentTruncated', () => {
    writeTree({ 'a.txt': 'x'.repeat(1000), 'b.txt': 'x'.repeat(1000) })
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    const stats = populateFromDisk(root, tree, { includeContent: false, contentBudget: 100 })
    expect(stats.contentTruncated).toBe(false)
    expect(stats.contentBytes).toBe(0)
    expect(countWithContent(tree)).toBe(0)
    expect(countNodes(tree)).toBe(2)
  })

  it('预算够：全部装，不报截断', () => {
    writeTree({ 'a.txt': 'hello', 'b.txt': 'world' })
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    const stats = populateFromDisk(root, tree, { includeContent: true, contentBudget: 1024 })
    expect(stats.contentTruncated).toBe(false)
    expect(stats.nodesTruncated).toBe(false)
    expect(countWithContent(tree)).toBe(2)
  })

  it('重目录 / dot 目录不入户（护栏与剪枝同一口径，别把 node_modules 算进预算）', () => {
    writeTree({
      'src/a.ts': 'export {}',
      'node_modules/pkg/index.js': 'x'.repeat(5000),
      '.git/config': 'x'.repeat(5000),
      '.cache/big.bin': 'x'.repeat(5000),
    })
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    const stats = populateFromDisk(root, tree, { includeContent: true })
    expect(stats.nodes).toBe(2) // src/ + src/a.ts
    expect(stats.contentBytes).toBeLessThan(100)
  })
})
