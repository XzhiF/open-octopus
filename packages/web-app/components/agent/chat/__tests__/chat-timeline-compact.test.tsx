// 全域「对话索引」的形态（2026-11-14 用户口径）：
//   1. compact 档不在正文区渲染任何东西 —— 索引 portal 到浮窗标题栏的槽里；
//   2. 点开才出面板，最新一轮在上，编号仍是原始轮次；
//   3. 点条目跳轮；Esc / 点外面收起；
//   4. classic / 桌面（非 compact）仍是右侧短杠轨，逐字不变。

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ChatTimeline } from '../chat-timeline'

const items = [
  { id: 't1', text: '先把需求落盘' },
  { id: 't2', text: '五个仓库先摸一遍' },
  { id: 't3', text: '拆 M1 迭代' },
]

let host: HTMLDivElement

beforeEach(() => {
  // jsdom 没有 scrollIntoView：ChatTimeline 的跟随/聚焦会调它。
  Element.prototype.scrollIntoView = vi.fn()
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  cleanup()
  host.remove()
})

describe('ChatTimeline compact（全域标题栏索引）', () => {
  it('原位不渲染，把手挂到标题栏槽；点开是最新在上的编号列表', () => {
    const { container } = render(
      <ChatTimeline items={items} activeId="t3" onJump={vi.fn()} compact portalHost={host} />,
    )
    expect(container).toBeEmptyDOMElement()

    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="chat-timeline-handle"]')
    expect(trigger).not.toBeNull()
    expect(trigger?.textContent).toContain('3 轮')
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(trigger!)
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    const list = screen.getByTestId('chat-timeline-list')
    const labels = [...list.querySelectorAll('[data-timeline-id]')].map((node) => node.textContent)
    expect(labels).toEqual(['#3拆 M1 迭代', '#2五个仓库先摸一遍', '#1先把需求落盘'])
  })

  it('点条目跳轮并收起；Esc 也能收', () => {
    const onJump = vi.fn()
    render(<ChatTimeline items={items} activeId="t3" onJump={onJump} compact portalHost={host} />)
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="chat-timeline-handle"]')!
    fireEvent.click(trigger)
    fireEvent.click(screen.getByTitle('五个仓库先摸一遍'))
    expect(onJump).toHaveBeenCalledWith('t2')
    expect(screen.queryByTestId('chat-timeline-panel')).toBeNull()

    fireEvent.click(trigger)
    expect(screen.getByTestId('chat-timeline-panel')).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('chat-timeline-panel')).toBeNull()
  })

  it('没有标题栏槽时不回退成正文悬浮把手', () => {
    const { container } = render(
      <ChatTimeline items={items} activeId="t3" onJump={vi.fn()} compact portalHost={null} />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByTestId('chat-timeline-handle')).toBeNull()
  })

  it('classic（非 compact）仍是右侧短杠轨，没有标题栏把手', () => {
    render(<ChatTimeline items={items} activeId="t3" onJump={vi.fn()} />)
    expect(screen.getByTestId('chat-timeline')).not.toBeNull()
    expect(screen.queryByTestId('chat-timeline-handle')).toBeNull()
    expect(host.childElementCount).toBe(0)
  })
})

// ── 权威轮数 + 50 条一页的懒加载（2026-12-08 用户）────────────────
//   「≡ N 轮」是服务端 COUNT，不是已加载窗口的条数；列表 50 条一页，
//   滚到底才取更早一页 —— 1 万轮的会话不能一次铺出来。
describe('ChatTimeline compact · 服务端轮次索引', () => {
  function page(noFrom: number, noTo: number, total: number, hasMore: boolean) {
    const rows = []
    for (let no = noTo; no >= noFrom; no--) {
      rows.push({
        id: `m${no}`,
        no,
        text: `第 ${no} 轮的问题`,
        created_at: `2026-12-01T00:00:${String(no % 60).padStart(2, '0')}Z`,
      })
    }
    return { total, has_more: hasMore, items: rows }
  }

  it('把手显示权威总数（不是本地已加载条数），点开只取一页', async () => {
    const fetchTurns = vi.fn(async () => page(8733, 8782, 8782, true))
    render(
      <ChatTimeline
        items={items}
        activeId="t3"
        onJump={vi.fn()}
        compact
        portalHost={host}
        total={8782}
        fetchTurns={fetchTurns}
        turnsKey="s1"
      />,
    )
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="chat-timeline-handle"]')!
    expect(trigger.textContent).toContain('8782 轮')

    fireEvent.click(trigger)
    await screen.findByText('第 8782 轮的问题')
    // 首页只有这一种取法（不带游标）；jsdom 里列表高度为 0 会额外触发一次「铺满就补页」，
    // 那也是不带游标/带末条游标的合法请求，所以只断言「第一枪」的形态。
    expect(fetchTurns.mock.calls[0]).toEqual([{ limit: 50 }])
    const list = screen.getByTestId('chat-timeline-list')
    expect(list.querySelectorAll('[data-timeline-id]').length).toBeGreaterThanOrEqual(50)
    expect(screen.getByTestId('chat-timeline-foot')).not.toBeNull()
  })

  it('滚到底取更早一页并追加（不重置已取的部分）', async () => {
    const fetchTurns = vi.fn(async (q?: { cursor?: string; cursorId?: string }) =>
      q?.cursor ? page(8683, 8732, 8782, true) : page(8733, 8782, 8782, true),
    )
    render(
      <ChatTimeline
        items={items}
        activeId="t3"
        onJump={vi.fn()}
        compact
        portalHost={host}
        total={8782}
        fetchTurns={fetchTurns}
        turnsKey="s1"
      />,
    )
    fireEvent.click(host.querySelector<HTMLButtonElement>('[data-testid="chat-timeline-handle"]')!)
    await screen.findByText('第 8782 轮的问题')

    const list = screen.getByTestId('chat-timeline-list')
    // jsdom 不做布局：scrollHeight/clientHeight 恒 0 → 手搭一个「已到底」的滚动位置。
    Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(list, 'clientHeight', { value: 200, configurable: true })
    list.scrollTop = 800
    fireEvent.scroll(list)

    await screen.findByText('第 8700 轮的问题')
    expect(fetchTurns).toHaveBeenLastCalledWith({ limit: 50, cursor: '2026-12-01T00:00:33Z', cursorId: 'm8733' })
    expect(list.querySelectorAll('[data-timeline-id]').length).toBeGreaterThanOrEqual(100)
  })

  it('取页失败（旧服务无此接口）→ 回退到本地已加载窗口的计数', async () => {
    const fetchTurns = vi.fn(async () => { throw new Error('404') })
    render(
      <ChatTimeline
        items={items}
        activeId="t3"
        onJump={vi.fn()}
        compact
        portalHost={host}
        fetchTurns={fetchTurns}
        turnsKey="s1"
      />,
    )
    fireEvent.click(host.querySelector<HTMLButtonElement>('[data-testid="chat-timeline-handle"]')!)
    await screen.findByText('先把需求落盘')
    expect(screen.getByTestId('chat-timeline-list').querySelectorAll('[data-timeline-id]').length).toBe(3)
  })
})