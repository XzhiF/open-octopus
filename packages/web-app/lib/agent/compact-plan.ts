// design 38 · 计划卡状态派生（与输入框上方 PlanStrip 共用）。
//
// 真相只有一份：转录里的消息行。
//   compact_plan           → 步骤清单（计划开始；转录不展示，只供上方常驻卡派生）
//   compact_checkpoint     → 完成到第几步
//   compact_plan_halt      → 用户/系统停下（计划留在原地）
//   compact_plan_cancel    → Agent 取消（计划卡消失）
//   compact_plan_done      → 收口回执（转录末尾的完整计划卡；常驻卡随之消失）
//   助手行含「上下文已压缩：」→ 压缩计次
// 前端不自己维护第二份运行状态；SSE 的 plan_message 只是把行追加进 messages。

import type { AgentMessage } from './types'

export interface CompactPlanStep {
  n: number
  title: string
}

export interface CompactPlanRun {
  runId: string
  steps: CompactPlanStep[]
  /** 已完成步数（0..steps.length）。 */
  done: number
  /** 已经发生过的上下文压缩次数。 */
  compacts: number
  running: boolean
  halted: boolean
  cancelled: boolean
}

export function deriveCompactPlanRun(
  messages: AgentMessage[],
  streaming: boolean,
): CompactPlanRun | null {
  let run: CompactPlanRun | null = null
  for (const m of messages) {
    if (m.displayType === 'compact_plan' && m.plan?.steps?.length) {
      run = {
        runId: m.plan.runId ?? m.id,
        steps: m.plan.steps.map((s) => ({ n: s.n, title: s.title })),
        done: 0,
        compacts: 0,
        running: false,
        halted: false,
        cancelled: false,
      }
      continue
    }
    if (!run) continue
    if (m.displayType === 'compact_checkpoint' && m.planCheckpoint) {
      const done = Number.isFinite(m.planCheckpoint.done)
        ? m.planCheckpoint.done
        : Math.max(0, run.steps.length - m.planCheckpoint.remaining)
      run.done = Math.max(run.done, Math.min(run.steps.length, done))
      continue
    }
    if (m.displayType === 'compact_plan_halt') { run.halted = true; continue }
    if (m.displayType === 'compact_plan_cancel') { run.cancelled = true; continue }
    // 收口回执：服务端在最后一步之后补的完整计划卡。即使中途检查点行缺失，
    // 也以这条回执为准把计划标成走完（常驻卡随之消失）。
    if (m.displayType === 'compact_plan_done') {
      run.done = run.steps.length
      continue
    }
    if (m.role === 'assistant' && m.content.includes('上下文已压缩：')) run.compacts += 1
  }
  if (!run || run.cancelled) return run
  run.running = streaming && !run.halted && run.done < run.steps.length
  // 刷新 / 服务重启后不再有流：没走完、没被取消、也没有 halt 行时按「已停止」呈现，
  // 不再假装还在跑。
  if (!streaming && !run.halted && run.done < run.steps.length) run.halted = true
  return run
}
