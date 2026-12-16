// v25（2026-12-11 用户定案 A）· 左舷这一位是谁。
//
// 用户口径：「不分屏时，一个角色展示，然后激活不同的窗口切换」＋「A：按窗的位置轮值」。
//
// 位次与分屏格位对齐（`crew-roster.ts` 的 CREW_BY_SLOT）：
//   主通讯台（comms / 'main'）→ 汐音
//   第 1 扇浮窗            → 青柠
//   第 2 扇浮窗            → 紫苑
//   第 3 扇起               → 回汐音（「最多 3 人同舱」，多出来的窗不再增加人）
//
// 分屏时左舷固定汐音：那三格的爱由 CockpitCrewTiles 各管各的，左舷不再是「主视角」。

import { useActiveWin } from '../chat/active-win'
import { useCockpitState } from '../state/CockpitStateProvider'
import { CREW_BY_SLOT, type CrewId } from './crew-roster'

/** 主通讯台的窗 id（与 split-layout 的 SPLIT_MAIN_ID 同值；这里不引它，避免循环依赖）。 */
const MAIN_WIN_ID = 'main'

export function useActiveCrew(): CrewId {
  const { wins, split, duo, chatWindow } = useCockpitState()
  const active = useActiveWin()

  if (split.on) return 'xiyin'
  if (active != null && active !== MAIN_WIN_ID) {
    const at = wins.windows.findIndex((win) => win.id === active)
    if (at < 0) return CREW_BY_SLOT[0]!
    // 浮窗从「位 1」起算（位 0 是主通讯台）。
    return CREW_BY_SLOT[at + 1] ?? CREW_BY_SLOT[0]!
  }
  if (chatWindow.open && !chatWindow.mini && !chatWindow.docked) return CREW_BY_SLOT[0]!
  // 2026-12-16 用户：主对话收起后焦点常停在 null / 'main'，此时该按屏上剩下的那扇
  // 窗取人（例如只剩青柠那扇 → 青柠，不能退成汐音）。并排时以右栏（当前窗）为先。
  const pane = [duo.panes.right, duo.panes.left]
    .find((id): id is string => !!id && id !== MAIN_WIN_ID)
  if (!pane) return CREW_BY_SLOT[0]!
  const at = wins.windows.findIndex((win) => win.id === pane)
  if (at < 0) return CREW_BY_SLOT[0]!
  return CREW_BY_SLOT[at + 1] ?? CREW_BY_SLOT[0]!
}
