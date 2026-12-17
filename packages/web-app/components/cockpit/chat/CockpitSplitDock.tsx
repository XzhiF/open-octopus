'use client'

// v22-split（2026-12-09 用户）：会话分屏坞。
//
// 第 3 轮口径（用户原话）：「WINDOWS 这个文字不要了，原型收缩展开的 bar 功能不要了，
// 就分屏就好了。然后分屏的选项放到下面一行。上面分屏跟左边其他水平高对齐。」
//
// 所以这个文件现在只有两块，**都没有顶部坞条**：
//   · SplitLayoutPicker —— 版式选项（2/3/4 组 + 回分屏 + 退出分屏），由 CockpitWinBar
//     渲染在底部那一行里（原来在顶部坞条上）。
//   · CockpitSplitDock —— 只剩格线（拖它改比例）与拖窗头的落点高亮，全是 fixed 覆盖层。
//
// 格子顶部 = 左编队栏实测 top（readSplitFrame），两者同一条水平线。

import { useEffect, useLayoutEffect, useMemo } from 'react'
import { useCockpit } from '@/components/cabin/CockpitProvider'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useSplitFrame } from './split-frame'
import {
  SPLIT_LAYOUTS,
  SPLIT_LAYOUT_BY_ID,
  clampSplitRatio,
  readSplitFrame,
  splitAvail,
  splitIsStack,
  splitRects,
  splitWhy,
} from './split-layout'
import { useDockDragState } from './split-drag'
import { refreshSplitFrame } from './split-frame'
import { CockpitSplitStack } from './CockpitSplitStack'
import { CockpitCrewTiles } from '../crew/CockpitCrewTile'

/** 版式分组（2 / 3 / 4 格），底部一行按组排，一眼扫到该给几格。 */
const GROUPS = [2, 3, 4] as const

/**
 * 版式选项 —— 住在底部 WINDOWS 条那一行（2026-12-09 用户：选项放下面一行）。
 * 放不下的置灰，title 给原因（「三列要 1010px 宽（现在 984）」）。
 */
export function SplitLayoutPicker() {
  const { split } = useCockpitState()
  const frame = useSplitFrame()
  if (!split.on) return null
  const area = frame.area
  const cur = SPLIT_LAYOUT_BY_ID[split.layout]

  return (
    <div className="ck12-wbsplit" data-testid="cockpit-split-picker" role="group" aria-label="分屏版式">
      <span
        className="ck12-wbsplit-cur"
        data-testid="cockpit-split-cur"
        title={
          (cur?.hint ?? '')
          + (split.slots.length > (cur?.n ?? 0)
            ? ` · 坞内 ${split.slots.length} 扇（超出的进第 4 格卡片堆）`
            : '')
        }
      >
        {/* 2026-12-11 修：原来写的是 `split.slots.length 格` —— 坞里装 6 扇时
            显示「6 格」，可版式只有 2/3/4 格，用户会以为有 6 格版式。
            这里要的是**当前版式几格**；坞里扇数写进 title。 */}
        {cur?.n ?? split.slots.length} 格
      </span>
      {GROUPS.map((n) => (
        <span key={n} className="ck12-wbsplit-grp">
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
                title={`${layout.label} · ${layout.hint}${ok ? '' : `（${splitWhy(layout.id, area)}）`}`}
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
      {split.full && (
        <button
          type="button"
          className="ck12-wbsplit-btn"
          title="回到自己的格位（Esc）"
          data-testid="cockpit-split-restore"
          onClick={() => split.setFull(null)}
        >
          ⤡ 回分屏
        </button>
      )}
      <button
        type="button"
        className="ck12-wbsplit-btn is-exit"
        title="⇱ 退出分屏 · 每扇窗回到自己原来的位置（⌥S）"
        data-testid="cockpit-split-exit"
        onClick={() => split.exit()}
      >
        ⇱ 退出分屏
      </button>
    </div>
  )
}

/**
 * 覆盖层：格线 + 落点高亮。
 * 顶部坞条退役后这里不再有任何条，只剩拖拽热区（都是 fixed，不被任何容器裁）。
 */
export function CockpitSplitDock() {
  const { split, layer, sceneOpen, chat, wins } = useCockpitState()
  const { mood } = useCockpit()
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

  /**
   * 2026-12-09 第 10 轮：分屏一开，左编队栏整条收起（README: 让宽度给坞）。
   * 但 `readSplitFrame()` 量的是 DOM —— 同一帧里 class 还没提交，量到的还是
   * 「rail 占 198px」的旧几何，格子会停在 x=386 而不是 12。
   * 所以 DOM 提交后（layoutEffect）+ 下一帧各量一次，把坞区左边界推到位。
   */
  useLayoutEffect(() => {
    refreshSplitFrame()
    const raf = requestAnimationFrame(() => refreshSplitFrame())
    return () => cancelAnimationFrame(raf)
  }, [split.on, sceneOpen])

  // 2026-12-09 第 7 轮：坞外窗「压到坞下面」改由 React 直接算 z
  // （窗组件里 `split.on && !inDock ? 30 : z`），不再往 body 挂 class —— 全局 class 会残留。

  const area = frame.area
  const cur = SPLIT_LAYOUT_BY_ID[split.layout]
  const rects = useMemo(
    () => (split.on ? splitRects(split.layout, area, split.rx, split.ry) : []),
    [split.on, split.layout, split.rx, split.ry, area],
  )

  if (!split.on) return null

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
    // 2026-12-09 第 18 轮：上下排的版式（2h / 3l / 3t / 4g）全部下线，剩下的四种
    // 都是纯竖切 —— 这条横格线现在没人用得上，留着只是防御（有版式重新带 grip:'h' 时生效）。
    const rightStart = area.x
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
   * 为什么：一次 move 走 setState 会让整个 CockpitState 重渲染，配套每扇窗各重渲染
   * 一次 ChatPane —— 实测单次 move 150ms，拖起来像死机。松手写回一次，值不跳。
   */
  const startGrip = (axis: 'rx' | 'ry') => (event: React.PointerEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const next = { rx: split.rx, ry: split.ry }
    let raf = 0

    const paint = () => {
      raf = 0
      const areaNow = readSplitFrame().area
      const nextRects = splitRects(split.layout, areaNow, next.rx, next.ry)
      for (const el of document.querySelectorAll<HTMLElement>('.ck12-cwin.is-slot')) {
        const rect = nextRects[Number(el.dataset.slot) - 1]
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
      {/* v25（2026-12-11 用户定案 A）：格 1/2/3 右上角各一位船员，第 4 格不上人。
          挂在坞层而不是每扇窗里 —— 格几何已经在这里算好，换位 / 换版式时跟着走；
          `pointer-events:none`，不吃窗头点击。单格放映（split.full）不渲染：
          那一格已经吃满整坞，几何跟分屏格对不上。 */}
      {!split.full && (
        <CockpitCrewTiles
          count={split.slots.length}
          rects={rects}
          slots={split.slots}
          windows={wins.windows}
          mainStreaming={chat?.streaming ?? false}
          mood={mood}
        />
      )}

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

      {/* 第 4 格：后台卡片堆（坞里 >4 扇时接管这一格，未展开才有） */}
      {splitIsStack(split.layout, split.slots.length) && !split.stackOpen && (
        <CockpitSplitStack area={area} />
      )}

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
