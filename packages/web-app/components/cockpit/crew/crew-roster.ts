// v25（2026-12-11 用户定案 A）· 船员名册。
//
// 口径演进（用户原话）：
//   · 「三人同屏幕常驻，可能放不下。可能单人轮换，再加事件触发替换……最多 3 人同舱」
//   · 「不分屏时，一个角色展示，然后激活不同的窗口切换」
//   · 追问「哪扇窗配哪位船员」→ 用户选 **A：按窗的位置轮值**
//       —— 第 1 格汐音、第 2 格青柠、第 3 格紫苑、第 4 格不上人。
//   · v27（2026-12-17 事项 #11）修正：按「当前下标」轮值会导致关窗后后面窗的人漂移，
//     改为**开窗时绑定、关窗时释放**（pickFloatingCrew / crewOfWin / crewOfWindowId）——
//     每扇浮窗创建时领一位空闲船员写进 CockpitPopWin.crew；关窗不影响别的窗；
//     第 3 扇起池空回落汐音。CREW_BY_SLOT / crewOfSlot 仅作未绑定场景的回落规则。

import xiyinIdle from '../../../../../docs/cabin-design/assets/v22/07-idle.webm'
import qingningIdle from '../../../../../docs/cabin-design/crew/motion/qingning-idle.webm'
import ziyuanIdle from '../../../../../docs/cabin-design/crew/motion/ziyuan-idle.webm'
import xiyinStill from '../../../../../docs/cabin-design/crew/xiyin-idle.png'
import qingningStill from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-idle.png'
import ziyuanStill from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-idle.png'

export type CrewId = 'xiyin' | 'qingning' | 'ziyuan'

export interface CrewMember {
  id: CrewId
  /** 显示名（瓦片角标 / 左舷台词标签）。 */
  name: string
  /** 主色（角标文字、左舷光圈取色）。 */
  color: string
  /** 常驻待命片段（瓦片里循环这一支）。 */
  idle: string
  /** 静帧兜底（视频起不来 / 省电模式）。 */
  still: string
}

export const CREW: Record<CrewId, CrewMember> = {
  xiyin: { id: 'xiyin', name: '汐音', color: '#2EE6D6', idle: xiyinIdle, still: xiyinStill },
  qingning: { id: 'qingning', name: '青柠', color: '#7EE787', idle: qingningIdle, still: qingningStill },
  ziyuan: { id: 'ziyuan', name: '紫苑', color: '#D2A8FF', idle: ziyuanIdle, still: ziyuanStill },
}

/** 格位 → 船员（0 基）。第 4 格（索引 3，卡片堆 / 特殊格）与之后都不上人。 */
export const CREW_BY_SLOT: readonly CrewId[] = ['xiyin', 'qingning', 'ziyuan']

/** 这一格该谁上；`null` = 这格不上角色。 */
export function crewOfSlot(index: number): CrewId | null {
  return CREW_BY_SLOT[index] ?? null
}

// ── v27（2026-12-17 用户 · 事项 #11）：「窗口绑定船员，关窗释放，不再按下标重排」 ──
// 旧口径按窗的**当前下标**取人：关掉第 1 扇浮窗，第 2 扇下标前移 → 紫苑变青柠。
// 现在每扇浮窗在创建时领一位空闲船员（写进 CockpitPopWin.crew），关闭只归还自己；
// 汐音固定归主通讯台。第 3 扇及之后浮窗无空闲时回落汐音（用户确认的溢出规则）。

/** 浮窗可领的船员池（汐音留给主通讯台）。 */
export const FLOATING_CREWS: readonly CrewId[] = ['qingning', 'ziyuan']

/** 新开一扇浮窗该领谁：池里第一个未被占用的；池空（第 3 扇起）回落汐音。 */
export function pickFloatingCrew(taken: readonly (CrewId | null | undefined)[]): CrewId {
  const used = new Set(taken.filter((id): id is CrewId => !!id))
  return FLOATING_CREWS.find((id) => !used.has(id)) ?? CREW_BY_SLOT[0]!
}

/** 一扇窗绑定的船员（老数据 / 未绑 → 汐音）。 */
export function crewOfWin(win: { crew?: CrewId } | null | undefined): CrewId {
  return win?.crew ?? CREW_BY_SLOT[0]!
}

/** 按窗口 id 取该窗绑定船员；主通讯台 / 未知窗口 → 汐音。 */
export function crewOfWindowId(
  windows: readonly { id: string; crew?: CrewId }[],
  winId: string | null | undefined,
): CrewId {
  if (!winId || winId === 'main') return CREW_BY_SLOT[0]!
  return crewOfWin(windows.find((win) => win.id === winId))
}
