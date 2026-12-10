'use client'

// v22-split · 顶部 SCENE 条（2026-12-09 第 10 轮用户口径，第 14 轮改位置）
//
// 用户第 10 轮：「分屏模式时。左侧编队，隐藏，然后变成一个编队条 到 上面中间 SCENE XX ..
// 有右侧，点击可以向下展开像之前左侧一样的列表，这样分屏时的整体宽度可以增加」
//
// 用户第 14 轮纠偏：
//   · 「这个位置错了，放他上面计时的在右边」→ 不再单独占一条（top:45 会白吃 27px 高度），
//     挪进 HUD 那一行、贴在计时器右边（由 CockpitHud 内联渲染）。
//   · 「点击这个，其实整体的布局动画都不需要变，他就从他的位置往下展开，可以正常的点击」
//     → 下拉面板就是自己下面的 popover，**不动左栏、不动坞区几何**（以前把左栏搬成
//     fixed 浮层，视觉上一整块在飞）。

import { useEffect, useRef, useState } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCockpitFleet } from '../fleet/CockpitFleetProvider'
import { useCockpitThreads } from './use-cockpit-threads'
import { fleetStageOf, fleetStatusOf } from '../fleet/fleet-model'
import { openFleetChat } from './open-fleet-window'
import { openNewSessionWindow } from './open-fleet-window'

const STAGE_GLYPH: Record<string, string> = {
  run: '⚡', wait: '❗', blocked: '💦', queue: '💤', done: '✅', archived: '▤',
}

export function CockpitSceneBar() {
  const { split, sceneOpen, setSceneOpen, wins, threads: threadApi, chatWindow } = useCockpitState()
  const { rows } = useCockpitFleet()
  const { byKey } = useCockpitThreads()
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const [hover, setHover] = useState<string | null>(null)

  // 退出分屏就把面板收掉
  useEffect(() => {
    if (!split.on && sceneOpen) setSceneOpen(false)
  }, [split.on, sceneOpen, setSceneOpen])

  // Esc 关 / 点外面关
  useEffect(() => {
    if (!sceneOpen) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSceneOpen(false) }
    const onClick = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setSceneOpen(false)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onClick, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onClick, true)
    }
  }, [sceneOpen, setSceneOpen])

  if (!split.on) return null

  const openChat = (key: string, sessionId: string | null) => {
    openFleetChat(wins, threadApi, key, chatWindow, sessionId)
    setSceneOpen(false)
  }

  return (
    <span className="ck12-scnbar" ref={rootRef} data-testid="cockpit-scene-bar">
      <button
        type="button"
        className={`ck12-scnbar-btn${sceneOpen ? ' is-open' : ''}`}
        aria-expanded={sceneOpen}
        aria-haspopup="dialog"
        title={sceneOpen ? '收起编队列表' : '展开编队列表（分屏时左栏收起，列表从这里进）'}
        data-testid="cockpit-scene-toggle"
        onClick={() => setSceneOpen(!sceneOpen)}
      >
        <span className="ck12-scnbar-m" aria-hidden="true">⬡</span>
        <span className="ck12-scnbar-t">
          SCENE <b>{String(split.slots.length).padStart(2, '0')}</b>
        </span>
        <i className="ck12-scnbar-c" aria-hidden="true">编队 <b>{rows.length}</b></i>
        <span className="ck12-scnbar-v" aria-hidden="true">▾</span>
      </button>

      {sceneOpen && (
        <div className="ck12-scnbar-pop" role="dialog" aria-label="编队列表" data-testid="cockpit-scene-pop">
          <div className="ck12-scnbar-pop-h">
            <span>编队 <b>{rows.length}</b></span>
            <button
              type="button"
              className="ck12-scnbar-new"
              data-testid="cockpit-scene-new"
              onClick={() => { openNewSessionWindow(wins, chatWindow); setSceneOpen(false) }}
            >
              新会话
            </button>
          </div>
          <div className="ck12-scnbar-list" role="listbox" aria-label="编队会话">
            {rows.map((row) => {
              const thread = byKey.get(row.key)
              const stage = fleetStageOf(row)
              const status = fleetStatusOf(row)
              const title = thread?.title ?? row.key
              const short = thread?.short ?? title
              const unread = threadApi.unread[row.key] ?? 0
              return (
                <div
                  key={row.key}
                  className={`ck12-scnbar-row is-${status}${hover === row.key ? ' is-hover' : ''}`}
                  role="option"
                  tabIndex={0}
                  data-testid={`cockpit-scene-row-${row.key}`}
                  title={`${title}${thread?.identity ? ` · ${thread.identity}` : ''} · 点行进对话`}
                  onMouseEnter={() => setHover(row.key)}
                  onMouseLeave={() => setHover(null)}
                  onClick={() => openChat(row.key, thread?.sessionId ?? null)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openChat(row.key, thread?.sessionId ?? null) }
                  }}
                >
                  <span className="ck12-scnbar-g" aria-hidden="true">{STAGE_GLYPH[stage] ?? '◌'}</span>
                  <span className="ck12-scnbar-row-t">{short}</span>
                  {thread?.identity && <span className="ck12-scnbar-row-i">{thread.identity}</span>}
                  {unread > 0 && <i className="ck12-scnbar-un">{unread > 9 ? '9+' : unread}</i>}
                </div>
              )
            })}
            {rows.length === 0 && <div className="ck12-scnbar-empty">这条舱还没有编队</div>}
          </div>
        </div>
      )}
    </span>
  )
}
