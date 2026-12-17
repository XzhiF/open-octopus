// v25（2026-12-11 用户定案 A）· 左舷这一位是谁。
//
// 用户口径：「不分屏时，一个角色展示，然后激活不同的窗口切换」。
//
// v27（2026-12-17 事项 #11）：改为**按窗口绑定**取人，不再按当前下标重算 ——
//   每扇浮窗创建时由 CockpitStateProvider 领一位空闲船员（青柠 / 紫苑；第 3 扇起汐音），
//   关闭某扇窗不会把别的窗的下标挪动、换人；
//   主通讯台（comms / 'main'）→ 汐音。
// 缺省（老窗口对象无 crew / 单测夹具）回落旧的按位次规则，保证兼容。
//
// 分屏时左舷固定汐音：那三格的爱由 CockpitCrewTiles 各管各的，左舷不再是「主视角」。

import { useActiveWin } from '../chat/active-win'
import { useCockpitState } from '../state/CockpitStateProvider'
import { CREW_BY_SLOT, crewOfWin, type CrewId } from './crew-roster'

/** 主通讯台的窗 id（与 split-layout 的 SPLIT_MAIN_ID 同值；这里不引它，避免循环依赖）。 */
const MAIN_WIN_ID = 'main'

export function useActiveCrew(): CrewId {
  const { wins, split, duo, chatWindow } = useCockpitState()
  const active = useActiveWin()

  if (split.on) return CREW_BY_SLOT[0]!
  const crewAt = (winId: string | null | undefined): CrewId | null => {
    if (!winId || winId === MAIN_WIN_ID) return null
    const at = wins.windows.findIndex((win) => win.id === winId)
    const win = at >= 0 ? wins.windows[at] : null
    if (win?.crew) return win.crew
    // 兼容：老窗口对象没有绑定 crew → 沿用旧的按位次规则（位 0 是主通讯台）。
    return at >= 0 ? CREW_BY_SLOT[at + 1] ?? CREW_BY_SLOT[0]! : null
  }
  if (active != null && active !== MAIN_WIN_ID) {
    return crewAt(active) ?? CREW_BY_SLOT[0]!
  }
  if (chatWindow.open && !chatWindow.mini && !chatWindow.docked) return CREW_BY_SLOT[0]!
  // 2026-12-16 用户：主对话收起后焦点常停在 null / 'main'，此时该按屏上剩下的那扇
  // 窗取人（例如只剩青柠那扇 → 青柠，不能退成汐音）。并排时以右栏（当前窗）为先。
  const pane = [duo.panes.right, duo.panes.left]
    .find((id): id is string => !!id && id !== MAIN_WIN_ID)
  if (!pane) return CREW_BY_SLOT[0]!
  return crewAt(pane) ?? CREW_BY_SLOT[0]!
}
