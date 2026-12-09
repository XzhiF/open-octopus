// 对话索引的锚定跳转（2026-12-08 用户）：
//   ① 点到「还没载入转录」的轮 → 不能默默无动作，交给 onLoadAround 按锚拉一屏；
//   ② 锚定窗口下转录末尾挂「⌄ 回最新」，点了调 onBackToLatest。

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatArea } from '../ChatArea'
import type { AgentMessage } from '@/lib/agent/types'

beforeEach(() => {
  // jsdom 没有 scrollIntoView / scrollTo：ChatTimeline 定位当前轮、jumpToTurn 滚转录都会调。
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.scrollTo = vi.fn()
})

const baseProps = {
  streaming: false,
  streamContent: '',
  streamThinking: '',
  isThinking: false,
  toolCalls: [],
  pendingConfirm: null,
  error: null,
  statusMessage: '',
  onSend: vi.fn(),
  onStop: vi.fn(),
  onConfirm: vi.fn(),
  hasSession: true,
  currentModel: 'pro',
  onModelChange: vi.fn(),
  tui: true,
}

function message(id: string, role: 'user' | 'assistant', content: string): AgentMessage {
  return {
    id,
    session_id: 's-1',
    role,
    content,
    created_at: '2026-12-01T00:00:00.000Z',
    is_summary: false,
    is_compressed: false,
    is_edited: false,
  }
}

const messages = [
  message('m1', 'user', '第一轮提问'),
  message('m2', 'assistant', '第一轮回答'),
  message('m3', 'user', '最新一轮提问'),
  message('m4', 'assistant', '最新一轮回答'),
]

describe('ChatArea · 对话索引锚定跳转', () => {
  it('索引条目在转录里 → 正常跳转，不触发按锚加载', () => {
    const onLoadAround = vi.fn()
    render(
      <ChatArea
        {...baseProps}
        messages={messages}
        // 本地只认得 2 轮；索引里有第 3 轮 #3（还没载入转录）。
        totalTurns={8732}
        fetchTurns={async () => ({
          total: 8732,
          has_more: true,
          items: [{ id: 'm-8732', no: 8732, text: '很久以前的提问', created_at: '2026-01-01T00:00:00.000Z' }],
        })}
        turnsKey="s-1"
        onLoadAround={onLoadAround}
      />,
    )
    // classic 轨道只有已加载的 2 轮，先点开列表（悬停展开）。
    const rail = screen.getByTestId('chat-timeline')
    fireEvent.pointerEnter(rail)
    const entry = screen
      .getByTestId('chat-timeline-list')
      .querySelector<HTMLElement>('[data-timeline-id="m1"]')
    expect(entry).not.toBeNull()
    fireEvent.click(entry!)
    // m1 在转录里：正常跳转，不触发按锚加载。
    expect(onLoadAround).not.toHaveBeenCalled()
  })

  it('索引条目不在转录里（compact 分页索引）→ 调 onLoadAround 按锚拉一屏', async () => {
    const onLoadAround = vi.fn()
    const slot = document.createElement('div')
    document.body.appendChild(slot)
    // 本地只载入了最新两轮，索引里却有 8732 轮 —— 点第 1 轮得先去取那一屏。
    render(
      <ChatArea
        {...baseProps}
        composerVariant="cockpit"
        inlineChrome
        indexSlot={slot}
        messages={messages}
        totalTurns={8732}
        fetchTurns={async () => ({
          total: 8732,
          has_more: true,
          items: [{ id: 'm-1-old', no: 1, text: '很久以前的提问', created_at: '2026-01-01T00:00:00.000Z' }],
        })}
        turnsKey="s-1"
        onLoadAround={onLoadAround}
      />,
    )
    const handle = slot.querySelector<HTMLElement>('[data-testid="chat-timeline-handle"]')
    expect(handle).not.toBeNull()
    fireEvent.click(handle!)
    // 分页索引是异步取的：等条目落地再点。
    const entry = await screen.findByText('很久以前的提问')
    fireEvent.click(entry)
    expect(onLoadAround).toHaveBeenCalledWith('m-1-old')
    slot.remove()
  })

  it('锚定窗口（hasNewerMessages）挂出「⌄ 回最新」，点了回调', () => {
    const onBackToLatest = vi.fn()
    render(
      <ChatArea
        {...baseProps}
        messages={messages}
        hasNewerMessages
        onBackToLatest={onBackToLatest}
      />,
    )
    const pill = screen.getByTestId('chat-back-to-latest')
    fireEvent.click(pill)
    expect(onBackToLatest).toHaveBeenCalledTimes(1)
  })

  it('不在锚定窗口时没有「回最新」', () => {
    render(<ChatArea {...baseProps} messages={messages} />)
    expect(screen.queryByTestId('chat-back-to-latest')).toBeNull()
  })
})
