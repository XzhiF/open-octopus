// 回归（2026-11-30 用户）：重开桌面端进全舱，编队里每条会话都挂一枚红 1。
//
// 两个前提被写混在「新委派 = 汐音 relay」里：
//   1. 编队首帧 rows=[]，旧逻辑此时就把空集合记成基线 —— 数据到达后所有已存在的
//      委派都被当作「刚派单」，逐条 bumpUnread；
//   2. 人自开会话（origin=user）与汐音委派同一本账，但它不是 relay，不该报信 / 累未读。
//
// 这里用真实 effect、假 provider：断言基线落在第一份真实编队之后，且只有后来的
// 汐音委派触发报信。

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import type { CockpitRow } from '../../fleet/fleet-model'
import type { CockpitFleetContextValue } from '../../fleet/CockpitFleetProvider'
import type { CockpitThread } from '../../fleet/threads-model'
import { CockpitThreadActivity } from '../CockpitThreadActivity'

const mocks = vi.hoisted(() => ({
  fleet: { value: null as unknown },
  threadsView: { value: null as unknown },
  bumpUnread: vi.fn(),
  pushReceipt: vi.fn(),
  clearUnread: vi.fn(),
  markArrival: vi.fn(),
  edge: vi.fn(),
}))

vi.mock('@/components/providers/chat-sessions', () => ({
  useChatSessions: () => ({ sessions: [] }),
}))

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => ({
    threads: {
      unread: {},
      receipts: {},
      clearUnread: mocks.clearUnread,
      bumpUnread: mocks.bumpUnread,
      pushReceipt: mocks.pushReceipt,
    },
    chatWindow: { open: true, mini: false, docked: false },
    wins: { windows: [] },
    fx: { edge: mocks.edge },
    markArrival: mocks.markArrival,
  }),
}))

vi.mock('../../fleet/CockpitFleetProvider', () => ({
  useCockpitFleet: () => mocks.fleet.value,
}))

vi.mock('../use-cockpit-threads', () => ({
  useCockpitThreads: () => mocks.threadsView.value,
}))

function fleet(over: Partial<CockpitFleetContextValue> = {}): CockpitFleetContextValue {
  return {
    rows: [],
    mainSessionId: null,
    counts: null,
    arrivals: [],
    loading: true,
    error: null,
    refetch: () => {},
    ...over,
  }
}

const COUNTS: CockpitFleetContextValue['counts'] = {
  need: 0, run: 0, queue: 0, done: 0, perCabin: {}, jobs: 0, sessions: null,
}

function delegationRow(id: string, origin: 'xiyin' | 'user'): CockpitRow {
  return {
    key: `delegation:${id}`,
    kind: 'delegation',
    cabinId: 'c1',
    cabinName: '舱一',
    delegation: {
      id,
      cabin_id: 'c1',
      title: `会话 ${id}`,
      intent_text: '',
      brief: null,
      autonomy: 'hands-off',
      state: 'done',
      origin,
      doer_session_id: `s-${id}`,
      result_summary: null,
      created_at: '2026-11-30T00:00:00.000Z',
      updated_at: '2026-11-30T00:00:00.000Z',
      ended_at: '2026-11-30T00:00:00.000Z',
      archived_at: null,
      handle: id,
      color: null,
    },
    pct: null,
  }
}

function threadOf(row: Extract<CockpitRow, { kind: 'delegation' }>): CockpitThread {
  return {
    key: row.key,
    kind: 'delegation',
    sessionId: row.delegation.doer_session_id,
    taskId: null,
    title: row.delegation.title,
    short: row.delegation.handle ?? row.delegation.title,
    state: 'queue',
    identity: '本人 · 直接对话',
    ref: { kind: 'delegation', cabinId: row.cabinId, id: row.delegation.id },
    accent: '#000',
  }
}

/** 把一份编队快照塞进假 provider —— 下一次 rerender 时 effect 读它。 */
function stage(rows: CockpitRow[], counts: CockpitFleetContextValue['counts']) {
  mocks.fleet.value = fleet({ rows, counts })
  const threads = rows.filter((row) => row.kind === 'delegation').map(threadOf)
  mocks.threadsView.value = {
    threads,
    byKey: new Map(threads.map((thread) => [thread.key, thread] as const)),
    active: null,
  }
}

describe('CockpitThreadActivity — 委派 relay 未读', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stage([], null)
  })

  it('编队首帧不建立基线：历史委派不报信、不累未读', () => {
    const { rerender } = render(<CockpitThreadActivity />)

    // 首帧：rows=[]、counts=null（编队还在加载）——不能把空集合记成基线。
    expect(mocks.bumpUnread).not.toHaveBeenCalled()

    const user = delegationRow('u1', 'user')
    const existing = delegationRow('d1', 'xiyin')
    stage([user, existing], COUNTS)
    rerender(<CockpitThreadActivity />)

    // 第一份真实编队：全部是「已存在」的，没有任何一条算新派单。
    expect(mocks.bumpUnread).not.toHaveBeenCalled()
    expect(mocks.pushReceipt).not.toHaveBeenCalled()
    expect(mocks.markArrival).not.toHaveBeenCalled()
  })

  it('第一份编队之后新到的汐音委派才报信；人自开会话永远不报', () => {
    const { rerender } = render(<CockpitThreadActivity />)

    const existing = delegationRow('d1', 'xiyin')
    stage([existing], COUNTS)
    rerender(<CockpitThreadActivity />)

    const fresh = delegationRow('d2', 'xiyin')
    const user = delegationRow('u1', 'user')
    stage([existing, fresh, user], COUNTS)
    rerender(<CockpitThreadActivity />)

    expect(mocks.bumpUnread).toHaveBeenCalledTimes(1)
    expect(mocks.bumpUnread).toHaveBeenCalledWith('delegation:d2')
    expect(mocks.bumpUnread).not.toHaveBeenCalledWith('delegation:u1')
    expect(mocks.pushReceipt).toHaveBeenCalledTimes(1)
    expect(mocks.pushReceipt).toHaveBeenCalledWith('delegation:d2', expect.stringContaining('relay'))
  })
})
