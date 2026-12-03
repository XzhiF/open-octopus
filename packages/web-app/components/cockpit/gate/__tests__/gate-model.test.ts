// 时空隧道纯模型：状态优先级 / 文案 / 代号 / 搜索。
// 状态来自服务端 CabinView（K3），这里只验展示映射不篡改真值。

import { describe, expect, it } from 'vitest'
import type { CabinAttentionItem, CabinView } from '@octopus/shared'
import type { CabinDetail } from '@/lib/cabin-api'
import {
  cabinCodeOf, gateHeadline, gateNeedCount, gateStateOf, gateStateText,
  lastActiveLabel, matchesGateQuery, pathTail, type GateCabinInfo,
} from '../gate-model'

function cabin(over: Partial<CabinDetail> = {}): CabinDetail {
  return {
    id: 'c1', name: '观测站', path: '/ws/observability', workspace_id: 'ws-1',
    main_session_id: 's-1', requirements: '', status: 'active', mainline_strategy: 'clean-main',
    org: null, version: 1, created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z', last_active_at: null, archived_at: null,
    ...over,
  }
}

function attn(over: Partial<CabinAttentionItem>): CabinAttentionItem {
  return {
    id: 'a1', job_id: null, stage: 'answer', awaiting: 'person', title: '灰度要不要继续？',
    task_id: null, repo: null, wt: null, deep_link: null, ...over,
  }
}

function view(over: Partial<CabinView> = {}): CabinView {
  return {
    cabin: cabin(),
    attention: [],
    health: { running: 0, queued: 0, dormant: 0, workers: 0, max: 3 },
    open_findings: 0,
    ...over,
  }
}

function info(over: Partial<GateCabinInfo> = {}): GateCabinInfo {
  const c = over.cabin ?? cabin()
  return {
    cabin: c, code: 'OBSERV', color: '#35C7F0', state: 'idle', stateText: '待命',
    attention: [], needCount: 0, running: 0, live: 0, liveSince: null,
    headline: '暂无待你处理的事', metaLine: '/ws/observability', lastActive: null, ...over,
  }
}

describe('cabinCodeOf / pathTail', () => {
  it('路径尾段兼容 Windows 与 POSIX', () => {
    expect(pathTail('D:\\ws\\observability')).toBe('observability')
    expect(pathTail('/ws/knowledge')).toBe('knowledge')
    expect(pathTail('')).toBe('')
  })

  it('ASCII 目录取大写代号；中文目录退回首两字', () => {
    expect(cabinCodeOf(cabin({ name: '观测站', path: '/ws/observability' }))).toBe('OBSER')
    expect(cabinCodeOf(cabin({ name: '账务中台', path: '/ws/fin-core' }))).toBe('FINCO')
    expect(cabinCodeOf(cabin({ name: '账务中台', path: '/Users/x/账务中台' }))).toBe('账务')
  })

  it('自动生成的 cabin-<ts> 工作区不用 CABIN，退回舱名', () => {
    expect(cabinCodeOf(cabin({ name: 'c端登录舱', path: '/x/cabin-1116-075809-22fd25' }))).toBe('C端')
    expect(cabinCodeOf(cabin({ name: 'Observability', path: '/x/cabin-1116-075809-22fd25' }))).toBe('OBSER')
  })
})

describe('gateStateOf / gateStateText', () => {
  it('受阻优先于待验收 / 在跑', () => {
    const v = view({
      attention: [attn({ stage: 'blocked', awaiting: 'person' }), attn({ id: 'a2', stage: 'review' })],
      health: { running: 2, queued: 0, dormant: 0, workers: 1, max: 3 },
    })
    expect(gateStateOf(v)).toBe('blocked')
    expect(gateStateText('blocked', v)).toBe('受阻 1')
  })

  it('待验收次之；文案带条数', () => {
    const v = view({ attention: [attn({ stage: 'review' }), attn({ id: 'a2', stage: 'approval' })], health: { running: 1, queued: 0, dormant: 0, workers: 0, max: 3 } })
    expect(gateStateOf(v)).toBe('review')
    expect(gateStateText('review', v)).toBe('待验收 2')
  })

  it('在跑 > 待你；数字来自 health.running', () => {
    const running = view({ health: { running: 2, queued: 0, dormant: 0, workers: 1, max: 3 } })
    expect(gateStateOf(running)).toBe('run')
    expect(gateStateText('run', running)).toBe('在跑 2')

    const asking = view({ attention: [attn({}), attn({ id: 'a2', stage: 'adjudicate' })] })
    expect(gateStateOf(asking)).toBe('wait')
    expect(gateStateText('wait', asking)).toBe('待你 2')
  })

  it('2026-12-03 用户：主对话流式（live）也算在跑，文案写「运行中」', () => {
    const idle = view()
    expect(gateStateOf(idle, 'active', 0)).toBe('idle')
    expect(gateStateOf(idle, 'active', 1)).toBe('run')
    expect(gateStateText('run', idle, 'active', 1)).toBe('运行中')
    // 有工作流执行时仍报作业数；live 不再另起一套词。
    const running = view({ health: { running: 2, queued: 0, dormant: 0, workers: 1, max: 3 } })
    expect(gateStateText('run', running, 'active', 1)).toBe('在跑 2')
  })

  it('受阻 / 待验收仍压过「会话在跑」', () => {
    expect(gateStateOf(view({ attention: [attn({ stage: 'blocked' })] }), 'active', 1)).toBe('blocked')
    expect(gateStateOf(view({ attention: [attn({ stage: 'review' })] }), 'active', 1)).toBe('review')
  })

  it('没有活 -> 待命；草稿 / 休眠按舱状态说清楚', () => {
    expect(gateStateOf(view(), 'active')).toBe('idle')
    expect(gateStateText('idle', view(), 'active')).toBe('待命')
    expect(gateStateText('idle', view(), 'draft')).toBe('草稿')
    expect(gateStateText('idle', view(), 'dormant')).toBe('休眠')
  })
})

describe('gateNeedCount / gateHeadline', () => {
  it('只数 awaiting=person', () => {
    const v = view({
      attention: [
        attn({ id: 'a1', awaiting: 'person' }),
        attn({ id: 'a2', awaiting: 'working' }),
        attn({ id: 'a3', awaiting: 'person', stage: 'review' }),
      ],
    })
    expect(gateNeedCount(v)).toBe(2)
  })

  it('星门最后一行优先最紧要的待办，其次运行中作业 / 主对话', () => {
    const v = view({ attention: [attn({ title: 'P99 抬升，先停住' })] })
    expect(gateHeadline(v)).toBe('P99 抬升，先停住')
    expect(gateHeadline(view({ health: { running: 2, queued: 0, dormant: 0, workers: 1, max: 3 } }))).toBe('在跑 2 项作业')
    expect(gateHeadline(view(), 'active', 1)).toBe('主对话在跑')
    expect(gateHeadline(view(), 'draft')).toBe('舱还是草稿 · 还没有主对话')
  })
})

describe('lastActiveLabel', () => {
  const now = Date.parse('2026-12-01T12:00:00.000Z')
  it('刚刚 / 分钟 / 小时 / 天 / 日期', () => {
    expect(lastActiveLabel('2026-12-01T11:59:40.000Z', now)).toBe('刚刚')
    expect(lastActiveLabel('2026-12-01T11:48:00.000Z', now)).toBe('12m前')
    expect(lastActiveLabel('2026-12-01T09:00:00.000Z', now)).toBe('3h前')
    expect(lastActiveLabel('2026-11-29T12:00:00.000Z', now)).toBe('2d前')
    expect(lastActiveLabel('2026-11-01T12:00:00.000Z', now)).toBe('11-01')
    expect(lastActiveLabel(null, now)).toBe('未活跃')
  })
})

describe('matchesGateQuery', () => {
  const row = info({ cabin: cabin({ name: '观测站', path: '/ws/observability', org: 'XzhiF' }) })
  it('舱名 / 代号 / 路径 / org 都命中；空查询全通过', () => {
    expect(matchesGateQuery(row, '观测')).toBe(true)
    expect(matchesGateQuery(row, 'obs')).toBe(true)
    expect(matchesGateQuery(row, 'observability')).toBe(true)
    expect(matchesGateQuery(row, 'xzhif')).toBe(true)
    expect(matchesGateQuery(row, '调度')).toBe(false)
    expect(matchesGateQuery(row, '   ')).toBe(true)
  })
})
