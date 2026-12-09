import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { CabinAttentionItem, CabinView } from '@octopus/shared'

vi.mock('@/lib/server-config', () => ({ getServerUrl: () => 'http://localhost:3001' }))
vi.mock('@/hooks/use-cabin', () => ({ useCabin: vi.fn() }))
vi.mock('@/lib/billing-currency', () => ({ useBillingCurrency: () => ({ currency: 'CNY', rate: 7 }) }))
vi.mock('@/lib/cabin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/cabin-api')>()
  return {
    ...actual,
    listCabinJobs: vi.fn(),
    listCabinArchivedJobs: vi.fn(),
    archiveCabinJob: vi.fn(),
    unarchiveCabinEntity: vi.fn(),
    getCabinJob: vi.fn(),
    getCabinTrace: vi.fn(),
    getCabinUsage: vi.fn(),
    getCabinFindings: vi.fn(),
    listCabinRepos: vi.fn(),
    listCabinWorktrees: vi.fn(),
    pullCabinRepo: vi.fn(),
  }
})
vi.mock('@/lib/tasks-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tasks-api')>()
  return {
    ...actual,
    listTasks: vi.fn(), getTask: vi.fn(), triggerTask: vi.fn(),
    readyTask: vi.fn(), resumeTask: vi.fn(),
  }
})

import { useCabin } from '@/hooks/use-cabin'
import {
  listCabinJobs, listCabinArchivedJobs, archiveCabinJob, unarchiveCabinEntity,
  getCabinTrace, getCabinUsage, getCabinFindings,
  listCabinRepos, listCabinWorktrees,
} from '@/lib/cabin-api'
import { listTasks, getTask, readyTask, resumeTask, triggerTask } from '@/lib/tasks-api'
import { CabinProvider, useCabinContext } from '../cabin-provider'
import { CabinOverview } from '../CabinOverview'
import { CabinFleet } from '../CabinFleet'
import { CabinInbox } from '../CabinInbox'
import { CabinModulesLayer } from '../CabinModulesLayer'
import { AskWindowsProvider } from '../asks/ask-windows-provider'
import { CabinEngineering } from '../modules/CabinEngineering'
import { CabinRecords } from '../modules/CabinRecords'

const mockUseCabin = vi.mocked(useCabin)

function makeView(overrides: Partial<CabinView> = {}): CabinView {
  return {
    cabin: {
      id: 'cabin-1', name: 'Aurora', path: '/tmp/a', workspace_id: 'ws-1', main_session_id: 'sess-1',
      requirements: '', status: 'active', mainline_strategy: 'clean-main', org: null,
      version: 1, created_at: '', updated_at: '', last_active_at: null, archived_at: null,
    },
    attention: [],
    health: { running: 1, queued: 0, dormant: 0, workers: 1, max: 5 },
    open_findings: 0,
    ...overrides,
  }
}

function mockCabin(view: CabinView) {
  mockUseCabin.mockReturnValue({
    cabin: view.cabin as never,
    view,
    initState: null,
    loading: false,
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
  })
}

function task(id: string, over: Record<string, unknown> = {}) {
  return {
    id, name: `任务${id}`, status: 'running', repo_group: 'pay', workflow_ref: 'dev',
    task_spec: { goal: '', ac: [] }, version: 1, created_at: '', updated_at: '', ...over,
  }
}

function job(id: string, over: Record<string, unknown> = {}) {
  return {
    id, cabin_id: 'cabin-1', kind: 'task', ref_id: 't1', session_id: null,
    title: `作业${id}`, mandate: null, prompt: null, created_at: '2026-11-13T10:00:00.000Z',
    ended_at: null, status: 'running', transport: 'task-thread', ...over,
  }
}

function WindowProbe() {
  const { openWindows, taskIter, talkTarget } = useCabinContext()
  return <div data-testid="window-probe">{openWindows.join(',')}|{taskIter ?? ''}|{talkTarget?.title ?? ''}</div>
}

/** 对话浮窗的 ChatPane 接线替身（start 卡不渲染 ChatPane，只要形状对）。 */
const MOCK_SHARED = {
  sessions: [], sessionsLoading: false, createNewSession: vi.fn(), updateSessionTitle: vi.fn(),
  refreshSessions: vi.fn(), chatTasks: [], chatTasksLoading: false, refreshChatTasks: vi.fn(),
  runningAgents: [], appOrgs: [], workspaces: [], preferredOrg: '', sidebarWidth: 0,
} as never

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getCabinUsage).mockResolvedValue({
    grand: { totals: { cost: { usd: 1, complete: true } } },
  } as never)
  vi.mocked(getCabinFindings).mockResolvedValue([] as never)
  vi.mocked(getCabinTrace).mockResolvedValue([])
  vi.mocked(listCabinJobs).mockResolvedValue([])
  vi.mocked(listCabinArchivedJobs).mockResolvedValue([])
  vi.mocked(listCabinRepos).mockResolvedValue([])
  vi.mocked(listCabinWorktrees).mockResolvedValue([])
  vi.mocked(listTasks).mockResolvedValue({ items: [] })
})

describe('CabinOverview — classic-v7 概览', () => {
  it('任务/工程/记录入口已收进作业坞，概览不再摆门卡；统计与需要你保留', async () => {
    mockCabin(makeView())
    vi.mocked(listCabinWorktrees).mockResolvedValue([
      { repo: 'aurora', worktrees: [{ path: '/w1', head: 'h1', branch: 'feat-x' }] },
    ])

    render(
      <CabinProvider cabinId="cabin-1">
        <CabinOverview />
      </CabinProvider>,
    )
    await screen.findByTestId('cabin-overview')
    expect(screen.queryByTestId('cabin-hub-doors')).toBeNull()
    expect(screen.queryAllByTestId(/^cabin-hub-door-/)).toHaveLength(0)
    expect(screen.getByTestId('cabin-statgrid')).toBeTruthy()
  })
})

describe('CabinEngineering — 仓库展开工作树', () => {
  it('默认折叠；点仓库行展开工作树', async () => {
    mockCabin(makeView())
    vi.mocked(listCabinRepos).mockResolvedValue([
      {
        key: 'org:XzhiF/aurora', name: 'aurora', source: 'org', org: 'XzhiF', group: 'XzhiF',
        repoName: 'aurora', main_path: '/repos/aurora', local_path: null, external: false,
        mainline_branch: 'main', worktree_path: null, branch: null, worktrees: [],
        git: { branch: 'main', detached: false, commit: 'abc1234', msg: 'init' },
      },
    ])
    vi.mocked(listCabinWorktrees).mockResolvedValue([
      { repo: 'aurora', worktrees: [{ path: '/w1', head: 'h1', branch: 'feat-x' }] },
    ])
    vi.mocked(getTask).mockResolvedValue(task('t1') as never)

    render(
      <CabinProvider cabinId="cabin-1">
        <CabinEngineering />
      </CabinProvider>,
    )
    const repoRow = await screen.findByTestId('cabin-eng-repo-aurora')
    expect(screen.queryByTestId('cabin-eng-worktrees-aurora')).toBeNull()
    expect(repoRow.textContent).toContain('1 工作树')

    fireEvent.click(repoRow)
    const box = await screen.findByTestId('cabin-eng-worktrees-aurora')
    expect(box.textContent).toContain('feat-x')

    fireEvent.click(repoRow)
    await waitFor(() => expect(screen.queryByTestId('cabin-eng-worktrees-aurora')).toBeNull())
  })
})

describe('CabinRecords — 归档 / Trace 两标签', () => {
  it('默认归档；切到通信 Trace', async () => {
    mockCabin(makeView())
    render(
      <CabinProvider cabinId="cabin-1">
        <CabinRecords />
      </CabinProvider>,
    )
    await screen.findByTestId('cabin-records-body')
    expect(screen.getByTestId('cabin-archive-body')).toBeInTheDocument()
    expect(screen.queryByTestId('cabin-trace-body')).toBeNull()

    fireEvent.click(screen.getByTestId('cabin-records-tab-trace'))
    expect(await screen.findByTestId('cabin-trace-body')).toBeInTheDocument()
    expect(screen.queryByTestId('cabin-archive-body')).toBeNull()

    fireEvent.click(screen.getByTestId('cabin-records-tab-archive'))
    expect(await screen.findByTestId('cabin-archive-body')).toBeInTheDocument()
  })
})

describe('CabinFleet — 编队面板', () => {
  it('行 = live 在前；点行开对话浮窗，▦ 开作业详情', async () => {
    mockCabin(makeView())
    vi.mocked(listCabinJobs).mockResolvedValue([
      job('j1', { title: '接入支付宝', status: 'running' }),
      job('j2', { kind: 'workflow', ref_id: 'e1', title: '对账流', status: 'completed', ended_at: '2026-11-13T11:00:00.000Z' }),
    ] as never)
    vi.mocked(listTasks).mockResolvedValue({ items: [task('t1')] as never })
    vi.mocked(getTask).mockResolvedValue(task('t1') as never)

    render(
      <CabinProvider cabinId="cabin-1">
        <CabinFleet />
        <WindowProbe />
      </CabinProvider>,
    )
    const rows = await screen.findAllByTestId(/^cabin-fleet-row-/)
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('接入支付宝')
    expect(rows[1].textContent).toContain('对账流')

    // 2026-12-02 用户：行体默认 = 对话。
    fireEvent.click(rows[0])
    await waitFor(() => expect(screen.getByTestId('window-probe').textContent).toContain('talk'))
    expect(screen.getByTestId('window-probe').textContent).toContain('接入支付宝')

    // ▦ = 详情。
    fireEvent.click(screen.getByTestId('cabin-fleet-detail-j1'))
    await waitFor(() => expect(screen.getByTestId('window-probe').textContent).toContain('job'))
  })

  it('主线程 agent 在跑：ready 也显示「作者在推进」，排在待执行前、不画 0%', async () => {
    mockCabin(makeView())
    vi.mocked(listCabinJobs).mockResolvedValue([
      job('j1', { title: '接入支付宝', status: 'ready', agent_running: true }),
      job('j2', { title: '排队作业', status: 'ready' }),
    ] as never)

    render(
      <CabinProvider cabinId="cabin-1">
        <CabinFleet />
      </CabinProvider>,
    )
    const rows = await screen.findAllByTestId(/^cabin-fleet-row-/)
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('接入支付宝')
    expect(rows[0].textContent).toContain('作者在推进')
    expect(rows[0].textContent).not.toContain('0%')
    expect(rows[0].getAttribute('data-tone')).toBe('run')
    expect(rows[0].getAttribute('data-live')).toBe('true')
    // 没有流在跑的 ready 作业维持「待执行」。
    expect(rows[1].textContent).toContain('待执行')
  })

  it('没有 job 账本时回退为活态任务', async () => {
    mockCabin(makeView())
    vi.mocked(listCabinJobs).mockResolvedValue([])
    vi.mocked(listTasks).mockResolvedValue({ items: [task('t1', { status: 'running' }), task('t2', { status: 'done' })] as never })
    vi.mocked(getTask).mockImplementation(async (id: string) => (id === 't1' ? task('t1') : task('t2', { status: 'done' })) as never)

    render(
      <CabinProvider cabinId="cabin-1">
        <CabinFleet />
      </CabinProvider>,
    )
    const rows = await screen.findAllByTestId(/^cabin-fleet-row-/)
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('任务t1')
  })
})

// ── 要我处理（classic 编队 v6：inbox 独立悬浮）────────────────────────
const ASK_ATTENTION: CabinAttentionItem[] = [{
  id: 'ask-a1',
  job_id: null,
  stage: 'answer',
  awaiting: 'person',
  title: '接入支付宝 · 待回答',
  question: '接哪个渠道？',
  task_id: 't1',
  repo: null,
  wt: null,
  deep_link: 'ask:a1',
  ask: { ask_id: 'a1', message_id: 'm1', decision: '接哪个渠道' },
}]
const REVIEW_ATTENTION: CabinAttentionItem = {
  id: 'review-t2',
  job_id: null,
  stage: 'review',
  awaiting: 'person',
  title: '结算台 UI · 待验收',
  detail: '4 个 phase 全过',
  task_id: 't2',
  repo: null,
  wt: null,
  deep_link: 'task:t2',
}
const BLOCKED_ATTENTION: CabinAttentionItem = {
  id: 'blocked-t9',
  job_id: null,
  stage: 'blocked',
  awaiting: 'person',
  title: '收银台回归 · 失败已升级',
  question: '同一组用例反复失败',
  task_id: 't9',
  repo: null,
  wt: null,
  deep_link: 'task:t9',
}
const START_ATTENTION: CabinAttentionItem = {
  id: 'start-t3',
  job_id: 'j3',
  stage: 'start',
  awaiting: 'person',
  title: '结算台 UI · 待触发',
  detail: '已入列，等你触发执行',
  task_id: 't3',
  start_kind: 'trigger',
  repo: null,
  wt: null,
  deep_link: 'task:t3',
}
const ALL_ATTENTION = [...ASK_ATTENTION, REVIEW_ATTENTION, BLOCKED_ATTENTION]

function captureTaskOpens() {
  const opened: Array<{ taskId: string; view?: string }> = []
  const onOpen = (event: Event) => {
    opened.push((event as CustomEvent<{ taskId: string; view?: string }>).detail)
  }
  window.addEventListener('octopus:open-task', onOpen)
  return { opened, dispose: () => window.removeEventListener('octopus:open-task', onOpen) }
}

describe('CabinInbox · 要我处理', () => {
  it('chip 给总数 + 三色计数；点开在左侧出分组列表，点行直接开对话窗', async () => {
    mockCabin(makeView({ attention: ALL_ATTENTION }))
    render(
      <CabinProvider cabinId="cabin-1">
        <AskWindowsProvider attention={ALL_ATTENTION}>
          <CabinInbox />
          <WindowProbe />
        </AskWindowsProvider>
      </CabinProvider>,
    )

    const chip = screen.getByTestId('cabin-inbox-chip')
    expect(chip.textContent).toContain('要我处理')
    expect(chip.textContent).toContain('待你定 1')
    expect(chip.textContent).toContain('验收 1')
    expect(chip.textContent).toContain('受阻 1')
    expect(chip.textContent).toContain('3')

    expect(screen.queryByTestId('cabin-inbox-pop')).toBeNull()
    fireEvent.click(chip)
    expect(screen.getByTestId('cabin-inbox-pop')).toBeInTheDocument()
    expect(screen.getByTestId('cabin-inbox-row-ask-a1').textContent).toContain('接入支付宝')
    expect(screen.getByTestId('cabin-inbox-row-review-t2').textContent).toContain('结算台 UI')
    expect(screen.getByTestId('cabin-inbox-row-blocked-t9').textContent).toContain('收银台回归')

    fireEvent.click(screen.getByTestId('cabin-inbox-row-ask-a1'))
    // 2026-12-02 用户：点行 = 打开对话窗（没有「详情 / 对话」二级选择）。
    await waitFor(() => expect(screen.getByTestId('window-probe').textContent).toContain('talk'))
    expect(screen.getByTestId('window-probe').textContent).toContain('接入支付宝')
    expect(screen.queryByTestId('cabin-inbox-pop')).toBeNull()
  })

  it('待验收 / 受阻也直开对话窗，不跳任务线程', async () => {
    mockCabin(makeView({ attention: ALL_ATTENTION }))
    const capture = captureTaskOpens()
    try {
      render(
        <CabinProvider cabinId="cabin-1">
          <AskWindowsProvider attention={ALL_ATTENTION}>
            <CabinInbox />
            <WindowProbe />
          </AskWindowsProvider>
        </CabinProvider>,
      )

      fireEvent.click(screen.getByTestId('cabin-inbox-chip'))
      fireEvent.click(screen.getByTestId('cabin-inbox-row-review-t2'))
      await waitFor(() => expect(screen.getByTestId('window-probe').textContent).toContain('talk'))
      expect(screen.getByTestId('window-probe').textContent).toContain('结算台 UI')

      fireEvent.click(screen.getByTestId('cabin-inbox-chip'))
      fireEvent.click(screen.getByTestId('cabin-inbox-row-blocked-t9'))
      await waitFor(() => expect(screen.getByTestId('window-probe').textContent).toContain('收银台回归'))
      expect(capture.opened).toHaveLength(0)
    } finally {
      capture.dispose()
    }
  })

  it('待放行：计入待你定，点行在对话窗里开放行卡，确认触发后消项', async () => {
    mockCabin(makeView({ attention: [START_ATTENTION] }))
    vi.mocked(triggerTask).mockResolvedValue({} as never)
    vi.mocked(readyTask).mockResolvedValue({} as never)
    vi.mocked(resumeTask).mockResolvedValue({} as never)
    const capture = captureTaskOpens()
    try {
      render(
        <CabinProvider cabinId="cabin-1">
          <AskWindowsProvider attention={[START_ATTENTION]}>
            <CabinInbox />
            <CabinModulesLayer shared={MOCK_SHARED} />
          </AskWindowsProvider>
        </CabinProvider>,
      )

      const chip = screen.getByTestId('cabin-inbox-chip')
      expect(chip.textContent).toContain('待你定 1')
      expect(chip.textContent).toContain('1')

      fireEvent.click(chip)
      const row = screen.getByTestId('cabin-inbox-row-start-t3')
      expect(row.textContent).toContain('待放行')
      expect(row.textContent).toContain('结算台 UI')
      expect(row.textContent).toContain('放行 →')
      fireEvent.click(row)

      // 不跳任务线程：对话窗里的放行卡由汐音总结 + 选项。
      expect(capture.opened).toHaveLength(0)
      const card = await screen.findByTestId('cabin-talk-start-card')
      expect(card.textContent).toContain('汐音')
      expect(card.textContent).toContain('立即触发')
      expect(card.textContent).toContain('已入列，等你触发执行')

      fireEvent.click(screen.getByTestId('cabin-talk-start-exec'))
      await waitFor(() => expect(triggerTask).toHaveBeenCalledWith('t3'))
      expect(readyTask).not.toHaveBeenCalled()
      expect(screen.getByTestId('cabin-talk-start-receipt').textContent).toContain('已触发执行')

      // 乐观消项：重开列表已经看不到这条。
      fireEvent.click(screen.getByTestId('cabin-inbox-chip'))
      await waitFor(() => expect(screen.queryByTestId('cabin-inbox-row-start-t3')).toBeNull())
      expect(screen.getByTestId('cabin-inbox-empty').textContent).toContain('都处理完了')
    } finally {
      capture.dispose()
    }
  })

  it('待入列：对话窗的放行卡默认立即开跑 = ready → trigger；也可只入列', async () => {
    const enqueueAttn: CabinAttentionItem = {
      ...START_ATTENTION,
      id: 'start-t4',
      title: '结算台 UI · 待入列',
      detail: '规格与 phase 绑定已齐，等你入列',
      task_id: 't4',
      start_kind: 'enqueue',
      deep_link: 'task:t4',
    }
    mockCabin(makeView({ attention: [enqueueAttn] }))
    vi.mocked(readyTask).mockResolvedValue({} as never)
    vi.mocked(triggerTask).mockResolvedValue({} as never)

    render(
      <CabinProvider cabinId="cabin-1">
        <AskWindowsProvider attention={[enqueueAttn]}>
          <CabinInbox />
          <CabinModulesLayer shared={MOCK_SHARED} />
        </AskWindowsProvider>
      </CabinProvider>,
    )

    fireEvent.click(screen.getByTestId('cabin-inbox-chip'))
    fireEvent.click(screen.getByTestId('cabin-inbox-row-start-t4'))
    const card = await screen.findByTestId('cabin-talk-start-card')
    expect(card.textContent).toContain('立即开跑')
    fireEvent.click(screen.getByTestId('cabin-talk-start-exec'))
    await waitFor(() => expect(triggerTask).toHaveBeenCalledWith('t4'))
    expect(readyTask).toHaveBeenCalledWith('t4', { silentCard: true })
  })

  it('没有待办：chip 变灰、显示暂无待办，点开是「都处理完了」', () => {
    mockCabin(makeView())
    render(
      <CabinProvider cabinId="cabin-1">
        <AskWindowsProvider attention={[]}>
          <CabinInbox />
        </AskWindowsProvider>
      </CabinProvider>,
    )
    const chip = screen.getByTestId('cabin-inbox-chip')
    expect(chip.textContent).toContain('暂无待办')
    expect(chip.getAttribute('data-zero')).toBe('true')
    fireEvent.click(chip)
    expect(screen.getByTestId('cabin-inbox-empty').textContent).toContain('都处理完了')
  })
})

describe('CabinFleet · 归档闸（design 41）', () => {
  it('行尾 ⋯ → 归档：行从编队消失、进「已归档」抽屉，可撤销', async () => {
    mockCabin(makeView())
    vi.mocked(listCabinJobs).mockResolvedValue([
      job('j1', { kind: 'task', ref_id: 't1', title: '接入支付宝', status: 'done' }),
    ] as never)
    vi.mocked(listTasks).mockResolvedValue({ items: [task('t1')] as never })
    vi.mocked(archiveCabinJob).mockResolvedValue(undefined as never)
    vi.mocked(unarchiveCabinEntity).mockResolvedValue({ archived: false, already: false } as never)

    render(
      <CabinProvider cabinId="cabin-1">
        <CabinFleet />
      </CabinProvider>,
    )
    await screen.findAllByTestId(/^cabin-fleet-row-/)

    // ⋯ 展开菜单 → 归档
    fireEvent.click(screen.getByTestId('cabin-fleet-more-j1'))
    fireEvent.click(await screen.findByTestId('cabin-fleet-archive-j1'))

    await waitFor(() => expect(archiveCabinJob).toHaveBeenCalledWith('cabin-1', { kind: 'task', ref_id: 't1' }))
    // 行消失 + 已归档 1 条
    await waitFor(() => expect(screen.queryByTestId('cabin-fleet-row-j1')).toBeNull())
    expect(screen.getByTestId('cabin-fleet-archived')).toBeTruthy()

    // 展开抽屉 → 撤销
    fireEvent.click(screen.getByText(/已归档/))
    fireEvent.click(await screen.findByTestId('cabin-archived-undo-j1'))
    await waitFor(() => expect(unarchiveCabinEntity).toHaveBeenCalledWith('cabin-1', 'task', 't1'))
  })

  it('工作流作业归档走 execution kind；委派归档走它自己的端点', async () => {
    mockCabin(makeView())
    vi.mocked(listCabinJobs).mockResolvedValue([
      job('jw', { kind: 'workflow', ref_id: 'e1', title: '对账流', status: 'completed' }),
      job('jd', { kind: 'subagent', ref_id: 'd1', title: '调研', status: 'done' }),
    ] as never)
    vi.mocked(archiveCabinJob).mockResolvedValue(undefined as never)

    render(
      <CabinProvider cabinId="cabin-1">
        <CabinFleet />
      </CabinProvider>,
    )
    await screen.findAllByTestId(/^cabin-fleet-row-/)

    fireEvent.click(screen.getByTestId('cabin-fleet-more-jw'))
    fireEvent.click(await screen.findByTestId('cabin-fleet-archive-jw'))
    await waitFor(() => expect(archiveCabinJob).toHaveBeenCalledWith('cabin-1', { kind: 'workflow', ref_id: 'e1' }))

    fireEvent.click(screen.getByTestId('cabin-fleet-more-jd'))
    fireEvent.click(await screen.findByTestId('cabin-fleet-archive-jd'))
    await waitFor(() => expect(archiveCabinJob).toHaveBeenCalledWith('cabin-1', { kind: 'subagent', ref_id: 'd1' }))
  })

  it('已归档抽屉只读列表：委派不给撤销按钮', async () => {
    mockCabin(makeView())
    vi.mocked(listCabinJobs).mockResolvedValue([job('j1', { title: '还在跑' })] as never)
    vi.mocked(listCabinArchivedJobs).mockResolvedValue([
      job('ja', { kind: 'subagent', ref_id: 'd1', title: '老调研', status: 'done' }),
    ] as never)

    render(
      <CabinProvider cabinId="cabin-1">
        <CabinFleet />
      </CabinProvider>,
    )
    await screen.findAllByTestId(/^cabin-fleet-row-/)
    fireEvent.click(screen.getByText(/已归档/))
    expect(await screen.findByTestId('cabin-archived-row-ja')).toBeTruthy()
    expect(screen.queryByTestId('cabin-archived-undo-ja')).toBeNull()
  })
})

describe('CabinFleet · 只放作战实体', () => {
  it('提问行不再混进编队；编队行点开对话浮窗，▦ 开详情', async () => {
    mockCabin(makeView({ attention: ALL_ATTENTION }))
    vi.mocked(listCabinJobs).mockResolvedValue([job('j1', { title: '接入支付宝' })] as never)
    vi.mocked(listTasks).mockResolvedValue({ items: [task('t1')] as never })

    render(
      <CabinProvider cabinId="cabin-1">
        <AskWindowsProvider attention={ALL_ATTENTION}>
          <CabinFleet />
          <WindowProbe />
        </AskWindowsProvider>
      </CabinProvider>,
    )

    const rows = await screen.findAllByTestId(/^cabin-fleet-row-/)
    expect(rows).toHaveLength(1)
    expect(screen.queryByTestId('cabin-fleet-asks')).toBeNull()
    expect(screen.queryByTestId('cabin-fleet-ask-a1')).toBeNull()

    fireEvent.click(rows[0])
    await waitFor(() => expect(screen.getByTestId('window-probe').textContent).toContain('talk'))

    fireEvent.click(screen.getByTestId('cabin-fleet-detail-j1'))
    await waitFor(() => expect(screen.getByTestId('window-probe').textContent).toContain('job'))
  })

  it('只有待办、没有作业行时编队不渲染（inbox 自己独立显示）', async () => {
    mockCabin(makeView({ attention: ALL_ATTENTION }))
    vi.mocked(listCabinJobs).mockResolvedValue([])
    vi.mocked(listTasks).mockResolvedValue({ items: [] })

    render(
      <CabinProvider cabinId="cabin-1">
        <AskWindowsProvider attention={ALL_ATTENTION}>
          <CabinFleet />
          <CabinInbox />
        </AskWindowsProvider>
      </CabinProvider>,
    )

    await waitFor(() => expect(screen.queryByTestId('cabin-fleet')).toBeNull())
    expect(screen.getByTestId('cabin-inbox')).toBeInTheDocument()
    expect(screen.getByTestId('cabin-inbox-chip').textContent).toContain('3')
  })
})
