'use client'

// /rewind 分隔线：标出「在哪里回溯过、上下文回到哪条、移出了什么」。
// 历史行仍显示（归档段降级），展开可看移出清单；撤销只对最近一次且其后无消息。

import { useState } from 'react'
import type { AgentMessage } from '@/lib/agent/types'
import type { RewindMovedOut, RewindStats } from '@/lib/chat-rewind'

function clock(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`
  return String(n)
}

export function RewindDivider({
  marker,
  moved,
  stats,
  undoable,
  onUndo,
}: {
  marker: AgentMessage
  moved: RewindMovedOut[]
  stats: RewindStats
  undoable: boolean
  onUndo: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const rewind = marker.rewind!
  const target = rewind.targetText.replace(/\s+/g, ' ').trim()
  return (
    <div className="octo-rw-line" data-rewind-marker={marker.id}>
      <div className="octo-rw-line-head" onClick={() => setExpanded((v) => !v)}>
        <span className="octo-rw-line-title">
          ⟲ {clock(rewind.createdAt)} 已回溯 · 上下文回到「{target.length > 32 ? `${target.slice(0, 32)}…` : target}」
        </span>
        <span aria-hidden>{expanded ? '▾' : '▸'}</span>
      </div>
      <div className="octo-rw-line-meta">
        <span>{stats.rounds} 轮 · {moved.length} 条消息移出</span>
        {stats.tokens > 0 && <span>{fmtTok(stats.tokens)} tok</span>}
        {stats.costUsd > 0 && <span>≈${stats.costUsd.toFixed(2)}</span>}
        <span>账本未回滚</span>
        {undoable && (
          <button
            type="button"
            className="octo-rw-line-act"
            onClick={(e) => { e.stopPropagation(); onUndo() }}
          >
            ↩ 撤销回溯
          </button>
        )}
      </div>
      {expanded && (
        <div className="octo-rw-detail">
          {moved.map((m) => (
            <div key={m.id} className="octo-rw-detail-row">
              <span className="octo-rw-detail-time">{clock(m.at)}</span>
              <span className="octo-rw-detail-role">{m.role === 'user' ? '❯ 你' : '✦ 回复'}</span>
              <span className="octo-rw-detail-text">{m.text || '（空）'}</span>
              {m.tokens != null && <span className="octo-rw-detail-tok">{fmtTok(m.tokens)}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
