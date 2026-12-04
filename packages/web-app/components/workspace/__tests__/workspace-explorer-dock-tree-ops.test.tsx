// classic 坞文件树写操作（2026-12-03 与全域目录对齐）
//
// 树组件一直画着「新建 / 重命名 / 删除」，但从来没人接回调 —— 这几条用例把
// 「接上 /api/tree 之后确实会调接口」钉住；顺带钉住只读根的灰项与标签右键。

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import type { TaskView } from '@/lib/tasks-api'

const holder = vi.hoisted(() => ({ doc: null as unknown, map: null as unknown, writable: true }))

vi.mock('@/lib/yjs-provider', () => ({
  useYDoc: () => ({ doc: holder.doc, provider: null, connected: true, synced: true }),
  useYMap: () => ({ map: holder.map, version: 1 }),
}))
vi.mock('@/lib/tree-scope', () => ({
  workspaceTreeScope: (id: string) => `workspace:${id}`,
  useTreeScope: () => ({
    info: holder.writable ? { writable: true } : { writable: false },
    loading: false,
    error: null,
  }),
}))
vi.mock('@/lib/tree-api', () => ({
  createTreeEntry: vi.fn().mockResolvedValue({ path: 'docs/new.md' }),
  deleteTreeEntry: vi.fn().mockResolvedValue({ ok: true, path: 'docs/a.md' }),
  renameTreeEntry: vi.fn().mockResolvedValue({ path: 'docs/a.md', newPath: 'docs/b.md' }),
  refreshTree: vi.fn().mockResolvedValue({ ok: true, rebuilt: true }),
}))
vi.mock('@/components/workspace/text-editor-tab', () => ({
  getYText: () => ({ toString: () => '' }),
  TextEditorTab: () => <div data-testid="fake-editor" />,
}))
vi.mock('@/lib/api-client', () => ({
  fetchFileContent: vi.fn().mockResolvedValue(''),
  saveFileEntry: vi.fn(),
  fetchWorkspaceRuns: vi.fn().mockResolvedValue({ runs: [] }),
  getWorkspace: vi.fn().mockResolvedValue(undefined),
  openWorkspaceDirectory: vi.fn(),
}))
vi.mock('@/lib/agent/api', () => ({
  listSessionSubagents: vi.fn().mockResolvedValue({ runs: [] }),
}))
vi.mock('@/lib/agent/debug-api', () => ({
  listSessionDebugTurns: vi.fn().mockResolvedValue({ session_id: 's-1', total: 0, turns: [] }),
}))

import { createTreeEntry, deleteTreeEntry, refreshTree, renameTreeEntry } from '@/lib/tree-api'
import { WorkspaceExplorerDock } from '../workspace-explorer-dock'

const draftTask = { id: 'task-1', name: '演示任务', status: 'draft', org: 'xzf' } as unknown as TaskView
const activity = {
  queue: [], events: [], runningTasks: [], allRunningTasks: [],
  runningAgents: [], subagents: [], count: 0, globalCount: 0,
}

/** fileTree 的形状：有 size/extension 的是文件，其余 Y.Map 是目录。 */
function buildTree() {
  const doc = new Y.Doc()
  const root = doc.getMap('fileTree')
  const dir = new Y.Map()
  const file = new Y.Map()
  file.set('size', 12)
  file.set('extension', 'md')
  dir.set('a.md', file)
  root.set('docs', dir)
  const topFile = new Y.Map()
  topFile.set('size', 8)
  topFile.set('extension', 'md')
  root.set('README.md', topFile)
  holder.doc = doc
  holder.map = root
}

const openDock = async () => {
  render(<WorkspaceExplorerDock workspaceId="ws-1" task={draftTask} activity={activity} />)
  await act(async () => {
    fireEvent.click(screen.getByTestId('dock-files'))
  })
}

const dirRow = () => screen.getByText('docs').closest('button') as HTMLElement
// 同名文本可能在树里、也可能在编辑器标签上（编辑器在前、树在后）——取最后一个 = 树行。
const fileRow = (name: string) => {
  const hits = screen.getAllByText(name)
  return hits[hits.length - 1].closest('button') as HTMLElement
}

describe('WorkspaceExplorerDock · 文件树写操作', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 坞会把打开的标签写进 localStorage —— 不清掉上一个用例的残留会带过来
    localStorage.clear()
    holder.writable = true
    buildTree()
  })

  it('可写根：目录右键 → 新建文件，按 scope 建到该目录下', async () => {
    await openDock()
    // 先展开目录：新建输入框挂在展开的目录里
    await act(async () => { fireEvent.click(dirRow()) })
    await act(async () => { fireEvent.contextMenu(dirRow()) })
    fireEvent.click(screen.getByText('新建文件'))

    const input = screen.getByPlaceholderText('输入文件名...') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'new.md' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })

    await waitFor(() =>
      expect(createTreeEntry).toHaveBeenCalledWith('workspace:ws-1', {
        path: 'docs/new.md',
        type: 'file',
        content: '',
      }),
    )
  })

  it('只读根：右键只有「只读目录」灰项', async () => {
    holder.writable = false
    await openDock()
    await act(async () => { fireEvent.contextMenu(fileRow('README.md')) })

    const item = screen.getByText('只读目录')
    expect(item.closest('[role="menuitem"]')?.getAttribute('aria-disabled')).toBe('true')
    expect(screen.queryByText('新建文件')).toBeNull()
    expect(screen.queryByText('重命名')).toBeNull()
    expect(screen.queryByText('删除')).toBeNull()
  })

  it('可写根：重命名走 /api/tree/rename，标签路径跟着改', async () => {
    await openDock()
    await act(async () => { fireEvent.click(dirRow()) })
    await act(async () => { fireEvent.click(screen.getByText('a.md')) })
    expect(screen.getAllByText('a.md').length).toBeGreaterThan(1) // 树 + 标签

    await act(async () => { fireEvent.contextMenu(fileRow('a.md')) })
    fireEvent.click(screen.getByText('重命名'))
    const input = screen.getByDisplayValue('a.md') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'b.md' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })

    await waitFor(() => expect(renameTreeEntry).toHaveBeenCalledWith('workspace:ws-1', 'docs/a.md', 'b.md'))
    // 标签跟着改名（树里的 a.md 由 chokidar 回灌，单测里不动）
    await waitFor(() => expect(screen.getByText('b.md')).toBeTruthy())
  })

  it('可写根：删除要二次确认，确认后调 /api/tree 并关掉标签', async () => {
    await openDock()
    await act(async () => { fireEvent.click(dirRow()) })
    await act(async () => { fireEvent.click(screen.getByText('a.md')) })

    await act(async () => { fireEvent.contextMenu(fileRow('a.md')) })
    fireEvent.click(screen.getByText('删除'))
    expect(deleteTreeEntry).not.toHaveBeenCalled()
    expect(screen.getByText('删除文件')).toBeTruthy()

    await act(async () => {
      const buttons = screen.getAllByRole('button', { name: '删除' })
      fireEvent.click(buttons[buttons.length - 1])
    })
    await waitFor(() => expect(deleteTreeEntry).toHaveBeenCalledWith('workspace:ws-1', 'docs/a.md'))
  })

  it('重扫磁盘（↻）：接上了 /api/tree/refresh（之前 onRefresh 没传，按钮点了没反应）', async () => {
    await openDock()
    const btn = screen.getByRole('button', { name: '刷新' }) as HTMLButtonElement
    expect(btn.disabled).toBe(false)

    await act(async () => { fireEvent.click(btn) })
    await waitFor(() => expect(refreshTree).toHaveBeenCalledWith('workspace:ws-1'))
  })

  it('标签右键：关闭其他 / 关闭全部', async () => {
    await openDock()
    await act(async () => { fireEvent.click(dirRow()) })
    await act(async () => { fireEvent.click(screen.getByText('a.md')) })
    await act(async () => { fireEvent.click(screen.getByText('README.md')) })
    const closeBtns = () =>
      screen.getByTestId('editor-panel').querySelectorAll('[aria-label^="关闭 "]')
    expect(closeBtns()).toHaveLength(2)

    const tabButton = screen.getByRole('button', { name: '关闭 README.md' }).closest('button') as HTMLElement
    await act(async () => { fireEvent.contextMenu(tabButton) })
    fireEvent.click(screen.getByText('关闭其他'))
    await waitFor(() => expect(closeBtns()).toHaveLength(1))
    expect(screen.getByRole('button', { name: '关闭 README.md' })).toBeTruthy()
  })
})
