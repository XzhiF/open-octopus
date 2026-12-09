'use client'

// v22-split：坞区尺寸的共享订阅。
//
// 坞要跟着三件事变：视口 resize、左编队开合（抽屉 / 图标栏断点）、WINDOWS 条
// 起落（它会因为条上 chip 增多而变高）。三者都用 ResizeObserver 盯住，变了就
// 重算一次 readSplitFrame() 并广播 —— 窗和坞条读同一份，绝不各算各的。

import { useEffect, useSyncExternalStore } from 'react'
import { readSplitFrame, type SplitFrame } from './split-layout'

const WATCHED = ['.ck12-rail', '.ck12-rightrail', '.ck12-winbar'] as const

let cached: SplitFrame = readSplitFrame()
const listeners = new Set<() => void>()
const observed = new WeakSet<Element>()
let watcher: ResizeObserver | null = null

function sameFrame(a: SplitFrame, b: SplitFrame): boolean {
  return a.frame.x === b.frame.x && a.frame.y === b.frame.y
    && a.frame.w === b.frame.w && a.frame.h === b.frame.h
}

/** 重算并广播（尺寸没变就静默，避免每帧重渲染）。 */
export function refreshSplitFrame(): SplitFrame {
  const next = readSplitFrame()
  if (!sameFrame(next, cached)) {
    cached = next
    for (const listener of listeners) listener()
  }
  return cached
}

/** 补挂新出现的宿主元素（左栏在断点切换时会重挂 DOM）。 */
function ensureObserved(): void {
  if (typeof window === 'undefined' || !watcher) return
  for (const selector of WATCHED) {
    const el = document.querySelector(selector)
    if (el && !observed.has(el)) {
      observed.add(el)
      watcher.observe(el)
    }
  }
}

function ensureWatching(): void {
  if (typeof window === 'undefined') return
  if (!watcher) {
    watcher = new ResizeObserver(() => {
      ensureObserved()
      refreshSplitFrame()
    })
    window.addEventListener('resize', () => refreshSplitFrame())
  }
  ensureObserved()
  refreshSplitFrame()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const getSnapshot = (): SplitFrame => cached
const getServerSnapshot = (): SplitFrame => cached

/** 坞区（frame / 坞条 / 内容区）。任何用到分屏几何的组件都从这里读。 */
export function useSplitFrame(): SplitFrame {
  useEffect(() => {
    ensureWatching()
  }, [])
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
