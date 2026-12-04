'use client'

// 目录树窗口（v21 六轮，原型 #twin / renderTwin）：
//   「项目」页签点一行 → 在本作战 dossier（z 201）之上再弹这个窗口（z 202）。
//   · 只列本作战自己的项目（scope.projects）：任务 = task.project_ids，会话 = project_keys；
//   · 头部直给分支 + 完整路径 + 只读；左树带筛选、独立滚动；右内容独立滚动；
//   · 真数据 = GET /api/cabins/:id/repos/:name/tree|file（ff-only 只读，dir 由服务端给绝对路径）；
//   · Esc（层栈 68，压过 dossier 65）/ ✕ / 关闭 dossier 都会收窗；标题栏可拖、双击全屏。
//
// v22 九轮（右栏「目录」）：scope.mode = 'cabin' —— 根 = 本舱 cwd（一目录一舱），
//   左树（筛选 + 全展/全收），右多标签查看器（代码 / Markdown / JSON / 图片），只读不编辑。
//   数据 = GET /api/cabins/:id/tree|file；图片走 /raw（<img src> 直出）。
//
// 2026-11-24 目录窗优化：数据源换成共用 useTreeScan（服务端 depth≤14 / 20000 文件、
//   异步扫描 + 10s 缓存 + chokidar 增量刷新）。默认只展开顶层目录；换根才重置
//   展开 / 选中 / 标签，静默刷新只换 entries；↻ 手动重扫（fresh=1）。
//
// 2026-12-03 目录统一：数据源再换成 **Yjs**（useYjsTree）——
//   · 与 classic 目录窗按「根路径」共用同一份 doc（classic 改了这里立刻看到）；
//   · 不再有整树重拉 / 30s 轮询，服务端 chokidar 推增量；
//   · 可写根（舱 cwd / 任务工作树）直接开编辑器，保存走 /api/tree/file；
//     只读根（项目 main_path）仍是 <pre> 只读。视觉与交互不变。

import {
  useCallback, useDeferredValue, useEffect, useMemo, useRef, useState,
  type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { toast } from 'sonner'
import { useCabinOptional } from '@/components/cabin/cabin-provider'
import {
  cabinRawUrl, getCabinFile, getRepoFile,
} from '@/lib/cabin-api'
import { cn } from '@/lib/utils'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useFloatingZ } from '@/components/cabin/use-window-z'
import { useCabinProjects } from '../projects/use-cabin-projects'
import { matchRepoEntry, projectNameFromKey } from '../projects/project-model'
import { ancestorsOf, buildTree, TreeRows, type TreeNode } from './CockpitJobFiles'
import { CockpitFaceHead } from './CockpitFaceHead'
import { DossierWindowContext } from './dossier-window'
import type { CockpitTreeScope } from './tree-window'
import { MarkdownView } from '@/components/ui/markdown-view'
import { useYjsTree } from './use-yjs-tree'
import { TextEditorTab, getYText } from '@/components/workspace/text-editor-tab'
import { createTreeEntry, deleteTreeEntry, renameTreeEntry, saveTreeFile } from '@/lib/tree-api'

const TREE_LAYER_ID = 'cockpit-tree-win'
/** 高于 dossier（65）：Esc 先收目录树，再收详情面；低于问答窗 75。 */
const TREE_LAYER_PRIORITY = 68

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico'])

function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

function glyphOf(name: string): string {
  const ext = extOf(name)
  return ext === 'md' ? '📜' : IMAGE_EXT.has(ext) ? '🖼' : '📄'
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

/** 绝对路径 = tree 接口的 dir + 相对路径；分隔符跟随 dir（Windows 反斜杠 / POSIX 正斜杠）。 */
function joinAbs(dir: string, rel: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
  return `${dir.replace(/[\\/]+$/, '')}${sep}${rel.replace(/\//g, sep)}`
}

async function copyToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast(`已复制 · ${text}`)
  } catch {
    toast('复制失败 · 请手动选择路径')
  }
}

/** 桌面壳提供；浏览器里只给提示（不伪装成功）。 */
function revealInExplorer(target: string | null): void {
  if (!target) return
  const desktop = (window as unknown as {
    octopusDesktop?: { revealPath?: (path: string) => unknown }
  }).octopusDesktop
  if (desktop?.revealPath) void desktop.revealPath(target)
  else toast('在资源管理器打开 · 仅桌面端可用')
}

interface TreeGeo {
  x: number
  y: number
  w: number
  h: number
}
/** 原型 state.twinGeo / twinMax：会话内保留，关掉再开仍回上次几何。 */
let savedGeo: TreeGeo | null = null
let savedMax = false

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value))
}

export interface CockpitTreeWindowProps {
  scope: CockpitTreeScope
  onClose: () => void
}

export function CockpitTreeWindow({ scope, onClose }: CockpitTreeWindowProps) {
  const { layer } = useCockpitState()
  const isCabin = scope.mode === 'cabin'
  const { projects: repos } = useCabinProjects(isCabin ? null : scope.cabinId)
  const cabinCtx = useCabinOptional()

  const [active, setActive] = useState(scope.active)
  const repo = matchRepoEntry(repos, active)
  const repoName = repo?.name ?? null
  const cabinName = cabinCtx?.cabin?.name ?? '本舱'
  const label = isCabin ? cabinName : repo?.name ?? projectNameFromKey(active)

  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [sel, setSel] = useState<string | null>(null)
  const [content, setContent] = useState<string | null>(null)
  const [contentErr, setContentErr] = useState<string | null>(null)
  const [q, setQ] = useState('')

  // 本舱目录：多标签 + 每个标签的内容（成功结果缓存，切回来不重读）。
  const [tabs, setTabs] = useState<string[]>([])
  const [tab, setTab] = useState<string | null>(null)
  const [fileState, setFileState] = useState<{ path: string; content: string | null; err: string | null } | null>(null)
  const contentCache = useRef(new Map<string, string>())
  // 保存时的冲突基线：这个文件「打开时磁盘是什么」。不是当前编辑内容。
  const baseCache = useRef(new Map<string, string>())
  /** Markdown 可写根：预览 ↔ 编辑切换。 */
  const [mdEditing, setMdEditing] = useState(false)

  // 2026-12-03：数据源 = Yjs（与 classic 目录窗共用同一份 doc）；返回值与
  // useTreeScan 同构，下面渲染逻辑不用改。
  const scan = useYjsTree({
    cabinId: scope.cabinId,
    repoName: isCabin ? null : repoName,
    enabled: isCabin || !!repoName,
  })
  const entries = scan.entries
  const dir = scan.dir
  const error = scan.error
  const loading = scan.loading
  const deferredQ = useDeferredValue(q)

  const initGenRef = useRef(0)
  useEffect(() => {
    if (scan.generation === 0 || !scan.entries) return
    if (initGenRef.current === scan.generation) return
    initGenRef.current = scan.generation
    setSel(null)
    setContent(null)
    setContentErr(null)
    setFileState(null)
    setQ('')
    contentCache.current.clear()
    const dirs = scan.entries.filter((e) => e.type === 'dir').map((e) => e.path.replace(/\/$/, ''))
    // 2026-11-24：默认只展开顶层目录（大仓不再一屏铺几千行）；「全部展开」留给手动。
    setOpen(new Set(dirs.filter((p) => !p.includes('/'))))
    if (!isCabin) {
      setTabs([])
      setTab(null)
      return
    }
    // 本舱默认文件：cabin.md → 首个 md → 首个文件。
    const files = scan.entries.filter((e) => e.type === 'file').map((e) => e.path)
    const initial = files.find((p) => p === 'cabin.md')
      ?? files.find((p) => /\.md$/i.test(p))
      ?? files[0]
      ?? null
    setTabs(initial ? [initial] : [])
    setTab(initial)
  }, [scan.generation, scan.entries, isCabin])

  const tree = useMemo(() => buildTree(entries ?? []), [entries])

  const keep = useMemo(() => {
    const query = deferredQ.trim().toLowerCase()
    if (!query || !entries) return null
    const set = new Set<string>()
    for (const entry of entries) {
      if (entry.type !== 'file' || !entry.path.toLowerCase().includes(query)) continue
      set.add(entry.path)
      for (const ancestor of ancestorsOf(entry.path)) set.add(ancestor)
    }
    return set
  }, [deferredQ, entries])

  const selectFile = useCallback((path: string) => {
    if (!repoName) return
    setSel(path)
    setContent(null)
    setContentErr(null)
    // 可写工作树：内容在 doc 里，直接读 Y.Text。
    const ytext = scan.doc && scan.writable ? getYText(scan.doc, `/${path}`) : null
    if (ytext) {
      const value = ytext.toString()
      if (!baseCache.current.has(path)) baseCache.current.set(path, value)
      setContent(value)
      return
    }
    getRepoFile(scope.cabinId, repoName, path)
      .then((res) => {
        if (!baseCache.current.has(path)) baseCache.current.set(path, res.content)
        setContent(res.content)
      })
      .catch((err: unknown) => setContentErr(err instanceof Error ? err.message : '读取失败'))
  }, [scope.cabinId, repoName, scan.doc, scan.writable])

  /** 保存（2026-12-03）：可写根走 /api/tree/file；冲突不静默覆盖。 */
  const saveContent = useCallback(
    async (path: string, content: string) => {
      if (!scan.writable || !scan.scope) {
        toast.error('这个目录是只读的')
        return
      }
      try {
        const result = await saveTreeFile(scan.scope, {
          path,
          content,
          originalContent: baseCache.current.get(path),
        })
        if (result.conflict) {
          toast.error('文件已被外部修改，请重新打开后再保存')
          return
        }
        baseCache.current.set(path, content)
        contentCache.current.set(path, content)
        toast.success('已保存')
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '保存失败')
      }
    },
    [scan.scope, scan.writable],
  )

  const openCabinTab = useCallback((path: string) => {
    setTabs((prev) => (prev.includes(path) ? prev : [...prev, path]))
    setTab(path)
  }, [])

  const closeCabinTab = useCallback((path: string) => {
    const index = tabs.indexOf(path)
    if (index < 0) return
    const next = tabs.filter((p) => p !== path)
    setTabs(next)
    if (tab === path) setTab(next[Math.max(0, index - 1)] ?? null)
  }, [tabs, tab])

  // 标签右键菜单（2026-12-03 用户）：关闭当前 / 其他 / 左侧 / 右侧 / 全部。
  // 坐标相对窗框（.ck12-treewin 是 fixed + transform，子元素 absolute 以它为基准）。
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; path: string } | null>(null)
  const tabMenuRef = useRef<HTMLDivElement | null>(null)

  const openTabMenu = useCallback((event: ReactMouseEvent<HTMLElement>, path: string) => {
    event.preventDefault()
    const win = event.currentTarget.closest('.ck12-treewin') as HTMLElement | null
    const rect = win?.getBoundingClientRect()
    // 菜单尺寸估算（132 宽 + 5 项）；靠右边 / 底边的标签要往回收，
    // 否则会被窗框的 overflow:hidden 裁掉。
    const MENU_W = 140
    const MENU_H = 175
    const rawX = event.clientX - (rect?.left ?? 0)
    const rawY = event.clientY - (rect?.top ?? 0)
    const maxX = Math.max(4, (rect?.width ?? MENU_W + 8) - MENU_W - 4)
    const maxY = Math.max(4, (rect?.height ?? MENU_H + 8) - MENU_H - 4)
    setTabMenu({
      x: Math.max(4, Math.min(rawX, maxX)),
      y: Math.max(4, Math.min(rawY, maxY)),
      path,
    })
    // 右键的同时把该标签切到前台：后续「关闭其他」的心智模型才一致。
    setTab(path)
  }, [])

  /** 批量关标签：保留区段由 mode 决定；活动标签被关掉时回落到邻位。 */
  const closeCabinTabs = useCallback((mode: 'self' | 'others' | 'left' | 'right' | 'all', path: string) => {
    const index = tabs.indexOf(path)
    if (index < 0) return
    const next =
      mode === 'all' ? []
        : mode === 'self' ? tabs.filter((p) => p !== path)
          : mode === 'others' ? [path]
            : mode === 'left' ? tabs.slice(index)
              : tabs.slice(0, index + 1)
    setTabs(next)
    setTab((prev) => (prev && next.includes(prev) ? prev : next[Math.max(0, Math.min(index, next.length - 1))] ?? null))
    setTabMenu(null)
  }, [tabs])

  // 菜单打开期间：Esc 先收菜单（优先级高于树窗本身），点窗外 / 失焦也收。
  useEffect(() => {
    if (!tabMenu) return
    return layer.register('cockpit-tree-tabmenu', TREE_LAYER_PRIORITY + 1, () => setTabMenu(null))
  }, [layer, tabMenu])

  useEffect(() => {
    if (!tabMenu) return
    const onDown = (event: MouseEvent) => {
      if (tabMenuRef.current?.contains(event.target as Node)) return
      setTabMenu(null)
    }
    const onBlur = () => setTabMenu(null)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [tabMenu])

  // ── 节点右键（2026-12-03 用户）：新建文件 / 新建文件夹 / 重命名 / 删除 ──
  // 写操作一律走 /api/tree（磁盘是唯一真相），成功后靠 chokidar 回灌 doc，
  // 不手改 Y.Map —— 否则会跟 watcher 的事件打架。
  type NodePrompt =
    | { mode: 'file'; parent: string; value: string }
    | { mode: 'dir'; parent: string; value: string }
    | { mode: 'rename'; node: TreeNode; value: string }
    | { mode: 'delete'; node: TreeNode; value: string }

  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; node: TreeNode } | null>(null)
  const nodeMenuRef = useRef<HTMLDivElement | null>(null)
  const [nodePrompt, setNodePrompt] = useState<NodePrompt | null>(null)
  const [nodeBusy, setNodeBusy] = useState(false)

  const openNodeMenu = useCallback((event: ReactMouseEvent<HTMLElement>, node: TreeNode) => {
    event.preventDefault()
    const win = event.currentTarget.closest('.ck12-treewin') as HTMLElement | null
    const rect = win?.getBoundingClientRect()
    const MENU_W = 150
    const MENU_H = 220
    const rawX = event.clientX - (rect?.left ?? 0)
    const rawY = event.clientY - (rect?.top ?? 0)
    const maxX = Math.max(4, (rect?.width ?? MENU_W + 8) - MENU_W - 4)
    const maxY = Math.max(4, (rect?.height ?? MENU_H + 8) - MENU_H - 4)
    setNodeMenu({ x: Math.max(4, Math.min(rawX, maxX)), y: Math.max(4, Math.min(rawY, maxY)), node })
    // 右键目录顺手把它展开：新建完就能看到新节点。
    if (node.type === 'dir') setOpen((prev) => new Set(prev).add(node.path))
  }, [])

  const openNodePrompt = useCallback((next: NodePrompt) => {
    setNodeMenu(null)
    setNodePrompt(next)
  }, [])

  const submitNodePrompt = useCallback(async () => {
    if (!nodePrompt || nodeBusy) return
    if (!scan.writable || !scan.scope) {
      toast.error('这个目录是只读的')
      return
    }
    const name = nodePrompt.value.trim()
    if (nodePrompt.mode !== 'delete') {
      if (!name) {
        toast.error('名字不能为空')
        return
      }
      if (/[\\/]/.test(name) || name === '.' || name === '..') {
        toast.error('名字不能带路径分隔符')
        return
      }
    }
    setNodeBusy(true)
    try {
      if (nodePrompt.mode === 'rename') {
        const before = nodePrompt.node.path
        const res = await renameTreeEntry(scan.scope, before, name)
        // 开着的标签跟着改名（目录改名的子路径也一起移）
        const remap = (p: string): string =>
          p === before ? res.newPath : p.startsWith(`${before}/`) ? `${res.newPath}${p.slice(before.length)}` : p
        setTabs((prev) => prev.map(remap))
        setTab((prev) => (prev ? remap(prev) : prev))
        toast.success('已重命名')
      } else if (nodePrompt.mode === 'delete') {
        const target = nodePrompt.node.path
        await deleteTreeEntry(scan.scope, target)
        const prefix = `${target}/`
        setTabs((prev) => prev.filter((p) => p !== target && !p.startsWith(prefix)))
        setTab((prev) => (prev === target || (prev && prev.startsWith(prefix)) ? null : prev))
        toast.success('已删除')
      } else {
        const rel = nodePrompt.parent ? `${nodePrompt.parent}/${name}` : name
        await createTreeEntry(scan.scope, {
          path: rel,
          type: nodePrompt.mode === 'dir' ? 'directory' : 'file',
          content: '',
        })
        if (nodePrompt.parent) {
          setOpen((prev) => new Set(prev).add(nodePrompt.parent))
        }
        toast.success(nodePrompt.mode === 'dir' ? '已新建文件夹' : '已新建文件')
      }
      setNodePrompt(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败')
    } finally {
      setNodeBusy(false)
    }
  }, [nodePrompt, nodeBusy, scan.writable, scan.scope])

  // Esc 优先级：提示框（+2）> 节点菜单（+1）> 树窗（0）
  useEffect(() => {
    if (!nodeMenu) return
    return layer.register('cockpit-tree-nodemenu', TREE_LAYER_PRIORITY + 1, () => setNodeMenu(null))
  }, [layer, nodeMenu])

  useEffect(() => {
    if (!nodePrompt) return
    return layer.register('cockpit-tree-nodeprompt', TREE_LAYER_PRIORITY + 2, () => {
      if (!nodeBusy) setNodePrompt(null)
    })
  }, [layer, nodePrompt, nodeBusy])

  useEffect(() => {
    if (!nodeMenu) return
    const onDown = (event: MouseEvent) => {
      if (nodeMenuRef.current?.contains(event.target as Node)) return
      setNodeMenu(null)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [nodeMenu])

  const expandAll = useCallback(() => {
    setOpen(new Set((entries ?? []).filter((e) => e.type === 'dir').map((e) => e.path.replace(/\/$/, ''))))
  }, [entries])
  const collapseAll = useCallback(() => setOpen(new Set()), [])

  // 换文件时回到预览态（md 的编辑/预览开关不跟着跑到下一个文件）。
  useEffect(() => { setMdEditing(false) }, [tab])

  // 文本标签：按 path 拉内容（成功的进缓存；失败不缓存，切回来可重试）。
  useEffect(() => {
    if (!isCabin || !tab) return
    if (IMAGE_EXT.has(extOf(tab))) return
    const cached = contentCache.current.get(tab)
    if (cached !== undefined) {
      setFileState({ path: tab, content: cached, err: null })
      return
    }
    // 可写根（full 模式）：内容就在 doc 里，直接读 Y.Text，不再走 HTTP。
    const ytext = scan.doc && scan.writable ? getYText(scan.doc, `/${tab}`) : null
    if (ytext) {
      const value = ytext.toString()
      if (!baseCache.current.has(tab)) baseCache.current.set(tab, value)
      setFileState({ path: tab, content: value, err: null })
      return
    }
    let alive = true
    setFileState({ path: tab, content: null, err: null })
    getCabinFile(scope.cabinId, tab)
      .then((res) => {
        if (!alive) return
        contentCache.current.set(tab, res.content)
        if (!baseCache.current.has(tab)) baseCache.current.set(tab, res.content)
        setFileState({ path: tab, content: res.content, err: null })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setFileState({ path: tab, content: null, err: err instanceof Error ? err.message : '读取失败' })
      })
    return () => { alive = false }
  }, [isCabin, tab, scope.cabinId, scan.doc, scan.writable])

  // ── 窗口化：拖标题栏 / 双击或 ⛶ 全屏（与 dossier 同一套 clamp）──────────
  const winRef = useRef<HTMLDivElement | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const [geo, setGeo] = useState<TreeGeo | null>(savedGeo)
  const [maxed, setMaxed] = useState(savedMax)
  const { z, raise } = useFloatingZ()
  const [viewport, setViewport] = useState(() => ({
    w: typeof window === 'undefined' ? 1600 : window.innerWidth,
    h: typeof window === 'undefined' ? 900 : window.innerHeight,
  }))

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => () => { dragCleanupRef.current?.() }, [])

  const toggleMax = useCallback(() => {
    if (!maxed) {
      const el = winRef.current
      if (el) {
        const r = el.getBoundingClientRect()
        const snapshot = {
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.round(r.width),
          h: Math.round(r.height),
        }
        savedGeo = snapshot
        setGeo(snapshot)
      }
      savedMax = true
      setMaxed(true)
    } else {
      savedMax = false
      setMaxed(false)
    }
  }, [maxed])

  const startDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (maxed) return
    const target = event.target as HTMLElement
    if (target.closest('button, textarea, input, select, a, [data-no-drag]')) return
    if (!target.closest('.ck12-dh')) return
    const el = winRef.current
    if (!el) return
    event.preventDefault()
    const r = el.getBoundingClientRect()
    const start = { x: r.left, y: r.top, w: r.width, h: r.height }
    const sx = event.clientX
    const sy = event.clientY
    const move = (ev: PointerEvent) => {
      const next: TreeGeo = {
        x: clamp(start.x + ev.clientX - sx, 4, Math.max(4, window.innerWidth - start.w - 4)),
        y: clamp(start.y + ev.clientY - sy, 52, Math.max(52, window.innerHeight - start.h - 4)),
        w: start.w,
        h: start.h,
      }
      savedGeo = next
      setGeo(next)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      dragCleanupRef.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    dragCleanupRef.current = up
  }, [maxed])

  const onHeaderDoubleClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('button, textarea, input, select, a')) return
    if (!target.closest('.ck12-dh')) return
    toggleMax()
  }, [toggleMax])

  const winApi = useMemo(() => ({ maximized: maxed, toggleMax }), [maxed, toggleMax])

  const panelStyle: CSSProperties | undefined = maxed
    ? {
      left: 5,
      top: 52,
      width: Math.max(420, viewport.w - 10),
      height: Math.max(300, viewport.h - 58),
      transform: 'none',
    }
    : geo
      ? { left: geo.x, top: geo.y, width: geo.w, height: geo.h, transform: 'none' }
      : undefined

  // Esc：层栈 68 —— 先收树窗，dossier 保持不动。
  useEffect(
    () => layer.register(TREE_LAYER_ID, TREE_LAYER_PRIORITY, onClose),
    [layer, onClose],
  )

  // 完整路径：服务端 tree 接口给的绝对路径为准；未加载时退回舱籍读数。
  const path = dir || (isCabin ? null : (repo?.worktree_path ?? repo?.main_path ?? null))
  const branchName = repo?.git?.branch ?? repo?.branch ?? null
  const sub = isCabin
    ? [path, scan.writable ? '可编辑' : '只读'].filter(Boolean).join(' · ')
    : [branchName ? `⎇ ${branchName}` : null, path, scan.writable ? 'worktree · 可编辑' : 'worktree · 只读'].filter(Boolean).join(' · ')
  const headerTitle = isCabin ? `本舱目录 · ${label}` : `目录树 · ${label}`

  const fileCount = useMemo(
    () => (entries ?? []).filter((e) => e.type === 'file').length,
    [entries],
  )

  const renderCabinPreview = (): ReactNode => {
    if (!tab) {
      return (
        <div className="ck12-ckt-empty">
          左边点一个文件，在这里按标签页打开
          <span>{scan.writable ? '可写根直接编辑，⌘S / Ctrl+S 保存' : '只读根：代码 / Markdown / JSON 直接看，图片出预览'}</span>
        </div>
      )
    }
    const abs = path ? joinAbs(path, tab) : tab
    const ext = extOf(tab)
    const isMarkdown = ext === 'md'
    const head = (
      <div className="ck12-ckt-meta">
        <span className="ck12-ckt-path" title={abs}>{abs}</span>
        <button type="button" className="ck12-ckt-ib" onClick={() => void copyToClipboard(abs)}>⧉ 复制路径</button>
        {scan.writable && isMarkdown && (
          <button type="button" className="ck12-ckt-ib" onClick={() => setMdEditing((prev) => !prev)}>
            {mdEditing ? '预览' : '编辑'}
          </button>
        )}
        <span className="ck12-ckt-ro">{scan.writable ? '本舱 · 可编辑' : '本舱 · 只读'}</span>
      </div>
    )
    if (IMAGE_EXT.has(ext)) {
      return (
        <div className="ck12-ckt-view">
          {head}
          <div className="ck12-ckt-imgwrap">
            <img className="ck12-ckt-img" src={cabinRawUrl(scope.cabinId, tab)} alt={tab} />
          </div>
        </div>
      )
    }
    const state = fileState && fileState.path === tab ? fileState : null
    if (!state || (state.content == null && !state.err)) {
      return <div className="ck12-ckt-view">{head}<div className="ck12-ckt-empty">读文件…</div></div>
    }
    if (state.err) {
      return <div className="ck12-ckt-view">{head}<div className="ck12-ckt-empty is-err">{state.err}</div></div>
    }

    // 可写根（full 模式）：直接上编辑器，绑的是 doc 里的 Y.Text ——
    // 与 classic 目录窗同一份内容，保存走 /api/tree/file。
    const editable = scan.writable && scan.doc != null && !IMAGE_EXT.has(ext)
    if (editable && (!isMarkdown || mdEditing)) {
      return (
        <div className="ck12-ckt-view is-editor">
          {head}
          <div className="ck12-ckt-editor">
            <TextEditorTab
              key={tab}
              filePath={`/${tab}`}
              fileName={tab.split('/').pop() ?? tab}
              extension={ext}
              initialContent={state.content ?? ''}
              doc={scan.doc}
              onSave={(filePath, content) =>
                void saveContent(filePath.replace(/^\//, ''), content)
              }
            />
          </div>
        </div>
      )
    }

    const liveContent =
      scan.writable && scan.doc
        ? getYText(scan.doc, `/${tab}`)?.toString() ?? state.content ?? ''
        : state.content ?? ''

    if (isMarkdown) {
      return (
        <div className="ck12-ckt-view">
          {head}
          <div className="ck12-ckt-doc"><MarkdownView src={liveContent} /></div>
        </div>
      )
    }
    const text = ext === 'json' ? prettyJson(liveContent) : liveContent
    return <div className="ck12-ckt-view">{head}<pre className="ck12-ckt-code">{text}</pre></div>
  }

  const treeOpenToggle = (pathKey: string) => setOpen((prev) => {
    const next = new Set(prev)
    if (next.has(pathKey)) next.delete(pathKey)
    else next.add(pathKey)
    return next
  })

  return (
    <div
      ref={winRef}
      className={cn('ck12-treewin', (maxed || geo) && 'is-geo')}
      style={{ ...panelStyle, zIndex: z }}
      data-testid="cockpit-treewin"
      data-mode={isCabin ? 'cabin' : 'repo'}
      data-maximized={maxed ? '1' : undefined}
      onPointerDownCapture={(event) => { raise(); startDrag(event) }}
      onDoubleClick={onHeaderDoubleClick}
    >
      <DossierWindowContext.Provider value={winApi}>
        <CockpitFaceHead
          testId="cockpit-treewin-head"
          closeTestId="cockpit-treewin-close"
          glyph="⌗"
          title={headerTitle}
          sub={sub}
          onClose={onClose}
          closeLabel={isCabin ? '关闭本舱目录' : '关闭目录树'}
        />
      </DossierWindowContext.Provider>

      {isCabin ? (
        <div className="ck12-treewin-b">
          <div className="ck12-ckt-cwd" data-testid="cockpit-cabin-cwd">
            <span className="ck12-ckt-cwd-k">⌂ 本舱 cwd</span>
            <span className="ck12-ckt-cwd-p" title={path ?? undefined}>{path ?? '—'}</span>
            <span className="ck12-ckt-ro">只读</span>
            <button
              type="button"
              className="ck12-ckt-ib"
              disabled={!path}
              title="复制本舱 cwd 绝对路径"
              onClick={() => path && void copyToClipboard(path)}
            >
              ⧉ 复制路径
            </button>
            <button
              type="button"
              className="ck12-ckt-ib"
              disabled={!path}
              title="桌面壳：在资源管理器里打开本舱目录"
              onClick={() => revealInExplorer(path)}
            >
              ▦ 资源管理器
            </button>
          </div>

          <div className="ck12-ckt-body">
            <div className="ck12-ckt-side">
              <div className="ck12-ckt-search">
                <input
                  className="ck12-ckt-input"
                  value={q}
                  placeholder="筛文件…"
                  aria-label="筛选本舱文件"
                  onChange={(event) => setQ(event.target.value)}
                />
                <button type="button" className="ck12-ckt-ib" title="全部展开" aria-label="全部展开" onClick={expandAll}>⊞</button>
                <button type="button" className="ck12-ckt-ib" title="全部收起" aria-label="全部收起" onClick={collapseAll}>⊟</button>
                <button
                  type="button"
                  className="ck12-ckt-ib"
                  title="重扫磁盘"
                  aria-label="重扫本舱目录"
                  data-testid="cockpit-cabin-rescan"
                  onClick={() => scan.reload({ fresh: true })}
                >
                  ↻
                </button>
              </div>
              <div className="ck12-ckt-scope">
                本舱 · {fileCount} 文件
                {scan.truncated && (
                  <span className="ck12-files-trunc">
                    {' · 已截断'}
                    {scan.truncReason === 'depth' ? `（只到 ${scan.maxDepth ?? 14} 层）` : '（文件过多）'}
                  </span>
                )}
              </div>
              <div className="ck12-ckt-scroll" role="tree" aria-label="本舱目录树">
                {!entries && !error && <div className="ck12-files-empty">扫磁盘…</div>}
                {!entries && error && <div className="ck12-files-empty is-err">{error}</div>}
                {!loading && !error && entries && entries.length === 0 && (
                  <div className="ck12-files-empty">本舱目录空着</div>
                )}
                {!loading && !error && keep && keep.size === 0 && (
                  <div className="ck12-files-empty">没有匹配「{q}」的文件</div>
                )}
                {!loading && entries && (
                  <TreeRows
                    nodes={tree}
                    depth={0}
                    open={open}
                    onToggle={treeOpenToggle}
                    sel={tab}
                    onSelect={openCabinTab}
                    keep={keep}
                    onNodeContextMenu={openNodeMenu}
                  />
                )}
              </div>
            </div>

            <div className="ck12-ckt-main">
              <div className="ck12-ckt-tabs" role="tablist" aria-label="打开的文件">
                {tabs.map((p) => {
                  const name = p.split('/').pop() ?? p
                  return (
                    <span
                      key={p}
                      className={`ck12-ckt-tab${tab === p ? ' is-on' : ''}`}
                      role="tab"
                      aria-selected={tab === p}
                      title={p}
                      data-testid={`cockpit-cabin-tab-${p}`}
                      onClick={() => setTab(p)}
                      onContextMenu={(event) => openTabMenu(event, p)}
                    >
                      <span aria-hidden="true">{glyphOf(name)}</span>
                      <span className="ck12-ckt-tab-n">{name}</span>
                      <span
                        className="ck12-ckt-tab-x"
                        role="button"
                        tabIndex={-1}
                        aria-label={`关闭 ${name}`}
                        onClick={(event) => { event.stopPropagation(); closeCabinTab(p) }}
                      >
                        ✕
                      </span>
                    </span>
                  )
                })}
                {tabs.length === 0 && <span className="ck12-ckt-tabs-empty">没有打开的标签 · 点左边文件</span>}
              </div>

              {renderCabinPreview()}
            </div>
              {tabMenu && (
                <div
                  ref={tabMenuRef}
                  className="ck12-ckt-tabmenu"
                  role="menu"
                  data-testid="cockpit-cabin-tab-menu"
                  style={{ left: tabMenu.x, top: tabMenu.y }}
                >
                  <button type="button" role="menuitem" onClick={() => closeCabinTabs('self', tabMenu.path)}>
                    关闭当前
                  </button>
                  <div className="ck12-ckt-tabmenu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={tabs.length <= 1}
                    onClick={() => closeCabinTabs('others', tabMenu.path)}
                  >
                    关闭其他
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={tabs.indexOf(tabMenu.path) <= 0}
                    onClick={() => closeCabinTabs('left', tabMenu.path)}
                  >
                    关闭左侧
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={tabs.indexOf(tabMenu.path) >= tabs.length - 1}
                    onClick={() => closeCabinTabs('right', tabMenu.path)}
                  >
                    关闭右侧
                  </button>
                  <div className="ck12-ckt-tabmenu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="is-danger"
                    disabled={tabs.length === 0}
                    onClick={() => closeCabinTabs('all', tabMenu.path)}
                  >
                    关闭全部
                  </button>
                </div>
              )}

              {nodeMenu && (
                <div
                  ref={nodeMenuRef}
                  className="ck12-ckt-tabmenu ck12-node-menu"
                  role="menu"
                  data-testid="cockpit-tree-node-menu"
                  style={{ left: nodeMenu.x, top: nodeMenu.y }}
                >
                  {!scan.writable && (
                    <button type="button" role="menuitem" disabled>
                      只读目录
                    </button>
                  )}
                  {scan.writable && nodeMenu.node.type === 'dir' && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => openNodePrompt({ mode: 'file', parent: nodeMenu.node.path, value: '' })}
                      >
                        新建文件
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => openNodePrompt({ mode: 'dir', parent: nodeMenu.node.path, value: '' })}
                      >
                        新建文件夹
                      </button>
                      <div className="ck12-ckt-tabmenu-sep" />
                    </>
                  )}
                  {scan.writable && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => openNodePrompt({ mode: 'rename', node: nodeMenu.node, value: nodeMenu.node.name })}
                    >
                      重命名
                    </button>
                  )}
                  {scan.writable && (
                    <button
                      type="button"
                      role="menuitem"
                      className="is-danger"
                      onClick={() => openNodePrompt({ mode: 'delete', node: nodeMenu.node, value: '' })}
                    >
                      删除
                    </button>
                  )}
                  <div className="ck12-ckt-tabmenu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const abs = path ? joinAbs(path, nodeMenu.node.path) : nodeMenu.node.path
                      void copyToClipboard(abs)
                      setNodeMenu(null)
                    }}
                  >
                    复制路径
                  </button>
                </div>
              )}

              {nodePrompt && (
                <div
                  className="ck12-node-prompt-backdrop"
                  data-testid="cockpit-tree-node-prompt"
                  onMouseDown={() => { if (!nodeBusy) setNodePrompt(null) }}
                >
                  <div className="ck12-node-prompt" onMouseDown={(event) => event.stopPropagation()}>
                    <div className="ck12-node-prompt-h">
                      {nodePrompt.mode === 'file' ? '新建文件'
                        : nodePrompt.mode === 'dir' ? '新建文件夹'
                          : nodePrompt.mode === 'rename' ? '重命名'
                            : '删除'}
                      {(nodePrompt.mode === 'file' || nodePrompt.mode === 'dir') && nodePrompt.parent && (
                        <span className="ck12-node-prompt-sub">{nodePrompt.parent}/</span>
                      )}
                    </div>
                    {nodePrompt.mode === 'delete' ? (
                      <div className="ck12-node-prompt-q">
                        删除 <b>{nodePrompt.node.path}</b>？只删空目录，非空会报错。
                      </div>
                    ) : (
                      <input
                        className="ck12-node-prompt-i"
                        data-testid="cockpit-tree-node-prompt-input"
                        autoFocus
                        value={nodePrompt.value}
                        disabled={nodeBusy}
                        placeholder={nodePrompt.mode === 'dir' ? '文件夹名' : nodePrompt.mode === 'rename' ? '新名字' : '文件名（可带扩展名）'}
                        onChange={(event) => {
                          const value = event.target.value
                          setNodePrompt((prev) => (prev ? { ...prev, value } : prev))
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            void submitNodePrompt()
                          }
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            setNodePrompt(null)
                          }
                        }}
                      />
                    )}
                    <div className="ck12-node-prompt-a">
                      <button type="button" onClick={() => setNodePrompt(null)} disabled={nodeBusy}>
                        取消
                      </button>
                      <button
                        type="button"
                        className={nodePrompt.mode === 'delete' ? 'is-danger' : 'is-primary'}
                        data-testid="cockpit-tree-node-prompt-ok"
                        onClick={() => void submitNodePrompt()}
                        disabled={nodeBusy}
                      >
                        {nodePrompt.mode === 'delete' ? '删除' : '确定'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
          </div>
        </div>
      ) : (
        <div className="ck12-treewin-b">
          <div className="ck12-ws-chips" data-testid="cockpit-treewin-chips">
            {scope.projects.map((key) => {
              const name = matchRepoEntry(repos, key)?.name ?? projectNameFromKey(key)
              return (
                <button
                  key={key}
                  type="button"
                  className={`ck12-ws-chip${key === active ? ' is-on' : ''}`}
                  data-testid={`cockpit-treewin-chip-${name}`}
                  onClick={() => setActive(key)}
                >
                  {name}
                </button>
              )
            })}
          </div>

          <div className="ck12-files-h">
            <span className="ck12-files-dir" data-testid="cockpit-treewin-dir" title={path ?? undefined}>
              {path ?? 'worktree'}
            </span>
            <input
              className="ck12-files-q"
              value={q}
              placeholder="筛文件（自动展开匹配链）"
              aria-label="筛选工作树文件"
              onChange={(event) => setQ(event.target.value)}
            />
            <button type="button" className="ck12-files-re" title="全部展开" aria-label="全部展开" onClick={expandAll}>⊞</button>
            <button type="button" className="ck12-files-re" title="全部收起" aria-label="全部收起" onClick={collapseAll}>⊟</button>
            <button
              type="button"
              className="ck12-files-re"
              title="重扫磁盘"
              aria-label="重扫工作树"
              data-testid="cockpit-treewin-rescan"
              onClick={() => scan.reload({ fresh: true })}
            >
              ↻
            </button>
          </div>
          {scan.truncated && (
            <div className="ck12-files-note" data-testid="cockpit-treewin-trunc">
              已截断 · {scan.truncReason === 'depth'
                ? `只显示前 ${scan.maxDepth ?? 14} 层目录`
                : '文件过多，只显示前 20000 个'}
            </div>
          )}

          <div className="ck12-files-b">
            <div className="ck12-files-tree" role="tree" aria-label="工作树目录树">
              {!repoName && <div className="ck12-files-empty">这个项目不在当前舱的关联里</div>}
              {repoName && loading && !entries && <div className="ck12-files-empty">扫磁盘…</div>}
              {repoName && !entries && error && <div className="ck12-files-empty is-err">{error}</div>}
              {repoName && !loading && !error && entries && entries.length === 0 && (
                <div className="ck12-files-empty">工作树空着</div>
              )}
              {repoName && !loading && !error && keep && keep.size === 0 && (
                <div className="ck12-files-empty">没有匹配「{q}」的文件</div>
              )}
              {repoName && !loading && entries && (
                <TreeRows
                  nodes={tree}
                  depth={0}
                  open={open}
                  onToggle={treeOpenToggle}
                  sel={sel}
                  onSelect={selectFile}
                  keep={keep}
                />
              )}
            </div>

            <div className="ck12-files-preview">
              {sel ? (
                <>
                  <div className="ck12-files-ph">
                    <b>{sel}</b>
                    <span>{scan.writable ? '可编辑 · worktree file' : '只读 · worktree file'}</span>
                  </div>
                  {contentErr && <div className="ck12-files-empty is-err">{contentErr}</div>}
                  {!contentErr && content == null && <div className="ck12-files-empty">读文件…</div>}
                  {!contentErr && content != null && scan.writable && scan.doc && !IMAGE_EXT.has(extOf(sel)) && (
                    <div className="ck12-files-editor">
                      <TextEditorTab
                        key={sel}
                        filePath={`/${sel}`}
                        fileName={sel.split('/').pop() ?? sel}
                        extension={extOf(sel)}
                        initialContent={content ?? ''}
                        doc={scan.doc}
                        onSave={(filePath, next) =>
                          void saveContent(filePath.replace(/^\//, ''), next)
                        }
                      />
                    </div>
                  )}
                  {!contentErr && content != null && !(scan.writable && scan.doc && !IMAGE_EXT.has(extOf(sel))) && (
                    <pre className="ck12-files-pre">{content}</pre>
                  )}
                </>
              ) : (
                <div className="ck12-files-empty">
                  {scan.writable ? '点一个文件看内容（可编辑，⌘S 保存到工作树）' : '点一个文件看内容（只读，不改工作树）'}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
