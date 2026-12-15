'use client'

// v21（design 31 §3.4.7）· 舱景层：三幕桥景 + crossfade + 视差。
//
//   · 首屏固定第一幕（舰桥·日落）；跃迁（travel）切下一幕，0.9s 淡入淡出。
//   · 图片一律先 fetch 成 blob URL（scene-blob.ts）—— 桌面端直连 <img> 的
//     图片加载管线实测要 ~15s 才回响应，切幕会卡在「文字变了图没变」。
//   · 空闲时预取下一幕（单张 ~3MB，移动端不预取）。
//   · 指针视差 ±12/8px，prefers-reduced-motion 关闭。
//   · 星流/跃迁环由 CockpitStarfield 订阅 fx.jumpNonce 负责，本层不重复画。
//   · 场景色罩（grade）与颗粒（grain）逐字照原型，压住照片亮度、统一暗色调。
//
// 卸载/换幕的旧图保留一个过渡槽，1s 后移除，避免淡出被截断。

import { useEffect, useRef, useState } from 'react'
import { SCENES } from './scene-model'
import { sceneMediaUrl } from './scene-blob'
import { useCockpitState } from '../state/CockpitStateProvider'

const FADE_MS = 900

export function CockpitScene() {
  const { sceneIndex } = useCockpitState()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [idx, setIdx] = useState(0)
  const [prev, setPrev] = useState<number | null>(null)
  const [urls, setUrls] = useState<Record<number, string>>({})

  const remember = (index: number, url: string) => {
    setUrls((cur) => (cur[index] === url ? cur : { ...cur, [index]: url }))
  }

  // 切幕：等目标图解码完成再翻面，避免淡入到一半闪白。
  useEffect(() => {
    if (sceneIndex === idx) return
    const scene = SCENES[sceneIndex]
    if (!scene) return
    let alive = true
    const commit = () => {
      if (!alive) return
      setPrev(idx)
      setIdx(sceneIndex)
    }
    void sceneMediaUrl(scene.file).then((url) => {
      if (!alive) return
      remember(sceneIndex, url)
      const img = new Image()
      img.src = url
      if (typeof img.decode === 'function') img.decode().then(commit).catch(commit)
      else { img.onload = commit; img.onerror = commit }
    })
    return () => { alive = false }
  }, [sceneIndex, idx])

  // 淡出槽在过渡结束后移除。
  useEffect(() => {
    if (prev === null) return
    const timer = window.setTimeout(() => setPrev(null), FADE_MS + 120)
    return () => window.clearTimeout(timer)
  }, [prev])

  // 当前幕 blob 立即取；空闲时预取下一幕（跳过后台标签页 / 移动端）。
  useEffect(() => {
    let alive = true
    const load = (index: number) => {
      const scene = SCENES[index]
      if (!scene) return
      void sceneMediaUrl(scene.file).then((url) => {
        if (alive) remember(index, url)
      })
    }
    load(sceneIndex)
    if (typeof window === 'undefined') return () => { alive = false }
    if (window.matchMedia('(max-width: 900px)').matches) return () => { alive = false }
    const nextIndex = (sceneIndex + 1) % SCENES.length
    const run = () => load(nextIndex)
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
    if (ric) {
      const id = ric(run, { timeout: 4000 })
      const cancel = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
      return () => { alive = false; if (cancel) cancel(id) }
    }
    const timer = window.setTimeout(run, 2500)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [sceneIndex])

  // 指针视差（原型 pointermove ±12/8）。
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof window === 'undefined') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const onMove = (event: PointerEvent) => {
      const dx = (event.clientX / window.innerWidth - 0.5) * -12
      const dy = (event.clientY / window.innerHeight - 0.5) * -8
      el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => window.removeEventListener('pointermove', onMove)
  }, [])

  const srcOf = (index: number) => urls[index] ?? SCENES[index]!.file

  return (
    <div className="ck12-scene" ref={rootRef} aria-hidden="true" data-testid="cockpit-scene">
      {prev !== null && (
        <img
          className="ck12-scene-img"
          data-scene="out"
          src={srcOf(prev)}
          alt=""
          draggable={false}
          decoding="async"
        />
      )}
      <img
        key={idx}
        className="ck12-scene-img"
        data-scene="in"
        src={srcOf(idx)}
        alt=""
        draggable={false}
        decoding="async"
      />
      <div className="ck12-grade" />
      <div className="ck12-grain" />
    </div>
  )
}
