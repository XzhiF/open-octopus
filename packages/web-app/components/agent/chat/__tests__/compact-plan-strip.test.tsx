// design 38 · 输入框上方计划卡：收缩/展开、右侧折叠钮；停止态有手动关闭 ✕。
import { render, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { CompactPlanStrip } from '../CompactPlanStrip'
import type { CompactPlanRun } from '@/lib/agent/compact-plan'

const run: CompactPlanRun = {
  runId: 'r1',
  steps: [
    { n: 1, title: '登录页超时优化' },
    { n: 2, title: '舱籍列表时间列加宽' },
    { n: 3, title: '归档报告附录排序' },
  ],
  done: 1,
  compacts: 1,
  running: true,
  halted: false,
  cancelled: false,
}

describe('CompactPlanStrip', () => {
  it('展开态：标题 + 状态 + 压缩计次 + 步骤行；折叠钮在最右', () => {
    const { container, getByText } = render(<CompactPlanStrip plan={run} />)
    expect(container.textContent).toContain('✦ 步骤计划 · 3 步 · 每步收轮后 ⛁ 压缩一次')
    expect(container.textContent).toContain('进行中 · 2/3')
    expect(container.textContent).toContain('⛁ 已压缩 1 次')
    const rows = container.querySelectorAll('[data-plan-row]')
    expect(rows).toHaveLength(3)
    const head = container.querySelector('[data-plan-fold]')!.parentElement!
    expect(head.lastElementChild!.hasAttribute('data-plan-fold')).toBe(true)
    // 没有用户侧关闭钮
    expect(container.textContent).not.toContain('✕')
    expect(getByText('S2')).toBeTruthy()
  })

  it('收起：只剩一行，展示当前 / 下一个 / 进度 2/3', () => {
    const { container } = render(<CompactPlanStrip plan={run} />)
    fireEvent.click(container.querySelector('[data-plan-fold]')!)
    expect(container.querySelectorAll('[data-plan-row]')).toHaveLength(0)
    expect(container.querySelector('[data-plan-current]')!.textContent).toContain('舱籍列表时间列加宽')
    expect(container.querySelector('[data-plan-next]')!.textContent).toContain('归档报告附录排序')
    expect(container.querySelector('[data-plan-progress]')!.textContent).toBe('2/3')
    expect(container.querySelector('[data-plan-fold]')!.getAttribute('aria-expanded')).toBe('false')
    // 收起态折叠钮仍在最右
    const head = container.querySelector('[data-plan-fold]')!.parentElement!
    expect(head.lastElementChild!.hasAttribute('data-plan-fold')).toBe(true)
  })

  it('停止态：标题显示「已停止」，当前步骤标 ⏹；有 onDismiss 时出现 ✕ 并可点击', () => {
    const onDismiss = vi.fn()
    const { container } = render(
      <CompactPlanStrip plan={{ ...run, running: false, halted: true }} onDismiss={onDismiss} />,
    )
    expect(container.textContent).toContain('已停止 · 2/3')
    expect(container.textContent).toContain('⏹ 已停止')
    const dismiss = container.querySelector('[data-plan-dismiss]')!
    expect(dismiss).toBeTruthy()
    // 折叠钮仍在最右
    const head = container.querySelector('[data-plan-fold]')!.parentElement!
    expect(head.lastElementChild!.hasAttribute('data-plan-fold')).toBe(true)
    fireEvent.click(dismiss)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('进行中不出现关闭钮（只能停止后再关）', () => {
    const { container } = render(<CompactPlanStrip plan={run} onDismiss={vi.fn()} />)
    expect(container.querySelector('[data-plan-dismiss]')).toBeNull()
  })

  it('取消态：整卡不渲染（由 Agent 取消后移除）', () => {
    const { container } = render(<CompactPlanStrip plan={{ ...run, cancelled: true }} />)
    expect(container.firstChild).toBeNull()
  })

  it('收口态：整卡不渲染（回执由转录末尾的完整计划卡承担）', () => {
    const { container } = render(
      <CompactPlanStrip plan={{ ...run, done: 3, running: false, halted: false }} />,
    )
    expect(container.firstChild).toBeNull()
  })
})
