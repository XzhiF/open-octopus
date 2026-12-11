'use client'

// v22-split · 第 4 格 = 「后台卡片堆」（2026-12-09 第 11~13 轮用户口径）
//
// 用户原话演进：
//   · 「超过 4 格了，我希望换成第 4 格，是一个窗口的像现在手机端的，打开的后台窗
//     那种左右卡片排布」
//   · 「像手机那种有层次排列，那个窗口可以不用实时渲染输出内容，激活了之后再要」
//   · 「手机操作是可以滑动选择的，我们 PC 操作，可能在下面增加一个左右点击，
//     滑动的箭头按钮」
//   · 「太 low、第 4 格空了一块、左右按钮太远、点击时没有滑到中间的感觉」
//
// 所以这里是：**居中 pager**
//   · 卡片等宽居中（格宽 84%），左右邻居各露一条边；未被选中的缩小 + 压暗；
//   · 位置全由 `(i - cur) × step` 算，切卡只改 `--cur`（不重建 DOM），
//     并用 WAAPI 从「旧 transform → 新 transform」补一段动画 —— 就是手机那种滑一格；
//   · 鼠标拖动跟手（改 `--drag`），松手按位移吸附到最近一格；
//   · 箭头 / 圆点放在卡片正下方居中；键盘 ← → 同步；
//   · **卡片不渲染会话**（没有 ChatPane、没有消息流），只有一份「定格快照」：
//     标题 / 阶段 / 身份 / 未读 / 定格时间。点中间那张才 openStackWin → 那一刻
//     才把真正的 ChatPane 挂上来（渲染由 CockpitPopWindows 按 slot 负责）。
//
// 这一格**只在未展开时存在**：一旦 stackOpen 有值，第 4 格交回给那扇窗自己渲染。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCockpitThreads } from './use-cockpit-threads'
import { SPLIT_STACK_SLOT, splitRects, type SplitArea } from './split-layout'
import { GATE_SLOT_PREFIX, isGateSlot } from './split-layout'
import { gateWinsSnapshot } from '../gate/gate-store'
import { useGateCabins } from '../gate/gate-cabins'
import type { CockpitRect } from '../state/cockpit-state'

/** 卡片宽度占格宽的比例（剩下的是左右邻居露出来的边）。 */
const CARD_RATIO = 0.84
/** 相邻两卡的步长 = 卡宽 × 这个系数（<1 才有一点叠压感）。 */
const STEP_RATIO = 0.97
const SLIDE_MS = 380
const SLIDE_EASE = 'cubic-bezier(.22,.86,.26,1)'
/** 拖动后多久内的点击不算「点卡」（防误触）。 */
const DRAG_GUARD_MS = 320

function hhmm(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 状态字形（与编队行同一套口径：只留字形 + 颜色）。 */
const STATE_GLYPH: Record<string, string> = {
  run: '⠿', wait: '◉', blocked: '⚠', queue: '◌', done: '✔', archived: '▤',
}

export function CockpitSplitStack({ area }: { area: SplitArea }) {
  const { split, wins } = useCockpitState()
  const { byKey } = useCockpitThreads()
  const { byId: gateCabinById } = useGateCabins()
  const flowRef = useRef<HTMLDivElement | null>(null)
  const draggedAt = useRef(0)
  /** 每张卡上一帧的 computed transform：切卡时用它做 WAAPI 的起点。 */
  const lastTf = useRef<Map<string, string>>(new Map())

  const ids = useMemo(() => split.slots.slice(SPLIT_STACK_SLOT), [split.slots])
  const rect = useMemo<CockpitRect | null>(() => {
    const rects = splitRects(split.layout, area, split.rx, split.ry)
    const r = rects[SPLIT_STACK_SLOT]
    return r ? { x: r.x, y: r.y, w: r.w, h: r.h } : null
  }, [split.layout, split.rx, split.ry, area])

  const curId = split.stackCur && ids.includes(split.stackCur) ? split.stackCur : ids[0] ?? null
  const curIndex = Math.max(0, curId ? ids.indexOf(curId) : 0)
  const flowW = Math.max(140, (rect?.w ?? 320) - 18)
  const cardW = Math.round(Math.min(400, flowW * CARD_RATIO))
  const step = Math.round(cardW * STEP_RATIO)

  /** 每扇窗的「定格快照」：只在这一格第一次画卡时抓一次，之后不跟消息流。 */
  const snaps = useRef<Map<string, { at: number; unread: number }>>(new Map())
  const snapOf = useCallback((id: string) => {
    let snap = snaps.current.get(id)
    if (!snap) {
      snap = { at: Date.now(), unread: 0 }
      snaps.current.set(id, snap)
    }
    return snap
  }, [])

  // 切卡：只改 --cur / --sc / --op（真源在 provider），这里补一段滑动动画。
  useLayoutEffect(() => {
    const flow = flowRef.current
    if (!flow) return
    const cards = Array.from(flow.querySelectorAll<HTMLElement>('[data-stkcard]'))
    for (const el of cards) {
      const id = el.dataset.stkcard ?? ''
      const before = lastTf.current.get(id)
      const after = getComputedStyle(el).transform
      if (before && before !== after && typeof el.animate === 'function') {
        try {
          el.animate([{ transform: before }, { transform: after }], {
            duration: SLIDE_MS,
            easing: SLIDE_EASE,
            fill: 'none',
          })
        } catch {
          /* 没有 WAAPI 就直接到位 */
        }
      }
      lastTf.current.set(id, after)
    }
  }, [curIndex, curId, ids.length, cardW, step])

  // 方向键切卡（只在卡片层、没展开时接管）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!split.on || split.stackOpen || ids.length < 2) return
      if (event.key === 'ArrowLeft') split.stepStack(-1)
      else if (event.key === 'ArrowRight') split.stepStack(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [split, ids.length])

  /** 拖动跟手：只碰 CSS 变量，不动 React state；松手才落一格。 */
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const flow = flowRef.current
    if (!flow) return
    const startX = event.clientX
    let dx = 0
    let moved = false
    flow.classList.add('is-drag')
    const move = (e: PointerEvent) => {
      dx = e.clientX - startX
      if (Math.abs(dx) > 4) moved = true
      flow.style.setProperty('--drag', `${dx}px`)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      flow.classList.remove('is-drag')
      flow.style.removeProperty('--drag')
      if (!moved) return
      draggedAt.current = Date.now()
      const jump = Math.round(-dx / step)
      if (!jump) return
      const next = Math.max(0, Math.min(ids.length - 1, curIndex + jump))
      if (ids[next] && ids[next] !== curId) split.setStackCur(ids[next])
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const onCardClick = (id: string) => {
    if (Date.now() - draggedAt.current < DRAG_GUARD_MS) return
    if (id === curId) {
      // 点中间的卡 = 激活：这一刻才把真正的会话挂上来
      snaps.current.delete(id)
      split.openStackWin(id)
    } else {
      split.setStackCur(id)
    }
  }

  if (!split.on || !rect || !ids.length) return null

  return (
    <div
      className="ck12-stk"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      data-testid="cockpit-split-stack"
    >
      <div className="ck12-stk-head" data-testid="cockpit-split-stack-head">
        后台 {ids.length} 扇 · 定格内容 · 点中间的卡恢复实时
      </div>
      <div
        ref={flowRef}
        className="ck12-stkflow"
        data-testid="cockpit-split-stack-flow"
        style={{ ['--cw' as string]: `${cardW}px`, ['--step' as string]: `${step}px`, ['--cur' as string]: curIndex }}
        onPointerDown={onPointerDown}
      >
        {ids.map((id, i) => {
          const win = wins.windows.find((w) => w.id === id) ?? null
          const thread = win?.threadKey ? byKey.get(win.threadKey) ?? null : null
          // v23-split-gate：卡片堆里也可能是时空隧道窗（gate:g1）——
          // 它不在 wins 里，标题取目标舱名 + 汇报标注。
          const gate = isGateSlot(id)
            ? gateWinsSnapshot().find((item) => `${GATE_SLOT_PREFIX}${item.id}` === id) ?? null
            : null
          const gateInfo = gate ? gateCabinById.get(gate.cabinId) ?? null : null
          const snap = snapOf(id)
          const d = Math.abs(i - curIndex)
          const title = thread?.short ?? win?.title
            ?? (gateInfo ? `${gateInfo.cabin.name} · ${gate!.mark}` : '会话')
          const stage = thread?.state ?? (gate ? 'wait' : 'wait')
          const identityLine = thread?.identity ?? (gateInfo ? `汐音 · ${gateInfo.code}` : '等待接单')
          return (
            <div
              key={id}
              data-stkcard={id}
              data-testid={`cockpit-stk-card-${id}`}
              className={`ck12-stkcard${i === curIndex ? ' is-cur' : ''}`}
              style={{
                ['--i' as string]: i,
                ['--sc' as string]: d === 0 ? 1 : d === 1 ? 0.9 : 0.82,
                ['--op' as string]: d === 0 ? 1 : d === 1 ? 0.62 : 0.2,
              }}
              role="button"
              tabIndex={i === curIndex ? 0 : -1}
              aria-label={`${title}${i === curIndex ? ' · 点开恢复实时' : ' · 点它滑到中间'}`}
              onClick={() => onCardClick(id)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onCardClick(id) } }}
            >
              <div className="ck12-stkcard-h">
                <span className="ck12-stkcard-g" aria-hidden="true">{STATE_GLYPH[stage] ?? '◌'}</span>
                <span className="ck12-stkcard-t">{title}</span>
                <span className="ck12-stkcard-n">{i + SPLIT_STACK_SLOT + 1}</span>
              </div>
              <div className="ck12-stkcard-stage">{identityLine}</div>
              <div className="ck12-stkcard-body">
                <div className="ck12-stkcard-line">
                  {thread ? `阶段 ${stage}` : '这扇还没跟会话对上'}
                </div>
                <div className="ck12-stkcard-line is-dim">
                  {win ? `窗 #${split.slots.indexOf(id) + 1}` : ''}
                </div>
              </div>
              <div className="ck12-stkcard-freeze">
                <i aria-hidden="true" />定格 {hhmm(snap.at)} · 点开恢复实时
              </div>
            </div>
          )
        })}
      </div>
      <div className="ck12-stkfoot" data-testid="cockpit-split-stack-foot">
        <button
          type="button"
          className="ck12-stkbtn"
          disabled={curIndex === 0}
          title="上一扇（← 键）"
          aria-label="上一扇"
          data-testid="cockpit-stk-prev"
          onClick={() => split.stepStack(-1)}
        >
          ◀
        </button>
        <span className="ck12-stkpos" data-testid="cockpit-stk-pos">
          <b>{curIndex + 1}</b> / {ids.length}
        </span>
        <button
          type="button"
          className="ck12-stkbtn"
          disabled={curIndex >= ids.length - 1}
          title="下一扇（→ 键）"
          aria-label="下一扇"
          data-testid="cockpit-stk-next"
          onClick={() => split.stepStack(1)}
        >
          ▶
        </button>
      </div>
      <div className="ck12-stkdots" aria-hidden="true">
        {ids.map((id, i) => (
          <i key={id} className={i === curIndex ? 'is-on' : ''} />
        ))}
      </div>
    </div>
  )
}
