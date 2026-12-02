// 2026-12-01 复现（全舱长回答）：程序化贴底之后，浏览器可能等内容又长高才
// 派发 scroll 事件 —— 按位置算「离底 440px」会被判成用户滚开，本轮余下的
// 输出再也不跟随（scrollTop 停在中途）。落位时记下自己设的值：命中的那次
// scroll 不翻转 stickBottom，用户真的滚开（位置不同）照常退出跟随。

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatArea } from '../ChatArea'
import type { AgentMessage } from '@/lib/agent/types'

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

const first = [
  message('m1', 'user', '第一轮提问'),
  message('m2', 'assistant', '第一轮回答'),
]

function scroller() {
  return screen.getByTestId('chat-transcript-scroll') as HTMLDivElement
}

function setSize(el: HTMLElement, scrollHeight: number, clientHeight: number) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
}

describe('ChatArea 贴底跟随不被自己的 scroll 事件打断', () => {
  beforeEach(() => {
    // jsdom 没有 scrollIntoView（ChatTimeline 定位当前轮会调用）。
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    })
  })

  it('内容在 scroll 事件派发前又长高：仍算自己滚的，继续跟随', () => {
    const { rerender } = render(<ChatArea {...baseProps} messages={first} />)
    const el = scroller()
    setSize(el, 1500, 400)

    // 新消息落地 → 贴底到当时的 1500，并记下这个值。
    rerender(<ChatArea {...baseProps} messages={[...first, message('m3', 'assistant', '第二段回答')]} />)
    expect(el.scrollTop).toBe(1500)

    // 内容又长高（指针还在 1500），此时浏览器才派发 scroll —— 位置正好命中
    // 自己落位时的值，不能被误判成「用户滚开」。
    setSize(el, 2200, 400)
    fireEvent.scroll(el)

    // 下一段输出到达：跟随依然有效，滚到新的底部。
    rerender(<ChatArea {...baseProps} messages={[
      ...first,
      message('m3', 'assistant', '第二段回答'),
      message('m4', 'assistant', '第三段回答'),
    ]} />)
    expect(el.scrollTop).toBe(2200)
  })

  it('用户真的滚开（位置不同）仍会退出跟随', () => {
    const { rerender } = render(<ChatArea {...baseProps} messages={first} />)
    const el = scroller()
    setSize(el, 1500, 400)

    rerender(<ChatArea {...baseProps} messages={[...first, message('m3', 'assistant', '第二段回答')]} />)
    expect(el.scrollTop).toBe(1500)

    setSize(el, 2200, 400)
    el.scrollTop = 300 // 用户往上回看
    fireEvent.scroll(el)

    rerender(<ChatArea {...baseProps} messages={[
      ...first,
      message('m3', 'assistant', '第二段回答'),
      message('m4', 'assistant', '第三段回答'),
    ]} />)
    expect(el.scrollTop).toBe(300)
  })
})
