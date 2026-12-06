// `/moa` 结果卡：完成态列出每位专家 + 全部产物绝对路径 + 「已计入本会话账本」。
// 2026-12-06 用户实测：结束时只看到一段系统文本，路径不全 → 这里锁住回归。

import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { AgentMessage, MoaRunPayload } from '@/lib/agent/types'
import { OPEN_DOC_EVENT } from '@/lib/open-doc'
import { TuiMessage } from '../TuiTranscript'

function payload(overrides: Partial<MoaRunPayload> = {}): MoaRunPayload {
  return {
    run_id: '20261206-095210-a31f2c',
    run_dir: '/abs/run',
    ok: true,
    failed: [],
    experts: [
      {
        index: 1,
        model: 'miyuanai/deepseek-v4-flash',
        label: 'DeepSeek V4 Flash',
        role: '工程实现视角',
        status: 'completed',
        summary: '核心结论：并行专家更稳。',
        artifacts: ['/abs/run/01-deepseek/artifacts/report.md'],
        dir: '/abs/run/01-deepseek',
        startedAt: new Date().toISOString(),
        durationMs: 102_000,
        usage: { input: 12_400, output: 5_800, cacheRead: 9_100, cacheWrite: 0 },
      },
      {
        index: 2,
        model: 'miyuanai/qwen3.8-flash',
        label: 'Qwen3.8 Flash',
        role: null,
        status: 'completed',
        summary: '中文产品视角的结论。',
        artifacts: ['/abs/run/02-qwen/artifacts/report.md', '/abs/run/02-qwen/artifacts/report.html'],
        dir: '/abs/run/02-qwen',
        startedAt: new Date().toISOString(),
        durationMs: 96_000,
        usage: { input: 8_000, output: 4_000, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    ...overrides,
  }
}

function message(moa: MoaRunPayload): AgentMessage {
  return {
    id: 'm-moa',
    session_id: 's-1',
    role: 'system',
    content: '✸ MoA 完成',
    created_at: new Date().toISOString(),
    is_summary: false,
    is_compressed: false,
    is_edited: false,
    displayType: 'moa_run',
    moa,
  }
}

describe('MoA 结果卡', () => {
  it('完成态：每位专家一行 + 全部产物绝对路径 + 已计入账本', () => {
    render(<TuiMessage message={message(payload())} />)

    expect(screen.getByText('✸ MoA 完成')).toBeTruthy()
    expect(screen.getByText(/2\/2 位专家/)).toBeTruthy()
    expect(screen.getByText('DeepSeek V4 Flash')).toBeTruthy()
    expect(screen.getByText('Qwen3.8 Flash')).toBeTruthy()
    // 路径原样铺开（不省略），三个产物都在。
    expect(screen.getByText('/abs/run/01-deepseek/artifacts/report.md')).toBeTruthy()
    expect(screen.getByText('/abs/run/02-qwen/artifacts/report.md')).toBeTruthy()
    expect(screen.getByText('/abs/run/02-qwen/artifacts/report.html')).toBeTruthy()
    expect(screen.getByText('已计入本会话账本')).toBeTruthy()
    expect(document.querySelector('[data-tui-msg="moa-run"]')).toBeTruthy()
  })

  it('产物路径可点开：发 OPEN_DOC_EVENT（2026-12-06 用户）', () => {
    const onOpen = vi.fn()
    window.addEventListener(OPEN_DOC_EVENT, onOpen)
    render(<TuiMessage message={message(payload())} />)
    const paths = screen.getAllByTestId('moa-artifact')
    expect(paths.length).toBe(3)
    fireEvent.click(paths[0])
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect((onOpen.mock.calls[0][0] as CustomEvent).detail.path)
      .toBe('/abs/run/01-deepseek/artifacts/report.md')
    window.removeEventListener(OPEN_DOC_EVENT, onOpen)
  })

  it('中断态：显示「已中断」并保留已写产物', () => {
    const aborted = payload()
    aborted.experts = aborted.experts.map((expert, i) => (
      i === 0 ? { ...expert, status: 'aborted', summary: '（未完成）' } : expert
    ))
    render(<TuiMessage message={message(aborted)} />)
    expect(screen.getByText('✸ MoA 已中断')).toBeTruthy()
    expect(screen.getByText(/已写产物保留/)).toBeTruthy()
    expect(screen.getByText('/abs/run/01-deepseek/artifacts/report.md')).toBeTruthy()
  })
})
