// 自动压缩回执（2026-12-11 用户）：与「⇄ 上下文交接」同一套单行 meta 行，
// token 变化 + 我方价表现算的 ￥；点 ▸ 展开细节；未定价不伪造 ¥0。

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AgentMessage, AutoCompactMeta } from '@/lib/agent/types'
import { TuiMessage } from '../TuiTranscript'

function autoCompactMessage(overrides?: Partial<AutoCompactMeta>): AgentMessage {
  const autoCompact: AutoCompactMeta = {
    provider: 'pi',
    before: 512_400,
    after: 34_000,
    durationMs: 3200,
    model: 'gzmiyuan/deepseek-v4-flash',
    usage: { inputTokens: 512_400, outputTokens: 2_000, cacheReadTokens: 0, cacheCreationTokens: 0 },
    costUsd: 0.00043,
    point: 500_000,
    mode: 'hook',
    ...overrides,
  }
  return {
    id: 'ac-1',
    session_id: 's1',
    role: 'system',
    content: '',
    created_at: '2026-12-11T10:00:00.000Z',
    is_summary: false,
    is_compressed: false,
    is_edited: false,
    displayType: 'auto_compact',
    autoCompact,
  }
}

describe('TuiMessage 自动压缩回执', () => {
  it('单行：自动压缩 / 引擎 / 已完成 / 耗时 / token 变化 / 费用，默认收起', () => {
    const { container } = render(<TuiMessage message={autoCompactMessage()} />)
    const node = container.querySelector('[data-tui-msg="auto-compact"]')
    expect(node).toBeTruthy()
    expect(screen.getByText('⛁ 自动压缩')).toBeInTheDocument()
    expect(screen.getByText('Pi SDK')).toBeInTheDocument()
    expect(screen.getByText('已完成')).toBeInTheDocument()
    expect(screen.getByText('3.2s')).toBeInTheDocument()
    expect(screen.getByText('512K → 34K')).toBeInTheDocument()
    expect(container.querySelector('[data-tui-meta-body]')).toBeNull()
  })

  it('点 ▸ 展开：压缩点 / 摘要调用用量 / 价表 / 不是你的 /compact', () => {
    const { container } = render(<TuiMessage message={autoCompactMessage()} />)
    fireEvent.click(container.querySelector('[data-tui-msg="auto-compact"] button')!)
    const body = container.querySelector('[data-tui-meta-body]')
    expect(body).toBeTruthy()
    expect(body!.textContent).toContain('压缩点 500K')
    expect(body!.textContent).toContain('摘要调用 512K in')
    expect(body!.textContent).toContain('按 deepseek-v4-flash 价表')
    expect(body!.textContent).toContain('不是你的 /compact')
  })

  it('未定价显示「—（未定价）」，不伪造 ¥0', () => {
    render(<TuiMessage message={autoCompactMessage({ costUsd: null, model: 'GLM-5.3-Flash' })} />)
    expect(screen.getByText('—（未定价）')).toBeInTheDocument()
  })

  it('Claude 原生：展开脚注写阈值 = 设定值 − 33K', () => {
    const { container } = render(<TuiMessage message={autoCompactMessage({
      provider: 'claude', model: 'claude-haiku-5-5', mode: 'native', point: 400_000,
    })} />)
    fireEvent.click(container.querySelector('[data-tui-msg="auto-compact"] button')!)
    const body = container.querySelector('[data-tui-meta-body]')!
    expect(body.textContent).toContain('实际压缩点 367K（滑块 400K）')
    expect(body.textContent).toContain('Claude CLI 原生压缩')
    expect(body.textContent).toContain('阈值 = 设定值 − 33K')
  })

  it('旧消息缺 autoCompact 载荷时不渲染回执', () => {
    const msg = { ...autoCompactMessage(), autoCompact: undefined }
    const { container } = render(<TuiMessage message={msg} />)
    expect(container.querySelector('[data-tui-msg="auto-compact"]')).toBeNull()
  })
})
