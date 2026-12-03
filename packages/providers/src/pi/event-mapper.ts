import type { MessageChunk } from '../types'
import { randomUUID } from 'crypto'

type MC = MessageChunk

/**
 * Pi built-in tool names are lowercase (bash/read/edit/…); the Octopus web UI's
 * tool cards switch on Claude's capitalized names (Bash/Read/Edit/Write/Glob/
 * Grep). Normalize at the provider seam so `provider=pi` renders the same cards.
 * Custom tools (e.g. `delegate_to_*`) pass through unchanged.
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

export class MapperState {
  messageId = ''
  /** Last resolved model name — stamped onto context_usage chunks. */
  model?: string
  /**
   * Provider-injected reader for the SDK's own context-window usage. When set,
   * the mapper appends a `context_usage` chunk after each assistant message so
   * the composer's ctx chip behaves the same as under Claude.
   */
  getContextUsage?: () => { tokens: number | null; contextWindow: number; percent: number | null } | undefined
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
    return mapAssistantEvent(sub, ctx)
  },

  message_end: (_e, ctx) => {
    ctx.ensureMsgId()
    const out: MC[] = [
      { type: 'text_done', messageId: ctx.messageId },
      { type: 'message_stop', messageId: ctx.messageId },
    ]
    const usage = ctx.getContextUsage?.()
    if (usage && usage.tokens != null && usage.contextWindow > 0) {
      const percentage = usage.percent ?? (usage.tokens / usage.contextWindow) * 100
      out.push({
        type: 'context_usage',
        data: {
          categories: [{ name: '上下文', tokens: usage.tokens, color: '#7c8899' }],
          totalTokens: usage.tokens,
          maxTokens: usage.contextWindow,
          rawMaxTokens: usage.contextWindow,
          percentage,
          model: ctx.model ?? '',
        },
      })
    }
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
    const lastMsg = e.messages?.[e.messages.length - 1]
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
      out.push({
        type: 'compaction',
        trigger: e.reason === 'manual' ? 'manual' : 'auto',
        preTokens: typeof e.result.tokensBefore === 'number' ? e.result.tokensBefore : undefined,
      })
    }
    return out
  },

  auto_retry_start: () => ({ type: 'status', status: 'requesting' as const }),
  auto_retry_end: () => ({ type: 'status', status: null }),

  agent_start: () => null,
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
