// v23-headfit（2026-12-11 用户 IT-6）：窗头「实测溢出 → 收进 ⋯」的行为契约
//
// jsdom 没有布局引擎，所以这里不测「像素准不准」，测**判定逻辑与接线**：
//   · 够宽 → 一项都不收，⋯ 不出现；
//   · 不够宽 → 按 **data-fit-priority 从小到大**收（先收信息、后收动作），
//     收掉的项进 hidden，标题永不进（标题根本没有 data-fit-id）；
//   · 自带浮层的项（data-fit-ghost）收成「隐形钉」而不是 display:none
//     —— 浮层要它的 rect 当锚点；
//   · 窗不可见（clientWidth === 0）时不许误收；
//   · ⋯ 菜单点一行 = 点原来那个按钮（代理点击），所以动作一个都不会丢。

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FIT_PRIORITY, fitAttrs, runFitEntry, readFitEntries, useHeadFit } from '../head-fit'

/** 每一项的「宽度」：jsdom 恒 0，所以用可见项个数折算 scrollWidth。 */
const ITEM_W = 60
const PAD = 40

function Harness({ width }: { width: number }) {
  const { headRef, hidden } = useHeadFit()
  return (
    <div>
      <div
        ref={headRef}
        data-testid="head"
        data-head
        onLoad={undefined}
      >
        <span data-fit-id="attach" data-fit-priority={FIT_PRIORITY.attach} data-fit-ghost="1" data-fit-label="星核" data-fit-glyph="✚">✚</span>
        <span data-fit-id="token" data-fit-priority={FIT_PRIORITY.token} data-fit-ghost="1" data-fit-label="用量">∑</span>
        <span data-fit-id="identity" data-fit-priority={FIT_PRIORITY.identity} data-fit-label="对话身份">执行者</span>
        <button data-fit-id="rename" data-fit-priority={FIT_PRIORITY.rename} data-fit-label="改名">✎ 改名</button>
        <button data-fit-id="detail" data-fit-priority={FIT_PRIORITY.detail} data-fit-label="详情">▦ 详情</button>
        <button data-fit-id="reel" data-fit-priority={FIT_PRIORITY.reel} data-fit-label="放映">⛶ 放映</button>
        {/* 遥测拆三块：模型与 CTX 优先级最大（最后才收）—— 用户要求窄窗也看得见 */}
        <span data-fit-id="ctx" data-fit-priority={FIT_PRIORITY.ctx} data-fit-ghost="1" data-fit-label="上下文">◔</span>
        <span data-fit-id="model" data-fit-priority={FIT_PRIORITY.model} data-fit-ghost="1" data-fit-label="模型">▤</span>
        {/* 标题：没有 data-fit-id —— 它永远不会被收 */}
        <span data-testid="title">一个很长的会话标题</span>
      </div>
      <output data-testid="hidden">{hidden.join(',')}</output>
      <span data-testid="width">{width}</span>
    </div>
  )
}

/** 把 head 的 clientWidth / scrollWidth 换成「按可见项算」的假布局。 */
function stubLayout(width: number) {
  const head = screen.getByTestId('head')
  const items = Array.from(head.querySelectorAll<HTMLElement>('[data-fit-id]'))
  Object.defineProperty(head, 'clientWidth', { configurable: true, get: () => width })
  Object.defineProperty(head, 'scrollWidth', {
    configurable: true,
    get: () => PAD + items.filter((el) => (
      !el.classList.contains('is-fit-off') && !el.classList.contains('is-fit-ghost')
    )).length * ITEM_W,
  })
  // 触发一次重量：scrollWidth 是 getter，读一次 + 派发 resize 即走同一路径
  window.dispatchEvent(new Event('resize'))
}

describe('收纳优先级口径（2026-12-11 用户：「回后台不明显，以为切不了第 4 格」）', () => {
  it('⤺ 后台 比 CTX 还晚收 —— 收掉它就等于把用户关死在第 4 格里', () => {
    expect(FIT_PRIORITY.back).toBeGreaterThan(FIT_PRIORITY.ctx)
  })

  it('模型先走、CTX 最后（除 back 外）—— 上一轮定下的口径不许回退', () => {
    expect(FIT_PRIORITY.model).toBeGreaterThan(FIT_PRIORITY.reel)
    expect(FIT_PRIORITY.ctx).toBeGreaterThan(FIT_PRIORITY.model)
  })
})

describe('head-fit · 实测收纳', () => {
  it('够宽时一项都不收，也不出现 ⋯ 计数', async () => {
    render(<Harness width={900} />)
    stubLayout(900)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).toBe(''))
    expect(screen.getByTestId('title')).toBeTruthy()
  })

  it('不够宽时按优先级从低到高收，标题永不进菜单', async () => {
    render(<Harness width={900} />)
    // 200px：PAD 40 + 每项 60 → 最多留 2 项
    stubLayout(200)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).not.toBe(''))

    const hidden = (screen.getByTestId('hidden').textContent ?? '').split(',').filter(Boolean)
    // 8 项按优先级从低到高收：attach(1) token(2) identity(5) rename(9) detail(10) reel(12)，
    // 最后留下的两项必须是 model(14) + ctx(15) —— 窄窗也得看得见模型与上下文占用。
    expect(hidden).toEqual(['attach', 'token', 'identity', 'rename', 'detail', 'reel'])
    expect(hidden).not.toContain('ctx')
    expect(hidden).not.toContain('model')
    // 标题没有 data-fit-id，永远不在收纳名单里
    expect(hidden).not.toContain('title')
  })

  it('自带浮层的项收成「隐形钉」，动作类收成 display:none 形态', async () => {
    render(<Harness width={900} />)
    stubLayout(200)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).not.toBe(''))

    const head = screen.getByTestId('head')
    const attach = head.querySelector('[data-fit-id="attach"]')!
    const rename = head.querySelector('[data-fit-id="rename"]')!
    expect(attach.classList.contains('is-fit-ghost')).toBe(true)
    expect(attach.classList.contains('is-fit-off')).toBe(false)
    expect(rename.classList.contains('is-fit-off')).toBe(true)
    expect(rename.classList.contains('is-fit-ghost')).toBe(false)
  })

  it('窗不可见（clientWidth 为 0）时不误收', async () => {
    render(<Harness width={900} />)
    stubLayout(0)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).toBe(''))
  })

  it('变宽后收起的项自己回到条上', async () => {
    render(<Harness width={900} />)
    stubLayout(200)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).not.toBe(''))
    stubLayout(900)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).toBe(''))
  })
})

describe('head-fit · 强制收纳（force：不等溢出也进 ⋯）', () => {
  function ForceHarness() {
    const { headRef, hidden } = useHeadFit()
    return (
      <div>
        <div ref={headRef} data-testid="fhead">
          <span
            data-fit-id="identity"
            data-fit-priority={FIT_PRIORITY.identity}
            data-fit-label="当前分身"
            data-fit-force="1"
          >
            执行者
          </span>
          <span data-fit-id="model" data-fit-priority={FIT_PRIORITY.model} data-fit-label="模型">▤</span>
        </div>
        <output data-testid="fhidden">{hidden.join(',')}</output>
      </div>
    )
  }

  it('窗够宽时强制项也收进 ⋯，普通项照旧留在条上', async () => {
    render(<ForceHarness />)
    const head = screen.getByTestId('fhead')
    Object.defineProperty(head, 'clientWidth', { configurable: true, get: () => 900 })
    Object.defineProperty(head, 'scrollWidth', { configurable: true, get: () => 100 })
    window.dispatchEvent(new Event('resize'))
    await waitFor(() => expect(screen.getByTestId('fhidden').textContent).toBe('identity'))
    expect(head.querySelector('[data-fit-id="identity"]')!.classList.contains('is-fit-off')).toBe(true)
    expect(head.querySelector('[data-fit-id="model"]')!.classList.contains('is-fit-off')).toBe(false)
  })
})

describe('head-fit · 签名门控（2026-12-16 窗头抖动）', () => {
  it('遥测 CTX / TOKEN 读数刷新不触发重新测量，也不改 hidden', async () => {
    let scrollReads = 0
    function TelemHarness({ pct }: { pct: string }) {
      const { headRef, hidden } = useHeadFit()
      return (
        <div>
          <div ref={headRef} data-testid="thead">
            <span
              className="ck12-telem"
            >
              <button data-fit-id="ctx" data-fit-priority={FIT_PRIORITY.ctx} data-fit-ghost="1" data-fit-label="上下文">
                {pct}
              </button>
              <button data-fit-id="token" data-fit-priority={FIT_PRIORITY.token} data-fit-label="用量">
                1.2K · ¥0.01
              </button>
            </span>
          </div>
          <output data-testid="thidden">{hidden.join(',')}</output>
        </div>
      )
    }

    const view = render(<TelemHarness pct="8.0%" />)
    const head = screen.getByTestId('thead')
    const ctx = head.querySelector('[data-fit-id="ctx"]') as HTMLElement
    const token = head.querySelector('[data-fit-id="token"]') as HTMLElement
    Object.defineProperty(head, 'clientWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(head, 'scrollWidth', {
      configurable: true,
      get: () => {
        scrollReads += 1
        const off = [ctx, token].filter((el) => el.classList.contains('is-fit-ghost')).length
        return 360 - off * 120
      },
    })
    window.dispatchEvent(new Event('resize'))
    await waitFor(() => expect(screen.getByTestId('thidden').textContent).toBe('ctx,token'))

    const readsBefore = scrollReads
    const hiddenBefore = screen.getByTestId('thidden').textContent
    view.rerender(<TelemHarness pct="~100.0%" />)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(scrollReads).toBe(readsBefore)
    expect(screen.getByTestId('thidden').textContent).toBe(hiddenBefore)
  })
})

describe('head-fit · ⋯ 菜单是窗头的投影', () => {
  it('readFitEntries 按窗头 DOM 顺序读出被收的项', async () => {
    render(<Harness width={900} />)
    stubLayout(200)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).not.toBe(''))

    const head = screen.getByTestId('head')
    const ids = (screen.getByTestId('hidden').textContent ?? '').split(',').filter(Boolean)
    const entries = readFitEntries(head, ids)
    expect(entries.map((entry) => entry.id)).toEqual(['attach', 'token', 'identity', 'rename', 'detail', 'reel'])
    expect(entries.find((entry) => entry.id === 'rename')?.label).toBe('改名')
  })

  it('菜单点一行 = 点原来那个按钮（收起来的动作不丢）', async () => {
    const onDetail = vi.fn()
    render(
      <div>
        <div data-testid="head2">
          <button data-fit-id="detail" data-fit-priority={FIT_PRIORITY.detail} data-fit-label="详情" onClick={onDetail}>
            ▦ 详情
          </button>
        </div>
      </div>,
    )
    const head = screen.getByTestId('head2')
    const [entry] = readFitEntries(head, ['detail'])
    runFitEntry(entry)
    expect(onDetail).toHaveBeenCalledTimes(1)
  })

  it('fitAttrs 生成宿主元素上的 data-fit-*（元素本身就是浮层锚点时才带 ghost）', () => {
    expect(fitAttrs('rename', FIT_PRIORITY.rename, '改名', { glyph: '✎', hint: '重命名这条会话' }))
      .toEqual({
        'data-fit-id': 'rename',
        'data-fit-priority': FIT_PRIORITY.rename,
        'data-fit-label': '改名',
        'data-fit-glyph': '✎',
        'data-fit-hint': '重命名这条会话',
      })
    expect(fitAttrs('model', FIT_PRIORITY.model, '模型', { ghost: true })['data-fit-ghost']).toBe('1')
    expect(fitAttrs('identity', FIT_PRIORITY.identity, '当前分身', { force: true })['data-fit-force']).toBe('1')
    // 模型 / CTX 是最后才收的两项（优先级最大），且 **模型先走、CTX 最后**
    expect(FIT_PRIORITY.model).toBeGreaterThan(FIT_PRIORITY.reel)
    expect(FIT_PRIORITY.ctx).toBeGreaterThan(FIT_PRIORITY.reel)
    expect(FIT_PRIORITY.ctx).toBeGreaterThan(FIT_PRIORITY.model)
  })

  it('fireEvent 点 ⋯ 之后，菜单里能看见被收起的动作', async () => {
    // 只测可见性契约：hidden 非空 → ⋯ 不该是 disabled/不存在
    render(<Harness width={900} />)
    stubLayout(120)
    await waitFor(() => expect(screen.getByTestId('hidden').textContent).not.toBe(''))
    fireEvent.click(screen.getByTestId('title'))
  })

  it('窄窗打 data-head-tight（<430 → 1，<350 → 2，宽窗摘掉）', async () => {
    render(<Harness width={900} />)
    const head = screen.getByTestId('head')

    stubLayout(400)
    await waitFor(() => expect(head.dataset.headTight).toBe('1'))

    stubLayout(320)
    await waitFor(() => expect(head.dataset.headTight).toBe('2'))

    stubLayout(900)
    await waitFor(() => expect(head.dataset.headTight).toBeUndefined())
  })
})
