// 青柠 / 紫苑的动作表（v25 · 2026-12-11 用户定案 A：完整接动作库）。
//
// 为什么单独一个文件：`pose-model.ts` 那 13 支是汐音 v22 的**资产真源**（手写下标、
// 手写 POSE_CLIP 里 cheer→smile / sleep→idle 这类回落），青柠/紫苑的 13 支结构不同
// （pose 集合不同、多了 bow/wave、没有 sleep），硬塞进同一张常量表会互相污染索引语义。
// 这里用**同一个 13 位槽序**给它们排位，让所有「按下标轮播」的逻辑原样通用：
//
//   槽 0  wink      槽 7  ready
//   槽 1  thinking  槽 8  smile
//   槽 2  command   槽 9  （汐音是第二支 thinking 变体位）
//   槽 3  alert     槽 10 typing
//   槽 4  concerned 槽 11 （汐音是第二支 wink 变体位）
//   槽 5  （汐音是第二支 command 变体位）
//   槽 6  idle      槽 12 working
//
// 汐音那三个「变体位」（5 / 9 / 11）青柠紫苑没有同 pose 的第二支，就把它们让给
// cheer / bow / wave —— 语义上正好是「额外的表达动作」，不占任何原有 pose 的变体表。

import type { Clip } from './pose-model'

import qnTyping from '../../../../../docs/cabin-design/crew/motion/qingning-typing.webm'
import qnThinking from '../../../../../docs/cabin-design/crew/motion/qingning-thinking.webm'
import qnCommand from '../../../../../docs/cabin-design/crew/motion/qingning-command.webm'
import qnAlert from '../../../../../docs/cabin-design/crew/motion/qingning-alert.webm'
import qnConcerned from '../../../../../docs/cabin-design/crew/motion/qingning-concerned.webm'
import qnCheer from '../../../../../docs/cabin-design/crew/motion/qingning-cheer.webm'
import qnIdle from '../../../../../docs/cabin-design/crew/motion/qingning-idle.webm'
import qnReady from '../../../../../docs/cabin-design/crew/motion/qingning-ready.webm'
import qnSmile from '../../../../../docs/cabin-design/crew/motion/qingning-smile.webm'
import qnBow from '../../../../../docs/cabin-design/crew/motion/qingning-bow.webm'
import qnWink from '../../../../../docs/cabin-design/crew/motion/qingning-wink.webm'
import qnWave from '../../../../../docs/cabin-design/crew/motion/qingning-wave.webm'
import qnWorking from '../../../../../docs/cabin-design/crew/motion/qingning-working.webm'

import qnTypingT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-typing.png'
import qnThinkingT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-thinking.png'
import qnCommandT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-command.png'
import qnAlertT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-alert.png'
import qnConcernedT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-concerned.png'
import qnCheerT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-cheer.png'
import qnIdleT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-idle.png'
import qnReadyT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-ready.png'
import qnSmileT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-smile.png'
import qnBowT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-bow.png'
import qnWinkT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-wink.png'
import qnWaveT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-wave.png'
import qnWorkingT from '../../../../../docs/cabin-design/crew/motion/thumbs/qingning-working.png'

import zyTyping from '../../../../../docs/cabin-design/crew/motion/ziyuan-typing.webm'
import zyThinking from '../../../../../docs/cabin-design/crew/motion/ziyuan-thinking.webm'
import zyCommand from '../../../../../docs/cabin-design/crew/motion/ziyuan-command.webm'
import zyAlert from '../../../../../docs/cabin-design/crew/motion/ziyuan-alert.webm'
import zyConcerned from '../../../../../docs/cabin-design/crew/motion/ziyuan-concerned.webm'
import zyCheer from '../../../../../docs/cabin-design/crew/motion/ziyuan-cheer.webm'
import zyIdle from '../../../../../docs/cabin-design/crew/motion/ziyuan-idle.webm'
import zyReady from '../../../../../docs/cabin-design/crew/motion/ziyuan-ready.webm'
import zySmile from '../../../../../docs/cabin-design/crew/motion/ziyuan-smile.webm'
import zyBow from '../../../../../docs/cabin-design/crew/motion/ziyuan-bow.webm'
import zyWink from '../../../../../docs/cabin-design/crew/motion/ziyuan-wink.webm'
import zyWave from '../../../../../docs/cabin-design/crew/motion/ziyuan-wave.webm'
import zyWorking from '../../../../../docs/cabin-design/crew/motion/ziyuan-working.webm'

import zyTypingT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-typing.png'
import zyThinkingT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-thinking.png'
import zyCommandT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-command.png'
import zyAlertT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-alert.png'
import zyConcernedT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-concerned.png'
import zyCheerT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-cheer.png'
import zyIdleT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-idle.png'
import zyReadyT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-ready.png'
import zySmileT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-smile.png'
import zyBowT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-bow.png'
import zyWinkT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-wink.png'
import zyWaveT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-wave.png'
import zyWorkingT from '../../../../../docs/cabin-design/crew/motion/thumbs/ziyuan-working.png'

/** 槽序 → pose（青柠 / 紫苑共用；见文件头说明）。 */
const SLOT_POSES = [
  'wink', 'thinking', 'command', 'alert', 'concerned', 'cheer',
  'idle', 'ready', 'smile', 'bow', 'typing', 'wave', 'working',
] as const

const QINGNING_SRC = [
  qnWink, qnThinking, qnCommand, qnAlert, qnConcerned, qnCheer,
  qnIdle, qnReady, qnSmile, qnBow, qnTyping, qnWave, qnWorking,
]
const QINGNING_THUMB = [
  qnWinkT, qnThinkingT, qnCommandT, qnAlertT, qnConcernedT, qnCheerT,
  qnIdleT, qnReadyT, qnSmileT, qnBowT, qnTypingT, qnWaveT, qnWorkingT,
]
const ZIYUAN_SRC = [
  zyWink, zyThinking, zyCommand, zyAlert, zyConcerned, zyCheer,
  zyIdle, zyReady, zySmile, zyBow, zyTyping, zyWave, zyWorking,
]
const ZIYUAN_THUMB = [
  zyWinkT, zyThinkingT, zyCommandT, zyAlertT, zyConcernedT, zyCheerT,
  zyIdleT, zyReadyT, zySmileT, zyBowT, zyTypingT, zyWaveT, zyWorkingT,
]

function build(src: readonly string[], thumb: readonly string[]): readonly Clip[] {
  return SLOT_POSES.map((pose, i) => ({
    no: i + 1,
    pose,
    batch: '新' as const,
    src: src[i]!,
    thumb: thumb[i]!,
  }))
}

export const QINGNING_CLIPS: readonly Clip[] = build(QINGNING_SRC, QINGNING_THUMB)
export const ZIYUAN_CLIPS: readonly Clip[] = build(ZIYUAN_SRC, ZIYUAN_THUMB)
