// v22-winbar（2026-12-03 用户）：WINDOWS 条状态标识回归。
//
// 断言四条：
//   1. 条上最多 5 个（主通讯 + 4 扇，2026-12-11 用户放开），其余折进 ＋N；
//   2. 未读 → ✔ 待看，流式会话 → 转字 + 秒表；
//   3. 2026-12-09 第 3 轮：WINDOWS 这个文字不要了 —— 这条只剩窗口 chip 与分屏选项；
//      点窗口 chip = 进分屏并落到那一格（原「收起 / 展开」作废，条也不再折叠）；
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
  place: vi.fn(),
  splitExit: vi.fn(),
  splitToggle: vi.fn(),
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
    split: {
      on: false,
      layout: '3c',
      slots: [] as string[],
      full: null,
      rx: 0.58,
      ry: 0.56,
      enter: vi.fn(),
      exit: mocks.splitExit,
      toggle: mocks.splitToggle,
      setLayout: vi.fn(),
      place: mocks.place,
      park: vi.fn(),
      setFull: vi.fn(),
      swap: vi.fn(),
      setRatio: vi.fn(),
    },
    threads: {
      unread: { t3: 2 },
      clearUnread: vi.fn(),
      bumpUnread: vi.fn(),
    },
    // v25-duo（2026-12-11）：窗口条要读并排状态（标「2」/「▤」），默认不在并排。
    duo: {
      withWin: null as string | null,
      stack: [] as string[],
      on: false,
      mainVisible: true,
      panes: { left: 'main', right: null, single: true } as {
        left: string | null; right: string | null; single: boolean
      },
      place: vi.fn(),
      swap: vi.fn(),
      exit: vi.fn(),
      drop: vi.fn(),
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
  it('条上最多 5 个（主通讯 + 4 扇），其余折进 ＋N', () => {
    const { container } = render(<CockpitWinBar />)
    const chips = container.querySelectorAll('[data-winchip]')
    expect(chips).toHaveLength(5)
    expect(chips[0].getAttribute('data-winchip')).toBe('main')
    // 4 扇窗 + 1 扇隧道窗 = 5 个 others，条上放 4 → 其余 1 个进 ＋N。
    expect(container.querySelector('[data-testid="cockpit-winbar-more"]')?.textContent).toContain('1')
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

  it('点窗口 chip：分屏开着 = 定位到它的格；分屏关着 = 只把窗放回来（不自动跳分屏）', () => {
    // ① 分屏关着（默认）：chip 只负责还原那扇窗，绝不顺手把分屏打开（2026-12-09 用户）。
    const off = render(<CockpitWinBar />)
    const chip = [...off.container.querySelectorAll('[data-winchip]')]
      .find((el) => el.getAttribute('data-winchip') !== 'main')!
    fireEvent.click(chip)
    expect(mocks.setWindowMin).toHaveBeenCalledWith(chip.getAttribute('data-winchip'), false)
    expect(mocks.place).not.toHaveBeenCalled()
    off.unmount()
    mocks.setWindowMin.mockClear()
    mocks.place.mockClear()

    // ② 分屏开着：点 chip = 把它定位到那一格。
    const split = (mocks.cockpit.value as { split: Record<string, unknown> }).split
    split.on = true
    split.slots = ['w1']
    const on = render(<CockpitWinBar />)
    const chip2 = [...on.container.querySelectorAll('[data-winchip]')]
      .find((el) => el.getAttribute('data-winchip') !== 'main')!
    fireEvent.click(chip2)
    expect(mocks.place).toHaveBeenCalledWith(chip2.getAttribute('data-winchip'))
    // chip 一直在条上（条不再有折叠态），也不出现 WINDOWS 字样那条 label。
    expect(on.container.querySelectorAll('[data-winchip]')).toHaveLength(5)
    expect(on.container.querySelector('[data-testid="cockpit-winbar-toggle"]')).toBeTruthy()
    split.on = false
    split.slots = []
  })

  it('点 WINDOWS 按钮 = 切换分屏（开 / 关），条不折叠', () => {
    const { container, getByTestId } = render(<CockpitWinBar />)
    const btn = getByTestId('cockpit-winbar-toggle')
    expect(btn.textContent).toContain('WINDOWS')
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(btn)
    expect(mocks.splitToggle).toHaveBeenCalledTimes(1)
    // 条不折叠：chip 一个不少
    expect(container.querySelectorAll('[data-winchip]')).toHaveLength(5)
  })

  it('分屏开着：版式选项就住在这条窗口条里（顶部坞条已退役）', () => {
    const split = (mocks.cockpit.value as { split: Record<string, unknown> }).split
    split.on = true
    split.slots = ['w3', 'w1']
    const first = render(<CockpitWinBar />)
    expect(first.getByTestId('cockpit-split-picker')).toBeTruthy()
    expect(first.container.querySelectorAll('.ck12-sdlay').length).toBe(4)
    expect(first.getByTestId('cockpit-split-exit')).toBeTruthy()
    first.unmount()
    // 坞没开时这一行里就没有版式选项
    split.on = false
    split.slots = []
    const again = render(<CockpitWinBar />)
    expect(again.queryByTestId('cockpit-split-picker')).toBeNull()
  })

  it('坞内 chip 带格号；坞开着点主通讯先退坞', () => {
    const split = (mocks.cockpit.value as { split: Record<string, unknown> }).split
    split.slots = ['w3', 'w1']
    split.on = true
    const { container } = render(<CockpitWinBar />)
    expect(
      container.querySelector('[data-testid="cockpit-winbar-chip-w3-slot"]')?.textContent,
    ).toBe('①')
    fireEvent.click(container.querySelector('[data-testid="cockpit-winbar-main"]')!)
    expect(mocks.splitExit).toHaveBeenCalledTimes(1)
    expect(mocks.openWithFocus).toHaveBeenCalledTimes(1)
  })

  // v23-split-gate（2026-12-11 用户 IT-6）：「时空隧道来的窗口现在并不能进行分屏」——
  // 坞位 id 用 gate:g1 前缀，点 chip 与舱内窗同语义（坞开 = 进坞落格，坞关 = 放出来）。
  it('时空隧道窗 chip 也能进坞（gate:g1），坞关时仍是「放出来」', () => {
    const cockpit = mocks.cockpit.value as { split: Record<string, unknown>; wins: { windows: unknown[] } }
    cockpit.wins.windows = []
    cockpit.split.on = false
    cockpit.split.slots = []
    const off = render(<CockpitWinBar />)
    const chip = off.getByTestId('cockpit-gate-chip-g1')
    expect(chip.getAttribute('data-winchip')).toBe('gate:g1')
    fireEvent.click(chip)
    expect(mocks.focusGate).toHaveBeenCalledWith('g1')
    expect(mocks.place).not.toHaveBeenCalled()
    off.unmount()
    mocks.place.mockClear()
    mocks.focusGate.mockClear()

    cockpit.split.on = true
    cockpit.split.slots = ['gate:g1']
    const on = render(<CockpitWinBar />)
    expect(on.container.querySelector('[data-testid="cockpit-gate-chip-g1-slot"]')?.textContent).toBe('①')
    fireEvent.click(on.getByTestId('cockpit-gate-chip-g1'))
    expect(mocks.place).toHaveBeenCalledWith('gate:g1')
    expect(mocks.focusGate).not.toHaveBeenCalled()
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

  // 2026-12-11 用户：「点一个激活，它的顺序就变了。让他们保持谁先打开的顺序，
  // 点击激活不要改变顺序。」—— 激活只能改高亮/徽标，不能挪位置。
  it('点击激活不改变窗口顺序（激活只改高亮）', () => {
    // 只比标题顺序，不比徽标 —— 激活本来就应该改徽标（○ → ◉），那不算顺序变化
    const titles = (root: HTMLElement) =>
      [...root.querySelectorAll('.ck12-wpop-text b')].map((el) => el.textContent)

    const first = render(<CockpitWinBar />)
    fireEvent.click(first.getByTestId('cockpit-winbar-more'))
    const before = titles(first.container)
    first.unmount()

    // 激活「网关限流评估」—— 它按打开顺序本来就排在后面，旧逻辑会把它顶到前面
    mocks.activeWin.value = 'w2'
    const second = render(<CockpitWinBar />)
    fireEvent.click(second.getByTestId('cockpit-winbar-more'))
    const after = titles(second.container)

    expect(after).toEqual(before)
    // 顺带确认激活确实生效了（该行徽标是「在看」），否则这条测试等于没测
    const activeRow = [...second.container.querySelectorAll('.ck12-wpoprow')]
      .find((row) => row.getAttribute('title') === '在看')
    expect(activeRow?.querySelector('.ck12-wpop-text b')?.textContent).toBe('网关限流评估')
  })

  it('激活不会顶掉「受阻」的优先级：受阻永远在前', () => {
    mocks.activeWin.value = 'w2'
    const { container, getByTestId } = render(<CockpitWinBar />)
    fireEvent.click(getByTestId('cockpit-winbar-more'))
    const rows = [...container.querySelectorAll('.ck12-wpoprow')]
    // 主通讯固定首位；其后第一个仍是受阻的「向量索引重建」
    expect(rows[1].querySelector('.ck12-wpop-text b')?.textContent).toBe('向量索引重建')
  })

  // 2026-12-17 用户（事项回归）：主通讯的计时没有了。
  // `visOf` 是「待看 > 运行中」——`unread.main` 一旦被累就没人清（其它线程点 chip 会清，
  // 主线程没有），主通讯 chip 永久停在 ✔ 待你看，运行中的 ⠋ 秒表永不出现。
  it('主通讯可见 → 自动清掉主未读（秒表不被 ✔ 盖住）', () => {
    const cockpit = mocks.cockpit.value as { threads: { unread: Record<string, number>; clearUnread: ReturnType<typeof vi.fn> } }
    cockpit.threads.unread = { main: 2 }
    const { container } = render(<CockpitWinBar />)
    expect(cockpit.threads.clearUnread).toHaveBeenCalledWith('main')
    // 清完未读后流式运行中的主通讯 chip 必须是「转字 + 秒表」而不是 ✔
    cockpit.threads.unread = {}
    const running = mocks.cabins.value as { runningBySession: Map<string, number | null> }
    running.runningBySession = new Map([['s-main', Date.now() - 5000]])
    const again = render(<CockpitWinBar />)
    const main = again.container.querySelector('[data-testid="cockpit-winbar-main"]')
    expect(main?.className).toContain('is-run')
    expect(main?.querySelector('.ck12-wbchip-clock')).not.toBeNull()
  })

  it('点主通讯 chip 也清主未读', () => {
    const cockpit = mocks.cockpit.value as { threads: { unread: Record<string, number>; clearUnread: ReturnType<typeof vi.fn> } }
    cockpit.threads.unread = { main: 1 }
    const { container } = render(<CockpitWinBar />)
    cockpit.threads.clearUnread.mockClear()
    fireEvent.click(container.querySelector('[data-testid="cockpit-winbar-main"]')!)
    expect(cockpit.threads.clearUnread).toHaveBeenCalledWith('main')
    expect(mocks.openWithFocus).toHaveBeenCalledTimes(1)
  })

  it('主通讯上一轮留了 ✔ 待看，新一轮开跑 → 恢复转字 + 秒表', () => {
    const running = mocks.cabins.value as { runningBySession: Map<string, number | null> }
    // 不在看主通讯；主通讯跑完一轮 → 记待看（✔）
    mocks.activeWin.value = 'w1'
    running.runningBySession = new Map([['s-main', Date.now() - 5000]])
    const view = render(<CockpitWinBar />)
    expect(view.container.querySelector('[data-testid="cockpit-winbar-main"]')?.className).toContain('is-run')
    running.runningBySession = new Map()
    view.rerender(<CockpitWinBar />)
    expect(view.container.querySelector('[data-testid="cockpit-winbar-main"]')?.className).toContain('is-done')

    // 新一轮开跑：旧 ✔ 必须让位给转字 + 秒表
    running.runningBySession = new Map([['s-main', Date.now() - 1000]])
    view.rerender(<CockpitWinBar />)
    const main = view.container.querySelector('[data-testid="cockpit-winbar-main"]')
    expect(main?.className).toContain('is-run')
    expect(main?.querySelector('.ck12-wbchip-clock')).not.toBeNull()
  })
})
