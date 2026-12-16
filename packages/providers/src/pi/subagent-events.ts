/**
 * pi 侧子代理事件观察者（S15 观测面补齐，2026-12-08）。
 *
 * 背景：子代理工具（今为 `Task`，2026-12-08 前是 N 个 `delegate_to_*`）是「同步阻塞 +
 * 只返回最终文本」的黑盒 ——
 * 子会话跑多久、调了哪些工具、卡在哪一步，宿主一概看不到。claude provider 走
 * SDK 原生 Task，天然有 `parent_tool_use_id` 的 `subagent` chunk；pi 没有。
 *
 * 本模块把 pi 子会话的原始事件（`tool_execution_*` / `message_update` /
 * `agent_end`）映射成与 claude **同形**的 `SubagentEvent`，由调用方通过
 * `bridge.pushChunk({ type: 'subagent', event })` 推回宿主流 —— 服务端
 * `subagent-runs.applyEvent` 无需任何改动即可落库，作业坞「子代理」面板直接复用。
 *
 * 映射规则与 `moa/runner.ts` 的 `attachExpertEvents` 保持一致（那边已经在线
 * 验证过的节流/截断口径），区别只在于：
 *   - 身份是 agent 名 + 主 Agent 的 toolUseId，而不是 expertIndex；
 *   - progress 额外带 `durationMs`（子代理没有 usage 相位，时长只能挂这里）；
 *   - `completed` 由调用方（tool）在 prompt 结束后发，观测者只负责过程。
 */

import type { SubagentEvent, SubagentLogBlock } from '../types'
import { normalizeToolName, stringifyToolOutput } from './event-mapper'
import { sanitizeErrorMessage } from '../errors'

export type SubagentEmit = (event: SubagentEvent) => void

export interface SubagentObserverOptions {
  /** 稳定 id：用主 Agent 那次 tool call 的 id，重放/重试不会产生第二行。 */
  id: string
  /** 主 Agent 的 tool_use id（pi 侧与 id 同值，claude 侧语义一致）。 */
  parentToolUseId?: string
  agentType: string
  description?: string
  /** 主 Agent 给子代理的指令，详情窗「主 Agent 的指令」栏直接展示。 */
  prompt?: string
  model?: string
  /** 文本/thinking 攒批间隔（ms），默认 250 —— 避免每个 token 写一次 DB。 */
  flushMs?: number
  /** 单次 tool_result 截断长度，默认 4000 字。 */
  maxToolResultChars?: number
}

export interface SubagentObserverStats {
  toolUses: number
  durationMs: number
  model?: string
  lastToolName?: string
}

export interface SubagentObserver {
  unsubscribe: () => void
  stats: () => SubagentObserverStats
  /** 强制冲掉缓冲中的 text/thinking（completed 之前必须调一次）。 */
  flush: () => void
}

export interface BlockBatcherOptions {
  /** 文本/thinking 攒批间隔（ms），默认 250。 */
  flushMs?: number
  /** 单次 tool_result 截断长度，默认 4000 字。 */
  maxToolResultChars?: number
}

/**
 * 日志攒批 / 截断口径（**唯一源**）。
 *
 * MoA 专家与普通子代理在这一点上必须完全一致 —— 节流间隔不同会让同一张
 * `subagent_runs` 表里出现两种「多少字写一行」的行为（CODING_STANDARDS ①单源呈现）。
 */
export interface BlockBatcher {
  addDelta(kind: 'thinking' | 'text', delta: string): void
  /** 达到间隔/字数阈值（或 force）时吐出待发块；否则返回空数组。 */
  takeBlocks(force?: boolean): SubagentLogBlock[]
  /** tool_result 块的统一构造（含超长截断标注）。 */
  toolResult(toolUseId: string | undefined, output: unknown, isError: boolean): SubagentLogBlock
}

const DEFAULT_FLUSH_MS = 250
const DEFAULT_MAX_TOOL_RESULT_CHARS = 4_000
/** 未满间隔时也立即冲字的阈值 —— 一次性刷掉，避免长文本延迟。 */
const EAGER_FLUSH_CHARS = 160

export function createBlockBatcher(opts: BlockBatcherOptions = {}): BlockBatcher {
  const flushMs = opts.flushMs ?? DEFAULT_FLUSH_MS
  const maxToolResultChars = opts.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS
  let thinking = ''
  let text = ''
  let lastFlush = 0

  return {
    addDelta(kind, delta) {
      if (kind === 'thinking') thinking += delta
      else text += delta
    },
    takeBlocks(force = false) {
      const now = Date.now()
      if (!force && now - lastFlush < flushMs && thinking.length + text.length < EAGER_FLUSH_CHARS) {
        return []
      }
      const blocks: SubagentLogBlock[] = []
      if (thinking.trim()) blocks.push({ kind: 'thinking', text: thinking })
      if (text.trim()) blocks.push({ kind: 'text', text })
      thinking = ''
      text = ''
      lastFlush = now
      return blocks
    },
    toolResult(toolUseId, output, isError) {
      const flat = stringifyToolOutput(output)
      return {
        kind: 'tool_result',
        toolUseId,
        content: flat.length > maxToolResultChars
          ? `${flat.slice(0, maxToolResultChars)}\n…（已截断）`
          : flat,
        isError,
      }
    },
  }
}

/**
 * 订阅一个 pi 子会话并发出 `started → progress / log → (调用方发 completed)`。
 *
 * `emit` 抛错一律吞掉：观测面坏了不能把子代理本身搞挂（与 MoA 同口径）。
 */
export function createSubagentObserver(
  session: any,
  opts: SubagentObserverOptions,
  emit: SubagentEmit,
): SubagentObserver {
  const flushMs = opts.flushMs ?? DEFAULT_FLUSH_MS
  const maxToolResultChars = opts.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS
  const t0 = Date.now()

  const batcher = createBlockBatcher({ flushMs, maxToolResultChars })

  let toolUses = 0
  let lastToolName: string | undefined
  let stopped = false
  // 累计 token：子代理自己的账要能边跑边看（2026-12-08 用户：运行中也要看到输入/输出/缓存）。
  // pi 的 usage 在 message_end 的 message.usage 上，与主轮 tokenAgg 同源。
  let accInput = 0
  let accOutput = 0
  let accCacheRead = 0
  let accCacheWrite = 0
  const hasUsage = () => accInput + accOutput + accCacheRead + accCacheWrite > 0

  const base = () => ({
    id: opts.id,
    ...(opts.parentToolUseId ? { parentToolUseId: opts.parentToolUseId } : {}),
    agentType: opts.agentType,
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.prompt ? { prompt: opts.prompt } : {}),
    ...(opts.model ? { model: opts.model } : {}),
  })

  const safeEmit = (event: SubagentEvent) => {
    if (stopped) return
    try {
      emit(event)
    } catch {
      // 观测失败不影响子代理执行
    }
  }

  const emitLog = (blocks: SubagentLogBlock[]) => {
    if (blocks.length === 0) return
    safeEmit({ ...base(), phase: 'log', blocks })
  }

  const emitProgress = () => {
    safeEmit({
      ...base(),
      phase: 'progress',
      status: 'running',
      ...(lastToolName ? { lastToolName } : {}),
      toolUses,
      durationMs: Date.now() - t0,
      ...(hasUsage()
        ? { usage: { input: accInput, output: accOutput, cacheRead: accCacheRead, cacheWrite: accCacheWrite } }
        : {}),
    })
  }

  const flushText = (force = false) => {
    emitLog(batcher.takeBlocks(force))
  }

  // 子代理开始跑了 —— 先落一行 status=running，详情窗才有「指令」可看。
  safeEmit({ ...base(), phase: 'started', status: 'running' })

  let unsub: (() => void) | undefined
  try {
    if (typeof session?.subscribe !== 'function') {
      return {
        unsubscribe: () => {},
        stats: () => ({ toolUses, durationMs: Date.now() - t0, ...(lastToolName ? { lastToolName } : {}) }),
        flush: () => {},
      }
    }
    unsub = session.subscribe((event: any) => {
      try {
        switch (event?.type) {
          case 'tool_execution_start': {
            toolUses += 1
            lastToolName = normalizeToolName(event.toolName)
            flushText(true)
            emitLog([{
              kind: 'tool_use',
              toolName: lastToolName,
              toolUseId: event.toolCallId ?? event.id,
              input: event.args ?? event.input,
            }])
            emitProgress()
            break
          }
          case 'tool_execution_end': {
            emitLog([batcher.toolResult(event.toolCallId ?? event.id, event.result ?? event.output, event.isError ?? false)])
            emitProgress()
            break
          }
          case 'message_update': {
            const sub = event.assistantMessageEvent
            if (sub?.type === 'thinking_delta') batcher.addDelta('thinking', sub.delta ?? '')
            else if (sub?.type === 'text_delta') batcher.addDelta('text', sub.delta ?? '')
            flushText()
            break
          }
          case 'message_end': {
            const usage = event.message?.usage
            if (usage) {
              accInput += usage.input ?? 0
              accOutput += usage.output ?? 0
              accCacheRead += usage.cacheRead ?? 0
              accCacheWrite += usage.cacheWrite ?? 0
            }
            flushText(true)
            emitProgress()
            break
          }
          case 'auto_retry_start': {
            // 子代理自己的 pi 会话也会 agent 级自动重试（502/429/超时）：以前这里
            // 直接丢弃——主界面只看到工具一直 running。落一行操作日志让重试在
            // 作业埫子代理详情里可见。
            flushText(true)
            const reason = typeof event.errorMessage === 'string' && event.errorMessage.trim()
              ? sanitizeErrorMessage(event.errorMessage).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
              : ''
            const delayMs = Number(event.delayMs) || 0
            const delay = delayMs <= 0
              ? '稍'
              : delayMs < 1000
                ? `${Math.round(delayMs)}ms`
                : `${Math.ceil(delayMs / 1000)}s`
            const attempt = Number(event.attempt) || 0
            const maxAttempts = Number(event.maxAttempts) || 0
            emitLog([{
              kind: 'text',
              text: `模型请求失败${reason ? `（${reason}）` : ''}，${delay} 后重试（${attempt}/${maxAttempts}）`,
            }])
            emitProgress()
            break
          }
          case 'agent_end':
            flushText(true)
            emitProgress()
            break
        }
      } catch {
        // 单条事件解析失败不能影响子代理
      }
    })
  } catch {
    // subscribe 不可用（SDK 版本变动）→ 退化成无过程的子代理，行为同旧实现
  }

  return {
    unsubscribe: () => {
      stopped = true
      try {
        if (typeof unsub === 'function') unsub()
      } catch {
        // 已经断开
      }
    },
    flush: () => flushText(true),
    stats: () => ({
      toolUses,
      durationMs: Date.now() - t0,
      ...(lastToolName ? { lastToolName } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    }),
  }
}
