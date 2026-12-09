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
  splitAvail,
  splitWhy,
} from './split-layout'

/** 版式分组（2 / 3 / 4 格），坞条上按组排，一眼扫到该给几格。 */
const GROUPS = [2, 3, 4] as const

const SLOT_NO = ['', '1', '2', '3', '4']

export function CockpitSplitDock() {
  const { split, wins, chatWindow, layer } = useCockpitState()
  const { byKey } = useCockpitThreads()
  const frame = useSplitFrame()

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

  return (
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
  )
}
