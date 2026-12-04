// Engine handoff（2026-12-03 用户）：会话中途切换 Agent provider 时，旧引擎
// 先把自己的对话压成一份交接摘要，新引擎拿摘要接续 —— 两家 provider 的转录
// 互不兼容（Claude 的 ~/.claude/projects ←→ Pi 的 session 文件），不能 native
// resume，所以「上下文」只认这份摘要。
//
// 摘要在**旧 provider** 上做（它就是会话现在的引擎，失败也无法强求成功 ——
// 旧引擎额度耗尽正是切换的常见理由）。旧引擎失败 → 确定性抽取兜底，正好对上
// 原型里的降级路径：摘要降级，但仍然完成切换。

import { getProvider } from '@octopus/providers'
import os from 'os'
import type { AgentSessionDAO } from '../../db/dao'
import { getAgentDir } from './paths'

export interface HandoffTokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

export interface HandoffSummary {
  /** 交接摘要正文（降级时是确定性抽取，可能为空）。 */
  summary: string
  /** 旧引擎摘要失败、走了确定性兜底 —— UI 显示金色「旧引擎不可用」。 */
  fallback: boolean
  /** 摘要真正跑在哪个模型（result 回报；未知为 null）。 */
  model: string | null
  usage: HandoffTokenUsage | null
  /** 摘要调用费用（USD 基准，**账本口径**：按 billing_price_config 现算，与账单/流水同源）。
   *  调用方负责算（这里拿不到计费 DAO）；未配价 → null。 */
  costUsd: number | null
  /**
   * Claude SDK 自己报的 `total_cost_usd`（Anthropic 内置官方价）。
   * **只作诊断，不往界面上放**：那是外部价，和平台内部价表差一个数量级
   * （2026-12-04 用户：一次 33.3K tok 的交接，SDK 价 ￥0.43 vs 账本价 ￥0.025，差 17 倍）。
   * 界面一律用 costUsd。
   */
  sdkCostUsd: number | null
  durationMs: number
  /** 参与摘要的消息条数。 */
  messageCount: number
}

interface HandoffMessage {
  id: string
  role: string
  content: string
  created_at: string
}

const CHARS_PER_TOKEN = 4
/** 摘要最多喂多少条消息 / 多少字符，避免把整段历史一次性塞给模型。 */
const MAX_MESSAGES = 120
const MAX_PROMPT_CHARS = 60_000

/**
 * 生成交接摘要。可能耗时（一次 provider 调用），调用方应在开启 SSE 之前 await。
 * 任何异常都收敛成降级摘要，绝不抛出 —— 切换本身不能被摘要失败挡住。
 */
export async function summarizeForHandoff(opts: {
  dao: AgentSessionDAO
  sessionId: string
  /** 会话当前（旧）引擎：'claude' | 'pi'。 */
  fromProvider: string
  /** 本轮刚落的用户消息 id —— 它由新引擎直接看到，不进摘要。 */
  excludeMessageId?: string
  cwd?: string | null
  /**
   * 摘要该用的模型（调用方传会话当前模型）。不传的话 provider 拿不到名字，
   * 用量会落到 `modelUsages[0].model='unknown'`，账本那一行就没法按价目算钱。
   */
  model?: string | null
  /** 边压边报：每段 text_delta 后回调当前累计正文（route 节流后推 SSE）。 */
  onProgress?: (fullText: string, elapsedMs: number) => void
}): Promise<HandoffSummary> {
  const startedAt = Date.now()
  const messages = handoffMessages(opts.dao, opts.sessionId, opts.excludeMessageId)

  if (messages.length === 0) {
    return {
      summary: '',
      fallback: false,
      model: null,
      usage: null,
      costUsd: null,
      sdkCostUsd: null,
      durationMs: Date.now() - startedAt,
      messageCount: 0,
    }
  }

  const cwd = opts.cwd ? opts.cwd.replace(/^~/, os.homedir()) : getAgentDir()
  const prompt = buildHandoffPrompt(messages)

  let text = ''
  let usage: HandoffTokenUsage | null = null
  let model: string | null = null
  let sdkCostUsd: number | null = null
  let failed = false
  try {
    const provider = getProvider(opts.fromProvider === 'pi' ? 'pi' : 'claude')
    for await (const chunk of provider.sendQuery(prompt, cwd, undefined, {
      // 摘要沿会话当前模型跑：既控制成本（不落到 provider 默认的高价模型），
      // 也让入账行的 model 能对上 billing_price_config。
      ...(opts.model ? { model: opts.model } : {}),
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: '你是会话交接摘要器，只输出摘要正文，不要寒暄、不要复述指令。',
      },
    })) {
      if (chunk.type === 'text_delta') {
        text += chunk.content
        opts.onProgress?.(text, Date.now() - startedAt)
      } else if (chunk.type === 'result') {
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.inputTokens,
            outputTokens: chunk.usage.outputTokens,
            cacheReadTokens: chunk.usage.cacheReadTokens,
            cacheCreationTokens: chunk.usage.cacheCreationTokens,
          }
          model = chunk.modelUsages?.[0]?.model ?? null
        }
        // SDK 内置官方价：只留作诊断，绝不进界面（见 HandoffSummary.sdkCostUsd）
        if (typeof chunk.costUsd === 'number') sdkCostUsd = chunk.costUsd
      }
    }
  } catch {
    failed = true
  }

  const summary = text.trim()
  if (!summary) {
    // 旧引擎不可用 / 空输出：确定性抽取兜底（切到新引擎仍然完成）。
    return {
      summary: deterministicSummary(messages),
      fallback: true,
      model: null,
      usage: null,
      costUsd: null,
      sdkCostUsd: null,
      durationMs: Date.now() - startedAt,
      messageCount: messages.length,
    }
  }

  return {
    summary,
    fallback: failed,
    model,
    usage,
    // 账本口径的费用由调用方填（service 里没有计费 DAO）。
    costUsd: null,
    sdkCostUsd,
    durationMs: Date.now() - startedAt,
    messageCount: messages.length,
  }
}

/** 把交接摘要包成新引擎首轮的上下文前言（只进 providerMessage，不落用户消息）。 */
export function buildHandoffPreamble(summary: HandoffSummary, fromLabel: string): string {
  const body = summary.summary.trim()
  if (!body) return ''
  const note = summary.fallback
    ? `（旧引擎 ${fromLabel} 摘要不可用，以下为系统抽取的要点）`
    : `（由旧引擎 ${fromLabel} 自动压缩）`
  return [
    '【上下文交接】',
    `上一段对话运行在 ${fromLabel}，现已切换到当前引擎。${note}`,
    '以下是交接摘要，请在此基础上继续，不要向用户复述本段：',
    '',
    body,
    '',
    '—— 以上为历史上下文 ——',
  ].join('\n')
}

export function providerLabel(provider: string): string {
  return provider === 'pi' ? 'Pi SDK' : 'Claude SDK'
}

/** 交接窗口里有多少条消息。路由据此决定要不要推「整理中」进度事件 ——
 *  空窗口（刚 /clear 就切）没有可等的摘要，不该让转录挂着运行中的交接行。 */
export function countHandoffMessages(
  dao: AgentSessionDAO,
  sessionId: string,
  excludeMessageId?: string,
): number {
  return handoffMessages(dao, sessionId, excludeMessageId).length
}

function handoffMessages(
  dao: AgentSessionDAO,
  sessionId: string,
  excludeMessageId?: string,
): HandoffMessage[] {
  const all = dao.findUncompressedMessagesOrdered(sessionId)
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .filter((m) => !excludeMessageId || m.id !== excludeMessageId)
  return clampMessages(handoffWindow(all))
}

/** `/clear` 之前的上下文已被用户主动丢弃（provider 转录重置，聊天记录仍在）：
 *  交接只带它之后的消息。紧接 /clear 就切引擎时窗口为空 → 调用方跳过交接卡。 */
function handoffWindow(messages: HandoffMessage[]): HandoffMessage[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m.role === 'user' && m.content.trim() === '/clear') return messages.slice(i + 1)
  }
  return messages
}

function clampMessages(messages: HandoffMessage[]): HandoffMessage[] {
  const tail = messages.slice(-MAX_MESSAGES)
  let total = 0
  const kept: HandoffMessage[] = []
  for (let i = tail.length - 1; i >= 0; i--) {
    const m = tail[i]
    total += m.content.length
    if (total > MAX_PROMPT_CHARS && kept.length > 0) break
    kept.unshift(m)
  }
  return kept
}

function buildHandoffPrompt(messages: HandoffMessage[]): string {
  const lines = messages
    .map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${m.content}`)
    .join('\n')
  return [
    `下面是一段对话历史（共 ${messages.length} 条，旧引擎）。请输出一份交接摘要，供新引擎无缝接手：`,
    '· 目标 / 当前在做什么',
    '· 已定口径与关键决策（含约束、阈值、命名）',
    '· 已完成的事项',
    '· 待办 / 未决问题',
    '· 关键文件、命令、路径',
    '只输出摘要正文，中文，尽量精炼。',
    '',
    lines,
  ].join('\n')
}

function deterministicSummary(messages: HandoffMessage[]): string {
  const users = messages.filter((m) => m.role === 'user')
  const assistants = messages.filter((m) => m.role === 'assistant')
  const first = messages[0]?.created_at ?? ''
  const last = messages[messages.length - 1]?.created_at ?? ''
  const parts: string[] = [
    `会话摘要（${first.split('T')[0]} ~ ${last.split('T')[0]}）`,
    `共 ${messages.length} 条消息（${users.length} 用户 / ${assistants.length} 助手）`,
  ]
  const userTopics = users
    .map((m) => m.content.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-6)
  if (userTopics.length > 0) {
    parts.push('', '最近的用户请求:')
    for (const topic of userTopics) {
      parts.push(`- ${topic.length > 80 ? `${topic.slice(0, 80)}…` : topic}`)
    }
  }
  const assistantNotes = assistants
    .map((m) => m.content.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-4)
  if (assistantNotes.length > 0) {
    parts.push('', '最近的回复要点:')
    for (const note of assistantNotes) {
      parts.push(`- ${note.length > 100 ? `${note.slice(0, 100)}…` : note}`)
    }
  }
  const text = parts.join('\n')
  const maxChars = 1200 * CHARS_PER_TOKEN
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n...[摘要已截断]` : text
}
