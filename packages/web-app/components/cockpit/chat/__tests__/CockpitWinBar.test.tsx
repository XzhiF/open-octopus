// v22-winbar（2026-12-03 用户）：WINDOWS 条状态标识回归。
//
// 断言四条：
//   1. 条上最多 3 个（主通讯 + 2 扇），其余折进 ＋N；
//   2. 未读 → ✔ 待看，流式会话 → 转字 + 秒表；
//   3. WINDOWS 本身就是收起 / 展开按钮（没有单独的 ⌄）；
//   4. ＋N 浮层按状态排序（受阻 → 待看 → 运行中 → 已看过）。

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import type { CockpitThread } from '../../fleet/threads-model'
import { CockpitWinBar } from '../CockpitWinBar'

const mocks = vi.hoisted(() => ({
  cockpit: { value: null as unknown },
  threadsView: { value: null as unknown },
  gates: { value: [] as unknown[] },
  cabins: { value: null as unknown },
  activeWin: { value: null as string | null },
  openFleetChat: vi.fn(),
  focusGate: vi.fn(),
  setWindowMin: vi.fn(),
  openWithFocus: vi.fn(),
}))

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => mocks.cockpit.value,
}))

vi.mock('../use-cockpit-threads', () => ({
  useCockpitThreads: () => mocks.threadsView.value,
}))

vi.mock('../active-win', () => ({
  useActiveWin: () => mocks.activeWin.value,
}))

vi.mock('../../gate/gate-store', () => ({
  useGateWins: () => mocks.gates.value,
  focusGate: mocks.focusGate,
}))

vi.mock('../../gate/gate-cabins', () => ({
  useGateCabins: () => mocks.cabins.value,
}))

vi.mock('../open-fleet-window', () => ({
  openFleetChat: mocks.openFleetChat,
}))

function thread(key: string, title: string, extra: Partial<CockpitThread> = {}): CockpitThread {
  return {
    key,
    kind: 'delegation',
    sessionId: `s-${key}`,
    taskId: null,
    title,
    short: title,
    state: 'queue',
    identity: '执行者 · task-doer',
    ref: null,
    accent: '#35C7F0',
    ...extra,
  }
}

function windowOf(id: string, threadKey: string, min = false) {
  return { id, threadKey, sessionId: null, title: '', rect: { x: 0, y: 0, w: 400, h: 400 }, min }
}

beforeEach(() => {
  vi.clearAllMocks()
  const now = Date.now()
  const main = thread('main', '汐音 · 主对话', { sessionId: 's-main', kind: 'main' })
  const threads = [
    main,
    thread('t1', '退款链路压测'),
    thread('t2', '网关限流评估'),
    thread('t3', '风控规则回滚'),
    thread('t4', '向量索引重建', { state: 'blocked' }),
  ]
  mocks.threadsView.value = {
    threads,
    active: main,
    byKey: new Map(threads.map((item) => [item.key, item])),
  }
  mocks.cockpit.value = {
    wins: {
      windows: [
        windowOf('w1', 't1'),
        windowOf('w2', 't2'),
        windowOf('w3', 't3'),
        windowOf('w4', 't4'),
      ],
      setWindowMin: mocks.setWindowMin,
    },
    chatWindow: { open: true, mini: false, docked: false, openWithFocus: mocks.openWithFocus },
    threads: {
      unread: { t3: 2 },
      receipts: {},
      clearUnread: vi.fn(),
      bumpUnread: vi.fn(),
      pushReceipt: vi.fn(),
    },
    layer: { register: () => () => {}, closeTop: () => false },
  }
  mocks.gates.value = [{
    id: 'g1', cabinId: 'c1', rect: { x: 0, y: 0, w: 400, h: 400 },
    min: false, mark: '编队汇报', unread: 0, fresh: false, openedAt: now,
  }]
  mocks.cabins.value = {
    byId: new Map([['c1', {
      cabin: { id: 'c1', name: '支付中台' },
      color: '#FF5C8A',
      state: 'run',
      live: 1,
      liveSince: now - 5000,
    }]]),
    runningBySession: new Map([['s-t1', now - 65_000]]),
  }
  mocks.activeWin.value = null
})

describe('CockpitWinBar', () => {
  it('条上最多 3 个（主通讯 + 2 扇），其余折进 ＋N', () => {
    const { container } = render(<CockpitWinBar />)
    const chips = container.querySelectorAll('[data-winchip]')
    expect(chips).toHaveLength(3)
    expect(chips[0].getAttribute('data-winchip')).toBe('main')
    // 5 扇里放 2 扇 → 其余 3 扇进 ＋N。
    expect(container.querySelector('[data-testid="cockpit-winbar-more"]')?.textContent).toContain('3')
  })

  it('未读 → ✔ 待看；流式会话 → 转字 + 秒表', () => {
    const { container } = render(<CockpitWinBar />)
    const doneChip = container.querySelector('[data-testid="cockpit-winbar-chip-w3"]')
    expect(doneChip?.className).toContain('is-done')
    expect(doneChip?.querySelector('.ck12-wbchip-tail')?.textContent).toBe('✔')

    // t1 在跑，但排序里待看优先 —— 它在 ＋N 里，仍可从浮层读到运行态。
    fireEvent.click(container.querySelector('[data-testid="cockpit-winbar-more"]')!)
    const runningRow = container.querySelector('[data-testid="cockpit-winbar-pop"] .ck12-wpoprow.is-run .ck12-wbchip-clock')
    expect(runningRow).not.toBeNull()
    expect(runningRow?.querySelector('.ck12-wbchip-spin')?.textContent).toBeTruthy()
  })

  it('WINDOWS 就是收起 / 展开按钮', () => {
    const { container, getByText } = render(<CockpitWinBar />)
    fireEvent.click(getByText('WINDOWS'))
    expect(container.querySelectorAll('[data-winchip]')).toHaveLength(0)
    fireEvent.click(getByText('WINDOWS'))
    expect(container.querySelectorAll('[data-winchip]')).toHaveLength(3)
  })

  it('＋N 浮层按状态排序：受阻 → 待看 → 运行中 → 已看过', () => {
    const { container, getByTestId } = render(<CockpitWinBar />)
    fireEvent.click(getByTestId('cockpit-winbar-more'))
    const rows = [...container.querySelectorAll('.ck12-wpoprow')]
    expect(rows).toHaveLength(6)
    expect(rows[0].textContent).toContain('主通讯')
    expect(rows[1].textContent).toContain('向量索引重建')
    expect(rows[2].textContent).toContain('风控规则回滚')
    expect(rows[3].textContent).toContain('退款链路压测')
    expect(rows[4].textContent).toContain('支付中台')
    expect(rows[5].textContent).toContain('网关限流评估')
  })
})
