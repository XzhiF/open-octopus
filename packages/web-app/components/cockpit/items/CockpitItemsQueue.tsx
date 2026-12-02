'use client'

// 事项投递排队条（2026-11-24 用户）：主对话在跑时，投递先候着 ——
// 贴在通讯台输入行上方；当前一轮收口后自动送达（与原型 ⏳ 排队 条一一对应）。
//
// 出队逻辑在 useItemsQueueAutoDrain（classic 排队条共用同一份）；这里只管皮肤。

import { useMemo } from 'react'
import { useCockpitState } from '../state/CockpitStateProvider'
import { cancelDeliveryQueue, useItemDeliveryQueue } from './items-store'
import { useItemsQueueAutoDrain } from './use-item-delivery'

export function CockpitItemsQueue() {
  const { entryCabinId, chat } = useCockpitState()
  const all = useItemDeliveryQueue()
  const mine = useMemo(
    () => all.filter((entry) => entry.cabinId === entryCabinId),
    [all, entryCabinId],
  )
  useItemsQueueAutoDrain(entryCabinId, chat)

  if (mine.length === 0) return null
  const chips = Array.from(new Set(mine.flatMap((entry) => entry.labels)))

  return (
    <div className="ck12-items-queue" data-testid="cockpit-items-queue" role="status" aria-live="polite">
      <span className="qi">
        <b>⏳ 排队 {mine.length}</b>
        {' · '}事项 {chips.join(' ')} · 主对话当前一轮结束后自动送达
      </span>
      <span className="sp" />
      <button
        type="button"
        onClick={() => cancelDeliveryQueue()}
        title="撤回本舱所有排队投递"
      >
        撤回
      </button>
    </div>
  )
}
