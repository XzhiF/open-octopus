import crypto from 'crypto'
import type { IAgentProvider } from '@octopus/providers'
import type { AgentSessionDAO } from '../../db/dao'
import type { ChatRewindMeta } from '@octopus/shared'
import { resumeIdForProvider } from './resume'

export type RewindErrorCode = 'NOT_FOUND' | 'INVALID_PARAM' | 'REWIND_UNAVAILABLE'

export class RewindError extends Error {
  constructor(public readonly code: RewindErrorCode, message: string) {
    super(message)
    this.name = 'RewindError'
  }
}

export interface RewindResult {
  markerId: string
  targetMessageId: string
  prevProviderSessionId: string | null
  forkProviderSessionId: string
}

interface RewindDeps {
  sessionDao: AgentSessionDAO
  provider: Pick<IAgentProvider, 'forkProviderSessionAt'>
}

function parseMeta(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * `/rewind` = 只倒上下文，不删历史。按目标 user 消息在 provider transcript 里的
 * uuid fork 出一段更短的转录，再把 session 指针换过去；账本 / 消息行原样保留。
 */
export class RewindService {
  constructor(private readonly deps: RewindDeps) {}

  async performRewind(input: {
    sessionId: string
    targetMessageId: string
    cwd: string
  }): Promise<RewindResult> {
    const { sessionDao, provider } = this.deps
    const session = sessionDao.findSessionById(input.sessionId)
    if (!session || session.is_deleted) {
      throw new RewindError('NOT_FOUND', `Session ${input.sessionId} not found`)
    }
    const target = sessionDao.findMessageById(input.targetMessageId)
    if (!target || target.session_id !== input.sessionId) {
      throw new RewindError('NOT_FOUND', '回溯点消息不存在')
    }
    if (target.role !== 'user') {
      throw new RewindError('INVALID_PARAM', '只能回溯到用户消息')
    }
    if (parseMeta(target.metadata)?.checkpoint !== true) {
      throw new RewindError('REWIND_UNAVAILABLE', '这条消息没有上下文检查点（早于回溯功能上线）')
    }
    const resumeId = resumeIdForProvider(session.provider, input.cwd, session.provider_session_id)
    if (!resumeId) {
      throw new RewindError('REWIND_UNAVAILABLE', '当前会话没有可回溯的 provider 转录')
    }
    if (!provider.forkProviderSessionAt) {
      throw new RewindError('REWIND_UNAVAILABLE', '当前 provider 不支持回溯')
    }

    let forkSessionId: string
    try {
      const forked = await provider.forkProviderSessionAt(resumeId, input.cwd, target.id)
      forkSessionId = forked.sessionId
    } catch {
      throw new RewindError('REWIND_UNAVAILABLE', '这条消息的上下文已不在当前转录里（可能已被 /clear 或压缩）')
    }

    const now = new Date().toISOString()
    const markerId = crypto.randomUUID()
    const rewind: ChatRewindMeta = {
      targetMessageId: target.id,
      targetUuid: target.id,
      targetText: target.content.slice(0, 240),
      targetAt: target.created_at,
      prevProviderSessionId: session.provider_session_id,
      forkProviderSessionId: forkSessionId,
      createdAt: now,
    }
    sessionDao.transaction(() => {
      sessionDao.insertMessage({
        id: markerId,
        session_id: input.sessionId,
        role: 'system',
        type: 'rewind',
        content: `已回溯 · 上下文回到「${rewind.targetText.slice(0, 40)}」`,
        metadata: JSON.stringify({ displayType: 'rewind', rewind }),
        is_compressed: 1,
        created_at: now,
      })
      sessionDao.updateProviderSession(input.sessionId, forkSessionId)
      sessionDao.updateLastMessageAt(input.sessionId, now)
    })

    return {
      markerId,
      targetMessageId: target.id,
      prevProviderSessionId: session.provider_session_id,
      forkProviderSessionId: forkSessionId,
    }
  }

  undoRewind(input: { sessionId: string; markerId: string }): void {
    const { sessionDao } = this.deps
    const marker = sessionDao.findMessageById(input.markerId)
    if (!marker || marker.session_id !== input.sessionId) {
      throw new RewindError('NOT_FOUND', '回溯标记不存在')
    }
    const meta = parseMeta(marker.metadata)
    if (meta?.displayType !== 'rewind' || !meta.rewind) {
      throw new RewindError('INVALID_PARAM', '这不是回溯标记')
    }
    const rewind = meta.rewind as ChatRewindMeta
    if (sessionDao.countMessagesAfterRow(input.sessionId, input.markerId) > 0) {
      throw new RewindError('REWIND_UNAVAILABLE', '回溯之后已经有新消息，不能再撤销')
    }

    sessionDao.transaction(() => {
      sessionDao.deleteMessage(input.markerId)
      const prev = rewind.prevProviderSessionId
      if (prev) sessionDao.updateProviderSession(input.sessionId, prev)
      else sessionDao.clearProviderSession(input.sessionId)
      const latest = sessionDao.latestMessageAt(input.sessionId)
      sessionDao.updateSession(input.sessionId, { last_message_at: latest })
    })
  }
}
