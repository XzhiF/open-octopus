'use client'

// v22-split（2026-12-09 用户）：会话分屏坞的坞条。
//
// 位置：坞区顶部一条 34px（frame.bar），下接 2–4 个格。
// 内容：版式选择（2 / 3 / 4 格，放不下的置灰并给原因）· 格位 chip（放映时收成
//       chip，点一下换放映对象）· 坞外计数 · ✦ 汐音在场灯 · 回主通讯 · 退出分屏。
//
// 入口在 WINDOWS 条（点窗口 chip 就进坞），这里不再放「进分屏」按钮 ——
// 2026-12-09 用户明确：最下面不加分屏按钮，直接点 windows 替代。

import { useEffect, useMemo } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCockpitThreads } from './use-cockpit-threads'
import { accentOfAnchor } from '../fleet/project-accent'
import { useSplitFrame } from './split-frame'
import {
  SPLIT_LAYOUTS,
  SPLIT_LAYOUT_BY_ID,
  clampSplitRatio,
  readSplitFrame,
  splitAvail,
  splitRects,
  splitWhy,
} from './split-layout'
import { useDockDragState } from './split-drag'

/** 版式分组（2 / 3 / 4 格），坞条上按组排，一眼扫到该给几格。 */
const GROUPS = [2, 3, 4] as const

const SLOT_NO = ['', '1', '2', '3', '4']

export function CockpitSplitDock() {
  const { split, wins, chatWindow, layer } = useCockpitState()
  const { byKey } = useCockpitThreads()
  const frame = useSplitFrame()
  const dragState = useDockDragState()

  // Esc：先退单格放映，再退分屏（priority 70 —— 高于浮窗 62，低于改名 80）。
  useEffect(() => {
    if (!split.on) return
    return layer.register('cockpit-split-esc', 70, () => {
      if (split.full) {
        split.setFull(null)
        return
      }
      split.exit()
    })
  }, [split, layer])

  // 坞开着时把坞外自由窗压到坞下面（CSS 一条 .ck12-split-on 规则）。
  useEffect(() => {
    if (typeof document === 'undefined') return
    document.body.classList.add('ck12-split-on')
    return () => document.body.classList.remove('ck12-split-on')
  }, [])

  /** 格位一览：坞内每扇窗的标题与项目色（点一下 = 放映它）。 */
  const chips = useMemo(() => split.slots.map((id, index) => {
    const win = wins.windows.find((w) => w.id === id)
    if (!win) return null
    const thread = win.threadKey ? byKey.get(win.threadKey) : undefined
    return {
      id,
      no: index + 1,
      title: thread?.title ?? (win.title || '新会话'),
      accent: thread?.accent
        ?? (win.sessionId ? accentOfAnchor(`session:${win.sessionId}`) : 'var(--ck12-sky)'),
    }
  }).filter((chip): chip is NonNullable<typeof chip> => !!chip), [split.slots, wins.windows, byKey])

  if (!split.on) return null

  const area = frame.area
  const cur = SPLIT_LAYOUT_BY_ID[split.layout]
  const outside = wins.windows.filter((win) => !split.slots.includes(win.id)).length
  const rects = splitRects(split.layout, area, split.rx, split.ry)

  /** 可拖的主分割线（6px 热区，2px 亮线）：竖线改 rx、横线改 ry。 */
  const grips: { axis: 'rx' | 'ry'; x: number; y: number; w: number; h: number }[] = []
  if (cur && (cur.grip === 'v' || cur.grip === 'both')) {
    grips.push({
      axis: 'rx',
      x: area.x + Math.round(area.w * split.rx) - 3,
      y: area.y,
      w: 6,
      h: area.h,
    })
  }
  if (cur && (cur.grip === 'h' || cur.grip === 'both')) {
    // 左主右二：横线只在右列（左格是一整条）。
    const rightStart = split.layout === '3l' ? area.x + Math.round(area.w * split.rx) + 3 : area.x
    grips.push({
      axis: 'ry',
      x: rightStart,
      y: area.y + Math.round(area.h * split.ry) - 3,
      w: area.x + area.w - rightStart,
      h: 6,
    })
  }

  const dropRect = dragState.to != null ? rects[dragState.to - 1] : null

  /**
   * 拖格线：拖动期间**不碰 React state**，直接改格子的 inline 几何（rAF 节流），
   * 松手才 setRatio 写回真源。
   *
   * 为什么（2026-12-09 用户「为什么卡住了」）：一次 move 走 setState 会让整个
   * CockpitState 重渲染，配套 4 扇窗各重渲染一次 ChatPane —— 实测单次 move
   * 150ms、拖一趟 80 次 move 主线程长任务 96 个，拖起来像死机。
   * 松手时写回一次，值与 DOM 现状一致，不会跳。
   */
  const startGrip = (axis: 'rx' | 'ry') => (event: React.PointerEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const next = { rx: split.rx, ry: split.ry }
    let raf = 0

    const paint = () => {
      raf = 0
      const areaNow = readSplitFrame().area
      const rects = splitRects(split.layout, areaNow, next.rx, next.ry)
      for (const el of document.querySelectorAll<HTMLElement>('.ck12-cwin.is-slot')) {
        const rect = rects[Number(el.dataset.slot) - 1]
        if (!rect) continue
        el.style.left = `${rect.x}px`
        el.style.top = `${rect.y}px`
        el.style.width = `${rect.w}px`
        el.style.height = `${rect.h}px`
      }
      const vLeft = areaNow.x + Math.round(areaNow.w * next.rx) - 3
      const hTop = areaNow.y + Math.round(areaNow.h * next.ry) - 3
      for (const el of document.querySelectorAll<HTMLElement>('.ck12-sgrip')) {
        if (el.classList.contains('is-v')) el.style.left = `${vLeft}px`
        else el.style.top = `${hTop}px`
      }
    }

    const onMove = (moveEvent: PointerEvent) => {
      const areaNow = readSplitFrame().area
      if (axis === 'rx') {
        next.rx = clampSplitRatio('rx', (moveEvent.clientX - areaNow.x) / Math.max(1, areaNow.w))
      } else {
        next.ry = clampSplitRatio('ry', (moveEvent.clientY - areaNow.y) / Math.max(1, areaNow.h))
      }
      if (!raf) raf = requestAnimationFrame(paint)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.classList.remove('ck12-sgripping')
      if (raf) cancelAnimationFrame(raf)
      split.setRatio(axis, axis === 'rx' ? next.rx : next.ry)
    }
    document.body.classList.add('ck12-sgripping')
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <>
    <div
      className="ck12-sdock"
      style={{ left: frame.bar.x, top: frame.bar.y, width: frame.bar.w }}
      data-testid="cockpit-split-dock"
    >
      <span className="ck12-sdock-mark" aria-hidden="true">⠿</span>
      <span className="ck12-sdock-name">分屏坞</span>
      <span className="ck12-sdock-cur" data-testid="cockpit-split-cur">
        {split.slots.length} 窗 · {cur?.label}
      </span>

      <div className="ck12-sdock-lays" role="group" aria-label="分屏版式">
        {GROUPS.map((n) => (
          <span key={n} className="ck12-sdock-grp">
            <b aria-hidden="true">{n}</b>
            {SPLIT_LAYOUTS.filter((layout) => layout.n === n).map((layout) => {
              const ok = splitAvail(layout.id, area)
              const on = split.layout === layout.id
              return (
                <button
                  key={layout.id}
                  type="button"
                  className={`ck12-sdlay${on ? ' is-on' : ''}${ok ? '' : ' is-off'}`}
                  aria-pressed={on}
                  disabled={!ok}
                  title={splitWhy(layout.id, area)}
                  data-testid={`cockpit-split-lay-${layout.id}`}
                  onClick={() => split.setLayout(layout.id)}
                >
                  <span className={`ck12-sdlay-art is-${layout.id}`} aria-hidden="true">
                    {Array.from({ length: layout.n }).map((_, cell) => <i key={cell} />)}
                  </span>
                </button>
              )
            })}
          </span>
        ))}
      </div>

      <div className="ck12-sdock-chips" data-testid="cockpit-split-chips">
        {chips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            className={`ck12-sdchip${split.full === chip.id ? ' is-on' : ''}`}
            style={{ ['--waccent' as string]: chip.accent }}
            title={`${chip.title} · 第 ${chip.no} 格（点 = ${split.full === chip.id ? '回分屏' : '这一格全屏'}）`}
            data-testid={`cockpit-split-chip-${chip.id}`}
            onClick={() => split.setFull(split.full === chip.id ? null : chip.id)}
          >
            <i className="ck12-sdchip-dot" aria-hidden="true" />
            <em className="ck12-sdchip-no" aria-hidden="true">{SLOT_NO[chip.no]}</em>
            <span className="ck12-sdchip-name">{chip.title}</span>
          </button>
        ))}
      </div>

      {outside > 0 && (
        <span
          className="ck12-sdock-out"
          title="这些窗在坞外：点 WINDOWS 条的窗口 chip 把它换进来"
          data-testid="cockpit-split-out"
        >
          坞外 {outside}
        </span>
      )}

      <span className="ck12-sdock-sp" aria-hidden="true" />
      {/* 立绘让位给坞，但汐音不消失 —— 坞条留一枚在场灯。 */}
      <span className="ck12-sdock-xiyin" title="汐音在场（立绘让位给分屏）">✦ 汐音</span>
      <button
        type="button"
        className="ck12-sdock-btn"
        title="回主通讯台 · 退出分屏"
        data-testid="cockpit-split-main"
        onClick={() => {
          split.exit()
          chatWindow.openWithFocus()
        }}
      >
        ✦ 主通讯
      </button>
      <button
        type="button"
        className="ck12-sdock-btn is-exit"
        title="⇱ 退出分屏 · 每扇窗回到自己原来的位置"
        data-testid="cockpit-split-exit"
        onClick={() => split.exit()}
      >
        ⇱ 退出分屏
      </button>
    </div>

    {/* 格线：拖它改比例（原型口径：6px 热区 / hover 亮线）。坞条 overflow:hidden，
        fixed 子元素放在坞条外面，绝不被裁。 */}
    {grips.map((grip) => (
      <div
        key={grip.axis}
        className={`ck12-sgrip is-${grip.axis === 'rx' ? 'v' : 'h'}`}
        style={{ left: grip.x, top: grip.y, width: grip.w, height: grip.h }}
        role="separator"
        aria-orientation={grip.axis === 'rx' ? 'vertical' : 'horizontal'}
        aria-label={grip.axis === 'rx' ? '左右比例' : '上下比例'}
        data-testid={`cockpit-split-grip-${grip.axis}`}
        onPointerDown={startGrip(grip.axis)}
      />
    ))}

    {/* 拖窗头的落点高亮：松手就换到这一格。 */}
    {dropRect && (
      <div
        className="ck12-sdrop"
        style={{ left: dropRect.x, top: dropRect.y, width: dropRect.w, height: dropRect.h }}
        data-testid="cockpit-split-drop"
        aria-hidden="true"
      />
    )}
    </>
  )
}
