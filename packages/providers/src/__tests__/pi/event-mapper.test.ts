import { describe, it, expect } from 'vitest'
import { mapPiEventToChunks, normalizeToolName, stringifyToolOutput, MapperState } from '../../pi/event-mapper'

describe('EventMapper', () => {
  it('message_start generates messageId', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({ type: 'message_start' }, ctx)
    expect(chunks).not.toBeNull()
    if (Array.isArray(chunks)) {
      expect(chunks[0].type).toBe('message_start')
      expect((chunks[0] as any).messageId).toBeTruthy()
    } else {
      expect(chunks!.type).toBe('message_start')
    }
    expect(ctx.messageId).toBeTruthy()
  })

  it('text_delta passes through text (TC-007)', () => {
    const ctx = new MapperState()
    ctx.messageId = 'msg-1'
    const chunks = mapPiEventToChunks({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'Hello' },
    }, ctx)
    expect(chunks).toEqual({
      type: 'text_delta', content: 'Hello', messageId: 'msg-1',
    })
  })

  it('tool_execution chain: start → update → end (TC-008)', () => {
    const ctx = new MapperState()
    ctx.messageId = 'msg-1'

    const start = mapPiEventToChunks({
      type: 'tool_execution_start', id: 'tool-1', toolName: 'Bash', input: { command: 'ls' },
    }, ctx)
    expect(Array.isArray(start)).toBe(true)
    const startArr = start as any[]
    expect(startArr[0].type).toBe('tool_call_start')
    expect(startArr[1].type).toBe('tool_call')

    const progress = mapPiEventToChunks({
      type: 'tool_execution_update', id: 'tool-1', elapsedSeconds: 2,
    }, ctx)
    expect((progress as any).type).toBe('tool_progress')

    const result = mapPiEventToChunks({
      type: 'tool_execution_end', id: 'tool-1', output: 'file1\nfile2', isError: false,
    }, ctx)
    expect((result as any).type).toBe('tool_result')
    expect((result as any).content).toBe('file1\nfile2')
  })

  it('tool_execution_end without start → best-effort (TC-009)', () => {
    const ctx = new MapperState()
    ctx.messageId = 'msg-1'
    const result = mapPiEventToChunks({
      type: 'tool_execution_end', id: 'orphan-tool', output: 'ok', isError: false,
    }, ctx)
    expect(result).not.toBeNull()
    expect((result as any).type).toBe('tool_result')
    expect((result as any).toolDuration).toBeUndefined()
  })

  it('discarded events return null', () => {
    const ctx = new MapperState()
    expect(mapPiEventToChunks({ type: 'agent_start' }, ctx)).toBeNull()
    expect(mapPiEventToChunks({ type: 'turn_start' }, ctx)).toBeNull()
    expect(mapPiEventToChunks({ type: 'turn_end' }, ctx)).toBeNull()
    expect(mapPiEventToChunks({ type: 'queue_update' }, ctx)).toBeNull()
  })

  it('agent_end produces result chunk', () => {
    const ctx = new MapperState()
    ctx.messageId = 'msg-1'
    const chunks = mapPiEventToChunks({
      type: 'agent_end',
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Done' }] }],
    }, ctx)
    const arr = Array.isArray(chunks) ? chunks : [chunks]
    const types = arr.map((c: any) => c.type)
    expect(types).toContain('result')
  })

  // ── Route 1 parity: tool names / compaction / context_usage ──────────

  it('normalizeToolName maps pi lowercase built-ins to Claude casing, passes custom', () => {
    expect(normalizeToolName('bash')).toBe('Bash')
    expect(normalizeToolName('read')).toBe('Read')
    expect(normalizeToolName('edit')).toBe('Edit')
    expect(normalizeToolName('write')).toBe('Write')
    expect(normalizeToolName('grep')).toBe('Grep')
    expect(normalizeToolName('find')).toBe('Glob')
    expect(normalizeToolName('delegate_to_expert')).toBe('delegate_to_expert')
    expect(normalizeToolName(undefined)).toBe('unknown')
  })

  it('tool_execution_start normalizes toolName in both start + call chunks', () => {
    const ctx = new MapperState()
    ctx.messageId = 'm'
    const chunks = mapPiEventToChunks({
      type: 'tool_execution_start', id: 't1', toolName: 'bash', input: { command: 'ls' },
    }, ctx) as any[]
    expect(chunks[0]).toMatchObject({ type: 'tool_call_start', toolName: 'Bash' })
    expect(chunks[1]).toMatchObject({ type: 'tool_call', toolName: 'Bash' })
  })

  it('compaction_end emits a compaction chunk with trigger + preTokens', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({
      type: 'compaction_end', reason: 'manual', aborted: false, result: { tokensBefore: 1234 },
    }, ctx) as any[]
    const compaction = chunks.find((c) => c.type === 'compaction')
    expect(compaction).toMatchObject({ type: 'compaction', trigger: 'manual', preTokens: 1234 })
    expect(chunks.some((c) => c.type === 'status' && c.status === null)).toBe(true)
  })

  it('compaction_end auto trigger for threshold/overflow', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({
      type: 'compaction_end', reason: 'threshold', aborted: false, result: { tokensBefore: 500 },
    }, ctx) as any[]
    expect(chunks.find((c) => c.type === 'compaction')).toMatchObject({ trigger: 'auto', preTokens: 500 })
  })

  it('aborted compaction emits no compaction chunk (status reset only)', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({
      type: 'compaction_end', reason: 'manual', aborted: true, result: undefined,
    }, ctx) as any[]
    expect(chunks.some((c) => c.type === 'compaction')).toBe(false)
  })

  it('compaction_end carries token change + summarizer usage for the auto-compact receipt', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({
      type: 'compaction_end',
      reason: 'threshold',
      aborted: false,
      result: {
        tokensBefore: 512_400,
        estimatedTokensAfter: 34_000,
        usage: { input: 512_400, output: 2_000, cacheRead: 100, cacheWrite: 50 },
      },
    }, ctx) as any[]
    const compaction = chunks.find((c) => c.type === 'compaction')
    expect(compaction.trigger).toBe('auto')
    expect(compaction.preTokens).toBe(512_400)
    expect(compaction.postTokens).toBe(34_000)
    expect(compaction.usage).toEqual({
      inputTokens: 512_400,
      outputTokens: 2_000,
      cacheReadTokens: 100,
      cacheCreationTokens: 50,
    })
  })

  it('compaction_end reason=manual → trigger=manual', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({
      type: 'compaction_end', reason: 'manual', aborted: false,
      result: { tokensBefore: 1000, estimatedTokensAfter: 200 },
    }, ctx) as any[]
    expect(chunks.find((c) => c.type === 'compaction')?.trigger).toBe('manual')
  })

  it('message_end emits context_usage when the session reports it', () => {
    const ctx = new MapperState()
    ctx.messageId = 'm'
    ctx.model = 'qwen3.7-max'
    ctx.getContextUsage = () => ({ tokens: 5000, contextWindow: 100000, percent: 5 })
    const chunks = mapPiEventToChunks({ type: 'message_end' }, ctx) as any[]
    const usage = chunks.find((c) => c.type === 'context_usage')
    expect(usage).toBeTruthy()
    expect(usage.data).toMatchObject({ totalTokens: 5000, maxTokens: 100000, percentage: 5, model: 'qwen3.7-max' })
  })

  it('message_end splits context into categories when a breakdown is available', () => {
    const ctx = new MapperState()
    ctx.messageId = 'm'
    ctx.model = 'qwen3.7-max'
    ctx.getContextUsage = () => ({ tokens: 10000, contextWindow: 100000, percent: 10 })
    ctx.getContextBreakdown = () => ({
      systemTokens: 2000,
      toolTokens: 1000,
      skillTokens: 500,
      memoryTokens: 500,
      memoryFiles: [{ path: 'AGENTS.md', type: 'memory', tokens: 500 }],
    })
    const chunks = mapPiEventToChunks({ type: 'message_end' }, ctx) as any[]
    const usage = chunks.find((c) => c.type === 'context_usage')
    expect(usage.data.totalTokens).toBe(10000)
    expect(usage.data.estimated).toBe(true)
    const names = usage.data.categories.map((c: any) => c.name)
    expect(names).toEqual(['系统提示词', '技能', '记忆文件', '工具定义', '消息'])
    const messages = usage.data.categories.find((c: any) => c.name === '消息')
    expect(messages.tokens).toBe(6000)
    expect(usage.data.memoryFiles).toHaveLength(1)
  })

  it('tool_execution_end flattens pi content blocks to plain text', () => {
    const ctx = new MapperState()
    ctx.messageId = 'm'
    const result = mapPiEventToChunks({
      type: 'tool_execution_end', id: 't1', toolName: 'list_workflows', isError: false,
      result: { content: [{ type: 'text', text: 'line-1' }, { type: 'text', text: 'line-2' }] },
    }, ctx) as any
    expect(result.type).toBe('tool_result')
    expect(result.content).toBe('line-1\nline-2')
  })

  it('stringifyToolOutput handles strings, blocks, images, and bare objects', () => {
    expect(stringifyToolOutput('plain')).toBe('plain')
    expect(stringifyToolOutput({ content: [{ type: 'text', text: 'x' }, { type: 'image' }] })).toBe('x\n[image]')
    expect(stringifyToolOutput({ foo: 1 })).toBe('{"foo":1}')
  })

  // ── 2026-12-14：429 重试期间界面静默 / 重试耗尽伪装成正常空轮 ──────────

  it('auto_retry_start announces attempt/delay; agent_start keeps line as 正在重试 until content', () => {
    const ctx = new MapperState()
    const start = mapPiEventToChunks({
      type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000,
      errorMessage: '502 Bad Gateway',
    }, ctx) as any
    expect(start).toMatchObject({
      type: 'status',
      status: 'requesting',
      retry: { attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: '502 Bad Gateway' },
    })
    // 退避结束、重试请求开跑：不撤行，改标「正在重试」（delayMs=0），原因/次数沿用。
    expect(mapPiEventToChunks({ type: 'agent_start' }, ctx)).toMatchObject({
      type: 'status',
      status: 'requesting',
      retry: { attempt: 1, maxAttempts: 3, delayMs: 0, errorMessage: '502 Bad Gateway' },
    })
    // 重试失败的空消息（无 text_delta）不误清状态行；重试成功出正文才收掉。
    mapPiEventToChunks({ type: 'message_start' }, ctx)
    mapPiEventToChunks({ type: 'message_end' }, ctx)
    const delta = mapPiEventToChunks({
      type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'hi' },
    }, ctx) as any[]
    expect(delta[0]).toMatchObject({ type: 'status', status: null })
    expect(delta[1]).toMatchObject({ type: 'text_delta', content: 'hi' })
    // 没有在重试时 agent_start 仍是 null。
    expect(mapPiEventToChunks({ type: 'agent_start' }, ctx)).toBeNull()
  })

  it('auto_retry_end clears the retry line', () => {
    const ctx = new MapperState()
    mapPiEventToChunks({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000 }, ctx)
    expect(mapPiEventToChunks({ type: 'auto_retry_end', success: true, attempt: 1 }, ctx))
      .toMatchObject({ type: 'status', status: null })
    expect(mapPiEventToChunks({ type: 'agent_start' }, ctx)).toBeNull()
  })

  it('summarization_retry_scheduled surfaces compacting status with retry info', () => {
    const ctx = new MapperState()
    const scheduled = mapPiEventToChunks({
      type: 'summarization_retry_scheduled', attempt: 2, maxAttempts: 3, delayMs: 4000,
      errorMessage: '500 Internal Server Error',
    }, ctx) as any
    expect(scheduled).toMatchObject({
      type: 'status',
      status: 'compacting',
      retry: { attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: '500 Internal Server Error' },
    })
    // 摘要重试开跑：回到「压缩中」，旧倒计时收掉。
    expect(mapPiEventToChunks({
      type: 'summarization_retry_attempt_start', source: 'compaction', reason: 'auto',
    }, ctx)).toMatchObject({ type: 'status', status: 'compacting' })
    expect((mapPiEventToChunks({ type: 'summarization_retry_attempt_start', source: 'compaction' }, ctx) as any).retry).toBeUndefined()
    expect(mapPiEventToChunks({ type: 'summarization_retry_finished' }, ctx))
      .toMatchObject({ type: 'status', status: null })
  })

  it('text_delta during retry does not clear an unrelated status (no retry in flight)', () => {
    const ctx = new MapperState()
    const delta = mapPiEventToChunks({
      type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'x' },
    }, ctx)
    expect(delta).toMatchObject({ type: 'text_delta', content: 'x' })
  })

  it('agent_end with willRetry is not a terminal result', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({
      type: 'agent_end',
      willRetry: true,
      messages: [{ role: 'assistant', stopReason: 'error', errorMessage: '429 Too Many Requests', content: [] }],
    }, ctx)
    expect(chunks).toBeNull()
  })

  it('agent_end after exhausted retries yields an error chunk (rate limit)', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({
      type: 'agent_end',
      willRetry: false,
      messages: [
        { role: 'user', content: [] },
        { role: 'assistant', stopReason: 'error', errorMessage: '429 Too Many Requests: rate limit exceeded', content: [] },
      ],
    }, ctx) as any
    expect(chunks.type).toBe('error')
    expect(chunks.code).toBe('rate_limited')
    expect(chunks.message).toContain('429')
    expect(chunks.message.toLowerCase()).not.toContain('will retry')
  })

  it('quota failures classify as QUOTA_EXCEEDED (not retryable)', () => {
    const ctx = new MapperState()
    const chunks = mapPiEventToChunks({
      type: 'agent_end',
      messages: [{ role: 'assistant', stopReason: 'error', errorMessage: 'insufficient_quota: account is out of budget', content: [] }],
    }, ctx) as any
    expect(chunks).toMatchObject({ type: 'error', code: 'QUOTA_EXCEEDED' })
  })
})
