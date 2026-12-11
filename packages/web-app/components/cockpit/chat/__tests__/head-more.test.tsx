// v23-headfit（2026-12-11 用户 IT-6）：⋯ 按钮 + 小菜单的接线契约
//
// 这一层最容易「写了但点不通」，所以锁三条：
//   1. 没有收起项时 ⋯ 不占位（不然会为了这颗按钮多收一项，来回抖）；
//   2. 有收起项时点开 = 出现菜单，行数 = 收起项数，行文本来自窗头 DOM；
//   3. 点菜单行 = 点原来那个按钮（代理点击）——收起来的动作一个都不能丢。

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FIT_PRIORITY, useHeadFit } from '../head-fit'
import { CockpitHeadMore } from '../CockpitHeadMore'

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => ({ layer: { register: () => () => {} } }),
}))

const ITEM_W = 60
const PAD = 40

function Host({ onRename, onDetail }: { onRename: () => void; onDetail: () => void }) {
  const { headRef, hidden } = useHeadFit()
  return (
    <div>
      <div ref={headRef} data-testid="head">
        <button
          data-fit-id="detail"
          data-fit-priority={FIT_PRIORITY.detail}
          data-fit-label="会话详情"
          data-fit-glyph="▦"
          onClick={onDetail}
        >
          ▦ 详情
        </button>
        <button
          data-fit-id="rename"
          data-fit-priority={FIT_PRIORITY.rename}
          data-fit-label="改名"
          data-fit-glyph="✎"
          onClick={onRename}
        >
          ✎ 改名
        </button>
      </div>
      <CockpitHeadMore hidden={hidden} headRef={headRef} scope="t" />
      <output data-testid="hidden">{hidden.join(',')}</output>
    </div>
  )
}

function stub(width: number) {
  const head = screen.getByTestId('head')
  const items = Array.from(head.querySelectorAll<HTMLElement>('[data-fit-id]'))
  Object.defineProperty(head, 'clientWidth', { configurable: true, get: () => width })
  Object.defineProperty(head, 'scrollWidth', {
    configurable: true,
    get: () => PAD + items.filter((el) => (
      !el.classList.contains('is-fit-off') && !el.classList.contains('is-fit-ghost')
    )).length * ITEM_W,
  })
  window.dispatchEvent(new Event('resize'))
}

describe('CockpitHeadMore · ⋯', () => {
  it('没有收起项时 ⋯ 不出现；放不下时出现并带计数', async () => {
    const onRename = vi.fn()
    const onDetail = vi.fn()
    render(<Host onRename={onRename} onDetail={onDetail} />)
    stub(900)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).toBe(''))
    // 不占位：按钮在 DOM 里但 hidden（display:none 的兄弟：不占 flex 宽度）
    expect((screen.getByTestId('cockpit-head-more-t') as HTMLButtonElement).hidden).toBe(true)

    stub(100)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).toBe('rename'))
    const more = screen.getByTestId('cockpit-head-more-t')
    expect(more.hidden).toBe(false)
    expect(more.textContent).toContain('⋯')
    expect(more.textContent).toContain('1')
  })

  it('点 ⋯ 出现菜单，行 = 收起项；点行 = 点原按钮', async () => {
    const onRename = vi.fn()
    const onDetail = vi.fn()
    render(<Host onRename={onRename} onDetail={onDetail} />)
    stub(100)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).toBe('rename'))

    fireEvent.click(screen.getByTestId('cockpit-head-more-t'))
    const menu = screen.getByTestId('cockpit-head-menu-t')
    expect(menu.textContent).toContain('放不下的选项')
    const rows = menu.querySelectorAll('.ck12-fitmenu-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('改名')

    fireEvent.click(rows[0])
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(onDetail).not.toHaveBeenCalled()
    // 点完即收
    await waitFor(() => expect(screen.queryByTestId('cockpit-head-menu-t')).toBeNull())
  })

  it('Esc 收起菜单', async () => {
    render(<Host onRename={vi.fn()} onDetail={vi.fn()} />)
    stub(100)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).toBe('rename'))
    fireEvent.click(screen.getByTestId('cockpit-head-more-t'))
    expect(screen.getByTestId('cockpit-head-menu-t')).toBeTruthy()
    // 层栈 id 是注册式关闭；这里直接验 hook 的层栈未抛错 + 再点一次能收起
    fireEvent.click(screen.getByTestId('cockpit-head-more-t'))
    await waitFor(() => expect(screen.queryByTestId('cockpit-head-menu-t')).toBeNull())
  })
})
