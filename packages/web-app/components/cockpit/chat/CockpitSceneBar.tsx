'use client'

// v22-split · HUD 里的「⬡ 编队 N ▾」（2026-12-09 第 10 轮起，第 14/17 轮改位置与内容）
//
// 用户口径演进：
//  第 10 轮「分屏时左侧编队隐藏，变成上面一条 SCENE，点开向下展开像之前左侧一样的列表」
//  第 14 轮「这个位置错了，放他上面计时的在右边」「点击不需要改变整体布局，从那位置往下展开」
//  第 17 轮「下拉应该就是非分屏模式时左边的这个展示下来」「SCENE 05 这个不需要」
//
// 所以：按钮只剩「⬡ 编队 N ▾」，贴在 SCENE·星环 pill 里计时器右边；
// 展开的面板里跑的就是**左栏那个 CockpitFleetRail 本身**（pop 模式），不是简版列表。

import { useEffect, useRef } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCockpitFleet } from '../fleet/CockpitFleetProvider'
import { CockpitFleetRail } from '../rail/CockpitFleetRail'

export function CockpitSceneBar() {
  const { split, sceneOpen, setSceneOpen } = useCockpitState()
  const { rows } = useCockpitFleet()
  const rootRef = useRef<HTMLSpanElement | null>(null)

  // 退出分屏就把面板收掉
  useEffect(() => {
    if (!split.on && sceneOpen) setSceneOpen(false)
  }, [split.on, sceneOpen, setSceneOpen])

  // Esc 关 / 点外面关（面板里的点击不算外面）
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

  return (
    <span className="ck12-scnbar" ref={rootRef} data-testid="cockpit-scene-bar">
      <button
        type="button"
        className={`ck12-scnbar-btn${sceneOpen ? ' is-open' : ''}`}
        aria-expanded={sceneOpen}
        aria-haspopup="dialog"
        title={sceneOpen ? '收起编队' : '展开编队（分屏时左栏收起，列表从这里下来）'}
        data-testid="cockpit-scene-toggle"
        onClick={() => setSceneOpen(!sceneOpen)}
      >
        <span className="ck12-scnbar-m" aria-hidden="true">⬡</span>
        <span className="ck12-scnbar-t">编队 <b>{rows.length}</b></span>
        <span className="ck12-scnbar-v" aria-hidden="true">▾</span>
      </button>

      {sceneOpen && (
        <div
          className="ck12-scnbar-pop"
          role="dialog"
          aria-label="编队"
          data-testid="cockpit-scene-pop"
          // 面板里是左栏本体：点会话行 / 新会话 / 列表任何地方都会动坞区，点完就收起。
          // 2026-12-09 第 19 轮修：原来是 **onClickCapture** —— 捕获阶段先 setSceneOpen(false)
          // 把面板整个卸载掉，行自己的 onClick（开窗 / 看详情）就再也不会执行，
          // 用户看到的正是「点了一点反应没有」。改成冒泡阶段的 onClick：行的处理器先跑，
          // 面板随后收起。
          onClick={(event) => {
            const hit = event.target as HTMLElement
            if (hit.closest('[data-testid^="cockpit-rail-chat-"], [data-testid="cockpit-fleet-new"], .ck12-raillist')) {
              setSceneOpen(false)
            }
          }}
        >
          <CockpitFleetRail pop />
        </div>
      )}
    </span>
  )
}
