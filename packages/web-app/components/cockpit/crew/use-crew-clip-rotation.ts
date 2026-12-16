'use client'

// 船员片段轮播 hook：左舷 CockpitCrew 与分屏瓦片共用一份定时器 / 洗牌袋状态。
//
// 换船员（resetKey / table 变化）时清空袋子并先播该表出场片段；mode 为 null
// 或 reduced-motion 时清掉当前片段（退回调用方的姿态首选片段）。

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { createClipBag, type CrewClipTable } from './pose-model'
import {
  drawRotationClip, rotationDelay, type CrewRotateMode, type RotationBags,
} from './crew-motion'

export interface CrewClipRotationOptions {
  table: CrewClipTable
  mode: CrewRotateMode | null
  /** prefers-reduced-motion：不轮播。 */
  reduce: boolean
  /** 变化 = 换船员：重置洗牌袋并先播该表 entry。 */
  resetKey?: string | number
  /** 首拍额外错峰（毫秒，分屏三块瓦片错开）。 */
  staggerMs?: number
  /** 每次换片段的回调（旁白等）。 */
  onRotate?: (clip: number) => void
}

export function useCrewClipRotation({
  table,
  mode,
  reduce,
  resetKey,
  staggerMs = 0,
  onRotate,
}: CrewClipRotationOptions): {
  clip: number | null
  setClip: Dispatch<SetStateAction<number | null>>
} {
  const [clip, setClip] = useState<number | null>(null)
  const clipRef = useRef<number | null>(null)
  useEffect(() => { clipRef.current = clip }, [clip])

  const bagsRef = useRef<RotationBags>({
    ambient: createClipBag(),
    waiting: createClipBag(),
    working: createClipBag(),
    chat: createClipBag(),
  })
  const waitingMainRef = useRef(false)
  const workingMainRef = useRef(false)
  const onRotateRef = useRef(onRotate)
  useEffect(() => { onRotateRef.current = onRotate })

  // 换船员：清袋子 + 播该表出场片段。
  useEffect(() => {
    bagsRef.current = {
      ambient: createClipBag(),
      waiting: createClipBag(),
      working: createClipBag(),
      chat: createClipBag(),
    }
    waitingMainRef.current = false
    workingMainRef.current = false
    clipRef.current = table.entry
    setClip(table.entry)
  }, [resetKey, table])

  useEffect(() => {
    if (reduce || mode === null) {
      clipRef.current = null
      setClip(null)
      return
    }
    let first = true
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      const delay = rotationDelay(mode, first, Math.random, first ? staggerMs : 0)
      first = false
      timer = setTimeout(() => {
        const next = drawRotationClip({
          mode,
          table,
          bags: bagsRef.current,
          waitingMain: waitingMainRef,
          workingMain: workingMainRef,
          current: clipRef.current,
        })
        clipRef.current = next
        setClip(next)
        onRotateRef.current?.(next)
        schedule()
      }, delay)
    }
    schedule()
    return () => clearTimeout(timer)
  }, [reduce, mode, table, staggerMs])

  return { clip, setClip }
}
