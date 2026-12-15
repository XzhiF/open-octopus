import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CabinDetail } from '@/lib/cabin-api'
import { ChatSidebar } from '../chat-sidebar'

function cabin(id: string, name: string, status: CabinDetail['status'], mainSessionId = 'sess'): CabinDetail {
  return {
    id, name, path: `/tmp/${id}`, workspace_id: 'ws', main_session_id: mainSessionId,
    requirements: '', status, mainline_strategy: 'clean-main', org: null,
    version: 1, created_at: '', updated_at: '',
    last_active_at: null, archived_at: null,
  }
}

const baseProps = {
  tasks: [],
  tasksLoading: false,
  activeTaskId: null,
  onSelectTask: vi.fn(),
  sessions: [],
  sessionsLoading: false,
  activeSessionId: null,
  onSelectSession: vi.fn(),
  onCreateSession: vi.fn(),
  onCreateTask: vi.fn(),
  onRenameSession: vi.fn(),
  onDeleteSession: vi.fn(),
  searchOpen: false,
  onSearchOpenChange: vi.fn(),
}

describe('ChatSidebar — cabin tree (统一左栏)', () => {
  it('uses the unified tree: 作战舱 section only, old flat sections and scope switch are gone', () => {
    render(
      <ChatSidebar
        {...baseProps}
        cabins={[cabin('c1', 'Aurora', 'active'), cabin('c2', 'Hermes', 'dormant')]}
        activeCabinId="c1"
        onSelectCabin={vi.fn()}
        onCreateCabin={vi.fn()}
      />,
    )
    expect(screen.getByTestId('cabin-tree')).toBeInTheDocument()
    expect(screen.queryByTestId('task-session-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chat-scope-switch')).not.toBeInTheDocument()
    expect(screen.getByText('作战舱')).toBeInTheDocument()
    expect(screen.getByText('Aurora')).toBeInTheDocument()
    expect(screen.getByText('Hermes')).toBeInTheDocument()
    expect(screen.getByTestId('cabin-tree').querySelector('[data-cabin-row="c1"]')?.getAttribute('aria-current')).toBe('page')
  })

  it('clicking a cabin row toggles it; clicking 汐音舰长 enters that cabin', () => {
    const onSelectCabin = vi.fn()
    render(
      <ChatSidebar
        {...baseProps}
        cabins={[
          cabin('c1', 'Aurora', 'active', 'main-1'),
          cabin('c2', 'Hermes', 'dormant', 'main-2'),
        ]}
        activeCabinId="c1"
        onSelectCabin={onSelectCabin}
      />,
    )
    // 舱行整行 = 展开/折叠，不再直接切舱。
    fireEvent.click(screen.getByText('Hermes'))
    expect(onSelectCabin).not.toHaveBeenCalled()
    // 跨舱：点另一间舱的主对话叶子 → 进那间舱。
    fireEvent.click(document.querySelector('[data-main-session="main-2"]') as HTMLElement)
    expect(onSelectCabin).toHaveBeenCalledWith('c2')
  })

  it('new-conversation menu carries the highlighted 新建作战舱 entry', async () => {
    const onCreateCabin = vi.fn()
    render(
      <ChatSidebar
        {...baseProps}
        cabins={[]}
        onCreateCabin={onCreateCabin}
      />,
    )
    await userEvent.click(screen.getByText('开启新对话'))
    const item = await screen.findByTestId('sidebar-new-cabin')
    expect(item).toBeInTheDocument()
    await userEvent.click(item)
    expect(onCreateCabin).toHaveBeenCalled()
  })

  it('作战舱段标题不再有「+」「←」图标按钮（建舱走顶部「开启新对话」下拉）', () => {
    const onCreateCabin = vi.fn()
    render(
      <ChatSidebar
        {...baseProps}
        cabins={[]}
        onCreateCabin={onCreateCabin}
      />,
    )
    expect(screen.queryByTestId('cabin-section-new')).toBeNull()
    expect(screen.queryByTestId('cabin-section-exit')).toBeNull()
  })

  it('desktop rendering without cabin props still uses the unified tree (no cabin entry)', async () => {
    render(<ChatSidebar {...baseProps} />)
    expect(screen.getByTestId('cabin-tree')).toBeInTheDocument()
    await userEvent.click(screen.getByText('开启新对话'))
    expect(screen.queryByTestId('sidebar-new-cabin')).not.toBeInTheDocument()
  })

  it('新建舱草稿行：呼吸点 + 草稿中 + 计数 +1；点它回新建页', () => {
    const onOpenDraft = vi.fn()
    render(
      <ChatSidebar
        {...baseProps}
        cabins={[cabin('c1', 'Aurora', 'active')]}
        onSelectCabin={vi.fn()}
        onCreateCabin={vi.fn()}
        pendingCabin={{ name: '未命名舱' }}
        activePendingCabin
        onOpenDraft={onOpenDraft}
        onCancelDraft={vi.fn()}
      />,
    )
    const row = screen.getByTestId('pending-cabin-item')
    expect(row).toHaveAttribute('aria-current', 'page')
    expect(row).toHaveTextContent('未命名舱')
    expect(row).toHaveTextContent('草稿中')
    // 计数 = 已有舱 1 + 草稿 1（草稿行在统一树里）
    expect(screen.getByTestId('cabin-tree')).toHaveTextContent('2')
    fireEvent.click(row)
    expect(onOpenDraft).toHaveBeenCalled()
  })

  it('舱主对话运行中：舱行右侧换成「运行中」药丸（像会话行）', () => {
    render(
      <ChatSidebar
        {...baseProps}
        cabins={[
          cabin('c1', 'Aurora', 'active', 'sess-a'),
          cabin('c2', 'Hermes', 'dormant', 'sess-b'),
        ]}
        activeCabinId="c1"
        onSelectCabin={vi.fn()}
        runningSessionIds={new Set(['sess-a'])}
      />,
    )
    const running = screen.getByTestId('cabin-tree').querySelector('[data-cabin-row="c1"]') as HTMLElement
    const idle = screen.getByTestId('cabin-tree').querySelector('[data-cabin-row="c2"]') as HTMLElement
    expect(running).toHaveAttribute('data-running-cabin', 'true')
    expect(running).toHaveTextContent('运行中')
    expect(running).toHaveAttribute('title', 'Aurora · 主对话运行中')
    // 没在跑的那一行保持状态字（打盹），不出现药丸
    expect(idle).not.toHaveAttribute('data-running-cabin')
    expect(idle).toHaveTextContent('打盹')
    expect(idle).not.toHaveTextContent('运行中')
  })

  it('悬停 × 丢弃草稿（零请求、无确认）', () => {
    const onCancelDraft = vi.fn()
    const onSelectCabin = vi.fn()
    render(
      <ChatSidebar
        {...baseProps}
        cabins={[]}
        onSelectCabin={onSelectCabin}
        onCreateCabin={vi.fn()}
        pendingCabin={{ name: '账本舱' }}
        onOpenDraft={vi.fn()}
        onCancelDraft={onCancelDraft}
      />,
    )
    fireEvent.click(screen.getByTestId('pending-cabin-cancel'))
    expect(onCancelDraft).toHaveBeenCalledTimes(1)
    expect(onSelectCabin).not.toHaveBeenCalled()
  })
})

// 2026-11-15 用户要求：舱行跟任务行一样，悬停「⋯」→ 重命名 / 删除；
// 删除走确认弹框，**默认不勾**「同时删除本地文件」，勾上才连目录一起删。
beforeAll(() => {
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
})

describe('ChatSidebar — 作战舱行菜单与弹框', () => {
  const withActions = (overrides: Partial<Parameters<typeof ChatSidebar>[0]> = {}) => render(
    <ChatSidebar
      {...baseProps}
      cabins={[cabin('c1', 'Aurora', 'active')]}
      activeCabinId="c1"
      onSelectCabin={vi.fn()}
      onRenameCabin={vi.fn().mockResolvedValue(undefined)}
      onDeleteCabin={vi.fn().mockResolvedValue(undefined)}
      {...overrides}
    />,
  )

  it('舱行「⋯」菜单：重命名 / 复制名称 / 删除', async () => {
    const user = userEvent.setup()
    withActions()
    await user.click(screen.getByRole('button', { name: '作战舱操作 Aurora' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent?.trim())).toEqual(['重命名', '复制名称', '删除'])
  })

  it('重命名弹框：改名后回写 onRenameCabin(cabin, 新名)', async () => {
    const user = userEvent.setup()
    const onRenameCabin = vi.fn().mockResolvedValue(undefined)
    withActions({ onRenameCabin })
    await user.click(screen.getByRole('button', { name: '作战舱操作 Aurora' }))
    await user.click(await screen.findByRole('menuitem', { name: /^重命名$/ }))
    const input = await screen.findByTestId('cabin-rename-input')
    await waitFor(() => expect((input as HTMLInputElement).value).toBe('Aurora'))
    fireEvent.change(input, { target: { value: '结算舱' } })
    await user.click(screen.getByTestId('cabin-rename-save'))
    await waitFor(() => expect(onRenameCabin).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1' }), '结算舱',
    ))
    await waitFor(() => expect(screen.queryByTestId('cabin-rename-dialog')).toBeNull())
  })

  it('删除弹框：默认不勾「同时删除本地文件」→ deleteFiles:false', async () => {
    const user = userEvent.setup()
    const onDeleteCabin = vi.fn().mockResolvedValue(undefined)
    withActions({ onDeleteCabin })
    await user.click(screen.getByRole('button', { name: '作战舱操作 Aurora' }))
    await user.click(await screen.findByRole('menuitem', { name: /^删除$/ }))
    const dialog = await screen.findByTestId('cabin-delete-dialog')
    expect(dialog).toHaveTextContent('软删除')
    expect(dialog).toHaveTextContent('/tmp/c1') // 目录摆出来给人看
    expect(screen.getByTestId('cabin-delete-files')).toHaveAttribute('aria-checked', 'false')
    await user.click(screen.getByTestId('cabin-delete-confirm'))
    await waitFor(() => expect(onDeleteCabin).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1' }), { deleteFiles: false },
    ))
  })

  it('删除弹框：勾上「同时删除本地文件」→ deleteFiles:true', async () => {
    const user = userEvent.setup()
    const onDeleteCabin = vi.fn().mockResolvedValue(undefined)
    withActions({ onDeleteCabin })
    await user.click(screen.getByRole('button', { name: '作战舱操作 Aurora' }))
    await user.click(await screen.findByRole('menuitem', { name: /^删除$/ }))
    await user.click(await screen.findByTestId('cabin-delete-files'))
    await waitFor(() => expect(screen.getByTestId('cabin-delete-files')).toHaveAttribute('aria-checked', 'true'))
    await user.click(screen.getByTestId('cabin-delete-confirm'))
    await waitFor(() => expect(onDeleteCabin).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1' }), { deleteFiles: true },
    ))
  })

  it('没接回调（桌面普通对话）时舱行不出「⋯」', () => {
    render(
      <ChatSidebar
        {...baseProps}
        cabins={[cabin('c1', 'Aurora', 'active')]}
        onSelectCabin={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('cabin-row-menu')).toBeNull()
  })
})