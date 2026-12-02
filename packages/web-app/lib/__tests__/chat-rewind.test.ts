import { describe, it, expect } from 'vitest'
import type { AgentMessage } from '../agent/types'
import {
  candidateMeta, deriveRewindLayout, latestRewindSummary, rewindCandidates, rewindMovedOut, summarizeMovedOut,
} from '../chat-rewind'

let seq = 0
function msg(id: string, role: AgentMessage['role'], extra: Partial<AgentMessage> = {}): AgentMessage {
  seq += 1
  return {
    id,
    session_id: 's',
    role,
    content: extra.content ?? `内容 ${id}`,
    created_at: extra.created_at ?? new Date(Date.UTC(2026, 11, 2, 2, 0, seq)).toISOString(),
    is_summary: false,
    is_compressed: false,
    is_edited: false,
    ...extra,
  }
}

function user(id: string, extra: Partial<AgentMessage> = {}) {
  return msg(id, 'user', { checkpoint: true, ...extra })
}

function marker(id: string, targetMessageId: string, extra: Partial<AgentMessage> = {}) {
  return msg(id, 'system', {
    displayType: 'rewind',
    rewind: {
      targetMessageId,
      targetUuid: targetMessageId,
      targetText: `原文 ${targetMessageId}`,
      targetAt: new Date().toISOString(),
      prevProviderSessionId: 'sdk-prev',
      forkProviderSessionId: 'sdk-fork',
      createdAt: new Date().toISOString(),
    },
    ...extra,
  })
}

describe('deriveRewindLayout', () => {
  it('无标记：全部在上下文里，候选 = checkpoint 用户消息', () => {
    const rows = [user('u1'), msg('a1', 'assistant'), user('u2'), msg('a2', 'assistant')]
    const layout = deriveRewindLayout(rows)
    expect(layout.depth.size).toBe(0)
    expect(layout.latestMarker).toBeNull()
    expect(rewindCandidates(rows, layout).map((m) => m.id)).toEqual(['u1', 'u2'])
  })

  it('一次回溯：目标之后到标记之前归档，目标本身与标记都仍可见', () => {
    const rows = [
      user('u1'), msg('a1', 'assistant'), user('u2'), msg('a2', 'assistant'),
      marker('m1', 'u1'),
      user('u3'), msg('a3', 'assistant'),
    ]
    const layout = deriveRewindLayout(rows)
    expect(layout.depth.get('a1')).toBe(1)
    expect(layout.depth.get('u2')).toBe(1)
    expect(layout.depth.get('a2')).toBe(1)
    expect(layout.depth.get('u1')).toBeUndefined()
    expect(layout.depth.get('m1')).toBeUndefined()
    expect(layout.depth.get('u3')).toBeUndefined()

    expect(layout.archivedByMarker.get('m1')).toEqual(['a1', 'u2', 'a2'])
    // 归档的用户消息不能再被选为回溯点。
    expect(rewindCandidates(rows, layout).map((m) => m.id)).toEqual(['u1', 'u3'])

    const summary = latestRewindSummary(rows, layout)!
    expect(summary.marker.id).toBe('m1')
    expect(summary.moved).toBe(3)
    expect(summary.undoable).toBe(false) // 后面还有 u3/a3
  })

  it('嵌套回溯：再次回到更早的点，已归档段升到第二层', () => {
    const rows = [
      user('u1'), msg('a1', 'assistant'), user('u2'), msg('a2', 'assistant'),
      marker('m1', 'u1'),
      user('u3'), msg('a3', 'assistant'),
      marker('m2', 'u1'),
      msg('a4', 'assistant'),
    ]
    const layout = deriveRewindLayout(rows)
    expect(layout.depth.get('a1')).toBe(2)
    expect(layout.depth.get('a2')).toBe(2)
    expect(layout.depth.get('u3')).toBe(1)
    expect(layout.depth.get('a3')).toBe(1)
    expect(layout.latestMarker?.id).toBe('m2')
    expect(latestRewindSummary(rows, layout)!.undoable).toBe(false) // a4 在 m2 之后
  })

  it('目标不在当前页（更早的消息未加载）：标记之前全部视为归档', () => {
    const rows = [
      msg('a0', 'assistant'), user('u1'), msg('a1', 'assistant'),
      marker('m1', 'u-earlier'),
    ]
    const layout = deriveRewindLayout(rows)
    expect(['a0', 'u1', 'a1'].map((id) => layout.depth.get(id))).toEqual([1, 1, 1])
    expect(layout.archivedByMarker.get('m1')).toEqual(['a0', 'u1', 'a1'])
  })

  it('事件卡 / 无 checkpoint 的消息不进候选', () => {
    const rows = [
      user('u1'),
      msg('ev', 'user', { displayType: 'event' }),
      msg('legacy', 'user'),
      msg('a1', 'assistant'),
    ]
    const layout = deriveRewindLayout(rows)
    expect(rewindCandidates(rows, layout).map((m) => m.id)).toEqual(['u1'])
  })
})

describe('移出清单 / 行尾统计', () => {
  it('summarizeMovedOut：轮数 + token + 费用', () => {
    const moved = rewindMovedOut(
      [
        user('u1'), msg('a1', 'assistant'), user('u2'),
        marker('m1', 'u1'),
      ],
      deriveRewindLayout([user('u1'), msg('a1', 'assistant'), user('u2'), marker('m1', 'u1')]),
      'm1',
    )
    const withStats = moved.map((m) => ({
      ...m,
      tokens: m.id === 'a1' ? 1200 : null,
      costUsd: m.id === 'a1' ? 0.03 : null,
    }))
    expect(summarizeMovedOut(withStats)).toEqual({ rounds: 1, tokens: 1200, costUsd: 0.03 })
  })

  it('candidateMeta：只数仍在上下文里的后续轮次与 token', () => {
    const rows = [
      user('u1'),
      msg('a1', 'assistant', { turnStats: { tokens: 100 } as never }),
      user('u2'),
      msg('a2', 'assistant', { turnStats: { tokens: 200 } as never }),
      marker('m1', 'u1'),
      user('u3'),
      msg('a3', 'assistant', { turnStats: { tokens: 300 } as never }),
    ]
    const layout = deriveRewindLayout(rows)
    // u1 之后：a1/u2/a2 已归档（不计），u3/a3 仍在上下文 → 1 轮 + 300 tok。
    expect(candidateMeta(rows, layout, 'u1')).toEqual({ rounds: 1, tokens: 300 })
    // u3 之后没有用户轮次，但它的回答 a3 仍会被移出上下文。
    expect(candidateMeta(rows, layout, 'u3')).toEqual({ rounds: 0, tokens: 300 })
  })
})
