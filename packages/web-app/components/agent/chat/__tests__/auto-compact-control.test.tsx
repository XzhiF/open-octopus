// 自动压缩点控件（2026-12-11 用户原型）：
// 开关与滑块同一行、勾选后才出现；点数值停 1 秒才变输入框；200K 档位门控。

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AutoCompactControl } from '../auto-compact-control'

function setup(overrides: Partial<React.ComponentProps<typeof AutoCompactControl>> = {}) {
  const onClaudeWindowChange = vi.fn()
  const onPiPercentChange = vi.fn()
  const props: React.ComponentProps<typeof AutoCompactControl> = {
    provider: 'claude',
    claudeWindow: null,
    piPercent: null,
    context: '1m',
    onClaudeWindowChange,
    onPiPercentChange,
    ...overrides,
  }
  return { ...render(<AutoCompactControl {...props} />), onClaudeWindowChange, onPiPercentChange }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('AutoCompactControl · Claude', () => {
  it('未勾选：没有滑块，点复选框启用 400K', () => {
    const { container, onClaudeWindowChange } = setup()
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'false')
    expect(container.querySelector('input[type="range"]')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(onClaudeWindowChange).toHaveBeenCalledWith(400_000)
  })

  it('已勾选：滑块与开关同一行，范围 200K–800K，值显示 400K', () => {
    const { container } = setup({ claudeWindow: 400_000 })
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement
    expect(slider).toBeTruthy()
    expect(slider.min).toBe('200000')
    expect(slider.max).toBe('800000')
    expect(slider.closest('[data-auto-compact]')!.querySelector('button[role="checkbox"]')).toBeTruthy()
    expect(screen.getByText('400K')).toBeInTheDocument()
  })

  it('点数值 200ms 后变输入框；以 K 为单位输入 500 → 500K', () => {
    vi.useFakeTimers()
    const { container, onClaudeWindowChange } = setup({ claudeWindow: 400_000 })
    fireEvent.click(screen.getByLabelText('点此输入自动压缩点'))
    act(() => { vi.advanceTimersByTime(199) })
    expect(container.querySelector('input[aria-label="输入自动压缩点"]')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    const input = container.querySelector('input[aria-label="输入自动压缩点"]') as HTMLInputElement
    expect(input).toBeTruthy()
    // 编辑态用 K 作单位：400000 显示 400，人不用数零。
    expect(input.value).toBe('400')
    fireEvent.change(input, { target: { value: '500' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onClaudeWindowChange).toHaveBeenCalledWith(500_000)
  })

  it('裸数字 200 = 200K（不必写 200000）', () => {
    vi.useFakeTimers()
    const { container, onClaudeWindowChange } = setup({ claudeWindow: 400_000 })
    fireEvent.click(screen.getByLabelText('点此输入自动压缩点'))
    act(() => { vi.advanceTimersByTime(200) })
    const input = container.querySelector('input[aria-label="输入自动压缩点"]') as HTMLInputElement
    fireEvent.change(input, { target: { value: '200' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onClaudeWindowChange).toHaveBeenCalledWith(200_000)
  })

  it('控件自己拦住 pointerdown（否则座舱里拖滑块会变成拖整扇窗）', () => {
    const { container } = setup({ claudeWindow: 400_000 })
    const host = container.querySelector('[data-auto-compact]') as HTMLElement
    const outside = vi.fn()
    // 监听在 body：React 的 stopPropagation 会阻止事件继续向外冒泡。
    document.body.addEventListener('pointerdown', outside)
    fireEvent.pointerDown(host.querySelector('input[type="range"]')!)
    document.body.removeEventListener('pointerdown', outside)
    expect(outside).not.toHaveBeenCalled()
  })

  it('拖滑块把数值夹到合法区间', () => {
    const { container, onClaudeWindowChange } = setup({ claudeWindow: 400_000 })
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement
    fireEvent.change(slider, { target: { value: '800000' } })
    expect(onClaudeWindowChange).toHaveBeenCalledWith(800_000)
  })

  it('200K 档位：复选框禁用、不出现滑块、提示先切 1M', () => {
    const { container } = setup({ context: '200k' })
    expect(screen.getByRole('checkbox')).toBeDisabled()
    expect(container.querySelector('input[type="range"]')).toBeNull()
    expect(screen.getByText('先切到 1M')).toBeInTheDocument()
  })
})

describe('AutoCompactControl · Pi', () => {
  it('窗口 1M、40%：值显示 40% · 419K，滑块 20–80', () => {
    const { container } = setup({
      provider: 'pi', claudeWindow: null, piPercent: 40, modelWindow: 1_048_576,
    })
    expect(screen.getByText('40% · 419K')).toBeInTheDocument()
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement
    expect(slider.min).toBe('20')
    expect(slider.max).toBe('80')
    expect(slider.value).toBe('40')
  })

  it('输入 500K 换算成 48%', () => {
    vi.useFakeTimers()
    const { container, onPiPercentChange } = setup({
      provider: 'pi', piPercent: 40, modelWindow: 1_048_576,
    })
    fireEvent.click(screen.getByLabelText('点此输入自动压缩点'))
    act(() => { vi.advanceTimersByTime(200) })
    const input = container.querySelector('input[aria-label="输入自动压缩点"]') as HTMLInputElement
    fireEvent.change(input, { target: { value: '500K' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPiPercentChange).toHaveBeenCalledWith(48)
  })

  it('裸 token 数 400000 也认（换算 38%），不被当成 K', () => {
    vi.useFakeTimers()
    const { container, onPiPercentChange } = setup({
      provider: 'pi', piPercent: 40, modelWindow: 1_048_576,
    })
    fireEvent.click(screen.getByLabelText('点此输入自动压缩点'))
    act(() => { vi.advanceTimersByTime(200) })
    const input = container.querySelector('input[aria-label="输入自动压缩点"]') as HTMLInputElement
    fireEvent.change(input, { target: { value: '400000' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPiPercentChange).toHaveBeenCalledWith(38)
  })
})
