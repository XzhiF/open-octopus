'use client'

// v20（design 29 §6 detail 文件页签）：task home 目录树查阅（只读）。
//
// 2026-12-07 目录统一·收口：数据源也从 REST（GET /:id/home-tree 磁盘直扫）换成
// Yjs（scope `task:<id>`）—— 与 classic 目录窗 / 全舱目录窗 / 项目面共用同一套
// 取数链路：chokidar 增量直推、不再每次进页签就全扫一次。渲染（buildTree /
// TreeRows）与只读口径不变；内容仍只读（task home 不在可写根列表里）。

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { getHomeContent } from '@/lib/tasks-api'
import { readTreeFileText, useYjsTree } from './use-yjs-tree'

interface TreeNode {
  name: string
  path: string
  type: 'dir' | 'file'
  bytes: number
  children: TreeNode[]
}

export type { TreeNode }

export function buildTree(entries: readonly { path: string; type: 'dir' | 'file'; bytes: number }[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', type: 'dir', bytes: 0, children: [] }
  const dirs = new Map<string, TreeNode>([['', root]])
  const ensureDir = (path: string): TreeNode => {
    const hit = dirs.get(path)
    if (hit) return hit
    const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    const parent = ensureDir(parentPath)
    const node: TreeNode = {
      name: path.slice(parentPath ? parentPath.length + 1 : 0),
      path,
      type: 'dir',
      bytes: 0,
      children: [],
    }
    dirs.set(path, node)
    parent.children.push(node)
    return node
  }
  for (const entry of entries) {
    if (entry.type === 'dir') {
      ensureDir(entry.path.replace(/\/$/, ''))
      continue
    }
    const parentPath = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : ''
    const parent = ensureDir(parentPath)
    parent.children.push({
      name: entry.path.slice(parentPath ? parentPath.length + 1 : 0),
      path: entry.path,
      type: 'file',
      bytes: entry.bytes,
      children: [],
    })
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
    for (const node of nodes) sort(node.children)
  }
  sort(root.children)
  return root.children
}

/** 默认展开：.scratch 链 + issues 链的祖先目录（design 29 §6）。 */
/** task home 树节点：与 RepoTreeEntry 同口径（path / type / bytes），
 *  mtime 只有旧 REST 路径会给 —— Yjs 侧不带，组件也不用它。 */
type HomeEntry = { path: string; type: 'dir' | 'file'; bytes: number }

function defaultOpen(entries: readonly HomeEntry[]): Set<string> {
  const open = new Set<string>()
  for (const entry of entries) {
    if (!/(^|\/)(\.scratch|issues)(\/|$)/.test(entry.path)) continue
    const parts = entry.path.replace(/\/$/, '').split('/')
    for (let i = 1; i < parts.length; i += 1) open.add(parts.slice(0, i).join('/'))
  }
  return open
}

export function ancestorsOf(path: string): string[] {
  const parts = path.split('/')
  const out: string[] = []
  for (let i = 1; i < parts.length; i += 1) out.push(parts.slice(0, i).join('/'))
  return out
}

export function TreeRows({
  nodes,
  depth,
  open,
  onToggle,
  sel,
  onSelect,
  keep,
  badges,
  onNodeContextMenu,
}: {
  nodes: TreeNode[]
  depth: number
  open: ReadonlySet<string>
  onToggle(path: string): void
  sel: string | null
  onSelect(path: string): void
  keep: ReadonlySet<string> | null
  /** path → 徽标文案（ws 面板：被改文件 = 作战 short）。 */
  badges?: ReadonlyMap<string, string>
  /** 2026-12-03：节点右键（目录窗用它开「新建 / 重命名 / 删除」）。不传则无菜单。 */
  onNodeContextMenu?: (event: ReactMouseEvent<HTMLElement>, node: TreeNode) => void
}) {
  return (
    <>
      {nodes.map((node) => {
        if (keep && !keep.has(node.path)) return null
        const isOpen = open.has(node.path) || !!keep
        if (node.type === 'dir') {
          return (
            <div key={node.path}>
              <button
                type="button"
                className="ck12-tree-row is-dir"
                style={{ paddingLeft: 8 + depth * 12 }}
                aria-expanded={isOpen}
                onClick={() => onToggle(node.path)}
                onContextMenu={(event) => onNodeContextMenu?.(event, node)}
              >
                <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                <span className="ck12-tree-name">{node.name}/</span>
              </button>
              {isOpen && (
                <TreeRows
                  nodes={node.children}
                  depth={depth + 1}
                  open={open}
                  onToggle={onToggle}
                  sel={sel}
                  onSelect={onSelect}
                  keep={keep}
                  badges={badges}
                  onNodeContextMenu={onNodeContextMenu}
                />
              )}
            </div>
          )
        }
        const tag = badges?.get(node.path)
          ?? (node.name === 'spec.md' ? 'spec' : /(^|\/)issues\/\d+/.test(node.path) ? '票' : null)
        return (
          <button
            key={node.path}
            type="button"
            className={`ck12-tree-row${sel === node.path ? ' is-on' : ''}`}
            style={{ paddingLeft: 8 + depth * 12 + 12 }}
            data-testid={`cockpit-tree-file-${node.path}`}
            onClick={() => onSelect(node.path)}
            onContextMenu={(event) => onNodeContextMenu?.(event, node)}
          >
            <span className="ck12-tree-name">{node.name}</span>
            {tag && <i className="ck12-tree-tag">{tag}</i>}
            {/* 目录扫描默认不取每文件字节（2026-11-24）；0 = 未取，不显示 0b 噪音。 */}
            {node.bytes > 0 && (
              <span className="ck12-tree-bytes">{node.bytes > 1024 ? `${Math.round(node.bytes / 1024)}k` : `${node.bytes}b`}</span>
            )}
          </button>
        )
      })}
    </>
  )
}

export function CockpitJobFiles({ taskId }: { taskId: string | null }) {
  const scan = useYjsTree({ taskId, enabled: !!taskId })
  const entries: readonly HomeEntry[] | null = scan.entries
  const dir = scan.dir
  const error = scan.error
  const loading = scan.loading
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [sel, setSel] = useState<string | null>(null)
  const [content, setContent] = useState<string | null>(null)
  const [contentErr, setContentErr] = useState<string | null>(null)
  const [q, setQ] = useState('')

  // 首次载入 / 换任务（generation+1）才重置展开与选中；增量推送不动。
  const initGenRef = useRef(0)
  useEffect(() => {
    if (scan.generation === 0 || !scan.entries) return
    if (initGenRef.current === scan.generation) return
    initGenRef.current = scan.generation
    setOpen(defaultOpen(scan.entries))
    setSel(null)
    setContent(null)
    setContentErr(null)
    setQ('')
  }, [scan.generation, scan.entries])

  // 换任务时先清空（不能拿上一个 task 的树当新任务的）。
  useEffect(() => {
    initGenRef.current = 0
    setOpen(new Set())
    setSel(null)
    setContent(null)
    setContentErr(null)
    setQ('')
  }, [taskId])

  const { reload } = scan
  const load = useCallback(() => {
    // 兜底重拉（↻）：常态靠 chokidar 增量，这里只处理「漏事件」。
    reload({ fresh: true })
  }, [reload])

  const tree = useMemo(() => buildTree(entries ?? []), [entries])

  const keep = useMemo(() => {
    const query = q.trim().toLowerCase()
    if (!query || !entries) return null
    const set = new Set<string>()
    for (const entry of entries) {
      if (entry.type !== 'file' || !entry.path.toLowerCase().includes(query)) continue
      set.add(entry.path)
      for (const ancestor of ancestorsOf(entry.path)) set.add(ancestor)
    }
    return set
  }, [q, entries])

  const select = useCallback((path: string) => {
    if (!taskId) return
    setSel(path)
    setContent(null)
    setContentErr(null)
    // 与其它三处同一策略：可写根读 doc，只读根（task home 就是）回落 REST。
    readTreeFileText(
      { doc: scan.doc, writable: scan.writable },
      path,
      () => getHomeContent(taskId, path),
    )
      .then((text) => setContent(text))
      .catch((err: unknown) => setContentErr(err instanceof Error ? err.message : '读取失败'))
  }, [taskId, scan.doc, scan.writable])

  if (!taskId) {
    return <div className="ck12-files-empty">只有任务类作业有 task home 目录树</div>
  }

  return (
    <div className="ck12-files" data-testid="cockpit-job-files-tree">
      <div className="ck12-files-h">
        <span className="ck12-files-dir" title={dir}>{dir || 'task home'}</span>
        <input
          className="ck12-files-q"
          value={q}
          placeholder="筛文件（自动展开匹配链）"
          aria-label="筛选 task home 文件"
          onChange={(event) => setQ(event.target.value)}
        />
        <button type="button" className="ck12-files-re" title="重扫磁盘" onClick={load}>↻</button>
      </div>
      <div className="ck12-files-b">
        <div className="ck12-files-tree" role="tree" aria-label="task home 目录树">
          {loading && <div className="ck12-files-empty">扫磁盘…</div>}
          {error && <div className="ck12-files-empty is-err">{error}</div>}
          {!loading && !error && entries && entries.length === 0 && (
            <div className="ck12-files-empty">home 还空着 · 作者落盘后这里会出现</div>
          )}
          {!loading && !error && keep && keep.size === 0 && (
            <div className="ck12-files-empty">没有匹配「{q}」的文件</div>
          )}
          {!loading && !error && (
            <TreeRows
              nodes={tree}
              depth={0}
              open={open}
              onToggle={(path) => setOpen((prev) => {
                const next = new Set(prev)
                if (next.has(path)) next.delete(path)
                else next.add(path)
                return next
              })}
              sel={sel}
              onSelect={select}
              keep={keep}
            />
          )}
        </div>
        <div className="ck12-files-preview">
          {sel ? (
            <>
              <div className="ck12-files-ph">
                <b>{sel}</b>
                <span>只读 · home-content</span>
              </div>
              {contentErr && <div className="ck12-files-empty is-err">{contentErr}</div>}
              {!contentErr && content == null && <div className="ck12-files-empty">读文件…</div>}
              {!contentErr && content != null && <pre className="ck12-files-pre">{content}</pre>}
            </>
          ) : (
            <div className="ck12-files-empty">点一个文件看内容（spec / issues / round-report…）</div>
          )}
        </div>
      </div>
    </div>
  )
}
