// /rewind 布局纯函数：历史行不删，只按回溯标记推导「哪些行已移出当前上下文」。
import type { AgentMessage } from './agent/types'

export function isRewindMarker(m: AgentMessage): boolean {
  return m.displayType === 'rewind' && !!m.rewind
}

export interface RewindLayout {
  /** message id → 归档深度（0 = 仍在上下文里；嵌套回溯会到 2）。 */
  depth: Map<string, number>
  markers: AgentMessage[]
  latestMarker: AgentMessage | null
  /** marker id → 被这一条回溯移出的消息 id（不含 marker 本身）。 */
  archivedByMarker: Map<string, string[]>
}

export function deriveRewindLayout(messages: readonly AgentMessage[]): RewindLayout {
  const depth = new Map<string, number>()
  const archivedByMarker = new Map<string, string[]>()
  const markers: AgentMessage[] = []
  messages.forEach((m, i) => {
    if (!isRewindMarker(m)) return
    markers.push(m)
    const targetId = m.rewind!.targetMessageId
    const targetIndex = messages.findIndex((x) => x.id === targetId)
    const ids: string[] = []
    for (let j = targetIndex + 1; j < i; j += 1) {
      const row = messages[j]!
      if (isRewindMarker(row)) continue
      depth.set(row.id, (depth.get(row.id) ?? 0) + 1)
      ids.push(row.id)
    }
    archivedByMarker.set(m.id, ids)
  })
  return {
    depth,
    markers,
    latestMarker: markers.length > 0 ? markers[markers.length - 1]! : null,
    archivedByMarker,
  }
}

/** 可作回溯目标的用户消息：有 checkpoint、未被归档、不是系统事件卡。 */
export function rewindCandidates(
  messages: readonly AgentMessage[],
  layout: RewindLayout,
): AgentMessage[] {
  return messages.filter((m) => {
    if (m.role !== 'user') return false
    if (!m.checkpoint) return false
    if (m.displayType === 'event') return false
    return (layout.depth.get(m.id) ?? 0) === 0
  })
}

export interface RewindMovedOut {
  id: string
  role: AgentMessage['role']
  at: string
  text: string
  tokens: number | null
  costUsd: number | null
}

export function rewindMovedOut(
  messages: readonly AgentMessage[],
  layout: RewindLayout,
  markerId: string,
): RewindMovedOut[] {
  const ids = layout.archivedByMarker.get(markerId) ?? []
  const byId = new Map(messages.map((m) => [m.id, m]))
  const out: RewindMovedOut[] = []
  for (const id of ids) {
    const m = byId.get(id)
    if (!m) continue
    out.push({
      id: m.id,
      role: m.role,
      at: m.created_at,
      text: m.content.replace(/\s+/g, ' ').trim(),
      tokens: m.turnStats?.tokens ?? null,
      costUsd: m.turnStats?.costUsd ?? null,
    })
  }
  return out
}

export interface RewindStats {
  rounds: number
  tokens: number
  costUsd: number
}

export function summarizeMovedOut(items: readonly RewindMovedOut[]): RewindStats {
  let rounds = 0
  let tokens = 0
  let costUsd = 0
  for (const item of items) {
    if (item.role === 'user') rounds += 1
    if (item.tokens) tokens += item.tokens
    if (item.costUsd) costUsd += item.costUsd
  }
  return { rounds, tokens, costUsd }
}

/** 输入框上方常驻状态条的数据（最近一次回溯）。 */
export function latestRewindSummary(
  messages: readonly AgentMessage[],
  layout: RewindLayout,
): { marker: AgentMessage; moved: number; undoable: boolean } | null {
  const marker = layout.latestMarker
  if (!marker) return null
  const moved = (layout.archivedByMarker.get(marker.id) ?? []).length
  return {
    marker,
    moved,
    undoable: messages.length > 0 && messages[messages.length - 1]!.id === marker.id,
  }
}

/** 选择器行尾信息：之后还有多少轮 / 多少 token 会移出上下文。 */
export function candidateMeta(
  messages: readonly AgentMessage[],
  layout: RewindLayout,
  candidateId: string,
): { rounds: number; tokens: number } {
  const index = messages.findIndex((m) => m.id === candidateId)
  if (index < 0) return { rounds: 0, tokens: 0 }
  let rounds = 0
  let tokens = 0
  for (let i = index + 1; i < messages.length; i += 1) {
    const m = messages[i]!
    if ((layout.depth.get(m.id) ?? 0) > 0) continue
    if (isRewindMarker(m)) continue
    if (m.role === 'user' && m.displayType !== 'event') rounds += 1
    if (m.turnStats?.tokens) tokens += m.turnStats.tokens
  }
  return { rounds, tokens }
}
