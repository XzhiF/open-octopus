'use client'

// 2026-11-30 用户：提交一条会话改名。
//
// 服务端（PUT /api/agent/sessions/:id）只写标题并同步编队台账（origin=user）；
// 这里负责：退出编辑态 → 即时改窗头（乐观）→ 重拉会话列表 / 编队 → 回执。
// 失败时也重拉一次，把乐观改过的窗头拉回服务端真值。

import { useCallback } from 'react'
import { toast } from 'sonner'
import * as agentApi from '@/lib/agent/api'
import { useCockpitFleet } from '../fleet/CockpitFleetProvider'
import { useCockpitState } from '../state/CockpitStateProvider'

export function useSessionRename(refreshSessions?: () => Promise<void> | void) {
  const { wins } = useCockpitState()
  const { refetch: refetchFleet } = useCockpitFleet()

  return useCallback(
    async (sessionId: string, winId: string | null, current: string, next: string) => {
      wins.cancelRename()
      const title = String(next ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
      if (!title || title === current) return
      if (winId) wins.renameWindow(winId, title)
      try {
        await agentApi.updateSession(sessionId, { title })
        await Promise.resolve(refreshSessions?.())
        refetchFleet()
        toast.success(`已改名 · ${title}`)
      } catch {
        toast.error('改名失败 —— 名称没有保存')
        await Promise.resolve(refreshSessions?.())
        refetchFleet()
      }
    },
    [wins, refetchFleet, refreshSessions],
  )
}
