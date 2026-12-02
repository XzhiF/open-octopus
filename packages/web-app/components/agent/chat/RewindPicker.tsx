'use client'

// /rewind 选择器：列出可回溯的用户消息（新→旧），↑↓ 浏览 · ⏎ 选中 · Esc 关闭。
// 只负责选择；确认后由 ChatArea 把该条原文放回输入框（可编辑再发）。

import { useEffect, useRef, useState } from 'react'
import type { AgentMessage } from '@/lib/agent/types'
import { candidateMeta, rewindCandidates, type RewindLayout } from '@/lib/chat-rewind'

interface RewindPickerProps {
  open: boolean
  messages: AgentMessage[]
  layout: RewindLayout
  onPick: (message: AgentMessage) => void
  onClose: () => void
}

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

export function RewindPicker({ open, messages, layout, onPick, onClose }: RewindPickerProps) {
  const candidates = rewindCandidates(messages, layout).slice().reverse()
  const [selected, setSelected] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) setSelected(0)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
        return
      }
      if (candidates.length === 0) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        setSelected((prev) => {
          const delta = e.key === 'ArrowDown' ? 1 : -1
          return Math.min(Math.max(prev + delta, 0), candidates.length - 1)
        })
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        const picked = candidates[selected]
        if (picked) onPick(picked)
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open, candidates, selected, onPick, onClose])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div ref={boxRef} className="octo-rw-pick" role="dialog" aria-label="回溯到…" data-rewind-picker>
      <div className="octo-rw-pick-h">
        <b>⟲ 回溯到哪一条？</b>
        <span>↑↓ 选择 · ⏎ 确认 · Esc 取消</span>
      </div>
      <div className="octo-rw-pick-list">
        {candidates.length === 0 && (
          <div className="octo-rw-pick-f">这里还没有可回溯的消息 —— 只有回溯功能上线后发出的用户消息才有检查点。</div>
        )}
        {candidates.map((m, i) => {
          const meta = candidateMeta(messages, layout, m.id)
          return (
            <button
              key={m.id}
              type="button"
              className="octo-rw-pick-row"
              data-sel={i === selected ? 'true' : undefined}
              onMouseEnter={() => setSelected(i)}
              onClick={() => onPick(m)}
            >
              <span className="octo-rw-pick-time">{clock(m.created_at)}</span>
              <span className="octo-rw-pick-text">{m.content.replace(/\s+/g, ' ').trim() || '（空消息）'}</span>
              <span className="octo-rw-pick-meta">
                {meta.rounds > 0 ? `之后 ${meta.rounds} 轮` : '之后无新消息'}
                {meta.tokens > 0 ? ` · ${fmtTok(meta.tokens)} tok` : ''}
              </span>
            </button>
          )
        })}
      </div>
      <div className="octo-rw-pick-f">
        只改模型上下文：历史、token 账本都保留，文件不回滚。
        确认后这条原文会放回输入框，你可以改完再发。
      </div>
    </div>
  )
}
