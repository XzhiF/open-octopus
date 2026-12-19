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

/**
 * 归一化 `plan_message` SSE 行：落库 metadata 里检查点字段叫 `checkpoint`，
 * 服务端 SSE 行原样摊平后也带着 `checkpoint`（对象），而 AgentMessage 读的是
 * `planCheckpoint`。不转换的话实时流里 progress 永远停在 0（S1 进行中、其余
 * 等待）—— 只有刷新后走 GET（parseMessageMetadata 会映射）才对。
 */
export function normalizePlanMessage(
  message: AgentMessage & { checkpoint?: unknown },
): AgentMessage {
  if (message.planCheckpoint) return message
  const cp = message.checkpoint
  if (!cp || typeof cp !== 'object') return message
  const { checkpoint: _rewindFlag, ...rest } = message
  return { ...rest, planCheckpoint: cp as NonNullable<AgentMessage['planCheckpoint']> }
}

export function deriveCompactPlanRun(
  messages: AgentMessage[],
  streaming: boolean,
): CompactPlanRun | null {
  let run: CompactPlanRun | null = null
  // 计划开始之后出现「非 auto-continue 的用户消息」= 用户已经转去做别的活。
  // 此时全局 streaming 即使为 true 也是新那一轮的流，不能把旧计划算成「进行中」
  // （2026-12-19 用户：停掉后交代别的活，旧计划卡不该诈尸）。
  let realUserAfterPlan = false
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
      realUserAfterPlan = false
      continue
    }
    if (!run) continue
    if (m.role === 'user') {
      // 服务端代发的续跑轮（via='auto-continue'）仍属于这份计划；其余用户消息
      // 都意味着人已经开口说了别的事。
      if (m.via === 'auto-continue') realUserAfterPlan = false
      else realUserAfterPlan = true
      continue
    }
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
  run.running = streaming && !run.halted && !realUserAfterPlan && run.done < run.steps.length
  // 刷新 / 服务重启后不再有流，或用户已经转去做别的活：没走完、没被取消、
  // 也没有 halt 行时按「已停止」呈现（不假装还在跑），并允许用户手动关闭。
  if ((!streaming || realUserAfterPlan) && !run.halted && run.done < run.steps.length) run.halted = true
  return run
}
