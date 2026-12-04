// 目录统一（2026-12-03）：Y.Map 树 → 扁平 entries。
// 这个映射必须与 local-tree 的 entries 同构（目录带尾部 /，文件带 bytes），
// 否则 buildTree / TreeRows 的渲染与筛选会静默走偏。

import { describe, it, expect } from 'vitest'
import * as Y from 'yjs'
import { flattenTreeMap } from '../use-yjs-tree'

function fileMap(size: number, content?: string): Y.Map<unknown> {
  const node = new Y.Map()
  node.set('size', size)
  node.set('extension', 'ts')
  if (content !== undefined) {
    const text = new Y.Text()
    text.insert(0, content)
    node.set('content', text)
  }
  return node
}

describe('flattenTreeMap', () => {
  it('目录带尾部 /，文件带 bytes，嵌套层级被摊平', () => {
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    const src = new Y.Map()
    const deep = new Y.Map()
    src.set('index.ts', fileMap(12, 'export {}'))
    deep.set('x.ts', fileMap(3))
    src.set('deep', deep)
    tree.set('src', src)
    tree.set('README.md', fileMap(30))

    const entries = flattenTreeMap(tree)
    const byPath = new Map(entries.map((e) => [e.path, e]))

    expect([...byPath.keys()].sort()).toEqual([
      'README.md',
      'src/',
      'src/deep/',
      'src/deep/x.ts',
      'src/index.ts',
    ])
    expect(byPath.get('src/')?.type).toBe('dir')
    expect(byPath.get('src/deep/')?.type).toBe('dir')
    expect(byPath.get('src/index.ts')).toEqual({ path: 'src/index.ts', type: 'file', bytes: 12 })
    expect(byPath.get('README.md')?.bytes).toBe(30)
  })

  it('空树 → 空数组（不是 null）', () => {
    const doc = new Y.Doc()
    expect(flattenTreeMap(doc.getMap('fileTree'))).toEqual([])
  })

  it('只有 extension 没有 size 也算文件（Yjs 侧两种写法都出现过）', () => {
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    const node = new Y.Map()
    node.set('extension', 'md')
    tree.set('a.md', node)
    expect(flattenTreeMap(tree)).toEqual([{ path: 'a.md', type: 'file', bytes: 0 }])
  })
})
