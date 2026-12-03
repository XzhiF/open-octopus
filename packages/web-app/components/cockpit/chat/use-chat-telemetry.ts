'use client'

// S5 owns this file —— telemetry 上报的防环阀。
//
// ChatPane 每次渲染都会重建一组 handler（setModel / stop…）。如果直接把它们
// 放进上报 effect 的依赖里，`reportChat` 写进 Provider → Provider 重渲染 →
// ChatPane 重渲染 → handler 换了新引用 → 再上报 …… 就是一个无限渲染环。
//
// 这里只把**每次渲染都稳定**的 `api` 对象当依赖：ChatPane 用 useMemo 按真实值
// 组装它，值不变时引用不变；回调本身放 ref，永远调用最新的一份，不参与 deps。
//
// 2026-12-03：再加一道浅比较闸。即使上游某个依赖意外换了引用，只要字段值都
// 没变就不上报 —— 消费者（reportChat / setChatApi / setTelemetry）都是无条件
// setState，多报一次就可能把整棵树推进「Maximum update depth exceeded」。

import { useEffect, useRef } from 'react'
import type { CockpitChatApi } from '../state/cockpit-state'

function shallowEqual(a: CockpitChatApi, b: CockpitChatApi): boolean {
  if (a === b) return true
  const ka = Object.keys(a) as Array<keyof CockpitChatApi>
  const kb = Object.keys(b) as Array<keyof CockpitChatApi>
  if (ka.length !== kb.length) return false
  for (const key of ka) {
    if (!Object.is(a[key], b[key])) return false
  }
  return true
}

export function useChatTelemetry(
  api: CockpitChatApi,
  onTelemetry?: (api: CockpitChatApi | null) => void,
) {
  const callbackRef = useRef(onTelemetry)
  const lastReportedRef = useRef<CockpitChatApi | null>(null)

  // 先刷新回调（同一 commit 内比下面的上报 effect 更早执行）。
  useEffect(() => {
    callbackRef.current = onTelemetry
  })

  useEffect(() => {
    const prev = lastReportedRef.current
    if (prev && shallowEqual(prev, api)) return
    lastReportedRef.current = api
    callbackRef.current?.(api)
  }, [api])

  // 卸载 = 会话接不上了：回 null，舰桥回到「未就绪」，不留下过期读数。
  useEffect(() => () => {
    lastReportedRef.current = null
    callbackRef.current?.(null)
  }, [])
}
