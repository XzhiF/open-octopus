// 引擎交接渲染（2026-12-03 用户）：displayType=handoff 画与轮次统计同款的
// 单行摘要（状态 / 耗时 / token / 费用），摘要收在 ▸ 展开里；
// engine_switch 画分隔线。

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AgentMessage, HandoffMeta } from '@/lib/agent/types'
import { EngineHandoffLive, TuiMessage } from '../TuiTranscript'

const HANDOFF: HandoffMeta = {
  from: 'claude',
  to: 'pi',
  fallback: false,
  summary: '目标：M2 结算对账收口\n已定口径：限流阈值 600 rps',
  model: 'old-model',
  tokens: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheCreationTokens: 0 },
  costUsd: 0.0123,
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
  it('单行摘要：交接 / 去向 / 已完成 / 耗时 / token / 费用，摘要默认收起', () => {
    const { container } = render(<TuiMessage message={handoffMessage()} />)
    const node = container.querySelector('[data-tui-msg="handoff"]')
    expect(node).toBeTruthy()
    expect(node!.getAttribute('data-handoff')).toBe('ok')
    expect(screen.getByText('⇄ 上下文交接')).toBeInTheDocument()
    expect(screen.getByText('Claude SDK → Pi SDK')).toBeInTheDocument()
    expect(screen.getByText('已完成')).toBeInTheDocument()
    expect(screen.getByText('2s')).toBeInTheDocument()
    expect(screen.getByText('150 tok')).toBeInTheDocument()
    expect(container.querySelector('[data-tui-cost]')).toBeTruthy()
    // 摘要收在展开里：不再铺大卡片 / 「条历史 / 缓存 / 摘要模型」脚注。
    expect(screen.queryByText(/M2 结算对账收口/)).toBeNull()
    expect(screen.queryByText(/条历史/)).toBeNull()
    expect(screen.queryByText(/接下来由/)).toBeNull()
    fireEvent.click(screen.getByText('⇄ 上下文交接'))
    expect(screen.getByText(/M2 结算对账收口/)).toBeInTheDocument()
  })

  it('没有费用数据时不渲染费用位', () => {
    const { container } = render(<TuiMessage message={handoffMessage({ costUsd: null })} />)
    expect(container.querySelector('[data-tui-cost]')).toBeNull()
  })

  it('降级摘要标成金色「旧引擎不可用」', () => {
    const { container } = render(
      <TuiMessage message={handoffMessage({ fallback: true, model: null, costUsd: null })} />,
    )
    const node = container.querySelector('[data-tui-msg="handoff"]')
    expect(node!.getAttribute('data-handoff')).toBe('fallback')
    expect(screen.getByText('旧引擎不可用')).toBeInTheDocument()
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

// 2026-12-05 用户：摘要跑几秒，期间要看得见过程 —— 运行行 + 边压边流的正文；
// 完成后由同位置的 EngineHandoffCard 接替（样式不变）。
describe('引擎交接进行中（EngineHandoffLive）', () => {
  it('运行行：交接 / 去向 / 整理上下文中 / 秒表 + 已压出的摘要正文', () => {
    const { container } = render(
      <EngineHandoffLive
        state={{ from: 'claude', to: 'pi', text: '目标：M2 结算对账收口', startedAt: Date.now() - 3000 }}
      />,
    )
    const node = container.querySelector('[data-tui-msg="handoff"]')
    expect(node).toBeTruthy()
    expect(node!.getAttribute('data-handoff')).toBe('live')
    expect(screen.getByText('⇄ 上下文交接')).toBeInTheDocument()
    expect(screen.getByText('Claude SDK → Pi SDK')).toBeInTheDocument()
    expect(screen.getByText('整理上下文中')).toBeInTheDocument()
    expect(screen.getByText('3s')).toBeInTheDocument()
    expect(screen.getByText(/M2 结算对账收口/)).toBeInTheDocument()
  })

  it('还没吐字时只画运行行，不铺空正文块', () => {
    const { container } = render(
      <EngineHandoffLive state={{ from: 'pi', to: 'claude', text: '', startedAt: Date.now() }} />,
    )
    expect(container.querySelector('[data-tui-duration]')).toBeTruthy()
    expect(screen.queryByText(/M2/)).toBeNull()
  })
})
