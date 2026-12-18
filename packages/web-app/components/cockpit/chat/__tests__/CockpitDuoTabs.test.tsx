// v25-duo：右栏 tab 切换 = 激活那扇窗 —— 左舷角色跟着切，不用再点窗内正文。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  swap: vi.fn(),
  setActiveWin: vi.fn(),
  state: {
    duo: {
      on: true,
      mainVisible: true,
      panes: { left: 'main', right: 'w1', single: false } as {
        left: string | null; right: string | null; single: boolean
      },
      mainSide: 'left' as const,
      withWin: 'w1' as string | null,
      stack: ['w2', 'w3'] as string[],
      order: ['w1', 'w2', 'w3'] as string[],
      swap: vi.fn(),
      flipSides: vi.fn(),
      place: vi.fn(),
      exit: vi.fn(),
      drop: vi.fn(),
    },
    wins: {
      windows: [
        { id: 'w1', title: '甲' },
        { id: 'w2', title: '乙' },
        { id: 'w3', title: '丙' },
      ],
    },
    split: { on: false },
  },
}))

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => mocks.state,
}))
vi.mock('../active-win', () => ({
  setActiveWin: (id: string | null) => mocks.setActiveWin(id),
}))
vi.mock('../use-cockpit-threads', () => ({
  useCockpitThreads: () => ({ byKey: new Map() }),
}))
vi.mock('../../gate/gate-store', () => ({
  useGateWins: () => [],
}))
vi.mock('../../gate/gate-cabins', () => ({
  useGateCabins: () => ({ cabins: [] }),
}))
vi.mock('../open-fleet-window', () => ({
  defaultConsoleRect: () => ({ x: 100, y: 100, w: 1200, h: 800 }),
}))

import { CockpitDuoTabs } from '../CockpitDuoTabs'

describe('CockpitDuoTabs — 切 tab 即激活那扇窗', () => {
  beforeEach(() => {
    mocks.setActiveWin.mockReset()
    mocks.state.duo.swap.mockReset()
    mocks.state.duo.withWin = 'w1'
  })

  it('点后台 tab → swap 换上来，同时把激活窗指到它', () => {
    render(<CockpitDuoTabs />)
    fireEvent.click(screen.getByTestId('cockpit-duo-tab-w2'))
    expect(mocks.state.duo.swap).toHaveBeenCalledWith('w2')
    expect(mocks.setActiveWin).toHaveBeenCalledWith('w2')
  })

  it('点当前 tab 不 swap，但仍激活它（从主台焦点切回来）', () => {
    render(<CockpitDuoTabs />)
    fireEvent.click(screen.getByTestId('cockpit-duo-tab-w1'))
    expect(mocks.state.duo.swap).not.toHaveBeenCalled()
    expect(mocks.setActiveWin).toHaveBeenCalledWith('w1')
  })
})

describe('CockpitDuoTabs — 主对话收起时只按右栏窗数出 tab', () => {
  beforeEach(() => {
    mocks.setActiveWin.mockReset()
    mocks.state.duo.swap.mockReset()
    mocks.state.duo.mainVisible = true
    mocks.state.duo.panes = { left: 'main', right: 'w1', single: false }
    mocks.state.duo.withWin = 'w1'
    mocks.state.duo.stack = ['w2', 'w3']
    mocks.state.duo.order = ['w1', 'w2', 'w3']
  })

  it('两扇非主对话左右各一（右栏只 1 扇）→ 不出 tab 条', () => {
    mocks.state.duo.mainVisible = false
    mocks.state.duo.panes = { left: 'w1', right: 'w2', single: false }
    mocks.state.duo.withWin = 'w2'
    mocks.state.duo.stack = ['w1']
    mocks.state.duo.order = ['w1', 'w2']
    render(<CockpitDuoTabs />)
    expect(screen.queryByTestId('cockpit-duo-tabs')).toBeNull()
  })

  it('三扇非主对话：左栏那扇不占右栏 tab，右栏仍可切后台', () => {
    mocks.state.duo.mainVisible = false
    mocks.state.duo.panes = { left: 'w2', right: 'w3', single: false }
    mocks.state.duo.withWin = 'w3'
    mocks.state.duo.stack = ['w1', 'w2']
    mocks.state.duo.order = ['w1', 'w2', 'w3']
    render(<CockpitDuoTabs />)
    expect(screen.getByTestId('cockpit-duo-tabs')).toBeTruthy()
    expect(screen.getByTestId('cockpit-duo-tab-w1')).toBeTruthy()
    expect(screen.getByTestId('cockpit-duo-tab-w3')).toBeTruthy()
    expect(screen.queryByTestId('cockpit-duo-tab-w2')).toBeNull()
  })
})
