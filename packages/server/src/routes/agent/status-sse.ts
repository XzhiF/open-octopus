// packages/server/src/routes/agent/status-sse.ts
//
// 状态帧（provider `status` chunk）→ SSE `status` 事件的唯一格式化出口。
//
// 2026-12-16：此前只有 chat-routes 会把它拼成「模型繁忙或限流，Xs后重试（N/M）」，
// 另外两个 SSE 入口（main-agent-route / clone/index）只透传 `{ status }`，前端
// `statusMessage` 收到 undefined → 整条提示静默消失；且 chat-routes 也把
// `retry.errorMessage`（如 502 Bad Gateway）丢掉，用户看不到失败原因。
// 三处入口统一走这里：message 人类可读、retry 结构化随帧带出。

import { sanitizeErrorMessage } from '@octopus/providers'

export interface StatusRetryInfo {
  attempt: number
  maxAttempts: number
  delayMs: number
  /** 已脱敏 / 去 HTML / 限长的失败原因（pi 的 errorMessage，如 `502 Bad Gateway`）。 */
  errorMessage?: string
}

export interface StatusSSEPayload {
  status: 'compacting' | 'requesting' | null
  message: string
  retry?: StatusRetryInfo
}

export interface StatusChunkLike {
  status?: 'compacting' | 'requesting' | null
  retry?: {
    attempt?: number
    maxAttempts?: number
    delayMs?: number
    errorMessage?: string
  }
}

/** 状态行里的退避时长：「2s」「1.5s」；异常值兜底成「稍」。 */
export function formatRetryDelay(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '稍'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`
}

/**
 * 失败原因进状态行前：脱敏（复用 provider 的密钥清洗）→ 去 HTML 标签 → 折叠空白
 * → 截断。网关 502 的 body 常是整页 HTML，不能原样塞进一行提示。
 */
export function sanitizeRetryReason(raw: string | undefined, maxChars = 160): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = sanitizeErrorMessage(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return undefined
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned
}

export function formatStatusForSSE(chunk: StatusChunkLike): StatusSSEPayload {
  const status = chunk.status ?? null
  const rawRetry = chunk.retry
  const reason = rawRetry ? sanitizeRetryReason(rawRetry.errorMessage) : undefined
  const retry: StatusRetryInfo | undefined = rawRetry
    ? {
        attempt: Number(rawRetry.attempt) || 0,
        maxAttempts: Number(rawRetry.maxAttempts) || 0,
        delayMs: Number(rawRetry.delayMs) || 0,
        ...(reason ? { errorMessage: reason } : {}),
      }
    : undefined

  let message = ''
  if (retry) {
    const counts = retry.maxAttempts > 0 ? `（${retry.attempt}/${retry.maxAttempts}）` : ''
    const compacting = status === 'compacting'
    const label = compacting ? '上下文压缩' : '模型请求'
    if (retry.delayMs <= 0) {
      // 退避结束、重试请求已发出（agent_start 之后）：保持一行「正在重试」，
      // 让重试中的长请求也有可见状态；出正文 / auto_retry_end 时再收掉。
      message = `${label}失败${retry.errorMessage ? `（${retry.errorMessage}）` : ''}，正在重试${counts}`
    } else {
      const delay = formatRetryDelay(retry.delayMs)
      const reason = retry.errorMessage
        ? `（${retry.errorMessage}）`
        : (compacting ? '' : '（模型繁忙或限流）')
      message = `${label}失败${reason}，${delay}后重试${counts}`
    }
  } else if (status === 'compacting') {
    message = '上下文压缩中…'
  }

  return {
    status,
    message,
    ...(retry ? { retry } : {}),
  }
}
