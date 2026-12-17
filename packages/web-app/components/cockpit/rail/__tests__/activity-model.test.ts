// 右栏「活动」纯模型：裁剪 / 分组 / 列表文案。
import { describe, it, expect } from 'vitest'
import type { BackgroundRunInfo, BackgroundTaskInfo, SubagentRunSummary } from '@/lib/agent/api'
import {
  activityItems,
  activityItemsFromScopes,
  activityIsLive,
  activityMeta,
  activityRightLabel,
  activityTitle,
  detectPorts,
  groupActivity,
  trimSubagentRuns,
} from '../activity-model'

function run(over: Partial<SubagentRunSummary> = {}): SubagentRunSummary {
  return {
    id: 'sa-1',
    session_id: 'sess-main',
    parent_tool_use_id: null,
    agent_type: 'Explore',
    description: '对账差异定位',
    prompt: '定位差异',
    status: 'running',
    started_at: '2026-11-21T09:38:00.000Z',
    ended_at: null,
    summary: null,
    model: 'qwen3.7-plus',
    input_tokens: 12_400,
    output_tokens: 14_800,
    cache_read_tokens: 9_600,
    cache_creation_tokens: 0,
    tool_uses: 4,
    duration_ms: null,
    step_count: 18,
    artifacts: [],
    cost_usd: 0.06,
    cost_complete: 1,
    ...over,
  }
}

const BG: BackgroundTaskInfo = {
  id: 'bg-1',
  description: 'pnpm vitest run src/settlement',
  taskType: 'local_bash',
}

describe('activity-model · 子代理裁剪', () => {
  it('运行中全留（先起的在前），已结束最近 12 条、按结束时间倒序', () => {
    const liveA = run({ id: 'live-a', started_at: '2026-11-21T09:00:00.000Z' })
    const liveB = run({ id: 'live-b', started_at: '2026-11-21T09:10:00.000Z' })
    const done = Array.from({ length: 15 }, (_, index) => run({
      id: `done-${index}`,
      status: 'completed',
      ended_at: `2026-11-21T08:${String(index).padStart(2, '0')}:00.000Z`,
    }))
    const trimmed = trimSubagentRuns([...done, liveB, liveA])
    expect(trimmed.slice(0, 2).map((item) => item.id)).toEqual(['live-a', 'live-b'])
    expect(trimmed).toHaveLength(14)
    expect(trimmed[2].id).toBe('done-14')
  })
})

describe('activity-model · 分组 / 文案', () => {
  it('liveCount = 运行中子代理 + 后台作业；已结束的子代理不算', () => {
    const items = activityItems(
      [run(), run({ id: 'sa-done', status: 'completed', ended_at: '2026-11-21T09:40:00.000Z' })],
      [BG],
    )
    const groups = groupActivity(items)
    expect(groups.subLive).toBe(1)
    expect(groups.subTotal).toBe(2)
    expect(groups.bgLive).toBe(1)
    expect(groups.liveCount).toBe(2)
  })

  it('MoA 专家单列一组、不混进子代理；计数仍进 liveCount', () => {
    const items = activityItems([
      run({ id: 'moa:run-1:1', agent_type: 'moa', description: 'DeepSeek V4 Flash · 工程视角', model: 'miyuanai/deepseek-v4-flash' }),
      run({ id: 'sa-2' }),
    ], [])
    const groups = groupActivity(items)
    expect(groups.moaLive).toBe(1)
    expect(groups.moaTotal).toBe(1)
    expect(groups.subLive).toBe(1)
    expect(groups.liveCount).toBe(2)
    const moa = items.find((item) => item.kind === 'moa')!
    expect(activityTitle(moa)).toBe('DeepSeek V4 Flash · 工程视角')
    expect(activityMeta(moa)).toContain('miyuanai/deepseek-v4-flash')
  })

  it('标题 / 元信息 / 右列读数', () => {
    const [sub, bg] = activityItems([run()], [BG])
    expect(activityTitle(sub)).toBe('对账差异定位')
    expect(activityMeta(sub)).toContain('Explore')
    expect(activityMeta(sub)).toContain('18 步')
    expect(activityMeta(sub)).toContain('36.8K tok')
    // started_at 2026-11-21T09:38Z；now 偏 2m12s
    expect(activityRightLabel(sub, Date.parse('2026-11-21T09:40:12.000Z'))).toContain('2m 12s')

    expect(activityTitle(bg)).toBe(BG.description)
    expect(activityMeta(bg)).toBe('local_bash · run_in_background')
    expect(activityRightLabel(bg, Date.now())).toBe('运行中')
  })

  it('已结束子代理右列显示终态，不再走计时', () => {
    const [done] = activityItems(
      [run({ status: 'failed', ended_at: '2026-11-21T09:40:00.000Z' })],
      [],
    )
    expect(activityRightLabel(done, Date.now())).toBe('失败')
  })
})

function bgRun(over: Partial<BackgroundRunInfo> = {}): BackgroundRunInfo {
  return {
    id: 'row-1',
    session_id: 'sess-main',
    task_id: 'bg-1',
    run_id: 'run-1',
    description: 'pnpm dev',
    task_type: 'local_bash',
    status: 'completed',
    summary: 'ready on :3001',
    output_file: 'C:/tmp/bg-1.log',
    started_at: '2026-11-24T01:40:00.000Z',
    ended_at: '2026-11-24T01:42:30.000Z',
    created_at: '2026-11-24T01:40:00.000Z',
    updated_at: '2026-11-24T01:42:30.000Z',
    ...over,
  }
}

describe('activity-model · 后台作业留档（2026-11-24 用户 #1）', () => {
  it('结束行进列表：不计 live，右列显示终态；电平里的同 id 不重复', () => {
    const items = activityItems(
      [],
      [{ id: 'bg-live', description: 'pnpm dev', taskType: 'local_bash' }],
      [
        bgRun({ task_id: 'bg-live', status: 'running', ended_at: null, description: 'pnpm dev' }),
        bgRun({ task_id: 'bg-done', description: 'vitest run' }),
        bgRun({ task_id: 'bg-fail', description: 'pnpm build', status: 'failed' }),
      ],
    )
    const backgrounds = items.filter((item) => item.kind === 'background')
    expect(backgrounds.map((item) => item.task.id)).toEqual(['bg-live', 'bg-done', 'bg-fail'])
    expect(backgrounds.filter(activityIsLive)).toHaveLength(1)

    const groups = groupActivity(items)
    expect(groups.bgLive).toBe(1)
    expect(groups.bgTotal).toBe(3)
    expect(groups.liveCount).toBe(1)

    const done = backgrounds[1]
    expect(activityRightLabel(done, Date.now())).toBe('已完成')
    expect(activityIsLive(done)).toBe(false)
    expect(activityMeta(done, Date.now())).toContain('2m 30s')
    expect(activityMeta(backgrounds[2], Date.now())).toContain('run_in_background')
  })

  it('detectPorts：命令 + 日志尾，去重且丢掉越界值', () => {
    expect(detectPorts(
      'pnpm dev --port 3000',
      '[web] ➜ Local: http://localhost:3000/\n[server] listening on :3001\nPORT=3002',
    )).toEqual([3000, 3001, 3002])
    expect(detectPorts('vite -p 5173')).toEqual([5173])
    expect(detectPorts('echo ready', 'no ports here')).toEqual([])
    expect(detectPorts('--port 99999')).toEqual([])
  })
})

describe('activity-model · 子代理不重复算后台作业（2026-11-25 用户）', () => {
  it('后台化的子代理同 id 出现两次：只留子代理那一行', () => {
    // 真机：Task 工具 run_in_background 时 task_type='local_agent'，task_id = 子代理 id。
    const items = activityItems(
      [run({ id: 'sa-bg', description: '后台子代理' })],
      [
        { id: 'sa-bg', description: '后台子代理', taskType: 'local_agent' },
        { id: 'bg-bash', description: 'pnpm dev', taskType: 'local_bash' },
      ],
      [bgRun({ task_id: 'sa-bg', task_type: 'local_agent', status: 'completed' })],
    )
    expect(items.filter((item) => item.kind === 'subagent').map((item) => item.run.id)).toEqual(['sa-bg'])
    expect(items.filter((item) => item.kind === 'background').map((item) => item.task.id)).toEqual(['bg-bash'])

    const groups = groupActivity(items)
    expect(groups.subTotal).toBe(1)
    expect(groups.bgTotal).toBe(1)
    expect(groups.bgLive).toBe(1)
  })

  it('task_type 缺失的结束留档（task_notification 补写）也按 task_id 归到子代理', () => {
    const items = activityItems(
      [],
      [],
      [bgRun({ task_id: 'sa-bg', task_type: null, status: 'completed' })],
    )
    // runs 里没有这个子代理时无法判定 → 仍按后台留档显示；有 run 时被吞掉。
    expect(items).toHaveLength(1)

    const withRun = activityItems(
      [run({ id: 'sa-bg', status: 'completed', ended_at: '2026-11-24T01:42:30.000Z' })],
      [],
      [bgRun({ task_id: 'sa-bg', task_type: null, status: 'completed' })],
    )
    expect(withRun).toHaveLength(1)
    expect(withRun[0].kind).toBe('subagent')
  })

  it('v27 多会话聚合：每条活动带上自己的来源会话 / 显示名', () => {
    const items = activityItemsFromScopes([
      {
        sessionId: 'sess-main', label: '汐音', isMain: true,
        runs: [run({ id: 'sa-main' })],
        backgrounds: [],
        backgroundRuns: [],
      },
      {
        sessionId: 'sess-win', label: '收银台对接', isMain: false,
        runs: [run({ id: 'sa-win', session_id: 'sess-win' })],
        backgrounds: [BG],
        backgroundRuns: [],
      },
    ])
    expect(items).toHaveLength(3)
    const byId = new Map(items.map((item) => [item.id, item.source]))
    expect(byId.get('subagent:sa-main')).toEqual({ sessionId: 'sess-main', label: '汐音', isMain: true })
    expect(byId.get('subagent:sa-win')).toEqual({ sessionId: 'sess-win', label: '收银台对接', isMain: false })
    expect(byId.get('background:bg-1')).toEqual({ sessionId: 'sess-win', label: '收银台对接', isMain: false })
  })
})
