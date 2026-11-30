'use client'

// 2026-11-30 用户：编队 chat 窗的最大化 / 还原。
//
// 与主通讯台同一口径（geometry.cockpitMaxRect）：最大化时把窗推到视口满幅，
// 同时交给 onRaise 抬 z —— 「都最大化时，最后操作的那个在最上层」。
// 还原回到最大化前的几何；最大化期间跟随视口 resize。

import { useCallback, useEffect, useRef, useState } from 'react'
import { cockpitMaxRect, type Viewport } from './geometry'
import { setWindowMaxed } from './max-windows'
import type { CockpitRect, CockpitWindowsApi } from '../state/cockpit-state'
function viewportSize(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight }
}

export interface WindowMaximize {
  maxed: boolean
  toggleMax: () => void
}

export function useWindowMaximize(
  winId: string,
  wins: CockpitWindowsApi,
  currentRect: CockpitRect,
  onRaise: () => void,
  /** 窗口此刻是否可见（最小化的窗 display:none）—— 不可见时不让右栏白让位。 */
  active = true,
): WindowMaximize {
  const [maxed, setMaxed] = useState(false)
  const restoreRef = useRef<CockpitRect | null>(null)

  const toggleMax = useCallback(() => {
    if (!maxed) {
      // 用 prop 而不是 ref：拖拽后同一帧点最大化时，prop 是最近一次 render 的
      // 几何，还原点不会晚一拍。
      restoreRef.current = currentRect
      setMaxed(true)
      wins.patchWindowRect(winId, cockpitMaxRect(viewportSize()))
    } else {
      const back = restoreRef.current
      restoreRef.current = null
      setMaxed(false)
      if (back) wins.patchWindowRect(winId, back)
    }
    // 最大化 / 还原都算一次「操作」—— 把窗压到其它窗之上。
    onRaise()
  }, [maxed, currentRect, winId, wins, onRaise])

  useEffect(() => {
    if (!maxed) return
    const onResize = () => wins.patchWindowRect(winId, cockpitMaxRect(viewportSize()))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [maxed, winId, wins])

  // 2026-11-30 用户：最大化期间右栏（inbox / 下指令）让到浮窗下面。
  useEffect(() => {
    setWindowMaxed(`win:${winId}`, maxed && active)
    return () => setWindowMaxed(`win:${winId}`, false)
  }, [winId, maxed, active])

  return { maxed, toggleMax }
}
