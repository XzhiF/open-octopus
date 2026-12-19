// design 38 · 计划卡接入 ChatArea：输入框上方常驻、折叠钮在右、没有用户侧关闭钮；
// 转录里回看计划卡 / 检查点行 / 自动续跑签。

import { render, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { ChatArea } from '../ChatArea'
import type { AgentMessage, ToolCallRecord } from '@/lib/agent/types'

const baseProps = {
  messages: [] as AgentMessage[],
  streaming: false,
  streamContent: '',
  streamThinking: '',
  isThinking: false,
  toolCalls: [] as ToolCallRecord[],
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
  composerVariant: 'cockpit' as const,
}

const planMsg: AgentMessage = {
  id: 'p1',
  session_id: 's1',
  role: 'system',
  content: '✦ 步骤计划 · 3 步 · 每步收轮后 ⛁ 压缩一次',
  created_at: '2026-12-05T09:00:00',
  is_summary: false,
  is_compressed: false,
  is_edited: false,
  displayType: 'compact_plan',
  plan: {
    runId: 'r1',
    steps: [
      { n: 1, title: '登录页超时优化' },
      { n: 2, title: '舱籍列表时间列加宽' },
      { n: 3, title: '归档报告附录排序' },
    ],
  },
}

const ckptMsg: AgentMessage = {
  id: 'k1',
  session_id: 's1',
  role: 'system',
  content: '◆ 检查点 · S1 登录页超时优化 · 剩余 2 步',
  created_at: '2026-12-05T09:01:00',
  is_summary: false,
  is_compressed: false,
  is_edited: false,
  displayType: 'compact_checkpoint',
  planCheckpoint: { step: 'S1 登录页超时优化', remaining: 2, done: 1 },
}

const autoMsg: AgentMessage = {
  id: 'u2',
  session_id: 's1',
  role: 'user',
  content: '继续下一步：S2 舱籍列表时间列加宽。',
  created_at: '2026-12-05T09:02:00',
  is_summary: false,
  is_compressed: false,
  is_edited: false,
  via: 'auto-continue',
}

const aiMsg: AgentMessage = {
  id: 'a2',
  session_id: 's1',
  role: 'assistant',
  content: 'S2 完成，证据已落盘。',
  created_at: '2026-12-05T09:03:00',
  is_summary: false,
  is_compressed: false,
  is_edited: false,
}

describe('ChatArea · design 38 计划卡', () => {
  it('计划卡常驻输入框上方：当前 / 下一个 / 进度，折叠钮最右，无关闭钮', () => {
    const { container } = render(
      <ChatArea {...baseProps} streaming messages={[planMsg, ckptMsg, autoMsg, aiMsg]} />,
    )
    const strip = container.querySelector('[data-compact-plan]')!
    expect(strip).toBeTruthy()
    expect(strip.querySelectorAll('[data-plan-row]')).toHaveLength(3)
    expect(strip.textContent).toContain('进行中 · 2/3')
    expect(strip.textContent).not.toContain('✕')
    const head = strip.querySelector('[data-plan-fold]')!.parentElement!
    expect(head.lastElementChild!.hasAttribute('data-plan-fold')).toBe(true)

    // 计划卡在输入框上方（composer 内、textarea 之前）
    const input = container.querySelector('textarea')!
    expect(strip.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // 转录：检查点行 + 自动续跑签
    expect(container.querySelector('[data-tui-msg="compact_checkpoint"]')!.textContent).toContain('剩余 2 步')
    expect(container.querySelector('[data-testid="cockpit-auto-continue-tag"]')!.textContent).toContain('自动续跑')

    // 收起：只剩一行，展示当前 / 下一个 / 进度
    fireEvent.click(strip.querySelector('[data-plan-fold]')!)
    expect(container.querySelectorAll('[data-compact-plan] [data-plan-row]')).toHaveLength(0)
    const mini = container.querySelector('[data-compact-plan]')!
    expect(mini.querySelector('[data-plan-current]')!.textContent).toContain('舱籍列表时间列加宽')
    expect(mini.querySelector('[data-plan-next]')!.textContent).toContain('归档报告附录排序')
    expect(mini.querySelector('[data-plan-progress]')!.textContent).toBe('2/3')
  })

  it('已停止态：✕ 关闭钮可见并回调 onDismissCompactPlan', () => {
    const halt: AgentMessage = {
      id: 'h1',
      session_id: 's1',
      role: 'system',
      content: '⏹ 多任务计划已停止 · 停在 1/3 步',
      created_at: '2026-12-05T09:03:00',
      is_summary: false,
      is_compressed: false,
      is_edited: false,
      displayType: 'compact_plan_halt',
      plan: { runId: 'r1', halted: true },
    }
    const onDismiss = vi.fn()
    const { container } = render(
      <ChatArea {...baseProps} messages={[planMsg, ckptMsg, halt]} onDismissCompactPlan={onDismiss} />,
    )
    const dismiss = container.querySelector('[data-compact-plan] [data-plan-dismiss]')!
    expect(dismiss).toBeTruthy()
    fireEvent.click(dismiss)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('同一计划的重复收口回执只画一张（旧服务端每轮重写 compact_plan_done）', () => {
    const doneRow = (id: string): AgentMessage => ({
      id,
      session_id: 's1',
      role: 'system',
      content: '✦ 步骤计划 · 3 步 · 每步收轮后 ⛁ 压缩一次',
      created_at: '2026-12-19T03:57:00',
      is_summary: false,
      is_compressed: false,
      is_edited: false,
      displayType: 'compact_plan_done',
      plan: { runId: 'r1', steps: planMsg.plan!.steps },
    })
    const { container } = render(
      <ChatArea {...baseProps} messages={[planMsg, ckptMsg, doneRow('d1'), doneRow('d2'), doneRow('d3')]} />,
    )
    expect(container.querySelectorAll('[data-tui-msg="compact-plan"]')).toHaveLength(1)
  })

  it('取消行出现后计划卡消失（由 Agent 取消，不是用户关闭）', () => {
    const cancel: AgentMessage = {
      id: 'x1',
      session_id: 's1',
      role: 'system',
      content: '✕ 多任务计划已取消 · 停在 1/3 步',
      created_at: '2026-12-05T09:04:00',
      is_summary: false,
      is_compressed: false,
      is_edited: false,
      displayType: 'compact_plan_cancel',
      plan: { runId: 'r1', cancelled: true },
    }
    const { container } = render(<ChatArea {...baseProps} messages={[planMsg, ckptMsg, cancel]} />)
    expect(container.querySelector('[data-compact-plan]')).toBeNull()
    expect(container.textContent).toContain('多任务计划已取消')
  })
})
