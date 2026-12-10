'use client'

// v22-split · 顶部 SCENE 条（2026-12-09 第 10 轮用户口径）
//
// 用户原话：「分屏模式时。左侧编队，隐藏，然后变成一个编队条 到 上面中间 SCENE XX ..
// 有右侧，点击可以向下展开像之前左侧一样的列表，这样分屏时的整体宽度可以增加」
//
// 做法：分屏时左编队栏整条收起（.ck12-rail 隐藏），坞区左边界从 railw+12 提前到 12；
// 编队换到这条 SCENE 条上。点 ▾ → 把**同一个** CockpitFleetRail 抬成顶部居中浮层
// （CockpitFleetRail 自己读 split.on + sceneOpen 切 class，不复制第二份列表）。

import { useEffect } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCockpitFleet } from '../fleet/CockpitFleetProvider'

export function CockpitSceneBar() {
  const { split, sceneOpen, setSceneOpen } = useCockpitState()
  const { rows } = useCockpitFleet()

  // 退出分屏 / 换版式时把浮层收掉，避免浮层留在屏幕上。
  useEffect(() => {
    if (!split.on && sceneOpen) setSceneOpen(false)
  }, [split.on, sceneOpen, setSceneOpen])

  useEffect(() => {
    if (!sceneOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSceneOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sceneOpen, setSceneOpen])

  if (!split.on) return null
  const count = rows.length

  return (
    <>
      <div className={`ck12-scenebar${sceneOpen ? ' is-open' : ''}`} data-testid="cockpit-scene-bar">
        <span className="ck12-scenebar-m" aria-hidden="true">⬡</span>
        <span className="ck12-scenebar-t">
          SCENE <b>{String(split.slots.length).padStart(2, '0')}</b>
          <i aria-hidden="true">·</i>编队 <b>{count}</b>
        </span>
        <button
          type="button"
          className="ck12-scenebar-btn"
          aria-expanded={sceneOpen}
          aria-controls="ck12-scene-pop"
          title={sceneOpen ? '收起编队列表' : '展开编队列表（与左侧同一份）'}
          data-testid="cockpit-scene-toggle"
          onClick={() => setSceneOpen(!sceneOpen)}
        >
          ▾
        </button>
      </div>
    </>
  )
}
