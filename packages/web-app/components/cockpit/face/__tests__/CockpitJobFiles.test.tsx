// 作业详情「文件」页签（task home）—— 2026-12-07 目录统一收口后：
// 数据源是 Yjs（scope `task:<id>`），不再进页签就 REST 全扫一次。
// 这里钉住三件事：
//   1. 非任务作业不渲染树（只有任务类有 task home）；
//   2. 树行按 Yjs 给的 entries 渲染，.scratch / issues 默认展开；
//   3. 点文件 → readTreeFileText 走 actual 实现（doc=null/只读 → 回落 getHomeContent）。

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/lib/tasks-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tasks-api')>()
  return {
    ...actual,
    getHomeTree: vi.fn(),
    getHomeContent: vi.fn(async (_id: string, relPath: string) => ({
      path: relPath,
      content: `# ${relPath}\n`,
    })),
  }
})

vi.mock('../use-yjs-tree', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../use-yjs-tree')>()
  return {
    ...actual,
    useYjsTree: () => ({
      entries: [
        { path: '.scratch/', type: 'dir' as const, bytes: 0 },
        { path: '.scratch/plan.md', type: 'file' as const, bytes: 12 },
        { path: 'issues/', type: 'dir' as const, bytes: 0 },
        { path: 'issues/01-边界.md', type: 'file' as const, bytes: 30 },
        { path: 'spec.md', type: 'file' as const, bytes: 9 },
      ],
      dir: 'D:/ws/tasks/t1/.task',
      truncated: false,
      truncReason: null,
      maxDepth: null,
      loading: false,
      error: null,
      generation: 1,
      reload: vi.fn(),
      writable: false,
      mode: 'structure' as const,
      scope: 'task:t1',
      roomKey: null,
      connected: true,
      synced: true,
      doc: null,
    }),
  }
})

import { getHomeContent, getHomeTree } from '@/lib/tasks-api'
import { CockpitJobFiles } from '../CockpitJobFiles'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('CockpitJobFiles · task home 目录树', () => {
  it('非任务作业：不渲染树，只说明只有任务类有 home', () => {
    render(<CockpitJobFiles taskId={null} />)
    expect(screen.getByText('只有任务类作业有 task home 目录树')).toBeInTheDocument()
    expect(screen.queryByTestId('cockpit-job-files-tree')).toBeNull()
  })

  it('树行按 Yjs entries 渲染，根路径来自 scope 解析', () => {
    render(<CockpitJobFiles taskId="t1" />)
    const panel = screen.getByTestId('cockpit-job-files-tree')
    expect(panel).toBeInTheDocument()
    expect(panel.textContent).toContain('D:/ws/tasks/t1/.task')
    // 顶层文件直接可见；.scratch / issues 默认展开，内部文件也在。
    expect(screen.getByText('spec.md')).toBeInTheDocument()
    expect(screen.getByText('plan.md')).toBeInTheDocument()
  })

  it('点文件回落到 getHomeContent（doc 为 null / 只读根）并显示内容', async () => {
    render(<CockpitJobFiles taskId="t1" />)
    fireEvent.click(screen.getByText('spec.md'))
    await waitFor(() => expect(vi.mocked(getHomeContent)).toHaveBeenCalledWith('t1', 'spec.md'))
    await waitFor(() => expect(screen.getByText('# spec.md')).toBeInTheDocument())
  })

  it('不再调用旧的全量扫描接口（getHomeTree）', () => {
    render(<CockpitJobFiles taskId="t1" />)
    expect(vi.mocked(getHomeTree)).not.toHaveBeenCalled()
  })
})
