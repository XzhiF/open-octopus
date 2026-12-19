// design 38 · 计划检查点账本 / 纯函数单测。
import { describe, it, expect } from 'vitest'
import {
  CompactPlanRegistry,
  compactContinuePrompt,
  compactPlanCancelText,
  compactPlanHaltText,
  buildCompactPlanTools,
  deriveCompactPlanFromTranscript,
  isOpenCompactPlan,
  doneSteps,
  isCompactPlanCancelPrompt,
  snapshotOf,
} from '../compact-plan'

const STEPS = [
  { n: 0, title: '登录页超时优化' },
  { n: 0, title: '舱籍列表时间列加宽' },
  { n: 0, title: '归档报告附录排序' },
]

function runWith(...remaining: number[]) {
  const reg = new CompactPlanRegistry()
  reg.begin('s1', 'run-1', STEPS)
  for (const [i, r] of remaining.entries()) {
    reg.checkpoint('s1', { step: `S${i + 1} 完成`, remaining: r, note: `note-${i + 1}` })
  }
  return { reg, run: reg.get('s1')! }
}

describe('CompactPlanRegistry', () => {
  it('举计划 → 3 步编号，运行中、未压缩', () => {
    const { run } = runWith()
    expect(run.steps.map((s) => [s.n, s.title])).toEqual([
      [1, '登录页超时优化'], [2, '舱籍列表时间列加宽'], [3, '归档报告附录排序'],
    ])
    expect(run.running).toBe(true)
    expect(doneSteps(run)).toBe(0)
    expect(snapshotOf(run)).toMatchObject({ done: 0, compacts: 0, running: true, halted: false, cancelled: false })
  })

  it('检查点按 remaining 推导 done，且只增不减', () => {
    const { run } = runWith(2, 1)
    expect(doneSteps(run)).toBe(2)
    expect(run.running).toBe(true)
    // 模型口误报 remaining=2（倒退）不把 done 拉回去
    const reg = new CompactPlanRegistry()
    reg.begin('s1', 'run-1', STEPS)
    reg.checkpoint('s1', { step: 'S1', remaining: 2 })
    reg.checkpoint('s1', { step: 'S10', remaining: 2 })
    expect(doneSteps(reg.get('s1')!)).toBe(1)
  })

  it('remaining=0 → 全部完成、running=false', () => {
    const { run } = runWith(2, 1, 0)
    expect(doneSteps(run)).toBe(3)
    expect(run.running).toBe(false)
  })

  it('取消后账本删除、状态标 cancelled', () => {
    const { reg, run } = runWith(2)
    const cancelled = reg.cancel('s1')!
    expect(cancelled.cancelled).toBe(true)
    expect(cancelled.running).toBe(false)
    expect(reg.get('s1')).toBeNull()
    expect(compactPlanCancelText(cancelled)).toContain('停在 1/3 步')
    expect(run.cancelled).toBe(true)
  })

  it('停止：halted 但账本保留，done 不倒退', () => {
    const { reg } = runWith(2)
    const halted = reg.halt('s1')!
    expect(halted.halted).toBe(true)
    expect(halted.running).toBe(false)
    expect(reg.get('s1')).toBe(halted)
    expect(compactPlanHaltText(halted)).toContain('停在 1/3 步')
    expect(compactPlanHaltText(halted)).toContain('S2「舱籍列表时间列加宽」')
  })

  it('最小增量守卫：有基线且增量不足 → 跳过压缩', () => {
    const reg = new CompactPlanRegistry()
    reg.begin('s1', 'run-1', STEPS)
    expect(reg.shouldCompact('s1')).toBe(true) // 无读数 → 保守压缩
    reg.noteContext('s1', 100_000)
    expect(reg.shouldCompact('s1')).toBe(true) // 首次仍压
    reg.noteCompacted('s1')
    reg.noteContext('s1', 110_000)
    expect(reg.shouldCompact('s1')).toBe(false) // 增量 10k < 20k
    reg.noteContext('s1', 130_000)
    expect(reg.shouldCompact('s1')).toBe(true) // 30k ≥ 20k
  })
})

describe('计划工具（compact_plan / compact_checkpoint）', () => {
  function toolHandler(tools: Array<{ name: string; handler: (input: unknown) => Promise<unknown> }>, name: string) {
    const found = tools.find((t) => t.name === name)
    expect(found, `tool ${name} missing`).toBeTruthy()
    return found!.handler
  }

  it('compact_plan 建计划并触发 onPlan；compact_checkpoint 记账并触发 onCheckpoint', async () => {
    const registry = new CompactPlanRegistry()
    const calls: string[] = []
    const tools = buildCompactPlanTools({
      sessionId: 's1', runId: 'run-tool', registry,
      hooks: {
        onPlan: (run) => { calls.push(`plan:${run.steps.length}`) },
        onCheckpoint: (_run, cp) => { calls.push(`ckpt:${cp.done}/${cp.remaining}`) },
      },
    })
    const plan = await toolHandler(tools, 'compact_plan')({ steps: ['登录页超时优化', '舱籍列表时间列加宽'] })
    expect((plan as { content: Array<{ text: string }> }).content[0]!.text).toContain('计划已记录（2 步）')
    expect(registry.get('s1')!.steps.map((s) => s.n)).toEqual([1, 2])
    expect(calls).toEqual(['plan:2'])

    const ckpt = await toolHandler(tools, 'compact_checkpoint')({ step: 'S1 完成', remaining: 1, note: '入口 app.tsx' })
    expect((ckpt as { content: Array<{ text: string }> }).content[0]!.text).toContain('请立即结束本轮')
    expect(calls).toEqual(['plan:2', 'ckpt:1/1'])
    expect(doneSteps(registry.get('s1')!)).toBe(1)
    expect(compactContinuePrompt(registry.get('s1')!)).toContain('入口 app.tsx')
  })

  it('计划取消后 compact_checkpoint 不再记账', async () => {
    const registry = new CompactPlanRegistry()
    const tools = buildCompactPlanTools({ sessionId: 's1', runId: 'run-x', registry })
    await toolHandler(tools, 'compact_plan')({ steps: ['A', 'B'] })
    registry.cancel('s1')
    const res = await toolHandler(tools, 'compact_checkpoint')({ step: 'A', remaining: 1 })
    expect((res as { content: Array<{ text: string }> }).content[0]!.text).toContain('没有活动中的计划')
  })

  it('计划已停止（halted）后 compact_checkpoint 返回 ignored，不再误导模型', async () => {
    const registry = new CompactPlanRegistry()
    const tools = buildCompactPlanTools({ sessionId: 's1', runId: 'run-y', registry })
    await toolHandler(tools, 'compact_plan')({ steps: ['A', 'B'] })
    registry.halt('s1')
    const res = await toolHandler(tools, 'compact_checkpoint')({ step: 'A', remaining: 1 })
    expect((res as { content: Array<{ text: string }> }).content[0]!.text).toContain('没有活动中的计划')
  })
})

describe('转录重建计划状态（账本丢失兜底）', () => {
  const row = (displayType: string, meta: Record<string, unknown> = {}) => ({
    content: '',
    metadata: JSON.stringify({ displayType, ...meta }),
  })
  const planRow = row('compact_plan', {
    plan: { runId: 'r1', steps: [{ n: 1, title: 'A' }, { n: 2, title: 'B' }, { n: 3, title: 'C' }] },
  })

  it('计划 + 检查点 → 未收口且 done 正确', () => {
    const state = deriveCompactPlanFromTranscript([
      planRow,
      row('compact_checkpoint', { checkpoint: { step: 'A', remaining: 2, done: 1 } }),
      row('compact_plan_halt', { plan: { runId: 'r1', halted: true } }),
    ])!
    expect(state.done).toBe(1)
    expect(isOpenCompactPlan(state)).toBe(true)
  })

  it('收口回执 / 取消行 → 不再是未收口', () => {
    const done = deriveCompactPlanFromTranscript([
      planRow,
      row('compact_checkpoint', { checkpoint: { step: 'A', remaining: 2, done: 1 } }),
      row('compact_plan_done', { plan: { runId: 'r1', steps: [] } }),
    ])!
    expect(done.finished).toBe(true)
    expect(isOpenCompactPlan(done)).toBe(false)
    const cancelled = deriveCompactPlanFromTranscript([
      planRow,
      row('compact_plan_cancel', { plan: { runId: 'r1', cancelled: true } }),
    ])!
    expect(cancelled.cancelled).toBe(true)
    expect(isOpenCompactPlan(cancelled)).toBe(false)
  })

  it('没有计划行 → null', () => {
    expect(deriveCompactPlanFromTranscript([{ content: 'hi', metadata: null }])).toBeNull()
  })
})

describe('续跑提示词 / 取消意图', () => {
  it('续跑逐字带下一步标题 + 锚点', () => {
    const { run } = runWith(2)
    const prompt = compactContinuePrompt(run)!
    expect(prompt).toContain('S2 舱籍列表时间列加宽')
    expect(prompt).toContain('检查点锚点：note-1')
    expect(prompt).toContain('compact_checkpoint')
    expect(prompt).toContain('不要在同一轮开始下一步')
  })

  it('最后一步完成后不再产生续跑句子', () => {
    const { run } = runWith(2, 1, 0)
    expect(compactContinuePrompt(run)).toBeNull()
  })

  it('取消意图只认「取消 + 计划/任务/步骤」', () => {
    expect(isCompactPlanCancelPrompt('取消这个多任务')).toBe(true)
    expect(isCompactPlanCancelPrompt('终止计划吧')).toBe(true)
    expect(isCompactPlanCancelPrompt('不做了，撤掉这些步骤')).toBe(true)
    expect(isCompactPlanCancelPrompt('取消')).toBe(false)
    expect(isCompactPlanCancelPrompt('帮我看看这个任务的日志')).toBe(false)
  })
})
