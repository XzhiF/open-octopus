// classic 变更窗（2026-12-02）：只读 cwd 工作区改动 —— 文件级状态 + ± 行。
// 数据口径 = GET /api/cabins/:id/worktree-changes；这里钉住渲染与空态文案。

import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const changesMock = vi.hoisted(() => ({
  state: { kind: 'ok' as 'ok' | 'not-git' },
}))

vi.mock('@/lib/cabin-api', () => ({
  getCabinWorktreeChanges: vi.fn(async () => (
    changesMock.state.kind === 'ok'
      ? {
        dir: 'C:/cabin',
        repos: [{
          name: 'cabin-repo', dir: 'C:/cabin', branch: 'feat-x', head: 'abc1234',
          error: null, truncated: false,
          files: [
            { path: 'src/a.ts', status: 'M', adds: 12, dels: 3 },
            { path: 'src/old.ts', status: 'D', adds: 0, dels: 88 },
            { path: 'src/new.ts', status: '?', adds: 40, dels: 0, untracked: true },
          ],
        }],
      }
      : {
        dir: 'C:/cabin',
        repos: [{
          name: 'cabin-repo', dir: 'C:/cabin', branch: null, head: null,
          error: '不是 git 仓库', truncated: false, files: [],
        }],
      }
  )),
}))

vi.mock('../../cabin-provider', () => ({
  useCabinContext: () => ({ cabinId: 'c1', cabin: { name: '测试舱', path: 'C:/cabin' } }),
}))

import { CabinChanges } from '../CabinChanges'

describe('CabinChanges（classic 变更窗）', () => {
  it('列出文件改动：状态 / 路径 / ± 行 / 未跟踪，并标注只读', async () => {
    changesMock.state.kind = 'ok'
    render(<CabinChanges />)
    await waitFor(() => expect(screen.getByTestId('cabin-changes-list')).toBeTruthy())

    expect(screen.getByText('src/a.ts')).toBeTruthy()
    expect(screen.getByText('src/old.ts')).toBeTruthy()
    expect(screen.getByText('src/new.ts')).toBeTruthy()
    expect(screen.getByText('未跟踪')).toBeTruthy()
    expect(screen.getByText('只读')).toBeTruthy()
    expect(screen.getByText('+52')).toBeTruthy()
    expect(screen.getByText('−91')).toBeTruthy()
    expect(screen.getByText(/提交 \/ 验收 \/ 归档在任务里做/)).toBeTruthy()
  })

  it('cwd 不是 git 仓库：入口照常，窗内说明原因', async () => {
    changesMock.state.kind = 'not-git'
    render(<CabinChanges />)
    await waitFor(() => expect(screen.getByText(/不是 git 仓库/)).toBeTruthy())
    expect(screen.getByText(/只在 cwd 本身是独立 git 仓库时有内容/)).toBeTruthy()
  })
})
