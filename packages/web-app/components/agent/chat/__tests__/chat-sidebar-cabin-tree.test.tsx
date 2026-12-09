import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { CabinDetail } from '@/lib/cabin-api'
import type { AgentSession } from '@/lib/agent/types'
import type { TaskView } from '@/lib/tasks-api'
import { ChatSidebar } from '../chat-sidebar'

// classic-v8 左栏父子树（2026-12-09 用户：按原型改 classic 模式）。
// 只给兄弟壳开（CabinChatHost 传 cabinTree）；桌面 / 分屏仍是三段平铺，
// 那三条路的行为由 chat-sidebar-cabin*.test.tsx 继续守着。

function cabin(id: string, name: string, mainSessionId: string): CabinDetail {
  return {
    id, name, path: `/tmp/${id}`, workspace_id: 'ws', main_session_id: mainSessionId,
    requirements: '', status: 'active', mainline_strategy: 'clean-main', org: null,
    version: 1, created_at: '', updated_at: '',
    last_active_at: null, archived_at: null,
  }
}

function session(id: string, title: string, cabinId: string | null): AgentSession {
  return {
    id, title, org: 'o', clone_name: null, perspective_clone_name: null,
    session_type: 'main', created_at: '', updated_at: '',
    last_message_at: null, is_active: true, cabin_id: cabinId,
  } as unknown as AgentSession
}

function task(id: string, name: string, cabinId: string | null): TaskView {
  return {
    id, name, status: 'running', cabin_id: cabinId, source_chat_session_id: null,
    iterations: [], created_at: '', updated_at: '',
  } as unknown as TaskView
}

const baseProps = {
  tasks: [] as TaskView[],
  tasksLoading: false,
  activeTaskId: null,
  onSelectTask: vi.fn(),
  sessions: [] as AgentSession[],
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

const cabins = [
  cabin('c1', 'Aurora', 'main-c1'),
  cabin('c2', 'Hermes', 'main-c2'),
]

const sessions = [
  session('s1', '调研', 'c1'),
  session('ext1', '桌面闲聊', null),
]

const tasks = [
  task('t1', '重构侧栏', 'c1'),
  task('ext2', '舱外任务', null),
]

function renderTree(extra: Record<string, unknown> = {}) {
  return render(
    <ChatSidebar
      {...baseProps}
      cabins={cabins}
      activeCabinId="c1"
      activeSessionId="s1"
      sessions={sessions}
      tasks={tasks}
      cabinTree
      onSelectCabin={vi.fn()}
      onCreateCabin={vi.fn()}
      {...extra}
    />,
  )
}

describe('ChatSidebar — 左栏父子树（classic-v8）', () => {
  it('舱行可展开：展开后挂 主对话 + 会话组 + 任务组', () => {
    renderTree()
    expect(screen.getByTestId('cabin-tree')).toBeInTheDocument()
    // 扁平三段不再出现；scope 开关也收起来（树的归属由分组本身表达）。
    expect(screen.queryByTestId('task-session-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chat-scope-switch')).not.toBeInTheDocument()

    const auroraKids = document.querySelector('[data-cabin-kids="c1"]')
    expect(auroraKids).toBeTruthy()
    // 主对话叶子指向 cabin.main_session_id（服务端 listSessions 不返回它）。
    expect(auroraKids?.querySelector('[data-main-session="main-c1"]')).toBeTruthy()
    expect(screen.getByText('主对话')).toBeInTheDocument()
    // 会话 / 任务子组带计数，行也在。
    expect(auroraKids?.textContent).toContain('会话')
    expect(auroraKids?.textContent).toContain('调研')
    expect(auroraKids?.textContent).toContain('任务')
    expect(auroraKids?.textContent).toContain('重构侧栏')
  })

  it('非活动舱默认折叠；点箭头展开、再点折叠（点行是选舱不是折叠）', () => {
    const onSelectCabin = vi.fn()
    renderTree({ onSelectCabin })
    expect(document.querySelector('[data-cabin-kids="c2"]')).toBeNull()

    const toggle = document.querySelector('[data-cabin-toggle="c2"]') as HTMLElement
    expect(toggle).toBeTruthy()
    fireEvent.click(toggle)
    expect(document.querySelector('[data-cabin-kids="c2"]')).toBeTruthy()
    // 点箭头不该触发选舱。
    expect(onSelectCabin).not.toHaveBeenCalled()

    fireEvent.click(document.querySelector('[data-cabin-toggle="c2"]') as HTMLElement)
    expect(document.querySelector('[data-cabin-kids="c2"]')).toBeNull()
  })

  it('点舱行 = 选舱，并且自动展开', () => {
    const onSelectCabin = vi.fn()
    renderTree({ onSelectCabin })
    fireEvent.click(document.querySelector('[data-cabin-row="c2"]') as HTMLElement)
    expect(onSelectCabin).toHaveBeenCalledWith('c2')
    expect(document.querySelector('[data-cabin-kids="c2"]')).toBeTruthy()
  })

  it('全部展开 / 全部折叠', () => {
    renderTree()
    expect(document.querySelector('[data-cabin-kids="c2"]')).toBeNull()
    fireEvent.click(screen.getByTestId('cabin-tree-toggle-all'))
    expect(document.querySelector('[data-cabin-kids="c2"]')).toBeTruthy()
    fireEvent.click(screen.getByTestId('cabin-tree-toggle-all'))
    expect(document.querySelector('[data-cabin-kids="c2"]')).toBeNull()
  })

  it('「舱外 · 全局」组兜住不属于任何舱的会话与任务', () => {
    renderTree()
    const global = screen.getByTestId('cabin-tree-global')
    expect(global.textContent).toContain('舱外 · 全局')
    expect(global.textContent).toContain('桌面闲聊')
    expect(global.textContent).toContain('舱外任务')
  })

  it('搜索：舱名命中 → 子项全显示', () => {
    renderTree({ searchOpen: true })
    const input = document.querySelector('input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'aurora' } })
    // 舱名命中即展开并显示全部子项（不管子项标题是否命中）。
    expect(document.querySelector('[data-cabin-kids="c1"]')?.textContent).toContain('调研')
    // 不命中的舱被过滤掉。
    expect(document.querySelector('[data-cabin-row="c2"]')).toBeNull()
  })

  it('搜索：只有子项命中 → 舱保留、子项按命中过滤', () => {
    renderTree({ searchOpen: true })
    const input = document.querySelector('input') as HTMLInputElement
    fireEvent.change(input, { target: { value: '重构' } })
    const kids = document.querySelector('[data-cabin-kids="c1"]')
    expect(kids?.textContent).toContain('重构侧栏')
    expect(kids?.textContent).not.toContain('调研')
    expect(document.querySelector('[data-cabin-row="c2"]')).toBeNull()
  })
})
