import type { MessageChunk } from '../types'
import { classifyProviderError, sanitizeErrorMessage } from '../errors'
import { randomUUID } from 'crypto'

type MC = MessageChunk

/**
 * Pi built-in tool names are lowercase (bash/read/edit/…); the Octopus web UI's
 * tool cards switch on Claude's capitalized names (Bash/Read/Edit/Write/Glob/
 * Grep). Normalize at the provider seam so `provider=pi` renders the same cards.
 * Custom tools (e.g. the `Task` sub-agent tool) pass through unchanged.
 */
const TOOL_NAME_MAP: Record<string, string> = {
  bash: 'Bash',
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  grep: 'Grep',
  find: 'Glob',
  glob: 'Glob',
  powershell: 'Bash',
}

export function normalizeToolName(name: string | undefined): string {
  if (!name) return 'unknown'
  return TOOL_NAME_MAP[name] ?? name
}

/**
 * Flatten a pi tool result into the plain text the model/UI should see.
 * Pi tools return `{ content: [{ type:'text', text }] }`; JSON.stringify-ing the
 * whole envelope buries the real output behind a wrapper. Extract the text
 * blocks instead (images become a placeholder).
 */
export function stringifyToolOutput(output: unknown): string {
  if (typeof output === 'string') return output
  const content = (output as { content?: unknown })?.content
  if (Array.isArray(content)) {
    const parts = content.map((b: any) => {
      if (typeof b?.text === 'string') return b.text
      if (b?.type === 'image') return '[image]'
      return typeof b === 'string' ? b : JSON.stringify(b)
    }).filter((t): t is string => typeof t === 'string' && t.length > 0)
    if (parts.length > 0) return parts.join('\n')
  }
  return JSON.stringify(output ?? '')
}

export type ContextUsageSnapshot = {
  tokens: number | null
  contextWindow: number
  percent: number | null
}

export type ContextBreakdownSnapshot = {
  systemTokens: number
  toolTokens: number
  skillTokens: number
  memoryTokens: number
  memoryFiles: { path: string; type: string; tokens: number }[]
}

/**
 * Composer ctx chunk from Pi's aggregate + reconstructed category split.
 * Shared by message_end and manual `/compact` (the transcript shrinks then,
 * so the chip must refresh without waiting for the next assistant message).
 */
export function buildContextUsageChunk(
  usage: ContextUsageSnapshot | undefined,
  breakdown: ContextBreakdownSnapshot | undefined,
  model: string,
): Extract<MC, { type: 'context_usage' }> | null {
  if (!usage || usage.tokens == null || usage.contextWindow <= 0) return null
  const percentage = usage.percent ?? (usage.tokens / usage.contextWindow) * 100
  let categories: { name: string; tokens: number; color: string }[] = [
    { name: '上下文', tokens: usage.tokens, color: '#7c8899' },
  ]
  let memoryFiles: { path: string; type: string; tokens: number }[] | undefined
  if (breakdown) {
    const fixed = breakdown.systemTokens + breakdown.toolTokens + breakdown.skillTokens + breakdown.memoryTokens
    const rows = [
      { name: '系统提示词', tokens: breakdown.systemTokens, color: '#8d86b8' },
      { name: '技能', tokens: breakdown.skillTokens, color: '#c9b6ff' },
      { name: '记忆文件', tokens: breakdown.memoryTokens, color: '#6fd3a0' },
      { name: '工具定义', tokens: breakdown.toolTokens, color: '#35c7f0' },
      { name: '消息', tokens: Math.max(0, usage.tokens - fixed), color: '#f5c542' },
    ]
    categories = rows.filter((row) => row.tokens > 0)
    memoryFiles = breakdown.memoryFiles.length > 0 ? breakdown.memoryFiles : undefined
  }
  return {
    type: 'context_usage',
    data: {
      categories,
      totalTokens: usage.tokens,
      maxTokens: usage.contextWindow,
      rawMaxTokens: usage.contextWindow,
      percentage,
      model,
      ...(memoryFiles ? { memoryFiles } : {}),
      // The category split is reconstructed with chars/4 — never claim it
      // is exact, even when the aggregate came from real usage.
      estimated: true,
    },
  }
}

const QUOTA_ERROR_PATTERN =
  /insufficient_quota|quota exceeded|GoUsageLimitError|FreeUsageLimitError|monthly usage limit|available balance|out of budget|余额|额度|使用上限/i

/**
 * pi 的 agent 级失败（重试耗尽 / 不可重试）→ 宿主的一枚 error chunk。
 * pi 只把原因放在 assistant.errorMessage 上、不抛错；不收口成 error 会被
 * 宿主当成正常轮（空回复或半截回复伪装成成功，2026-12-14）。
 */
export function classifyPiAgentFailure(rawMessage: string | undefined): { code: string; message: string } {
  const text = (rawMessage ?? '').trim() || '模型请求失败（未返回原因）'
  const message = sanitizeErrorMessage(text)
  if (QUOTA_ERROR_PATTERN.test(text)) return { code: 'QUOTA_EXCEEDED', message }
  // 429 / 超时 / 传输类沿用共享分类器（其 code 与宿主可重试码表对齐）。
  return { code: classifyProviderError(new Error(text), { provider: 'pi' }).code, message }
}

export class MapperState {
  messageId = ''
  /**
   * pi agent 级自动重试在途（auto_retry_start 已报到，尚未出正文 / auto_retry_end）。
   * 退避睡眠中由 auto_retry_start 发一次带 delayMs 的状态；agent_start 后改发
   * delayMs=0 的「正在重试」；text/thinking 增量或 auto_retry_end 才收掉。
   */
  retryInFlight: { attempt: number; maxAttempts: number; errorMessage?: string } | null = null
  /** Last resolved model name — stamped onto context_usage chunks. */
  model?: string
  /**
   * Provider-injected reader for the SDK's own context-window usage. When set,
   * the mapper appends a `context_usage` chunk after each assistant message so
   * the composer's ctx chip behaves the same as under Claude.
   */
  getContextUsage?: () => ContextUsageSnapshot | undefined
  /**
   * Provider-injected reader for a per-category token breakdown. Pi's SDK only
   * reports an aggregate, so the provider reconstructs an approximate split
   * (system prompt / tools / skills / memory) from the live session. When absent
   * the mapper falls back to a single "上下文" row.
   */
  getContextBreakdown?: () => ContextBreakdownSnapshot | undefined
  private toolStartTimes = new Map<string, number>()
  private textBuffer = ''

  ensureMsgId(): void {
    if (!this.messageId) this.messageId = randomUUID()
  }

  setToolStart(id: string): void {
    this.toolStartTimes.set(id, Date.now())
  }

  getToolDuration(id: string): string | undefined {
    const start = this.toolStartTimes.get(id)
    if (!start) return undefined
    return `${((Date.now() - start) / 1000).toFixed(1)}s`
  }

  hasToolStart(id: string): boolean {
    return this.toolStartTimes.has(id)
  }

  appendText(text: string): void {
    this.textBuffer += text
  }

  getTextBuffer(): string {
    return this.textBuffer
  }

  resetTextBuffer(): void {
    this.textBuffer = ''
  }
}

const EVENT_MAP: Record<string, (e: any, ctx: MapperState) => MC | MC[] | null> = {
  message_start: (_e, ctx) => {
    ctx.ensureMsgId()
    return { type: 'message_start', messageId: ctx.messageId }
  },

  message_update: (e, ctx) => {
    ctx.ensureMsgId()
    const sub = e.assistantMessageEvent
    if (!sub) return null
    const mapped = mapAssistantEvent(sub, ctx)
    // 重试真的出正文/思考了：立刻收掉「正在重试」状态行。pi 的 auto_retry_end
    // 要等成功消息的 message_end 才来，不能挂着状态行陪跑整段输出。
    if (ctx.retryInFlight && (sub.type === 'text_delta' || sub.type === 'thinking_delta')) {
      ctx.retryInFlight = null
      const cleared: MC = { type: 'status', status: null }
      return mapped ? [cleared, ...(Array.isArray(mapped) ? mapped : [mapped])] : cleared
    }
    return mapped
  },

  message_end: (_e, ctx) => {
    ctx.ensureMsgId()
    const out: MC[] = [
      { type: 'text_done', messageId: ctx.messageId },
      { type: 'message_stop', messageId: ctx.messageId },
    ]
    const usage = buildContextUsageChunk(
      ctx.getContextUsage?.(),
      ctx.getContextBreakdown?.(),
      ctx.model ?? '',
    )
    if (usage) out.push(usage)
    return out
  },

  tool_execution_start: (e, ctx) => {
    ctx.ensureMsgId()
    const id = e.toolCallId ?? e.id
    const toolName = normalizeToolName(e.toolName)
    ctx.setToolStart(id)
    return [
      { type: 'tool_call_start', toolCallId: id, toolName, messageId: ctx.messageId },
      { type: 'tool_call', toolCallId: id, toolName, toolInput: e.args ?? e.input, messageId: ctx.messageId },
    ]
  },

  tool_execution_update: (e, _ctx) => {
    return { type: 'tool_progress', toolCallId: e.toolCallId ?? e.id, elapsedSeconds: e.elapsedSeconds ?? 0 }
  },

  tool_execution_end: (e, ctx) => {
    const id = e.toolCallId ?? e.id
    const duration = ctx.getToolDuration(id)
    const output = e.result ?? e.output
    return {
      type: 'tool_result',
      toolCallId: id,
      toolName: normalizeToolName(e.toolName),
      content: stringifyToolOutput(output),
      isError: e.isError ?? false,
      toolDuration: duration,
    }
  },

  agent_end: (e, ctx) => {
    ctx.ensureMsgId()
    // 可重试失败后 SDK 还会再跑一轮：此刻收 result 会让宿主把仍在重试的一轮
    // 当成成功（willRetry 由 pi 在 agent_end 上标注，2026-12-14）。
    if (e.willRetry) return null
    const messages: any[] = Array.isArray(e.messages) ? e.messages : []
    const lastMsg =
      [...messages].reverse().find((m) => m?.role === 'assistant') ?? messages[messages.length - 1]
    // 重试耗尽 / 不可重试（配额等）：pi 不抛错，只把 stopReason 置 error。
    if (lastMsg?.stopReason === 'error') {
      const failure = classifyPiAgentFailure(lastMsg.errorMessage)
      return { type: 'error', code: failure.code, message: failure.message }
    }
    const textParts = lastMsg?.content?.filter((c: any) => c.type === 'text') ?? []
    const finalText = textParts.map((c: any) => c.text).join('')
    return [
      { type: 'text_done', messageId: ctx.messageId },
      { type: 'message_stop', messageId: ctx.messageId },
      { type: 'result', content: finalText || ctx.getTextBuffer() },
    ]
  },

  compaction_start: () => ({ type: 'status', status: 'compacting' as const }),
  // Compaction rewrites the provider transcript: the host must re-deliver
  // one-shot context (role card / task playbook) on the next turn. Claude emits
  // a `compaction` chunk for exactly that; mirror it here so provider=pi does
  // not silently drop that context. `tokensBefore` rides on result.tokensBefore.
  compaction_end: (e) => {
    const out: MC[] = [{ type: 'status', status: null }]
    if (!e.aborted && e.result) {
      const u = e.result.usage
      const usage = u
        ? {
            inputTokens: u.input ?? 0,
            outputTokens: u.output ?? 0,
            cacheReadTokens: u.cacheRead ?? 0,
            cacheCreationTokens: u.cacheWrite ?? 0,
          }
        : undefined
      out.push({
        type: 'compaction',
        trigger: e.reason === 'manual' ? 'manual' : 'auto',
        preTokens: typeof e.result.tokensBefore === 'number' ? e.result.tokensBefore : undefined,
        postTokens: typeof e.result.estimatedTokensAfter === 'number' ? e.result.estimatedTokensAfter : undefined,
        ...(usage && (usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens) > 0
          ? { usage }
          : {}),
      })
    }
    return out
  },

  auto_retry_start: (e, ctx) => {
    const reason = typeof e?.errorMessage === 'string' && e.errorMessage ? e.errorMessage : undefined
    const attempt = Number(e?.attempt) || 0
    const maxAttempts = Number(e?.maxAttempts) || 0
    const delayMs = Number(e?.delayMs) || 0
    ctx.retryInFlight = {
      attempt,
      maxAttempts,
      ...(reason ? { errorMessage: reason } : {}),
    }
    return {
      type: 'status',
      status: 'requesting' as const,
      retry: { attempt, maxAttempts, delayMs, ...(reason ? { errorMessage: reason } : {}) },
    }
  },
  auto_retry_end: (_e, ctx) => {
    ctx.retryInFlight = null
    return { type: 'status', status: null }
  },

  agent_start: (_e, ctx) => {
    // 退避结束、重试请求开跑：不撤行，改标「正在重试（N/M）」（delayMs=0），
    // 让重试中可能较长的请求也有可见状态；出正文 / auto_retry_end 才收掉。
    if (!ctx.retryInFlight) return null
    return {
      type: 'status',
      status: 'requesting' as const,
      retry: { ...ctx.retryInFlight, delayMs: 0 },
    }
  },

  // ── 自动压缩 / 分支摘要的重试（同 settings.retry 预算） ─────────────
  // pi 的 summarization_retry_* 不经过 auto_retry_*，此前被 EVENT_MAP 丢弃：
  // 自动压缩期间遇到 502/429 整段静默。统一透成「上下文压缩」状态行。
  summarization_retry_scheduled: (e, ctx) => {
    const reason = typeof e?.errorMessage === 'string' && e.errorMessage ? e.errorMessage : undefined
    const attempt = Number(e?.attempt) || 0
    const maxAttempts = Number(e?.maxAttempts) || 0
    const delayMs = Number(e?.delayMs) || 0
    ctx.retryInFlight = {
      attempt,
      maxAttempts,
      ...(reason ? { errorMessage: reason } : {}),
    }
    return {
      type: 'status',
      status: 'compacting' as const,
      retry: { attempt, maxAttempts, delayMs, ...(reason ? { errorMessage: reason } : {}) },
    }
  },
  summarization_retry_attempt_start: (_e, ctx) => {
    // 摘要重试请求开跑：保持「上下文压缩中」，结构化 retry 收掉（避免挂旧倒计时）。
    ctx.retryInFlight = null
    return { type: 'status', status: 'compacting' as const }
  },
  summarization_retry_finished: (_e, ctx) => {
    ctx.retryInFlight = null
    return { type: 'status', status: null }
  },
  turn_start: () => null,
  turn_end: () => null,
  queue_update: () => null,
  entry_appended: () => null,
  session_info_changed: () => null,
  thinking_level_changed: () => null,
}

export function mapAssistantEvent(e: any, ctx: MapperState): MC | MC[] | null {
  switch (e.type) {
    case 'text_delta':
      ctx.appendText(e.delta ?? '')
      return { type: 'text_delta', content: e.delta ?? '', messageId: ctx.messageId }
    case 'thinking_start':
      return { type: 'thinking_start', messageId: ctx.messageId }
    case 'thinking_delta':
      return { type: 'thinking', content: e.delta ?? '', messageId: ctx.messageId }
    case 'thinking_end':
      return { type: 'thinking_done', messageId: ctx.messageId }
    default:
      return null
  }
}

export function mapPiEventToChunks(event: any, ctx: MapperState): MC | MC[] | null {
  const handler = EVENT_MAP[event.type]
  if (!handler) return null
  try {
    return handler(event, ctx)
  } catch {
    return null
  }
}
