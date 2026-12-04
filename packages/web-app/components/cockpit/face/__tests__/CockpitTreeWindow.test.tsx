// 项目页签 + 目录树窗口（v21 六轮）：
//   · 项目页签一行一个项目（名称 / 分支 / 完整路径 / 只读），只列本作战项目；
//   · 点行 → 在 dossier 之上弹目录树窗口：chips 只列本作战项目、左树筛选 + 独立滚动、
//     右内容独立滚动；完整路径以根路径为准；Esc 先收树窗。
//
// 2026-12-03 目录统一：数据源改成 Yjs（use-yjs-tree），这里 mock 掉数据层，
// 渲染逻辑与上面这些交互断言保持原样；另外钉住两点：
//   · 全舱目录不再走 HTTP 全量扫描（getRepoTree / getCabinTree 不该被调用）；
//   · 可写根（writable）不再走 HTTP 读内容，改用 doc 里的 Y.Text。

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import * as Y from 'yjs'

vi.mock('@/lib/server-config', () => ({ getServerUrl: () => 'http://localhost:3001' }))
vi.mock('@/lib/cabin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/cabin-api')>()
  return {
    ...actual,
    fetchCabinRepos: vi.fn(),
    getRepoTree: vi.fn(),
    getRepoFile: vi.fn(),
    getCabinTree: vi.fn(),
    getCabinFile: vi.fn(),
    cabinRawUrl: vi.fn(),
  }
})

// Monaco 不进 jsdom：编辑器换成可点占位，getYText 用真实语义的最小实现。
vi.mock('@/components/workspace/text-editor-tab', () => ({
  TextEditorTab: () => null,
  getYText: (doc: Y.Doc, filePath: string) => {
    const segs = filePath.replace(/^\//, '').split('/')
    let current: Y.Map<unknown> = doc.getMap('fileTree')
    for (let i = 0; i < segs.length - 1; i += 1) {
      const next = current.get(segs[i])
      if (!(next instanceof Y.Map)) return null
      current = next as Y.Map<unknown>
    }
    const node = current.get(segs[segs.length - 1])
    if (!(node instanceof Y.Map)) return null
    const text = node.get('content')
    return text instanceof Y.Text ? text : null
  },
}))

vi.mock('@/lib/tree-api', () => ({
  createTreeEntry: vi.fn(),
  deleteTreeEntry: vi.fn(),
  renameTreeEntry: vi.fn(),
  refreshTree: vi.fn(),
  saveTreeFile: vi.fn(),
}))

const mockTree = vi.hoisted(() => {
  const repoTree = (name: string) => ({
    dir: `D:/ws/cabin/projects/${name}`,
    entries: [
      { path: 'src/', type: 'dir' as const, bytes: 0 },
      { path: 'src/reconcile.ts', type: 'file' as const, bytes: 1204 },
      { path: 'README.md', type: 'file' as const, bytes: 30 },
    ],
  })
  const cabinTree = {
    dir: 'D:/ws/cabin',
    entries: [
      { path: 'docs/', type: 'dir' as const, bytes: 0 },
      { path: 'docs/接口约定.md', type: 'file' as const, bytes: 46 },
      { path: 'docs/架构总览.png', type: 'file' as const, bytes: 999 },
      { path: 'projects/', type: 'dir' as const, bytes: 0 },
      { path: 'projects/ledger/', type: 'dir' as const, bytes: 0 },
      { path: 'projects/ledger/src.ts', type: 'file' as const, bytes: 10 },
      { path: 'cabin.md', type: 'file' as const, bytes: 18 },
    ],
  }
  return { writable: false, doc: null as Y.Doc | null, repoTree, cabinTree }
})

vi.mock('../use-yjs-tree', () => ({
  useYjsTree: ({
    cabinId, repoName, enabled = true,
  }: { cabinId: string; repoName: string | null; enabled?: boolean }) => {
    const base = {
      truncated: false, truncReason: null, maxDepth: null, loading: false, error: null,
      generation: 1, reload: () => {}, connected: true, synced: true,
    }
    if (!enabled) {
      return { ...base, entries: null, dir: '', writable: false, mode: 'structure', scope: '', roomKey: null, doc: null }
    }
    const fixture = repoName ? mockTree.repoTree(repoName) : mockTree.cabinTree
    return {
      ...base,
      ...fixture,
      writable: mockTree.writable,
      mode: mockTree.writable ? 'full' : 'structure',
      scope: repoName ? `cabin:${cabinId}:repo:${repoName}` : `cabin:${cabinId}`,
      roomKey: 'tree:mock',
      doc: mockTree.doc,
    }
  },
}))

import {
  fetchCabinRepos, getCabinFile, getCabinTree, getRepoFile, getRepoTree, cabinRawUrl,
  type CabinRepoEntry,
} from '@/lib/cabin-api'
import { createTreeEntry, deleteTreeEntry, renameTreeEntry } from '@/lib/tree-api'
import { CockpitStateProvider } from '../../state/CockpitStateProvider'
import { CockpitLayerStack } from '../../state/CockpitLayerStack'
import { invalidateCabinProjects } from '../../projects/use-cabin-projects'
import { CockpitTreeContext, type CockpitTreeScope } from '../tree-window'
import { CockpitJobProject } from '../CockpitJobProject'
import { CockpitTreeWindow } from '../CockpitTreeWindow'

function repo(over: Partial<CabinRepoEntry> & { key: string; name: string }): CabinRepoEntry {
  return {
    source: 'org',
    org: 'XzhiF',
    group: 'XzhiF',
    repoName: over.name,
    main_path: `D:/repos/${over.name}`,
    local_path: null,
    external: false,
    mainline_branch: 'main',
    worktree_path: `D:/ws/cabin/projects/${over.name}`,
    branch: `feat/${over.name}`,
    worktrees: [],
    git: { branch: `feat/${over.name}`, detached: false, commit: 'a91f3c2' },
    ...over,
  }
}

const REPOS: CabinRepoEntry[] = [
  repo({ key: 'org:XzhiF/ledger', name: 'ledger', git: { branch: 'fix/reconcile', detached: false, commit: 'a91f3c2' } }),
  repo({ key: 'org:XzhiF/risk', name: 'risk' }),
  repo({ key: 'org:XzhiF/stray', name: 'stray' }),
]

const SCOPE: CockpitTreeScope = {
  cabinId: 'c1',
  projects: ['org:XzhiF/ledger', 'risk'],
  active: 'org:XzhiF/ledger',
}

function Wrap({ children }: { children: ReactNode }) {
  return (
    <CockpitStateProvider entryCabinId="c1">
      <CockpitLayerStack>{children}</CockpitLayerStack>
    </CockpitStateProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  invalidateCabinProjects('c1')
  mockTree.writable = false
  mockTree.doc = null
  vi.mocked(fetchCabinRepos).mockResolvedValue(REPOS)
  vi.mocked(getRepoTree).mockImplementation(async (_id: string, name: string) => ({
    dir: `D:/ws/cabin/projects/${name}`,
    entries: [
      { path: 'src/', type: 'dir', bytes: 0 },
      { path: 'src/reconcile.ts', type: 'file', bytes: 1204 },
      { path: 'README.md', type: 'file', bytes: 30 },
    ],
  }))
  vi.mocked(getRepoFile).mockResolvedValue({ path: 'src/reconcile.ts', content: 'export const reconcile = 1' })
  vi.mocked(getCabinTree).mockResolvedValue({
    dir: 'D:/ws/cabin',
    entries: [
      { path: 'docs/', type: 'dir', bytes: 0 },
      { path: 'docs/接口约定.md', type: 'file', bytes: 46 },
      { path: 'docs/架构总览.png', type: 'file', bytes: 999 },
      { path: 'projects/', type: 'dir', bytes: 0 },
      { path: 'projects/ledger/', type: 'dir', bytes: 0 },
      { path: 'projects/ledger/src.ts', type: 'file', bytes: 10 },
      { path: 'cabin.md', type: 'file', bytes: 18 },
    ],
  })
  vi.mocked(getCabinFile).mockImplementation(async (_id: string, relPath: string) => ({
    path: relPath,
    content: relPath === 'cabin.md' ? '# 本舱\n\n- 只读\n' : '# 接口约定\n\n## 退款\n- 幂等\n',
  }))
  vi.mocked(cabinRawUrl).mockImplementation((_id: string, relPath: string) => `http://raw/${relPath}`)
})

describe('CockpitJobProject · 项目页签', () => {
  it('一行一个项目，只列本作战项目，给完整路径 + 分支，点行把 scope 交给树窗', async () => {
    const open = vi.fn()
    render(
      <Wrap>
        <CockpitTreeContext.Provider value={{ open }}>
          <CockpitJobProject cabinId="c1" projects={SCOPE.projects} branch={null} />
        </CockpitTreeContext.Provider>
      </Wrap>,
    )

    const row = await screen.findByTestId('cabin-job-project-row-ledger')
    expect(row.textContent).toContain('fix/reconcile')
    expect(row.textContent).toContain('D:/ws/cabin/projects/ledger')
    expect(row.textContent).toContain('只读')
    // scope 只有两个项目 —— 舱籍里多出来的 stray 不上页签。
    expect(screen.getByTestId('cabin-job-project-row-risk')).toBeInTheDocument()
    expect(screen.queryByTestId('cabin-job-project-row-stray')).toBeNull()

    fireEvent.click(row)
    expect(open).toHaveBeenCalledWith({
      cabinId: 'c1',
      projects: ['org:XzhiF/ledger', 'risk'],
      active: 'org:XzhiF/ledger',
    })
  })
})

describe('CockpitTreeWindow · 目录树窗口', () => {
  it('头部给分支与完整路径；chips 只列本作战项目；左树筛选 + 点文件看内容', async () => {
    const onClose = vi.fn()
    render(
      <Wrap>
        <CockpitTreeWindow scope={SCOPE} onClose={onClose} />
      </Wrap>,
    )

    await screen.findByText('reconcile.ts')
    // 2026-12-03：数据源 = Yjs —— 不再走 HTTP 全量扫描。
    expect(getRepoTree).not.toHaveBeenCalled()
    const head = screen.getByTestId('cockpit-treewin-head')
    expect(head.textContent).toContain('目录树 · ledger')
    expect(head.textContent).toContain('fix/reconcile')
    expect(head.textContent).toContain('D:/ws/cabin/projects/ledger')

    // chips：只有本作战的两个项目。
    const chips = screen.getByTestId('cockpit-treewin-chips')
    expect(chips.querySelectorAll('button')).toHaveLength(2)
    expect(chips.textContent).not.toContain('stray')

    // 树与预览（完整路径以接口 dir 为准）。
    expect(await screen.findByText('reconcile.ts')).toBeInTheDocument()
    expect(screen.getByTestId('cockpit-treewin-dir').textContent).toBe('D:/ws/cabin/projects/ledger')

    fireEvent.click(screen.getByText('reconcile.ts'))
    await waitFor(() => expect(getRepoFile).toHaveBeenCalledWith('c1', 'ledger', 'src/reconcile.ts'))
    expect(await screen.findByText('export const reconcile = 1')).toBeInTheDocument()

    // 筛选：只留匹配文件（自动展开祖先链）。
    fireEvent.change(screen.getByLabelText('筛选工作树文件'), { target: { value: 'readme' } })
    await waitFor(() => expect(screen.queryByText('reconcile.ts')).toBeNull())
    expect(screen.getByText('README.md')).toBeInTheDocument()
  })

  it('切 chip → 换项目的树；Esc 只收树窗', async () => {
    const onClose = vi.fn()
    render(
      <Wrap>
        <CockpitTreeWindow scope={SCOPE} onClose={onClose} />
      </Wrap>,
    )

    await screen.findByText('reconcile.ts')
    fireEvent.click(screen.getByTestId('cockpit-treewin-chip-risk'))
    await waitFor(() => expect(screen.getByTestId('cockpit-treewin-head').textContent).toContain('目录树 · risk'))
    expect(getRepoTree).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('⛶ 全屏 / 还原（dossier 同一套六角钮）', async () => {
    const onClose = vi.fn()
    render(
      <Wrap>
        <CockpitTreeWindow scope={SCOPE} onClose={onClose} />
      </Wrap>,
    )
    const win = screen.getByTestId('cockpit-treewin')
    await screen.findByText('reconcile.ts')
    expect(win.getAttribute('data-maximized')).toBeNull()
    fireEvent.click(screen.getByTestId('cockpit-dossier-max'))
    expect(win.getAttribute('data-maximized')).toBe('1')
    fireEvent.click(screen.getByTestId('cockpit-dossier-max'))
    expect(win.getAttribute('data-maximized')).toBeNull()
  })
})

// ── v22 九轮：右栏「目录」= 本舱 cwd 只读树 + 多标签查看器（不编辑） ──
const CABIN_SCOPE: CockpitTreeScope = { cabinId: 'c1', projects: [], active: '', mode: 'cabin' }

describe('CockpitTreeWindow · 本舱目录（cabin 模式）', () => {
  it('cwd 绝对路径常显；默认开 cabin.md 并按 Markdown 渲染；不出 chips/分支', async () => {
    render(
      <Wrap>
        <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
      </Wrap>,
    )

    await waitFor(() => expect(screen.getByTestId('cockpit-cabin-cwd').textContent).toContain('D:/ws/cabin'))
    expect(getCabinTree).not.toHaveBeenCalled()
    const head = screen.getByTestId('cockpit-treewin-head')
    expect(head.textContent).toContain('本舱目录')
    expect(head.textContent).toContain('D:/ws/cabin')
    expect(screen.queryByTestId('cockpit-treewin-chips')).toBeNull()

    // 默认标签 = cabin.md；md 渲染成标题 + 列表。
    expect(await screen.findByRole('heading', { level: 1, name: '本舱' })).toBeInTheDocument()
    expect(screen.getByRole('list').textContent).toContain('只读')
    expect(screen.getAllByRole('tab')).toHaveLength(1)
  })

  it('点文件开新标签（Markdown 渲染）；✕ 关标签回落到相邻；图片走 /raw', async () => {
    render(
      <Wrap>
        <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
      </Wrap>,
    )
    await screen.findByRole('heading', { level: 1, name: '本舱' })

    fireEvent.click(screen.getByText('接口约定.md'))
    await waitFor(() => expect(getCabinFile).toHaveBeenCalledWith('c1', 'docs/接口约定.md'))
    expect(await screen.findByRole('heading', { level: 2, name: '退款' })).toBeInTheDocument()
    expect(screen.getAllByRole('tab')).toHaveLength(2)

    fireEvent.click(screen.getByText('架构总览.png'))
    const img = await screen.findByAltText('docs/架构总览.png')
    expect(img.getAttribute('src')).toBe('http://raw/docs/架构总览.png')
    expect(getCabinFile).not.toHaveBeenCalledWith('c1', 'docs/架构总览.png')
    expect(screen.getAllByRole('tab')).toHaveLength(3)

    fireEvent.click(screen.getByLabelText('关闭 架构总览.png'))
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2))
    expect(screen.queryByAltText('docs/架构总览.png')).toBeNull()
    // 关闭活动标签 → 回落到相邻（接口约定.md）。
    expect(await screen.findByRole('heading', { level: 2, name: '退款' })).toBeInTheDocument()
  })

  it('全展 / 全收 + 深层筛选（自动展开祖先链）', async () => {
    render(
      <Wrap>
        <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
      </Wrap>,
    )
    await screen.findByRole('heading', { level: 1, name: '本舱' })
    const treeBox = screen.getByRole('tree', { name: '本舱目录树' })

    // 默认只展开顶层目录：projects/ledger/src.ts 还收着。
    expect(treeBox.textContent).toContain('projects/')
    expect(treeBox.textContent).not.toContain('src.ts')

    fireEvent.click(screen.getByLabelText('全部展开'))
    expect(treeBox.textContent).toContain('src.ts')
    fireEvent.click(screen.getByLabelText('全部收起'))
    await waitFor(() => expect(screen.getByRole('tree', { name: '本舱目录树' }).textContent).not.toContain('src.ts'))

    fireEvent.change(screen.getByLabelText('筛选本舱文件'), { target: { value: 'src.ts' } })
    await waitFor(() => expect(screen.getByRole('tree', { name: '本舱目录树' }).textContent).toContain('src.ts'))
    expect(screen.getByRole('tree', { name: '本舱目录树' }).textContent).not.toContain('cabin.md')
  })
})

// 2026-12-03 目录统一 · 可写根
describe('CockpitTreeWindow · 可写根（doc 内容 + 编辑器）', () => {
  it('可写：内容取 doc 的 Y.Text，标签头显示「可编辑」，不再走 HTTP 读文件', async () => {
    const doc = new Y.Doc()
    const tree = doc.getMap('fileTree')
    // 默认标签是根上的 cabin.md（与 entries 夹具同构）。
    const md = new Y.Map()
    const text = new Y.Text()
    text.insert(0, '# 本舱\n\n- 可编辑\n')
    md.set('content', text)
    md.set('size', 18)
    tree.set('cabin.md', md)

    mockTree.writable = true
    mockTree.doc = doc

    render(
      <Wrap>
        <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
      </Wrap>,
    )

    // 默认标签 = cabin.md；正文来自 Y.Text（不是 /file 接口）。
    expect(await screen.findByRole('heading', { level: 1, name: '本舱' })).toBeInTheDocument()
    expect(getCabinFile).not.toHaveBeenCalled()
    expect(getCabinTree).not.toHaveBeenCalled()

    // 可写性来自服务端解析（scan.writable），直接反映在标签头。
    expect(screen.getByText('本舱 · 可编辑')).toBeInTheDocument()
    expect(screen.getByTestId('cockpit-treewin-head').textContent).toContain('可编辑')
  })
})

// 2026-12-03 用户：标签右键快捷操作（关闭当前 / 其他 / 左侧 / 右侧 / 全部）
describe('CockpitTreeWindow · 标签右键菜单', () => {
  const tabOf = (p: string) => screen.getByTestId(`cockpit-cabin-tab-${p}`)
  const openThree = async () => {
    await screen.findByRole('heading', { level: 1, name: '本舱' })
    fireEvent.click(screen.getByText('接口约定.md'))
    await screen.findByRole('heading', { level: 2, name: '退款' })
    fireEvent.click(screen.getByText('架构总览.png'))
    await screen.findByAltText('docs/架构总览.png')
  }

  it('右键 → 关闭其他：只留被点的那个', async () => {
    render(
      <Wrap>
        <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
      </Wrap>,
    )
    await openThree()
    expect(screen.getAllByRole('tab')).toHaveLength(3)

    fireEvent.contextMenu(tabOf('docs/接口约定.md'))
    expect(screen.getByTestId('cockpit-cabin-tab-menu')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭其他' }))

    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1))
    expect(screen.getByTestId('cockpit-cabin-tab-docs/接口约定.md')).toBeInTheDocument()
    expect(screen.queryByTestId('cockpit-cabin-tab-menu')).toBeNull()
  })

  it('关闭左侧 / 右侧 / 全部：按位置裁切，活动标签回落到邻位', async () => {
    render(
      <Wrap>
        <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
      </Wrap>,
    )
    await openThree()

    // 关闭左侧（右键中间那个）→ cabin.md 被裁掉
    fireEvent.contextMenu(tabOf('docs/接口约定.md'))
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭左侧' }))
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2))
    expect(screen.queryByTestId('cockpit-cabin-tab-cabin.md')).toBeNull()

    // 关闭右侧（右键第一个）→ 后边的被裁掉，只剩它
    fireEvent.contextMenu(tabOf('docs/接口约定.md'))
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭右侧' }))
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1))
    expect(screen.getByTestId('cockpit-cabin-tab-docs/接口约定.md')).toBeInTheDocument()

    // 关闭全部 → 空态文案
    fireEvent.contextMenu(tabOf('docs/接口约定.md'))
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭全部' }))
    await waitFor(() => expect(screen.queryAllByRole('tab')).toHaveLength(0))
    expect(screen.getByText('没有打开的标签 · 点左边文件')).toBeInTheDocument()
  })

  it('只有 1 个标签时「关闭其他」禁用；第一个标签「关闭左侧」禁用', async () => {
    render(
      <Wrap>
        <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
      </Wrap>,
    )
    await screen.findByRole('heading', { level: 1, name: '本舱' })

    fireEvent.contextMenu(tabOf('cabin.md'))
    expect(screen.getByRole('menuitem', { name: '关闭其他' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: '关闭左侧' })).toBeDisabled()
    // 只有一个标签时它同时也是最后一个 → 关闭右侧 也禁用
    expect(screen.getByRole('menuitem', { name: '关闭右侧' })).toBeDisabled()
  })

  it('点窗外关掉菜单（不关标签）', async () => {
    render(
      <Wrap>
        <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
      </Wrap>,
    )
    await screen.findByRole('heading', { level: 1, name: '本舱' })
    fireEvent.contextMenu(tabOf('cabin.md'))
    expect(screen.getByTestId('cockpit-cabin-tab-menu')).toBeInTheDocument()

    fireEvent.mouseDown(document.body)
    await waitFor(() => expect(screen.queryByTestId('cockpit-cabin-tab-menu')).toBeNull())
    expect(screen.getAllByRole('tab')).toHaveLength(1)
  })
})

// 2026-12-03 用户：左树节点右键（新建 / 重命名 / 删除）
describe('CockpitTreeWindow · 节点右键', () => {
  const openCabin = () => render(
    <Wrap>
      <CockpitTreeWindow scope={CABIN_SCOPE} onClose={vi.fn()} />
    </Wrap>,
  )
  const dirRow = () => screen.getByText('docs/').closest('button') as HTMLElement

  it('只读根：右键只有「只读目录」灰项，没有写操作', async () => {
    openCabin()
    await screen.findByRole('heading', { level: 1, name: '本舱' })

    fireEvent.contextMenu(dirRow())
    const menu = screen.getByTestId('cockpit-tree-node-menu')
    expect(menu.textContent).toContain('只读目录')
    expect(screen.queryByRole('menuitem', { name: '新建文件' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '重命名' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '删除' })).toBeNull()
  })

  it('可写根：目录右键 → 新建文件，建在该目录下', async () => {
    mockTree.writable = true
    openCabin()
    await screen.findByRole('heading', { level: 1, name: '本舱' })

    fireEvent.contextMenu(dirRow())
    fireEvent.click(screen.getByRole('menuitem', { name: '新建文件' }))

    const input = screen.getByTestId('cockpit-tree-node-prompt-input') as HTMLInputElement
    expect(input.value).toBe('')
    fireEvent.change(input, { target: { value: 'new.md' } })
    fireEvent.click(screen.getByTestId('cockpit-tree-node-prompt-ok'))

    await waitFor(() =>
      expect(createTreeEntry).toHaveBeenCalledWith('cabin:c1', { path: 'docs/new.md', type: 'file', content: '' }),
    )
    await waitFor(() => expect(screen.queryByTestId('cockpit-tree-node-prompt')).toBeNull())
  })

  it('可写根：根级目录右键 → 新建文件夹，路径不带前缀', async () => {
    mockTree.writable = true
    openCabin()
    await screen.findByRole('heading', { level: 1, name: '本舱' })

    fireEvent.contextMenu(dirRow())
    fireEvent.click(screen.getByRole('menuitem', { name: '新建文件夹' }))
    fireEvent.change(screen.getByTestId('cockpit-tree-node-prompt-input'), { target: { value: 'notes' } })
    fireEvent.keyDown(screen.getByTestId('cockpit-tree-node-prompt-input'), { key: 'Enter' })

    await waitFor(() =>
      expect(createTreeEntry).toHaveBeenCalledWith('cabin:c1', { path: 'docs/notes', type: 'directory', content: '' }),
    )
  })

  it('可写根：重命名 → 打开着的标签跟着改名', async () => {
    mockTree.writable = true
    vi.mocked(renameTreeEntry).mockResolvedValue({ path: 'docs/接口约定.md', newPath: 'docs/约定.md' })
    openCabin()
    await screen.findByRole('heading', { level: 1, name: '本舱' })

    fireEvent.click(screen.getByText('接口约定.md'))
    await screen.findByRole('heading', { level: 2, name: '退款' })

    fireEvent.contextMenu(screen.getByTestId('cockpit-tree-file-docs/接口约定.md'))
    fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const input = screen.getByTestId('cockpit-tree-node-prompt-input') as HTMLInputElement
    expect(input.value).toBe('接口约定.md') // 预填当前名字

    fireEvent.change(input, { target: { value: '约定.md' } })
    fireEvent.click(screen.getByTestId('cockpit-tree-node-prompt-ok'))

    await waitFor(() =>
      expect(renameTreeEntry).toHaveBeenCalledWith('cabin:c1', 'docs/接口约定.md', '约定.md'),
    )
    await waitFor(() => expect(screen.getByTestId('cockpit-cabin-tab-docs/约定.md')).toBeInTheDocument())
    expect(screen.queryByTestId('cockpit-cabin-tab-docs/接口约定.md')).toBeNull()
  })

  it('可写根：删除要二次确认，删成功后关掉相关标签', async () => {
    mockTree.writable = true
    vi.mocked(deleteTreeEntry).mockResolvedValue({ ok: true, path: 'docs/接口约定.md' })
    openCabin()
    await screen.findByRole('heading', { level: 1, name: '本舱' })

    fireEvent.click(screen.getByText('接口约定.md'))
    await screen.findByRole('heading', { level: 2, name: '退款' })

    fireEvent.contextMenu(screen.getByTestId('cockpit-tree-file-docs/接口约定.md'))
    fireEvent.click(screen.getByRole('menuitem', { name: '删除' }))
    // 确认框（不是直接删）
    expect(screen.getByTestId('cockpit-tree-node-prompt').textContent).toContain('docs/接口约定.md')
    expect(deleteTreeEntry).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('cockpit-tree-node-prompt-ok'))
    await waitFor(() => expect(deleteTreeEntry).toHaveBeenCalledWith('cabin:c1', 'docs/接口约定.md'))
    await waitFor(() => expect(screen.queryByTestId('cockpit-cabin-tab-docs/接口约定.md')).toBeNull())
  })

  it('名字带分隔符直接拒绝，不打接口', async () => {
    mockTree.writable = true
    openCabin()
    await screen.findByRole('heading', { level: 1, name: '本舱' })

    fireEvent.contextMenu(dirRow())
    fireEvent.click(screen.getByRole('menuitem', { name: '新建文件' }))
    fireEvent.change(screen.getByTestId('cockpit-tree-node-prompt-input'), { target: { value: '../etc/passwd' } })
    fireEvent.click(screen.getByTestId('cockpit-tree-node-prompt-ok'))

    await waitFor(() => expect(createTreeEntry).not.toHaveBeenCalled())
  })
})
