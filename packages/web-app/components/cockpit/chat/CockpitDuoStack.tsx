'use client'

// v25-duo（2026-12-11 用户）：右栏上方的「后台卡片」。
//
// 用户原文：「如果是超过了两个对话窗，那我右边的那一个窗口就是像现在分屏模式一样的
// 一个后台切换。」
//
// 与 split 第 4 格那套卡片堆的三点不同（别照搬错了）：
//   1. 位置：这里的卡片**挂在右栏顶部**，不占对话区；坞那套是占第 4 格。
//   2. 数量：duo 只显示 2 栏，所以第 3 扇起全部进后台；坞是 4 格里出卡片堆。
//   3. 顺序：卡片**按打开顺序**排，点哪张只是换内容，卡片本身不重排 ——
//      用户同一条纪律「谁先打开的就谁在前，点击激活不要改变顺序」。

import { useEffect, useMemo, useState } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCockpitThreads } from './use-cockpit-threads'
import { duoPairRects } from './duo-layout'
import { defaultConsoleRect } from './open-fleet-window'

interface CardItem {
  id: string
  title: string
  subtitle: string
  accent: string
}

export function CockpitDuoStack() {
  const { duo, wins, split } = useCockpitState()
  const { byKey } = useCockpitThreads()

  /* 右栏几何（跟 use-split-slot 同一份算法，保证卡片正贴在右栏顶上）。 */
  const [rect, setRect] = useState<{ x: number; y: number; w: number } | null>(null)
  useEffect(() => {
    if (!duo.on || split.on) { setRect(null); return }
    const measure = () => {
      const base = defaultConsoleRect()
      if (!base) { setRect(null); return }
      const pair = duoPairRects({ x: base.x, y: base.y, w: base.w, h: base.h }, duo.mainSide).side
      setRect({ x: pair.x, y: pair.y, w: pair.w })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [duo.on, duo.mainSide, split.on, duo.stack.length])

  const cards = useMemo<CardItem[]>(() => {
    return duo.stack.map((id) => {
      const win = wins.windows.find((w) => w.id === id)
      const thread = win?.threadKey ? byKey.get(win.threadKey) : null
      return {
        id,
        title: win?.title || thread?.title || '新会话',
        subtitle: thread?.identity ?? (win?.sessionId ? '本舱 · 会话' : '本舱 · 草稿'),
        accent: thread?.accent ?? 'var(--ck12-sky)',
      }
    })
  }, [duo.stack, wins.windows, byKey])

  if (!duo.on || split.on || !rect || !cards.length) return null

  return (
    <div
      className="ck12-duostack"
      data-testid="cockpit-duo-stack"
      style={{ left: rect.x, top: rect.y, width: rect.w }}
      role="group"
      aria-label={`后台 ${cards.length} 扇 · 点一张换到右栏`}
    >
      {cards.map((card, i) => (
        <div key={card.id} className="ck12-duoscard-wrap">
          <button
            type="button"
            className="ck12-duoscard"
            data-testid={`cockpit-duo-card-${card.id}`}
            style={{ ['--waccent' as string]: card.accent }}
            title={`${card.title} · 点这张换到右栏（当前右栏的会退到后台）`}
            onClick={() => duo.swap(card.id)}
          >
            <span className="ck12-duoscard-n">
              后台 {i + 1}/{cards.length}
            </span>
            <span className="ck12-duoscard-t">{card.title}</span>
            <span className="ck12-duoscard-s">{card.subtitle}</span>
          </button>
          {/* 用户 2026-12-11：「我关闭不了了，没有设置关闭啊这些按钮」——
              后台卡片原本只能点上来看，没法直接关掉。这里给一个 ✕，
              关掉就等于关那扇窗（会话本身仍留在编队里）。 */}
          <button
            type="button"
            className="ck12-duoscard-x"
            aria-label={`关闭 ${card.title}`}
            title="关闭这扇窗（会话仍保留在编队）"
            data-testid={`cockpit-duo-card-close-${card.id}`}
            onClick={(event) => {
              event.stopPropagation()
              wins.closeWindow(card.id)
            }}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  )
}
