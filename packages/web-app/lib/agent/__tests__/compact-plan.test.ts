// design 38 · 计划卡状态派生：plan / checkpoint / halt / cancel 行 → 输入框上方卡片。
import { describe, expect, it } from 'vitest'
import type { AgentMessage } from '../types'
import { deriveCompactPlanRun, normalizePlanMessage } from '../compact-plan'

function msg(partial: Partial<AgentMessage> & Pick<AgentMessage, 'id' | 'role'>): AgentMessage {
  return {
    session_id: 's1',
    content: '',
    created_at: '2026-12-05T00:00:00.000Z',
    is_summary: false,
    is_compressed: false,
    is_edited: false,
    ...partial,
  }
}

const steps = [
  { n: 1, title: '登录页超时优化' },
  { n: 2, title: '舱籍列表时间列加宽' },
  { n: 3, title: '归档报告附录排序' },
]
const planRow = msg({
  id: 'p1', role: 'system', displayType: 'compact_plan',
  plan: { runId: 'r1', steps },
})
const checkpoint = (id: string, done: number, remaining = 3 - done) => msg({
  id, role: 'system', displayType: 'compact_checkpoint',
  planCheckpoint: { step: `S${done} 完成`, done, remaining },
})
const compactReceipt = msg({
  id: 'c1', role: 'assistant', content: '✳ 上下文已压缩：422.6K → 114.2K tokens',
})

describe('deriveCompactPlanRun', () => {
  it('没有计划行 → null', () => {
    expect(deriveCompactPlanRun([], false)).toBeNull()
    expect(deriveCompactPlanRun([checkpoint('k1', 1)], false)).toBeNull()
  })

  it('运行中：done 来自检查点，compacts 来自压缩回执', () => {
    const run = deriveCompactPlanRun([planRow, checkpoint('k1', 1), compactReceipt], true)!
    expect(run.runId).toBe('r1')
    expect(run.steps).toHaveLength(3)
    expect(run.done).toBe(1)
    expect(run.compacts).toBe(1)
    expect(run.running).toBe(true)
    expect(run.halted).toBe(false)
  })

  it('全部完成 → running=false / done=3', () => {
    const run = deriveCompactPlanRun([planRow, checkpoint('k1', 1), checkpoint('k2', 2), checkpoint('k3', 3)], false)!
    expect(run.done).toBe(3)
    expect(run.running).toBe(false)
    expect(run.halted).toBe(false)
  })

  it('停止行 → halted，卡还在（不消失）', () => {
    const run = deriveCompactPlanRun([
      planRow, checkpoint('k1', 1),
      msg({ id: 'h1', role: 'system', displayType: 'compact_plan_halt', content: '⏹ 多任务计划已停止 · 停在 1/3 步' }),
    ], false)!
    expect(run.halted).toBe(true)
    expect(run.running).toBe(false)
    expect(run.cancelled).toBe(false)
  })

  it('取消行 → cancelled（调用方据此隐藏卡）', () => {
    const run = deriveCompactPlanRun([
      planRow, checkpoint('k1', 1),
      msg({ id: 'x1', role: 'system', displayType: 'compact_plan_cancel', content: '✕ 多任务计划已取消 · 停在 1/3 步' }),
    ], false)!
    expect(run.cancelled).toBe(true)
  })

  it('刷新后流已停、计划没走完 → 按已停止呈现（不假装还在跑）', () => {
    const run = deriveCompactPlanRun([planRow, checkpoint('k1', 1)], false)!
    expect(run.running).toBe(false)
    expect(run.halted).toBe(true)
  })

  it('已停止后用户发新指令（非 auto-continue）→ 旧计划不算进行中，按已停止呈现', () => {
    // 新的一轮流已经开始（streaming=true），但这条用户消息不是计划的续跑轮
    const newUser = msg({ id: 'u2', role: 'user', content: '先去做别的活' })
    const run = deriveCompactPlanRun([planRow, checkpoint('k1', 1), newUser], true)!
    expect(run.running).toBe(false)
    expect(run.halted).toBe(true)
  })

  it('计划自身的 auto-continue 续跑轮不算用户转做别的 → 仍进行中', () => {
    const cont = msg({
      id: 'u-auto', role: 'user', content: '继续下一步：S2', via: 'auto-continue',
    })
    const run = deriveCompactPlanRun([planRow, checkpoint('k1', 1), cont], true)!
    expect(run.running).toBe(true)
    expect(run.halted).toBe(false)
  })

  it('收口回执 → done=3、不 halted（输入框上方卡隐藏，转录留回执卡）', () => {
    const doneRow = msg({
      id: 'd1', role: 'system', displayType: 'compact_plan_done',
      plan: { runId: 'r1', steps },
    })
    const run = deriveCompactPlanRun([
      planRow, checkpoint('k1', 1), checkpoint('k2', 2), checkpoint('k3', 3), doneRow,
    ], false)!
    expect(run.done).toBe(3)
    expect(run.running).toBe(false)
    expect(run.halted).toBe(false)
    expect(run.cancelled).toBe(false)
  })

  it('只有收口回执、检查点行缺失 → 也按走完处理', () => {
    const doneRow = msg({
      id: 'd1', role: 'system', displayType: 'compact_plan_done',
      plan: { runId: 'r1', steps },
    })
    const run = deriveCompactPlanRun([planRow, checkpoint('k1', 1), doneRow], false)!
    expect(run.done).toBe(3)
    expect(run.halted).toBe(false)
  })

  it('SSE 检查点行（checkpoint 字段）归一化后能推进进度，不会永远 S1 进行中', () => {
    const twelve = msg({
      id: 'p12', role: 'system', displayType: 'compact_plan',
      plan: {
        runId: 'r12',
        steps: Array.from({ length: 12 }, (_, i) => ({ n: i + 1, title: `步骤 ${i + 1}` })),
      },
    })
    // 原始 SSE 行形状：displayType=compact_checkpoint + checkpoint 对象（不是 planCheckpoint）
    const raw = {
      ...msg({
        id: 'k-sse', role: 'system', displayType: 'compact_checkpoint',
        content: '◆ 检查点 · S7 完成 · 剩余 5 步',
      }),
      checkpoint: { step: 'S7 完成', done: 7, remaining: 5 },
    }
    const normalized = normalizePlanMessage(raw)
    expect(normalized.planCheckpoint).toEqual({ step: 'S7 完成', done: 7, remaining: 5 })
    expect(normalized.checkpoint).toBeUndefined()

    const run = deriveCompactPlanRun([twelve, normalized], true)!
    expect(run.done).toBe(7)
    expect(run.running).toBe(true)
  })

  it('第二个计划行覆盖旧计划', () => {
    const second = msg({
      id: 'p2', role: 'system', displayType: 'compact_plan',
      plan: { runId: 'r2', steps: [{ n: 1, title: 'A' }, { n: 2, title: 'B' }] },
    })
    const run = deriveCompactPlanRun([planRow, checkpoint('k1', 2), second], true)!
    expect(run.runId).toBe('r2')
    expect(run.done).toBe(0)
    expect(run.steps).toHaveLength(2)
  })
})
