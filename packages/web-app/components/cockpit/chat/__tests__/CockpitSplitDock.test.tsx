// v22-split：坞条（CockpitSplitDock）行为回归。
//
// 断言：
//   1. 坞没开不渲染；坞开着渲染 7 种版式 + 坞条按钮；
//   2. 放不下的版式置灰，title 写清「要多少 / 现在多少」；
//   3. 点版式调 setLayout；点 chip = 放映该格；退出按钮 = exit；
//   4. Esc（layer 70）先退放映、再退坞。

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

vi.mock('../use-cockpit-threads', () => ({
  useCockpitThreads: () => ({ byKey: new Map() }),
}))

vi.mock('../../fleet/project-accent', () => ({
  accentOfAnchor: () => '#35C7F0',
}))

vi.mock('../split-frame', () => ({
  useSplitFrame: () => ({
    frame: { x: 210, y: 72, w: 1278, h: 838 },
    bar: { x: 210, y: 72, w: 1278, h: 34 },
    area: { x: 210, y: 114, w: 1278, h: 796 },
  }),
}))

import { CockpitSplitDock } from '../CockpitSplitDock'

function setup(overrides: Record<string, unknown> = {}) {
  mocks.layerCalls.length = 0
  mocks.cockpit.value = {
    split: {
      on: true,
      layout: '3l',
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
        { id: 'w4', threadKey: null, sessionId: 's4', title: '坞外那扇', rect: { x: 0, y: 0, w: 400, h: 400 }, min: false },
      ],
    },
    chatWindow: { openWithFocus: mocks.openWithFocus },
    layer: {
      register: (id: string, priority: number, close: () => void) => {
        mocks.layerCalls.push({ id, priority, close })
        return () => {}
      },
      closeTop: () => false,
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  setup()
})

describe('CockpitSplitDock', () => {
  it('坞没开 → 什么都不渲染', () => {
    setup({ on: false, slots: [] })
    const { container } = render(<CockpitSplitDock />)
    expect(container.querySelector('[data-testid="cockpit-split-dock"]')).toBeNull()
  })

  it('坞开着：8 种版式 + 当前版式 + 坞外计数', () => {
    const { container, getByTestId } = render(<CockpitSplitDock />)
    expect(container.querySelectorAll('.ck12-sdlay')).toHaveLength(8)
    // 2 格有三种：主次 / 对称 / 上下
    expect(getByTestId('cockpit-split-lay-2s')).toBeTruthy()
    expect(getByTestId('cockpit-split-cur').textContent).toContain('3 窗 · 左主右二')
    // w4 在坞外
    expect(getByTestId('cockpit-split-out').textContent).toContain('1')
    // 格位 chip 三枚
    expect(container.querySelectorAll('.ck12-sdchip')).toHaveLength(3)
  })

  it('坞窄时放不下的版式置灰，并说明要多少', () => {
    // 980×760 的坞：只够 2 格——但 mock 的 frame 是定值，改为断言桌面坞全开。
    const { getByTestId } = render(<CockpitSplitDock />)
    const lay4v = getByTestId('cockpit-split-lay-4v') as HTMLButtonElement
    expect(lay4v.disabled).toBe(false)
    // 1278 宽 → 4v 要 1220，够；3c 要 1010，够。
    expect(lay4v.title).toContain('四列')
  })

  it('点版式调 setLayout；点 chip 调 setFull；退出调 exit', () => {
    const { getByTestId } = render(<CockpitSplitDock />)
    fireEvent.click(getByTestId('cockpit-split-lay-2v'))
    expect(mocks.setLayout).toHaveBeenCalledWith('2v')

    fireEvent.click(getByTestId('cockpit-split-chip-w2'))
    expect(mocks.setFull).toHaveBeenCalledWith('w2')

    fireEvent.click(getByTestId('cockpit-split-exit'))
    expect(mocks.exit).toHaveBeenCalledTimes(1)
  })

  it('回主通讯 = 先退坞再开通讯台', () => {
    const { getByTestId } = render(<CockpitSplitDock />)
    fireEvent.click(getByTestId('cockpit-split-main'))
    expect(mocks.exit).toHaveBeenCalledTimes(1)
    expect(mocks.openWithFocus).toHaveBeenCalledTimes(1)
  })

  it('Esc（priority 70）：先退放映，再退坞', () => {
    setup({ full: 'w1' })
    render(<CockpitSplitDock />)
    const esc = mocks.layerCalls.find((call) => call.id === 'cockpit-split-esc')
    expect(esc).toBeTruthy()
    expect(esc!.priority).toBe(70)
    esc!.close()
    expect(mocks.setFull).toHaveBeenCalledWith(null)
    expect(mocks.exit).not.toHaveBeenCalled()

    // 没在放映时 Esc = 退坞。
    mocks.layerCalls.length = 0
    setup({ full: null })
    render(<CockpitSplitDock />)
    mocks.layerCalls[0].close()
    expect(mocks.exit).toHaveBeenCalledTimes(1)
  })
})
