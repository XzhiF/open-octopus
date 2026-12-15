// v22-split：分屏的两块行为回归（2026-12-09 第 3 轮口径）。
//
// 顶部坞条已退役，所以断言拆成两块：
//   · SplitLayoutPicker —— 版式选项（住在底部窗口条那一行）：N 格 / 8 版式 / 置灰原因 /
//     点版式 setLayout / 放映时「回分屏」/ 退出 exit；
//   · CockpitSplitDock —— 只剩覆盖层：格线 + 落点，以及 Esc（layer 70）两级退出。
// 另外钉住：格子顶 = 坞区顶（不再为坞条让 42px，与左编队栏同一水平线）。

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  cockpit: { value: null as unknown },
  layerCalls: [] as { id: string; priority: number; close: () => void }[],
  setLayout: vi.fn(),
  setFull: vi.fn(),
  exit: vi.fn(),
  openWithFocus: vi.fn(),
}))

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => mocks.cockpit.value,
}))

vi.mock('@/components/cabin/CockpitProvider', () => ({
  useCockpit: () => ({ mood: 'idle' }),
}))

vi.mock('../use-cockpit-threads', () => ({
  useCockpitThreads: () => ({ byKey: new Map() }),
}))

vi.mock('../../fleet/project-accent', () => ({
  accentOfAnchor: () => '#35C7F0',
}))

vi.mock('../split-frame', () => ({
  useSplitFrame: () => ({
    frame: { x: 210, y: 72, w: 1278, h: 838 },
    area: { x: 210, y: 72, w: 1278, h: 838 },
  }),
  // 第 10 轮：分屏/SCENE 浮层切换后要重量一次坞区（让左栏让出的宽度生效）
  refreshSplitFrame: () => ({ frame: { x: 210, y: 72, w: 1278, h: 838 }, area: { x: 210, y: 72, w: 1278, h: 838 } }),
}))

import { CockpitSplitDock, SplitLayoutPicker } from '../CockpitSplitDock'

function setup(overrides: Record<string, unknown> = {}) {
  mocks.layerCalls.length = 0
  mocks.cockpit.value = {
    split: {
      on: true,
      layout: '3c',
      slots: ['w1', 'w2', 'w3'],
      full: null,
      rx: 0.58,
      ry: 0.56,
      setLayout: mocks.setLayout,
      setFull: mocks.setFull,
      exit: mocks.exit,
      ...overrides,
    },
    wins: {
      windows: [
        { id: 'w1', threadKey: null, sessionId: 's1', title: '收银台对接', rect: { x: 0, y: 0, w: 400, h: 400 }, min: false },
        { id: 'w2', threadKey: null, sessionId: 's2', title: 'M2 · 限流阈值', rect: { x: 0, y: 0, w: 400, h: 400 }, min: false },
        { id: 'w3', threadKey: null, sessionId: 's3', title: 'M1 · 退款链路', rect: { x: 0, y: 0, w: 400, h: 400 }, min: false },
      ],
    },
    chatWindow: { openWithFocus: mocks.openWithFocus },
    layer: {
      register: (id: string, priority: number, close: () => void) => {
        mocks.layerCalls.push({ id, priority, close })
        return () => {}
      },
      closeTop: () => false,
      peekTop: () => null,
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  setup()
})

describe('SplitLayoutPicker（底部那一行的版式选项）', () => {
  it('坞没开 → 不渲染（这一行只留窗口 chip）', () => {
    setup({ on: false, slots: [] })
    const { container } = render(<SplitLayoutPicker />)
    expect(container.querySelector('[data-testid="cockpit-split-picker"]')).toBeNull()
  })

  it('坞开着：4 种版式（全是左右排列）+ 「N 格」，没有顶部坞条', () => {
    const { container, getByTestId } = render(<SplitLayoutPicker />)
    // 2026-12-09 第 18 轮：2h / 3l / 3t / 4g 下线，只剩 2v / 2s / 3c / 4v。
    expect(container.querySelectorAll('.ck12-sdlay')).toHaveLength(4)
    expect(getByTestId('cockpit-split-lay-2s')).toBeTruthy()
    expect(getByTestId('cockpit-split-cur').textContent).toBe('3 格')
    // 坞条那套结构（标记 / 名称 / 汐音灯 / 主通讯）已经不在了。
    expect(container.querySelector('.ck12-sdock')).toBeNull()
    expect(container.querySelector('[data-testid="cockpit-split-main"]')).toBeNull()
  })

  it('点版式 = setLayout；退出 = exit', () => {
    const { getByTestId } = render(<SplitLayoutPicker />)
    fireEvent.click(getByTestId('cockpit-split-lay-2v'))
    expect(mocks.setLayout).toHaveBeenCalledWith('2v')
    fireEvent.click(getByTestId('cockpit-split-exit'))
    expect(mocks.exit).toHaveBeenCalledTimes(1)
  })

  it('放映中才出现「回分屏」，点了 = setFull(null)', () => {
    const first = render(<SplitLayoutPicker />)
    expect(first.queryByTestId('cockpit-split-restore')).toBeNull()
    first.unmount()
    setup({ full: 'w2' })
    const { getByTestId } = render(<SplitLayoutPicker />)
    fireEvent.click(getByTestId('cockpit-split-restore'))
    expect(mocks.setFull).toHaveBeenCalledWith(null)
  })

  it('放不下的版式置灰，title 写清「要多少」', () => {
    const { getByTestId } = render(<SplitLayoutPicker />)
    // mock 坞 1278 宽：4v 要 1220 → 可用；这里只钉口径（title 带场景 + 原因位）。
    const lay = getByTestId('cockpit-split-lay-4v') as HTMLButtonElement
    expect(lay.disabled).toBe(false)
    expect(lay.title).toContain('四列')
  })
})

describe('CockpitSplitDock（覆盖层：格线 + 落点）', () => {
  it('坞没开 → 什么都不渲染', () => {
    setup({ on: false, slots: [] })
    const { container } = render(<CockpitSplitDock />)
    expect(container.querySelector('[data-testid="cockpit-split-grip-rx"]')).toBeNull()
    expect(container.querySelector('[data-testid="cockpit-split-dock"]')).toBeNull()
  })

  it('3c 固定比例：一条格线都没有（上下排下线后也没有横线），且不渲染坞条', () => {
    const { container } = render(<CockpitSplitDock />)
    expect(container.querySelector('[data-testid="cockpit-split-grip-rx"]')).toBeNull()
    expect(container.querySelector('[data-testid="cockpit-split-grip-ry"]')).toBeNull()
    // 顶部坞条已退役：覆盖层里不该再出现那条 34px 的条。
    expect(container.querySelector('.ck12-sdock')).toBeNull()
  })

  it('2s（左右对称）没有可拖的主分割线', () => {
    setup({ layout: '2s' })
    const { container } = render(<CockpitSplitDock />)
    expect(container.querySelector('[data-testid="cockpit-split-grip-rx"]')).toBeNull()
    expect(container.querySelector('[data-testid="cockpit-split-grip-ry"]')).toBeNull()
  })

  it('Esc（priority 70）：先退放映，再退坞', () => {
    setup({ full: 'w1' })
    const first = render(<CockpitSplitDock />)
    const esc = mocks.layerCalls.find((call) => call.id === 'cockpit-split-esc')
    expect(esc).toBeTruthy()
    expect(esc!.priority).toBe(70)
    esc!.close()
    expect(mocks.setFull).toHaveBeenCalledWith(null)
    expect(mocks.exit).not.toHaveBeenCalled()
    first.unmount()

    mocks.layerCalls.length = 0
    setup({ full: null })
    render(<CockpitSplitDock />)
    mocks.layerCalls[0].close()
    expect(mocks.exit).toHaveBeenCalledTimes(1)
  })
})

/**
 * v25 回归（2026-12-11 用户：「超过 4 个窗口的分屏，第 4 个格子后台卡片切换的
 * 机制好像被改没了」）—— 把这条链路钉死在单测里，防止再被顺手删掉：
 *   4 格版式 + 坞里 >4 扇 → 第 4 格由 CockpitSplitStack 接管（卡片堆），
 *   卡片按 slots.slice(3) 来；stackOpen 有值时第 4 格交回那扇窗自己渲染。
 */
describe('第 4 格后台卡片堆（v25 回归钉子）', () => {
  const FIVE = ['main', 'w1', 'w2', 'w3', 'w4']

  it('4v + 5 扇 → 卡片堆出现，装的是第 4 格起的两扇', () => {
    setup({ layout: '4v', slots: FIVE, stackCur: null, stackOpen: null })
    const { container, getByTestId } = render(<CockpitSplitDock />)
    expect(getByTestId('cockpit-split-stack')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid^="cockpit-stk-card-"]')).toHaveLength(2)
    expect(getByTestId('cockpit-stk-card-w3')).toBeTruthy()
    expect(getByTestId('cockpit-stk-card-w4')).toBeTruthy()
  })

  it('4v + 正好 4 扇 → 不出来（各占一格）', () => {
    setup({ layout: '4v', slots: ['main', 'w1', 'w2', 'w3'], stackCur: null, stackOpen: null })
    const { container } = render(<CockpitSplitDock />)
    expect(container.querySelector('[data-testid="cockpit-split-stack"]')).toBeNull()
  })

  it('3c（3 格版式）+ 5 扇 → 不出来（多的进底部条，不是卡片堆）', () => {
    setup({ layout: '3c', slots: FIVE, stackCur: null, stackOpen: null })
    const { container } = render(<CockpitSplitDock />)
    expect(container.querySelector('[data-testid="cockpit-split-stack"]')).toBeNull()
  })

  it('stackOpen 有值 → 第 4 格交回那扇窗，卡片堆让位', () => {
    setup({ layout: '4v', slots: FIVE, stackCur: 'w4', stackOpen: 'w4' })
    const { container } = render(<CockpitSplitDock />)
    expect(container.querySelector('[data-testid="cockpit-split-stack"]')).toBeNull()
  })

  it('第 4 格不上船员（只有前三格有 wactor）', () => {
    setup({ layout: '4v', slots: FIVE, stackCur: null, stackOpen: null })
    const { container } = render(<CockpitSplitDock />)
    expect(container.querySelectorAll('.ck12-wactor')).toHaveLength(3)
  })
})
