// 目录统一（2026-12-03）：Y.Map 树 → 扁平 entries。
// 这个映射必须与 local-tree 的 entries 同构（目录带尾部 /，文件带 bytes），
// 否则 buildTree / TreeRows 的渲染与筛选会静默走偏。

import { describe, it, expect } from 'vitest'
import * as Y from 'yjs'
import { flattenTreeMap, readTreeFileText, treeMetaFlags, truncNote } from '../use-yjs-tree'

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

// 2026-12-07 内容也统一：可写根读 doc 里的 Y.Text（与 classic 编辑器同源），
// 只读根 / doc 里没这个文件才回落 REST。三处只读面板（项目面 / 会话面 /
// 右栏工作区）共用这一个函数。
describe('readTreeFileText', () => {
  function docWithFile(content: string): Y.Doc {
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    const src = new Y.Map()
    src.set('index.ts', fileMap(12, content))
    tree.set('src', src)
    return doc
  }

  it('可写根：直接读 doc，不请求 REST', async () => {
    let called = 0
    const text = await readTreeFileText(
      { doc: docWithFile('export const a = 1'), writable: true },
      'src/index.ts',
      async () => {
        called += 1
        return { content: 'REST' }
      },
    )
    expect(text).toBe('export const a = 1')
    expect(called).toBe(0)
  })

  it('只读根（项目 main_path / structure）：不读 doc，走 REST', async () => {
    const text = await readTreeFileText(
      { doc: docWithFile('doc 里的旧内容'), writable: false },
      'src/index.ts',
      async () => ({ content: 'REST 内容' }),
    )
    expect(text).toBe('REST 内容')
  })

  it('可写根但 doc 里没这个文件：回落 REST（否则会静默变空文件）', async () => {
    const text = await readTreeFileText(
      { doc: docWithFile('x'), writable: true },
      'src/missing.ts',
      async () => ({ content: '来自磁盘' }),
    )
    expect(text).toBe('来自磁盘')
  })

  it('doc 为 null（未连上）：回落 REST', async () => {
    const text = await readTreeFileText(
      { doc: null, writable: true },
      'README.md',
      async () => ({ content: '# hi' }),
    )
    expect(text).toBe('# hi')
  })

  it('REST 抛错时把错误抛给调用方（由面板显错，不静默吞）', async () => {
    await expect(
      readTreeFileText({ doc: null, writable: false }, 'a.ts', async () => {
        throw new Error('读取失败')
      }),
    ).rejects.toThrow('读取失败')
  })
})

// 2026-12-07 内存护栏：服务端把「装了多少 / 是否截断」写进 treeMeta，这里钉住
// 前端怎么读它（节点触顶比内容超预算严重，优先报 count）。
describe('treeMetaFlags', () => {
  it('没有 meta（老 doc / 未同步）→ 不报截断', () => {
    expect(treeMetaFlags(null)).toEqual({
      truncated: false, truncReason: null,
      nodesTruncated: false, contentTruncated: false,
      nodeCount: 0, contentBytes: 0,
    })
  })

  it('节点触顶 → count', () => {
    const flags = treeMetaFlags({ nodesTruncated: true, contentTruncated: false, nodes: 50_000, contentBytes: 0 })
    expect(flags.truncated).toBe(true)
    expect(flags.truncReason).toBe('count')
    expect(flags.nodeCount).toBe(50_000)
  })

  it('内容超预算 → content（结构是全的）', () => {
    const flags = treeMetaFlags({ nodesTruncated: false, contentTruncated: true, nodes: 800, contentBytes: 33_554_432 })
    expect(flags.truncated).toBe(true)
    expect(flags.truncReason).toBe('content')
    expect(flags.nodesTruncated).toBe(false)
  })

  it('两个都触顶 → 报更严重的 count', () => {
    const flags = treeMetaFlags({ nodesTruncated: true, contentTruncated: true, nodes: 50_000, contentBytes: 1 })
    expect(flags.truncReason).toBe('count')
  })
})

describe('truncNote · 面板文案', () => {
  it('count：说清节点数并给出路', () => {
    const note = truncNote({ truncReason: 'count', maxDepth: null, nodeCount: 50_000, contentBytes: 0 })
    expect(note).toContain('节点数超出上限')
    expect(note).toContain('50000')
  })

  it('content：说明按需读取，不把结构说成残缺', () => {
    const note = truncNote({ truncReason: 'content', maxDepth: null, nodeCount: 800, contentBytes: 12 * 1024 * 1024 })
    expect(note).toContain('内容超出同步预算')
    expect(note).toContain('按需读取')
    expect(note).not.toContain('节点')
  })

  it('旧 depth 口径仍能出文案（兼容遗留调用）', () => {
    expect(truncNote({ truncReason: 'depth', maxDepth: 14, nodeCount: 0, contentBytes: 0 })).toContain('14 层')
  })
})
