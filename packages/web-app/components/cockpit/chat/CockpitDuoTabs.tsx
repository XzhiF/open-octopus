'use client'

// v25-duo（2026-12-11 用户改版）：右栏顶部的「后台 tab 条」。
//
// 用户原话：「这个后台我觉得这样显示不太对，因为我你在一个浮窗这里看到我不明白当前
// 激活的这个窗口啊，它的像是模型这些信息都看不到的，所以我希望这个后台是上面就是
// 最右边这个窗啊，有这个多后台的切换。如果我开了多个不止一个，就假如说我开了三个
// 会话，那我有当前还有另外两个，我是通过 tab 形式能看到吗？这个跟原型差不多，但是
// 它下一行的话就是他这个窗口在正常之前的这个窗口的一个 header，大概是这样的设计。」
//
// 所以右栏结构从「几张卡片压在窗顶上」改成：
//     ┌───────────────────────────┐
//     │ tab  tab  tab             │  ← 本组件（一行，可横向滚）
//     ├───────────────────────────┤
//     │ ☰ 标题 · 模型 · ✕ ⇄ ⋯     │  ← 窗口自己的 header，原封不动（原先看不清的
//     ├───────────────────────────┤     模型/按钮信息全在这一行）
//     │ 消息流…                    │
//     └───────────────────────────┘
//
// 关键点：
//   · tab 列表 = 右栏当前那扇 + 全部后台，**当前那扇排第一**（点谁谁上来，其余顺序不动）；
//   · tab 只负责切换（整块是按钮，无 ✕；关窗在窗头）；
//   · 隧道窗（`gate:g1`）和本地编队窗（`w3`）混在同一个列表里 —— duo 的 id 本来就是
//     字符串，只是这里渲染时要去两套 store 分别找标题；
//   · tab 条向上凸在右栏窗顶之外（DUO_TAB_H），不占右栏高度，左右两栏严格等高。

import { useEffect, useMemo, useState } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCockpitThreads } from './use-cockpit-threads'
import { DUO_TAB_H, duoRectOf, duoTabOrder, duoTabRect } from './duo-layout'
import { defaultConsoleRect } from './open-fleet-window'
import { useGateWins } from '../gate/gate-store'
import { useGateCabins } from '../gate/gate-cabins'
import { GATE_SLOT_PREFIX } from './split-layout'
import { setActiveWin } from './active-win'

interface TabItem {
  id: string
  title: string
  accent: string
}

export function CockpitDuoTabs() {
  const { duo, wins, split } = useCockpitState()
  const { byKey } = useCockpitThreads()
  const gates = useGateWins()
  const { cabins } = useGateCabins()

  /* tab 条几何：贴右栏顶端（右栏窗自己从 DUO_TAB_H 之下开始）。 */
  const [rect, setRect] = useState<{ x: number; y: number; w: number } | null>(null)
  useEffect(() => {
    if (!duo.on || split.on) { setRect(null); return }
    const measure = () => {
      const base = defaultConsoleRect()
      const pane = base && duo.withWin ? duoRectOf(base, duo.panes, duo.withWin) : null
      if (!pane) { setRect(null); return }
      const bar = duoTabRect(pane)
      setRect({ x: bar.x, y: bar.y, w: bar.w })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [duo.on, duo.panes, duo.withWin, split.on, duo.order.length])

  const tabs = useMemo<TabItem[]>(() => {
    // 主对话收起时左栏本身就被一扇非主对话占着（panes.left），它不该再占右栏的 tab；
    // 右栏只剩一扇时（比如总共两扇，左一右一）就不出 tab 条。
    const leftWin = duo.mainVisible ? null : duo.panes.left
    return duoTabOrder(duo.order).filter((id) => id !== leftWin).map((id) => {
      // ── 隧道窗 ──
      if (id.startsWith(GATE_SLOT_PREFIX)) {
        const gateId = id.slice(GATE_SLOT_PREFIX.length)
        const gate = gates.find((g) => g.id === gateId)
        const info = gate ? cabins.find((c) => c.cabin.id === gate.cabinId) : null
        return {
          id,
          title: info?.cabin.name ?? (gate ? '通道' : '（已关闭）'),
          accent: info?.color ?? 'var(--ck12-sky)',
        }
      }
      // ── 本地编队窗 ──
      const win = wins.windows.find((w) => w.id === id)
      const thread = win?.threadKey ? byKey.get(win.threadKey) : null
      return {
        id,
        title: win?.title || thread?.title || '新会话',
        accent: thread?.accent ?? 'var(--ck12-sky)',
      }
    })
  }, [duo.order, duo.mainVisible, duo.panes.left, wins.windows, byKey, gates, cabins])

  // 只有一扇窗时没什么可切 —— 不出现。
  if (!duo.on || split.on || !rect || tabs.length < 2) return null

  return (
    <div
      className="ck12-duotabs"
      data-testid="cockpit-duo-tabs"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: DUO_TAB_H }}
      role="tablist"
      aria-label={`右栏 ${tabs.length} 扇 · 点 tab 切换`}
    >
      {tabs.map((tab) => {
        const active = tab.id === duo.withWin
        return (
          // tab 本身就是整块按钮：整片可点、指针一直是小手；不带 ✕（关窗在窗头）。
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`ck12-duotab${active ? ' is-active' : ''}`}
            style={{ ['--waccent' as string]: tab.accent }}
            data-testid={`cockpit-duo-tab-${tab.id}`}
            title={`${tab.title}${active ? ' · 当前' : ' · 点这张换到右栏'}`}
            // 切 tab 同时把激活窗指到它 —— 左舷角色/焦点环跟着走（不用再点窗内正文）。
            onClick={() => {
              setActiveWin(tab.id)
              if (!active) duo.swap(tab.id)
            }}
          >
            <i className="ck12-duotab-dot" aria-hidden="true" />
            <span className="ck12-duotab-t">{tab.title}</span>
          </button>
        )
      })}
    </div>
  )
}
