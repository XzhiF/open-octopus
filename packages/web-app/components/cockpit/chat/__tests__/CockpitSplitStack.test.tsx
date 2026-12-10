// 第 4 格「后台卡片堆」组件契约（2026-12-09 第 11~13 轮用户口径）
//
//   · 卡片只画定格快照：**没有任何会话正文 / 输入框**（ChatPane 不挂载）；
//   · 点中间那张 = 激活（openStackWin）→ 那一刻才渲染整条会话；
//   · 点邻居那张 = setStackCur（滑到中间，不展开）；
//   · ◀ ▶ 到头置灰，点击走 stepStack。

import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { ReactNode } from 'react'

const state = {
  split: {
    on: true,
    pinned: false,
    layout: '4v' as const,
    slots: ['main', 'w1', 'w2', 'w3', 'w4'],
    full: null,
    rx: 0.5,
    ry: 0.5,
    stackCur: 'w3',
    stackOpen: null,
    setStackCur: vi.fn(),
    openStackWin: vi.fn(),
    backToCards: vi.fn(),
    stepStack: vi.fn(),
  },
  wins: {
    windows: [
      { id: 'w1', threadKey: 'job:a', sessionId: null, title: 'A', rect: { x: 0, y: 0, w: 400, h: 300 }, min: false },
      { id: 'w2', threadKey: 'job:b', sessionId: null, title: 'B', rect: { x: 0, y: 0, w: 400, h: 300 }, min: false },
      { id: 'w3', threadKey: 'job:c', sessionId: null, title: 'C', rect: { x: 0, y: 0, w: 400, h: 300 }, min: false },
      { id: 'w4', threadKey: 'job:d', sessionId: null, title: 'D', rect: { x: 0, y: 0, w: 400, h: 300 }, min: false },
    ],
  },
}

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => state,
}))

const threads = new Map([
  ['job:a', { key: 'job:a', kind: 'job', sessionId: 's1', taskId: null, title: 'A 会话', short: 'A 会话', state: 'run', identity: '执行者 A', ref: null, accent: '#0ff' }],
  ['job:b', { key: 'job:b', kind: 'job', sessionId: 's2', taskId: null, title: 'B 会话', short: 'B 会话', state: 'wait', identity: '执行者 B', ref: null, accent: '#ff0' }],
])

vi.mock('../use-cockpit-threads', () => ({
  useCockpitThreads: () => ({ threads: [...threads.values()], active: null, byKey: threads }),
}))

const { CockpitSplitStack } = await import('../CockpitSplitStack')

function mount(node: ReactNode) {
  return render(<>{node}</>)
}

const AREA = { x: 12, y: 72, w: 1476, h: 870 }

describe('CockpitSplitStack', () => {
  it('卡片堆只装第 4 格起的窗', () => {
    mount(<CockpitSplitStack area={AREA} />)
    expect(screen.getByTestId('cockpit-split-stack')).toBeTruthy()
    expect(screen.getByTestId('cockpit-stk-card-w3')).toBeTruthy()
    expect(screen.getByTestId('cockpit-stk-card-w4')).toBeTruthy()
    // 前 3 格不进卡片堆
    expect(screen.queryByTestId('cockpit-stk-card-w1')).toBeNull()
  })

  it('卡片是定格快照 —— 没有输入框、没有消息流', () => {
    const { container } = mount(<CockpitSplitStack area={AREA} />)
    expect(container.querySelectorAll('textarea').length).toBe(0)
    expect(container.querySelectorAll('.ck12-cwl, .ck12-cwi').length).toBe(0)
    // 每张卡都有「定格 hh:mm · 点开恢复实时」
    const freezes = [...container.querySelectorAll('.ck12-stkcard-freeze')]
    expect(freezes.length).toBe(2)
    expect(freezes[0].textContent).toContain('点开恢复实时')
  })

  it('点中间那张 = 激活（openStackWin），点邻居 = 滑到中间（setStackCur）', () => {
    state.split.setStackCur.mockClear()
    state.split.openStackWin.mockClear()
    mount(<CockpitSplitStack area={AREA} />)
    fireEvent.click(screen.getByTestId('cockpit-stk-card-w3'))
    expect(state.split.openStackWin).toHaveBeenCalledWith('w3')
    fireEvent.click(screen.getByTestId('cockpit-stk-card-w4'))
    expect(state.split.setStackCur).toHaveBeenCalledWith('w4')
    expect(state.split.openStackWin).toHaveBeenCalledTimes(1)
  })

  it('◀ ▶ 走 stepStack，到边界置灰', () => {
    state.split.stepStack.mockClear()
    mount(<CockpitSplitStack area={AREA} />)
    const prev = screen.getByTestId('cockpit-stk-prev') as HTMLButtonElement
    const next = screen.getByTestId('cockpit-stk-next') as HTMLButtonElement
    // stackCur = w3 → 索引 0（卡片堆第一张）→ 上一张置灰
    expect(prev.disabled).toBe(true)
    expect(next.disabled).toBe(false)
    fireEvent.click(next)
    expect(state.split.stepStack).toHaveBeenCalledWith(1)
  })

  it('当前卡有 is-cur，其余不是；圆点数量 = 卡片数', () => {
    const { container } = mount(<CockpitSplitStack area={AREA} />)
    const cur = container.querySelectorAll('.ck12-stkcard.is-cur')
    expect(cur.length).toBe(1)
    expect(cur[0].getAttribute('data-stkcard')).toBe('w3')
    expect(container.querySelectorAll('.ck12-stkdots i').length).toBe(2)
    expect(container.querySelectorAll('.ck12-stkdots i.is-on').length).toBe(1)
  })

  it('没到 5 扇时（不是卡片堆形态）不渲染', () => {
    const before = state.split.slots
    state.split.slots = ['main', 'w1', 'w2']
    const { container } = mount(<CockpitSplitStack area={AREA} />)
    expect(container.querySelector('.ck12-stk')).toBeNull()
    state.split.slots = before
  })
})
