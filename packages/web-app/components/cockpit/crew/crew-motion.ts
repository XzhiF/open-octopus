// 船员动作轮播的纯逻辑（CockpitCrew 左舷立绘与分屏瓦片共用）。
//
// 规则与 v22.1 左舷一致：
//   · waiting（待办）：alert 主拍隔拍 + 其余 12 支洗牌袋穿插；
//   · working（作业）：working 主拍隔拍 + 其余 12 支洗牌袋穿插；
//   · chat（回复中）：thinking / typing / working 三支洗牌袋轮换；
//   · ambient（待命）：13 支全量洗牌袋，一轮内每支必出现一次。
// 分屏瓦片额外有「刚回完」的收尾动作（cheer / smile / wink 里随机一支）。

import type { MoodKey } from '@/components/cabin/cockpit'
import {
  nextFromBag,
  type ClipBag,
  type CrewClipTable,
  type PoseKey,
} from './pose-model'

export type CrewRotateMode = 'ambient' | 'waiting' | 'working' | 'chat'

const DONE_POSES: readonly PoseKey[] = ['cheer', 'smile', 'wink']

/** 收尾动作候选（去重：汐音的 cheer 落到 smile 片段，会与 smile 重合）。 */
export function doneClips(table: CrewClipTable): number[] {
  const out: number[] = []
  for (const pose of DONE_POSES) {
    for (const idx of table.variantsOf(pose)) {
      if (!out.includes(idx)) out.push(idx)
    }
  }
  return out
}

/** 随机挑一支收尾动作；尽量不与当前片段重复。 */
export function pickDoneClip(
  table: CrewClipTable,
  current: number | null,
  rnd: () => number = Math.random,
): number {
  const all = doneClips(table)
  const pool = current !== null && all.length > 1 ? all.filter((idx) => idx !== current) : all
  const pick = pool[Math.min(pool.length - 1, Math.floor(rnd() * pool.length))]
  return pick ?? table.poseClip('cheer')
}

/** 下一次换段延迟（毫秒）。首拍按 mode 收紧，瓦片首拍可再加 stagger 错峰。 */
export function rotationDelay(
  mode: CrewRotateMode,
  first: boolean,
  rnd: () => number = Math.random,
  staggerMs = 0,
): number {
  const base = mode === 'waiting'
    ? first ? 4200 + rnd() * 1800 : 5200 + rnd() * 2600
    : mode === 'working'
      ? first ? 5000 + rnd() * 2000 : 6500 + rnd() * 3000
      : mode === 'chat'
        ? first ? 2400 + rnd() * 1600 : 3800 + rnd() * 2200
        : first ? 3500 + rnd() * 2500 : 5500 + rnd() * 3000
  return first ? base + staggerMs : base
}

export interface RotationBags {
  ambient: ClipBag
  waiting: ClipBag
  working: ClipBag
  chat: ClipBag
}

export interface DrawRotationInput {
  mode: CrewRotateMode
  table: CrewClipTable
  bags: RotationBags
  /** 主拍隔拍标记（waiting / working 共用各自的 ref 形状）。 */
  waitingMain: { current: boolean }
  workingMain: { current: boolean }
  current: number | null
  rnd?: () => number
}

/** 抽下一支片段并推进对应袋子 / 主拍标记。 */
export function drawRotationClip(input: DrawRotationInput): number {
  const { mode, table, bags, current } = input
  const rnd = input.rnd ?? Math.random
  const draw = (bag: ClipBag, candidates: readonly number[]) =>
    nextFromBag(bag, candidates, current, rnd)

  if (mode === 'waiting') {
    if (input.waitingMain.current) {
      input.waitingMain.current = false
      return table.poseClip('alert')
    }
    input.waitingMain.current = true
    return draw(bags.waiting, table.waitingOthers)
  }
  if (mode === 'working') {
    if (input.workingMain.current) {
      input.workingMain.current = false
      return table.poseClip('working')
    }
    input.workingMain.current = true
    return draw(bags.working, table.workingOthers)
  }
  if (mode === 'chat') return draw(bags.chat, table.chat)
  return draw(bags.ambient, table.ambient)
}

/** 状态 → 轮播模式（与左舷 rotateMode 等价；瓦片按各自会话 streaming + 舱面 mood）。 */
export function crewRotateMode(input: {
  streaming: boolean
  mood: MoodKey
}): CrewRotateMode {
  if (input.streaming) return 'chat'
  if (input.mood === 'alert') return 'waiting'
  if (input.mood === 'working') return 'working'
  return 'ambient'
}
