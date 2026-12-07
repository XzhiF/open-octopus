'use client'

// 全域目录窗的 Yjs 数据源（2026-12-03 目录统一）
//
// 与 use-tree-scan 的返回值刻意保持同构（entries/dir/loading/error/generation/
// reload/truncated…），这样 CockpitTreeWindow 的渲染逻辑与样式一行不用改，
// 换掉的只是「数据从哪来」：
//   · 旧：GET /tree 全量扫描 + SSE tree_changed 整树重拉 + 30s 兜底轮询
//   · 新：Yjs doc（服务端 chokidar 增量推送；与 classic 目录窗共用同一个 doc）
//
// 每根一个 roomKey —— 与 classic 的 `workspace:<id>` 解析到同一个 rootKey 时为同一份。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Y from 'yjs'
import { useYDoc, useYMap } from '@/lib/yjs-provider'
import { cabinTreeScope, peekTreeScope, taskTreeScope } from '@/lib/tree-scope'
import { refreshTree } from '@/lib/tree-api'
import { getYText } from '@/lib/yjs-tree-content'
import type { RepoTreeEntry } from '@/lib/cabin-api'

export interface UseYjsTreeParams {
  /** 舱 id（cabin / cabin-repo scope）。给了 taskId 时可省。 */
  cabinId?: string
  /** null = 本舱 cwd；否则看该项目的 worktree。 */
  repoName?: string | null
  /** 作业详情「文件」页签：task home 目录（scope `task:<id>`），优先于 cabin/repo。 */
  taskId?: string | null
  /** false = 不请求（项目还没对上舱籍条目 / 还没选中任务）。 */
  enabled?: boolean
}

export interface UseYjsTreeState {
  entries: RepoTreeEntry[] | null
  dir: string
  /** Yjs 不截断（服务端剪枝 + 无深度上限），保留字段是为了不动界面。 */
  truncated: boolean
  truncReason: 'depth' | 'count' | 'content' | null
  maxDepth: number | null
  loading: boolean
  error: string | null
  /** 首次载入 / 换根后 +1；增量推送不变（静默更新，不重置展开）。 */
  generation: number
  reload: (opts?: { fresh?: boolean }) => void
  /** 服务端解析出来的可写性（D1=A：舱 cwd / 工作树可写，main_path 只读）。 */
  writable: boolean
  mode: 'full' | 'structure'
  /** 结构被节点上限截断（服务端 YJS_MAX_NODES）。 */
  nodesTruncated: boolean
  /** 内容超预算（服务端 YJS_CONTENT_BUDGET）：结构全，部分文件无 content。 */
  contentTruncated: boolean
  /** 已装的节点数 / 内容字节（treeMeta 上报，诊断与提示用）。 */
  nodeCount: number
  contentBytes: number
  /** 写 / 建 / 删 / 改名时带上它。 */
  scope: string
  roomKey: string | null
  connected: boolean
  synced: boolean
  doc: Y.Doc | null
}

/** Y.Map 树 → 扁平 entries（与 local-tree 的 entries 同构：目录带尾部 /）。 */
export function flattenTreeMap(map: Y.Map<unknown>): RepoTreeEntry[] {
  const out: RepoTreeEntry[] = []
  const walk = (node: Y.Map<unknown>, prefix: string): void => {
    for (const [name, value] of node.entries()) {
      if (!(value instanceof Y.Map)) continue
      // 文件节点有 size / extension；目录节点两者都没有。
      const isFile = value.has('size') || value.has('extension')
      const path = prefix ? `${prefix}/${name}` : name
      if (isFile) {
        out.push({ path, type: 'file', bytes: Number(value.get('size') ?? 0) })
        continue
      }
      out.push({ path: `${path}/`, type: 'dir', bytes: 0 })
      walk(value, path)
    }
  }
  walk(map, '')
  // 排序只为了「确定性」（默认选中哪个文件 / 全展顺序），**不影响界面上的显示
  // 顺序** —— 树是 buildTree 重建的，那里自己按「目录优先 + localeCompare」排。
  // 所以这里用便宜的字典序：45k 节点下 localeCompare 要 ~20ms，字典序只要 ~10ms
  // （实测），而且不用 locale 排序语义。
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return out
}

/** treeMeta 的原始形状（服务端写，随 doc 同步）。 */
export interface TreeMeta {
  nodesTruncated: boolean
  contentTruncated: boolean
  nodes: number
  contentBytes: number
}

/** treeMeta → 面板用的截断态（纯函数，好测）。 */
export function treeMetaFlags(meta: TreeMeta | null): {
  truncated: boolean
  truncReason: 'count' | 'content' | null
  nodesTruncated: boolean
  contentTruncated: boolean
  nodeCount: number
  contentBytes: number
} {
  const nodesTruncated = !!meta?.nodesTruncated
  const contentTruncated = !!meta?.contentTruncated
  return {
    truncated: nodesTruncated || contentTruncated,
    // 节点触顶优先报（结构不全比「内容没装全」严重）。
    truncReason: nodesTruncated ? 'count' : contentTruncated ? 'content' : null,
    nodesTruncated,
    contentTruncated,
    nodeCount: meta?.nodes ?? 0,
    contentBytes: meta?.contentBytes ?? 0,
  }
}

export function useYjsTree({
  cabinId, repoName = null, taskId = null, enabled = true,
}: UseYjsTreeParams): UseYjsTreeState {
  const scope = !enabled
    ? ''
    : taskId
      ? taskTreeScope(taskId)
      : cabinId
        ? cabinTreeScope(cabinId, repoName)
        : ''
  const { doc, connected, synced, info, error: scopeError, loading: scopeLoading } = useYDoc(scope)
  const { map, version } = useYMap(doc, 'fileTree')
  // 服务端把「装了多少 / 是否截断」写进 treeMeta（2026-12-07 内存护栏），
  // 随 doc 一起同步 —— 不需要另开诊断接口。
  const { map: metaMap, version: metaVersion } = useYMap(doc, 'treeMeta')
  const meta = useMemo<TreeMeta | null>(() => {
    if (!metaMap) return null
    return {
      nodesTruncated: metaMap.get('nodesTruncated') === true,
      contentTruncated: metaMap.get('contentTruncated') === true,
      nodes: Number(metaMap.get('nodes') ?? 0),
      contentBytes: Number(metaMap.get('contentBytes') ?? 0),
    }
    // metaVersion 强迫标量变更（nodes / contentBytes）也重算。
  }, [metaMap, metaVersion])
  const flags = useMemo(() => treeMetaFlags(meta), [meta])

  const flat = useMemo<RepoTreeEntry[] | null>(() => {
    if (!map) return null
    // sync 完成前不当作「空目录」—— 否则首帧会闪一下空态。
    if (!synced && map.size === 0) return null
    return flattenTreeMap(map)
    // version 强迫按 Y.Map 深变更重算（与 classic 同一套）。
  }, [map, version, synced])

  const [generation, setGeneration] = useState(0)
  /** 每个 scope 只在「首帧有数据」时 +1 —— 消费方据此重置展开 / 选中 / 标签页。 */
  const genRef = useRef<string | null>(null)

  useEffect(() => {
    if (!flat) return
    if (genRef.current === scope) return
    genRef.current = scope
    setGeneration((value) => value + 1)
  }, [flat, scope])

  const reload = useCallback(
    (opts?: { fresh?: boolean }) => {
      if (!scope) return
      // 常态不需要重拉：doc 由 chokidar 增量维护。↻ 只兜底「漏事件」。
      if (!opts?.fresh) return
      void refreshTree(scope).catch(() => {
        /* 兜底失败不打扰用户：doc 仍是可用状态 */
      })
    },
    [scope],
  )

  const resolved = info ?? peekTreeScope(scope)

  return {
    entries: flat,
    dir: resolved?.root ?? '',
    truncated: flags.truncated,
    truncReason: flags.truncReason,
    maxDepth: null,
    nodesTruncated: flags.nodesTruncated,
    contentTruncated: flags.contentTruncated,
    nodeCount: flags.nodeCount,
    contentBytes: flags.contentBytes,
    loading: !!scope && (scopeLoading || (!flat && !scopeError)),
    error: scopeError,
    generation,
    reload,
    writable: resolved?.writable ?? false,
    mode: resolved?.mode ?? 'structure',
    scope,
    roomKey: resolved?.rootKey ?? null,
    connected,
    synced,
    doc,
  }
}

/**
 * 截断提示文案（三处目录面板共用）：
 *   · count   —— 节点达上限，结构不全；
 *   · content —— 结构全，但内容超预算，部分文件得点开现读；
 *   · depth   —— 旧 REST 扫描遗留（Yjs 不再产），保留兼容。
 */
export function truncNote(tree: Pick<UseYjsTreeState, 'truncReason' | 'maxDepth' | 'nodeCount' | 'contentBytes'>): string {
  if (tree.truncReason === 'content') {
    const bytes = tree.contentBytes
    // 小预算场景（测试/调优）下 MB 会显示成 0.0 —— 小于 1MB 用 KB。
    const used = bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.round(bytes / 1024)}KB`
    return `内容超出同步预算${bytes > 0 ? `（已同步 ${used}）` : ''} · 部分文件未预载内容，点开时按需读取`
  }
  if (tree.truncReason === 'count') {
    return `节点数超出上限${tree.nodeCount > 0 ? `（已同步 ${tree.nodeCount} 个）` : ''} · 大仓建议在项目里按目录查看`
  }
  return `只显示前 ${tree.maxDepth ?? 14} 层目录`
}

/**
 * 文件内容：与目录窗同一策略（2026-12-07）——
 *   可写根（舱 cwd / 工作树）优先读 doc 里的 Y.Text：与 classic 编辑器同源，
 *   别人正在改的内容也能实时看到；
 *   只读根（项目 main_path，structure 模式）或 doc 里没这个文件 → 回落 REST。
 * 返回值与 getRepoFile / getCabinFile 的 `.content` 同口径（纯文本）。
 */
export async function readTreeFileText(
  tree: Pick<UseYjsTreeState, 'doc' | 'writable'>,
  path: string,
  fallback: () => Promise<{ content: string }>,
): Promise<string> {
  const ytext = tree.doc && tree.writable ? getYText(tree.doc, `/${path}`) : null
  if (ytext) return ytext.toString()
  const res = await fallback()
  return res.content
}
