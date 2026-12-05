// packages/server/src/services/chat/compact-plan.ts
//
// design 38：计划检查点（prompt 触发 → 模型拆步骤 → 每步收轮 compact → 自动续跑）。
//
// 这个模块只做三件事：
//   1. 进程内的计划账本（一个会话同时最多一份计划）；
//   2. `compact_plan` / `compact_checkpoint` 两个进程内 MCP 工具；
//   3. 纯函数：取消意图、续跑提示词、进度快照（路由 / 前端共用同一口径）。
//
// 真正的「压缩 → 续跑」循环在 chat-routes 的轮末钩子里；工具本身不压缩。

import { z } from 'zod'
import { createSdkMcpServer, tool } from '@octopus/providers'

export interface CompactPlanStep {
  n: number
  title: string
}

export interface CompactPlanCheckpoint {
  /** 刚完成的那一步（模型原话）。 */
  step: string
  /** 还剩几步（0 = 全部完成）。 */
  remaining: number
  /** 遗留给压缩后上下文的锚点。 */
  note?: string
  /** 完成到第几步（1-based，服务端按 remaining 推导并做单调保护）。 */
  done: number
  at: number
}

export interface CompactPlanState {
  runId: string
  sessionId: string
  steps: CompactPlanStep[]
  checkpoints: CompactPlanCheckpoint[]
  compacts: number
  running: boolean
  halted: boolean
  cancelled: boolean
  /** 最近一次检查点留下的锚点（续跑消息逐字带上）。 */
  lastNote?: string
  startedAt: number
  /** 最近一次 context_usage 的总 token（最小增量守卫）。 */
  contextTokens: number
  /** 上次压缩完成时的 token 基线。 */
  compactedAtTokens: number
}

export interface CompactPlanSnapshot {
  runId: string
  steps: CompactPlanStep[]
  /** 已完成步数（0..steps.length）。 */
  done: number
  compacts: number
  running: boolean
  halted: boolean
  cancelled: boolean
}

/** 默认最小增量（design 38 §7）：本步上下文增量低于它就跳过压缩。 */
export const DEFAULT_COMPACT_MIN_DELTA = 20_000
/** 单次计划最多自动驱动轮数（design 38 §4）。 */
export const DEFAULT_COMPACT_MAX_TURNS = 12

export function doneSteps(run: Pick<CompactPlanState, 'steps' | 'checkpoints'>): number {
  if (run.steps.length === 0) return 0
  const last = run.checkpoints[run.checkpoints.length - 1]
  if (!last) return 0
  return Math.max(0, Math.min(run.steps.length, last.done))
}

export function snapshotOf(run: CompactPlanState): CompactPlanSnapshot {
  return {
    runId: run.runId,
    steps: run.steps.map((s) => ({ ...s })),
    done: doneSteps(run),
    compacts: run.compacts,
    running: run.running,
    halted: run.halted,
    cancelled: run.cancelled,
  }
}

/** 用户一句话里的「取消这个多任务」意图。只在会话已有计划时判定。 */
export function isCompactPlanCancelPrompt(text: string): boolean {
  return /(取消|撤销|终止|停掉|不做了|别做了|不跑了)/.test(text)
    && /(计划|多任务|任务|步骤|compact|压缩)/i.test(text)
}

/** 续跑消息（服务端代发 user 轮）：逐字带下一步标题 + 锚点，不指望摘要保真。 */
export function compactContinuePrompt(run: CompactPlanState): string | null {
  const done = doneSteps(run)
  const next = run.steps[done]
  if (!next) return null
  const anchor = run.lastNote ? `检查点锚点：${run.lastNote}。` : '检查点锚点：上一步已落地。'
  return `继续下一步：S${next.n} ${next.title}。${anchor}只做这一步；完成后汇报证据并调用 compact_checkpoint 收轮，不要在同一轮开始下一步。`
}

export function compactPlanHaltText(run: CompactPlanState, reason?: string): string {
  const done = doneSteps(run)
  const cur = run.steps[Math.min(done, run.steps.length - 1)]
  return `⏹ 多任务计划已停止 · 停在 ${done}/${run.steps.length} 步${cur ? `（S${cur.n}「${cur.title}」）` : ''}${reason ? ` · ${reason}` : ''}`
}

export function compactPlanCancelText(run: CompactPlanState): string {
  return `✕ 多任务计划已取消 · 停在 ${doneSteps(run)}/${run.steps.length} 步 · 未完成步骤不再续跑`
}

/** 会话级计划账本（进程内；服务重启后计划自然停止，历史行仍在转录里）。 */
export class CompactPlanRegistry {
  private runs = new Map<string, CompactPlanState>()

  begin(sessionId: string, runId: string, steps: CompactPlanStep[]): CompactPlanState {
    const run: CompactPlanState = {
      runId, sessionId,
      steps: steps.map((s, i) => ({ n: i + 1, title: s.title })),
      checkpoints: [],
      compacts: 0,
      running: true,
      halted: false,
      cancelled: false,
      startedAt: Date.now(),
      contextTokens: 0,
      compactedAtTokens: 0,
    }
    this.runs.set(sessionId, run)
    return run
  }

  get(sessionId: string): CompactPlanState | null {
    return this.runs.get(sessionId) ?? null
  }

  checkpoint(sessionId: string, cp: Omit<CompactPlanCheckpoint, 'done' | 'at'>): CompactPlanState | null {
    const run = this.runs.get(sessionId)
    if (!run || run.cancelled) return null
    const fromRemaining = Math.max(0, Math.min(run.steps.length, run.steps.length - cp.remaining))
    const prev = doneSteps(run)
    // 模型口误不倒退：done 只增不减，先信 remaining 但夹在 [prev, N]。
    const done = Math.max(prev, fromRemaining)
    run.checkpoints.push({ ...cp, done, at: Date.now() })
    if (cp.note) run.lastNote = cp.note
    run.running = done < run.steps.length && !run.halted
    return run
  }

  noteCompacted(sessionId: string, tokensAfter?: number): void {
    const run = this.runs.get(sessionId)
    if (!run) return
    run.compacts += 1
    // 基线必须是压缩后的水位：context_usage 可能紧跟在 compaction 之后才到，
    // 用压缩前的读数当基线会让增量永远是负数、之后每一步都跳过压缩。
    if (tokensAfter && Number.isFinite(tokensAfter) && tokensAfter > 0) {
      run.contextTokens = tokensAfter
      run.compactedAtTokens = tokensAfter
    } else {
      run.compactedAtTokens = run.contextTokens
    }
  }

  noteContext(sessionId: string, totalTokens: number): void {
    const run = this.runs.get(sessionId)
    if (!run || !Number.isFinite(totalTokens) || totalTokens <= 0) return
    run.contextTokens = totalTokens
  }

  /** 最小增量守卫：没有 token 读数时保守压缩。 */
  shouldCompact(sessionId: string, minDelta = DEFAULT_COMPACT_MIN_DELTA): boolean {
    const run = this.runs.get(sessionId)
    if (!run || run.contextTokens <= 0) return true
    if (run.compactedAtTokens <= 0) return true
    return run.contextTokens - run.compactedAtTokens >= minDelta
  }

  halt(sessionId: string): CompactPlanState | null {
    const run = this.runs.get(sessionId)
    if (!run) return null
    run.running = false
    run.halted = true
    return run
  }

  finish(sessionId: string): CompactPlanState | null {
    const run = this.runs.get(sessionId)
    if (!run) return null
    run.running = false
    return run
  }

  cancel(sessionId: string): CompactPlanState | null {
    const run = this.runs.get(sessionId)
    if (!run) return null
    run.running = false
    run.cancelled = true
    this.runs.delete(sessionId)
    return run
  }

  clear(sessionId: string): void {
    this.runs.delete(sessionId)
  }
}

/** 进程级唯一账本（chat-routes 与测试共用）。 */
export const compactPlanRegistry = new CompactPlanRegistry()

export interface CompactPlanToolHooks {
  onPlan?: (run: CompactPlanState) => void | Promise<void>
  onCheckpoint?: (run: CompactPlanState, cp: CompactPlanCheckpoint) => void | Promise<void>
}

const PLAN_INSTRUCTIONS =
  '计划模式（design 38）：当且仅当指挥官的指令同时包含「多个步骤/任务」与「每完成一步压缩一次上下文」' +
  '的要求时，先调用 compact_plan 举出步骤清单，再开始第一步。一次只做一步；做完→汇报（做了什么/证据）' +
  '→调用 compact_checkpoint（note 写清改了哪些文件、下一步入口）→立即结束本轮，不要在同一轮开始下一步。' +
  '系统会压缩上下文并自动让你继续。只说「compact 一下」是普通手动压缩，不要进计划模式。' +
  '用户要求取消多任务时，确认后停止调用这两个工具。'

/** 原始工具定义（测试可直接调用 handler；生产由 createCompactPlanToolServer 包一层）。 */
export function buildCompactPlanTools(opts: {
  sessionId: string
  runId: string
  registry?: CompactPlanRegistry
  hooks?: CompactPlanToolHooks
}): any[] {
  const registry = opts.registry ?? compactPlanRegistry
  return [
      tool(
        "compact_plan",
        '举出多任务步骤计划（只在指令同时包含「多步骤」与「每完成一步压缩一次」时调用）。一次调用建立整份计划；之后每完成一步用 compact_checkpoint 收轮。',
        {
          steps: z.array(z.string().min(1).max(120)).min(2).max(12)
            .describe('按执行顺序排列的步骤标题（S1..SN，短句，一行一个）'),
        },
        async (input) => {
          const run = registry.begin(
            opts.sessionId,
            opts.runId,
            input.steps.map((title) => ({ n: 0, title })),
          )
          await opts.hooks?.onPlan?.(run)
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                status: 'recorded',
                steps: run.steps,
                message: `计划已记录（${run.steps.length} 步）。请开始第一步；每完成一步调用 compact_checkpoint 收轮，系统会压缩并自动续跑下一步。`,
              }),
            }],
          }
        },
      ),
      tool(
        "compact_checkpoint",
        '标记一步完成并结束本轮：系统会在轮末压缩上下文，然后自动续跑下一步。不要在同一轮里开始下一步。',
        {
          step: z.string().min(1).describe('刚完成的那一步（如「S2 舱籍列表时间列加宽」）'),
          remaining: z.number().int().min(0).max(12).describe('还剩几步（0 = 全部完成）'),
          note: z.string().optional().describe('遗留给压缩后上下文的锚点（改了哪些文件 / 下一步入口）'),
        },
        async (input) => {
          const run = registry.checkpoint(opts.sessionId, {
            step: input.step,
            remaining: input.remaining,
            ...(input.note ? { note: input.note } : {}),
          })
          if (!run) {
            return {
              content: [{
                type: 'text' as const,
                text: JSON.stringify({ status: 'ignored', message: '没有活动中的计划（可能已被取消）。' }),
              }],
            }
          }
          const cp = run.checkpoints[run.checkpoints.length - 1]!
          await opts.hooks?.onCheckpoint?.(run, cp)
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                status: 'recorded',
                step: cp.step,
                remaining: cp.remaining,
                message: input.remaining > 0
                  ? '检查点已记录。请立即结束本轮：输出本步汇报后停止工具调用，系统将压缩上下文并自动让你继续下一步。不要在同一轮里开始下一步。'
                  : '检查点已记录（全部步骤完成）。请输出本步汇报后结束本轮。',
              }),
            }],
          }
        },
      ),
  ]
}

export function createCompactPlanToolServer(opts: {
  sessionId: string
  runId: string
  registry?: CompactPlanRegistry
  hooks?: CompactPlanToolHooks
}) {
  return createSdkMcpServer({
    name: 'octopus-compact-plan',
    version: '1.0.0',
    instructions: PLAN_INSTRUCTIONS,
    alwaysLoad: true,
    tools: buildCompactPlanTools(opts),
  })
}
