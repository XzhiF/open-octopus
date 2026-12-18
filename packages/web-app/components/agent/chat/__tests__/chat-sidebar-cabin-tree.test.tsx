import { beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { CabinDetail } from '@/lib/cabin-api'
import type { AgentSession } from '@/lib/agent/types'
import type { TaskView } from '@/lib/tasks-api'
import { ChatSidebar } from '../chat-sidebar'

// classic-v8 左栏父子树（2026-12-09 用户：按原型改 classic 模式）。
// 交互口径（用户 2026-12-09 明确）：
//   · 没有「>」小箭头按钮；鼠标移到 作战舱 / 舱外 · 全局 / 会话 / 任务 这些行和 label 上
//     就是小手，点一下收起、再点展开；
//   · 舱行整行 = 折叠/展开开关（原型 .crow data-act=toggle-cabin）；选舱走主对话叶子 /
//     「⋯ → 进入该舱」；
//   · 主对话那行的文案叫「汐音舰长」。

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

const cabins = [cabin('c1', 'Aurora', 'main-c1'), cabin('c2', 'Hermes', 'main-c2')]
const sessions = [session('s1', '调研', 'c1'), session('ext1', '桌面闲聊', null)]
const tasks = [task('t1', '重构侧栏', 'c1'), task('ext2', '舱外任务', null)]

function renderTree(extra: Record<string, unknown> = {}) {
  return render(
    <ChatSidebar
      {...baseProps}
      cabins={cabins}
      activeCabinId="c1"
      activeSessionId="s1"
      sessions={sessions}
      tasks={tasks}
      onSelectCabin={vi.fn()}
      onCreateCabin={vi.fn()}
      {...extra}
    />,
  )
}

const kids = (id: string) => document.querySelector(`[data-cabin-kids="${id}"]`)

beforeEach(() => {
  window.localStorage.clear()
})

describe('ChatSidebar — 左栏父子树（classic-v8）', () => {
  it('舱行可展开：展开后挂 汐音舰长 + 会话组 + 任务组', () => {
    renderTree()
    expect(screen.getByTestId('cabin-tree')).toBeInTheDocument()
    expect(screen.queryByTestId('task-session-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chat-scope-switch')).not.toBeInTheDocument()

    const auroraKids = kids('c1')
    expect(auroraKids).toBeTruthy()
    // 舱主对话那行：文案是「汐音舰长」，指向 cabin.main_session_id。
    expect(auroraKids?.querySelector('[data-main-session="main-c1"]')).toBeTruthy()
    expect(screen.getByText('汐音舰长')).toBeInTheDocument()
    expect(auroraKids?.textContent).toContain('会话')
    expect(auroraKids?.textContent).toContain('调研')
    expect(auroraKids?.textContent).toContain('任务')
    expect(auroraKids?.textContent).toContain('重构侧栏')
  })

  it('没有「>」小箭头按钮：展开状态只用整行热区控制', () => {
    renderTree()
    // 旧的箭头按钮已删；行内不该出现 data-cabin-toggle 这种独立热区。
    expect(document.querySelector('[data-cabin-toggle]')).toBeNull()
    expect(document.querySelectorAll('[data-cabin-row]').length).toBe(2)
  })

  it('点舱行 = 折叠/展开（不再顺带选舱）', () => {
    const onSelectCabin = vi.fn()
    renderTree({ onSelectCabin })
    expect(kids('c2')).toBeNull()

    fireEvent.click(document.querySelector('[data-cabin-row="c2"]') as HTMLElement)
    expect(kids('c2')).toBeTruthy()
    expect(onSelectCabin).not.toHaveBeenCalled()

    fireEvent.click(document.querySelector('[data-cabin-row="c2"]') as HTMLElement)
    expect(kids('c2')).toBeNull()
  })

  it('「作战舱」段头整行可点 = 全部展开 / 全部折叠', () => {
    renderTree()
    expect(kids('c2')).toBeNull()
    fireEvent.click(screen.getByText('作战舱'))
    expect(kids('c2')).toBeTruthy()
    fireEvent.click(screen.getByText('作战舱'))
    expect(kids('c2')).toBeNull()
  })

  it('会话 / 任务 label 可点收起该组（默认展开）', () => {
    renderTree()
    expect(kids('c1')?.textContent).toContain('调研')
    fireEvent.click(document.querySelector('[data-sub-toggle="c1:sessions"]') as HTMLElement)
    expect(kids('c1')?.textContent).not.toContain('调研')
    // 任务组不受影响。
    expect(kids('c1')?.textContent).toContain('重构侧栏')
    fireEvent.click(document.querySelector('[data-sub-toggle="c1:sessions"]') as HTMLElement)
    expect(kids('c1')?.textContent).toContain('调研')
  })

  it('「舱外 · 全局」整行可点收起整组', () => {
    renderTree()
    const global = screen.getByTestId('cabin-tree-global')
    expect(global.textContent).toContain('桌面闲聊')
    fireEvent.click(screen.getByText('舱外 · 全局'))
    expect(screen.getByTestId('cabin-tree-global').textContent).not.toContain('桌面闲聊')
  })

  it('点「汐音舰长」= 进该舱并打开主对话', () => {
    const onSelectCabin = vi.fn()
    const onSelectSession = vi.fn()
    renderTree({ onSelectCabin, onSelectSession })
    fireEvent.click(document.querySelector('[data-main-session="main-c1"]') as HTMLElement)
    expect(onSelectSession).toHaveBeenCalledWith('main-c1')
    // 已经在 c1 里，不重复切舱。
    expect(onSelectCabin).not.toHaveBeenCalled()
  })

  it('搜索：舱名命中 → 子项全显示', () => {
    renderTree({ searchOpen: true })
    fireEvent.change(document.querySelector('input') as HTMLInputElement, { target: { value: 'aurora' } })
    expect(kids('c1')?.textContent).toContain('调研')
    expect(document.querySelector('[data-cabin-row="c2"]')).toBeNull()
  })

  it('搜索：只有子项命中 → 舱保留、子项按命中过滤', () => {
    renderTree({ searchOpen: true })
    fireEvent.change(document.querySelector('input') as HTMLInputElement, { target: { value: '重构' } })
    expect(kids('c1')?.textContent).toContain('重构侧栏')
    expect(kids('c1')?.textContent).not.toContain('调研')
    expect(document.querySelector('[data-cabin-row="c2"]')).toBeNull()
  })

  it('会话 0 / 任务 0 的子组整块不展示（连 label 都不出现）', () => {
    renderTree()
    // 活动舱展开；给一个啥都没有的舱，展开后只应剩「汐音舰长」一行。
    fireEvent.click(document.querySelector('[data-cabin-row="c2"]') as HTMLElement)
    const c2 = kids('c2')
    expect(c2).toBeTruthy()
    expect(c2?.querySelector('[data-main-session]')).toBeTruthy()
    expect(c2?.textContent).toContain('汐音舰长')
    expect(c2?.textContent).not.toContain('会话')
    expect(c2?.textContent).not.toContain('任务')
    expect(c2?.textContent).not.toContain('暂无')
  })

  it('舱外 · 全局 一条都没有时整组不出现', () => {
    render(
      <ChatSidebar
        {...baseProps}
        cabins={cabins}
        activeCabinId="c1"
        sessions={[session('s1', '调研', 'c1')]}
        tasks={[task('t1', '重构侧栏', 'c1')]}
          onSelectCabin={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('cabin-tree-global')).toBeNull()
  })

  it('每间舱左侧有舱色引导线（accent 渐变），同舱稳定、异舱不同色', () => {
    renderTree()
    fireEvent.click(document.querySelector('[data-cabin-row="c2"]') as HTMLElement)
    const lineOf = (id: string) => {
      const span = kids(id)?.querySelector('span[aria-hidden]') as HTMLElement | null
      return span?.style.background ?? null
    }
    const a = lineOf('c1')
    const b = lineOf('c2')
    expect(a).toContain('linear-gradient')
    expect(a).toContain('color-mix')
    expect(b).toContain('linear-gradient')
    expect(a).toBe(lineOf('c1'))
  })

  it('作战舱 段头：点一下全部折叠（连活动舱也收），再点全部展开', () => {
    renderTree()
    const head = () => document.querySelector('[data-section-toggle="作战舱"]') as HTMLElement
    // 初始：活动舱 c1 自展开（默认态），c2 收着。
    expect(kids('c1')).toBeTruthy()
    expect(kids('c2')).toBeNull()

    // 第一次点：不是全开 → 全开
    fireEvent.click(head())
    expect(kids('c1')).toBeTruthy()
    expect(kids('c2')).toBeTruthy()

    // 第二次点：全开 → 全折叠，**连活动舱 c1 的子项也不应再挂**
    fireEvent.click(head())
    expect(kids('c1')).toBeNull()
    expect(kids('c2')).toBeNull()

    // 再点：全部展开
    fireEvent.click(head())
    expect(kids('c1')).toBeTruthy()
    expect(kids('c2')).toBeTruthy()
  })

  it('点另一间舱的主对话（整舱重挂）后，已展开的舱保持展开', () => {
    const first = renderTree()
    // c1 是活动舱默认展开，c2 用户手动展开。
    expect(kids('c1')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-cabin-row="c2"]') as HTMLElement)
    expect(kids('c2')).toBeTruthy()
    first.unmount()

    // 切到 c2：侧栏重挂（activeCabinId 变了），c1 / c2 都不该被收起。
    renderTree({ activeCabinId: 'c2' })
    expect(kids('c1')).toBeTruthy()
    expect(kids('c2')).toBeTruthy()
  })

  it('列表超 5 条：先给 5 条 + 「展开更多」行，点开全看、再点收起', () => {
    const many = Array.from({ length: 8 }, (_, i) => session(`s${i}`, `会话${i}`, 'c1'))
    renderTree({ sessions: many, activeSessionId: 's0' })
    const pane = kids('c1') as HTMLElement
    expect(pane).toBeTruthy()
    const rowCount = () => pane.querySelectorAll('[data-session-id]').length
    expect(rowCount()).toBe(5)
    const more = pane.querySelector('[data-list-more="c1:sessions"]') as HTMLElement
    expect(more).toBeTruthy()
    expect(more.textContent).toContain('展开更多')
    expect(more.textContent).toContain('3')

    fireEvent.click(more)
    expect(rowCount()).toBe(8)
    expect((pane.querySelector('[data-list-more="c1:sessions"]') as HTMLElement).textContent).toContain('收起')

    fireEvent.click(pane.querySelector('[data-list-more="c1:sessions"]') as HTMLElement)
    expect(rowCount()).toBe(5)
  })

  it('舱外列表同样 5 条封顶，且与舱内列表各管各的', () => {
    const ext = Array.from({ length: 7 }, (_, i) => session(`e${i}`, `外部${i}`, null))
    renderTree({ sessions: [session('s1', '调研', 'c1'), ...ext] })
    const g = document.querySelector('[data-testid="cabin-tree-global"]') as HTMLElement
    expect(g).toBeTruthy()
    expect(g.querySelectorAll('[data-session-id]').length).toBe(5)
    const more = g.querySelector('[data-list-more="global:sessions"]') as HTMLElement
    expect(more.textContent).toContain('还有 2 条')
    fireEvent.click(more)
    expect(g.querySelectorAll('[data-session-id]').length).toBe(7)
    // 舱内的那条不受影响（仍然 1 条，无展开更多）
    expect(kids('c1')?.querySelectorAll('[data-session-id]').length).toBe(1)
    expect(kids('c1')?.querySelector('[data-list-more]')).toBeNull()
  })
})
