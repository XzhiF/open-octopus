// 本地同步回执的渲染契约（2026-12-08 用户）：
//  「✓ D2按「三个全上」交代下去」这种回执以前永久压在输入框上。
//  现在：只展示最近 2 条、点整块立即清掉（不看它自己过期也行）。

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'

const threads = {
  unread: {} as Record<string, number>,
  receipts: {} as Record<string, Array<{ id: number; text: string; at: number }>>,
  clearUnread: vi.fn(),
  bumpUnread: vi.fn(),
  pushReceipt: vi.fn(),
  clearReceipts: vi.fn(),
}

vi.mock('@/components/cockpit/state/CockpitStateProvider', () => ({
  useCockpitState: () => ({ threads }),
}))

import { CockpitReceipts } from '../CockpitReceipts'

beforeEach(() => {
  threads.receipts = {}
  threads.clearReceipts.mockClear()
})

describe('CockpitReceipts', () => {
  it('没有回执时不渲染任何东西（不占输入行上方空间）', () => {
    const { container } = render(<CockpitReceipts threadKey="main" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('只展示最近 2 条（3 条会翘到输入框上）', () => {
    threads.receipts.main = [
      { id: 1, text: 'r1', at: 1 },
      { id: 2, text: 'r2', at: 2 },
      { id: 3, text: '✓ D2按「三个全上」交代下去', at: 3 },
    ]
    render(<CockpitReceipts threadKey="main" />)
    const block = screen.getByTestId('cockpit-receipts')
    expect(block.textContent).toContain('✓ D2按「三个全上」交代下去')
    expect(block.textContent).toContain('r2')
    expect(block.textContent).not.toContain('r1')
    // 全量仍在 title 里（hover 能看全）。
    expect(block.getAttribute('title')).toContain('r1')
  })

  it('点整块 → clearReceipts(threadKey)，立即消失', () => {
    threads.receipts.main = [{ id: 1, text: '✓ 已转达', at: 1 }]
    render(<CockpitReceipts threadKey="main" />)
    fireEvent.click(screen.getByTestId('cockpit-receipts'))
    expect(threads.clearReceipts).toHaveBeenCalledWith('main')
  })

  it('别的线程的回执不会串到本窗', () => {
    threads.receipts['delegation:d2'] = [{ id: 9, text: '✓ 已转达', at: 1 }]
    const { container } = render(<CockpitReceipts threadKey="main" />)
    expect(container).toBeEmptyDOMElement()
  })
})
