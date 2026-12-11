// v25（2026-12-11 用户定案 A）· 船员名册：按**格位**轮值，不依赖作业数据。
//
// 口径演进（用户原话）：
//   · 「三人同屏幕常驻，可能放不下。可能单人轮换，再加事件触发替换……最多 3 人同舱」
//   · 「不分屏时，一个角色展示，然后激活不同的窗口切换」
//   · 追问「哪扇窗配哪位船员」→ 用户选 **A：按窗的位置轮值**
//       —— 第 1 格汐音、第 2 格青柠、第 3 格紫苑、第 4 格不上人。
//
// 为什么按格位而不是按作业类型 / 项目：生产 `fleet-model` 里**没有「谁是哪位船员」**
// 这个维度（只有 agent_running 布尔）。按格位是最小实现（零数据模型改动）、
// 且完全确定 —— 同一块屏幕每次见到的人一样，不随作业类型漂移。
// 将来要按作业语义分人，只换 `crewOfSlot` 一个函数即可（调用点不用动）。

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
