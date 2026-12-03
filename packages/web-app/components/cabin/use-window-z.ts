'use client'

import { useCallback, useEffect, useState } from 'react'
import { nextZAbove } from './z-order'

/** treewin 一族原先的 CSS z-index：至少保持这个数，别掉到 dossier(201) 下面。 */
const TREEWIN_BASE_Z = 202

/**
 * 浮窗共享 z 栈：打开 / 可见即取号，pointerdown 再抬层 —— 谁最后动谁在上。
 *
 * 主 chat / 时空隧道 / 模块窗早就在用 nextZ；本 hook 给 .ck12-treewin 这一族
 * （事项 / 便签 / 目录 / 变更 / 知识中心 / 活动）补上同一套，否则它们被钉在
 * CSS 的 z-index:202，主 chat 抬过 202 后就再压不回来了（2026-12-03 用户）。
 */
export function useFloatingZ(open = true): { z: number; raise: () => void } {
  const [z, setZ] = useState(() => nextZAbove(TREEWIN_BASE_Z))
  const raise = useCallback(() => setZ(nextZAbove(TREEWIN_BASE_Z)), [])
  // 组件常驻、关闭只 return null 时，重新打开要重新取号（不是挂载时的旧号）。
  useEffect(() => {
    if (open) raise()
  }, [open, raise])
  return { z, raise }
}
