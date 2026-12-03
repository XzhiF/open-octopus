// 引擎交接渲染（2026-12-03 用户）：displayType=handoff 画交接卡，
// engine_switch 画分隔线。卡片保留完整边框（不做缺角）。

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AgentMessage, HandoffMeta } from '@/lib/agent/types'
import { TuiMessage } from '../TuiTranscript'

const HANDOFF: HandoffMeta = {
  from: 'claude',
  to: 'pi',
  fallback: false,
  summary: '目标：M2 结算对账收口\n已定口径：限流阈值 600 rps',
  model: 'old-model',
  tokens: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheCreationTokens: 0 },
  durationMs: 1800,
  messageCount: 47,
}

function handoffMessage(overrides?: Partial<HandoffMeta>): AgentMessage {
  const handoff = { ...HANDOFF, ...overrides }
  return {
    id: 'hx-1',
    session_id: 's1',
    role: 'system',
    content: handoff.summary,
    created_at: '2026-12-03T10:00:00.000Z',
    is_summary: false,
    is_compressed: false,
    is_edited: false,
    displayType: 'handoff',
    handoff,
  }
}

describe('TuiMessage 引擎交接', () => {
  it('交接卡渲染摘要 / 去向 / 账，且没有降级标记', () => {
    const { container } = render(<TuiMessage message={handoffMessage()} />)
    const node = container.querySelector('[data-tui-msg="handoff"]')
    expect(node).toBeTruthy()
    expect(node!.getAttribute('data-handoff')).toBe('ok')
    expect(screen.getByText('⇄ 上下文交接')).toBeInTheDocument()
    expect(screen.getByText('Claude SDK → Pi SDK')).toBeInTheDocument()
    expect(screen.getByText(/M2 结算对账收口/)).toBeInTheDocument()
    expect(screen.getByText(/47 条历史/)).toBeInTheDocument()
    expect(screen.getByText(/接下来由 Pi SDK 接手/)).toBeInTheDocument()
    expect(screen.queryByText(/旧引擎不可用/)).toBeNull()
  })

  it('降级摘要标成金色「旧引擎不可用 · 已降级」', () => {
    const { container } = render(
      <TuiMessage message={handoffMessage({ fallback: true, model: null })} />,
    )
    const node = container.querySelector('[data-tui-msg="handoff"]')
    expect(node!.getAttribute('data-handoff')).toBe('fallback')
    expect(screen.getByText('旧引擎不可用 · 已降级')).toBeInTheDocument()
  })

  it('engine_switch 渲染成分隔线', () => {
    const message = {
      ...handoffMessage(),
      id: 'sw-1',
      displayType: 'engine_switch',
      handoff: undefined,
      content: '—— 引擎已切至 Pi SDK ——',
    } as AgentMessage
    const { container } = render(<TuiMessage message={message} />)
    expect(container.querySelector('[data-tui-msg="engine-switch"]')).toBeTruthy()
    expect(screen.getByText('—— 引擎已切至 Pi SDK ——')).toBeInTheDocument()
  })
})
