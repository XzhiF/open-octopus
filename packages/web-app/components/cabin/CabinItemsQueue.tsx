'use client'

// classic 舱事项排队条（2026-12-02）：主对话在跑时，投递先候着 ——
// 贴在输入行上方；本轮收口后自动送达（与全舱 ⏳ 排队条同一份出队逻辑）。

import { useMemo } from 'react'
import type { CockpitChatApi } from '@/components/cockpit/state/cockpit-state'
import { cancelDeliveryQueue, useItemDeliveryQueue } from '@/components/cockpit/items/items-store'
import { useItemsQueueAutoDrain } from '@/components/cockpit/items/use-item-delivery'

export function CabinItemsQueue({ cabinId, chat }: {
  cabinId: string
  chat: CockpitChatApi | null
}) {
  const all = useItemDeliveryQueue()
  const mine = useMemo(() => all.filter((entry) => entry.cabinId === cabinId), [all, cabinId])
  useItemsQueueAutoDrain(cabinId, chat)

  if (mine.length === 0) return null
  const chips = Array.from(new Set(mine.flatMap((entry) => entry.labels)))

  return (
    <div
      className="absolute bottom-[92px] left-1/2 z-30 flex max-w-[min(600px,82%)] -translate-x-1/2 items-center gap-2 rounded-full border border-pop-amber/30 bg-pop-paper/95 px-3 py-1 text-[10px] text-pop-dim shadow-pop backdrop-blur"
      role="status"
      aria-live="polite"
      data-testid="cabin-items-queue"
    >
      <span className="truncate">
        <b className="font-semibold text-pop-amber">⏳ 排队 {mine.length}</b>
        {' · '}事项 {chips.join(' ')} · 主对话当前一轮结束后自动送达
      </span>
      <button
        type="button"
        title="撤回本舱所有排队投递"
        onClick={() => cancelDeliveryQueue()}
        className="shrink-0 rounded px-1.5 py-px text-[9.5px] text-pop-amber transition-colors hover:bg-pop-amber/10"
      >
        撤回
      </button>
    </div>
  )
}
