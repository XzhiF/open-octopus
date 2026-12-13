import { render, waitFor, cleanup } from '@testing-library/react'
import { describe, expect, it, vi, afterEach } from 'vitest'
import type { GateWin } from '../gate-store'

// 「坞开着时新开一扇隧道窗 → 它自己占一格」的守卫（2026-12-11 用户第二轮反馈）。

const splitState = {
  on: true,
  slots: ['main'] as string[],
  layout: '2v' as const,
  full: null as string | null,
  rx: 0.5,
  ry: 0.5,
  stackCur: null as string | null,
  stackOpen: null as string | null,
  place: vi.fn(),
  park: vi.fn(),
  setFull: vi.fn(),
  setLayout: vi.fn(),
  enter: vi.fn(),
  exit: vi.fn(),
  toggle: vi.fn(),
  setRatio: vi.fn(),
  swap: vi.fn(),
  setStackCur: vi.fn(),
  openStackWin: vi.fn(),
  backToCards: vi.fn(),
  stepStack: vi.fn(),
  pinned: false,
}

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => ({
    layer: { register: () => () => {} },
    split: splitState,
    // v25-duo（2026-12-11）：通道窗要读并排状态定 z-index，默认不在并排。
    duo: {
      withWin: null as string | null,
      stack: [] as string[],
      on: false,
      mainSide: 'left' as const,
      place: vi.fn(),
      swap: vi.fn(),
      exit: vi.fn(),
      drop: vi.fn(),
      flipSides: vi.fn(),
    },
    setActiveWin: vi.fn(),
    wins: { windows: [] },
  }),
}))

vi.mock('../gate-cabins', () => ({
  useGateCabins: () => ({
    loading: false,
    byId: new Map([['cab-b', {
      cabin: { id: 'cab-b', name: 'B 舱', main_session_id: 's-b' },
      code: 'B',
      color: '#2ee6d6',
      state: 'idle',
      stateText: '待命',
      attention: [],
      needCount: 0,
      running: 0,
      live: 0,
      liveSince: null,
      headline: '',
      route: 'ORG · B',
    }]]),
  }),
}))

vi.mock('../../chat/use-split-slot', () => ({
  useSplitSlot: (_key: string, rect: unknown) => ({
    inDock: false, reel: false, hidden: false, stackParked: false, stackActive: false,
    slotNo: 0, rect, tier: 'wide', canDrag: false,
  }),
}))

vi.mock('../../chat/use-dock-drag', () => ({
  useDockDrag: () => ({ onPointerDown: vi.fn() }),
}))

vi.mock('@/components/agent/chat/ChatPane', () => ({ ChatPane: () => null }))
vi.mock('@/components/cabin/cabin-provider', () => ({ useCabinOptional: () => null }))

const { CockpitGateWindow } = await import('../CockpitGateWindow')

const GATE: GateWin = {
  id: 'g1',
  cabinId: 'cab-b',
  rect: { x: 300, y: 120, w: 760, h: 640 },
  min: false,
  mark: '编队汇报',
  unread: 0,
  fresh: false,
  openedAt: Date.now(),
}

function mount() {
  return render(<CockpitGateWindow gate={GATE} shared={{} as never} />)
}

afterEach(() => {
  cleanup()
  splitState.place.mockClear()
  splitState.slots = ['main']
  splitState.on = true
})

describe('隧道窗 · 坞开着时开窗自动进坞', () => {
  it('坞开着且它还没在坞里 → split.place("gate:g1")', async () => {
    mount()
    await waitFor(() => expect(splitState.place).toHaveBeenCalledWith('gate:g1'))
    expect(splitState.place).toHaveBeenCalledTimes(1)
  })

  it('它已经在坞里 → 不重复占位', async () => {
    splitState.slots = ['main', 'gate:g1']
    mount()
    await waitFor(() => expect(splitState.place).not.toHaveBeenCalled())
  })

  it('坞没开 → 不自动进坞（保持浮窗）', async () => {
    splitState.on = false
    mount()
    await waitFor(() => expect(splitState.place).not.toHaveBeenCalled())
  })
})
