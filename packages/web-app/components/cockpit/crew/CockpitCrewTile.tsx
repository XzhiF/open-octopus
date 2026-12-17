'use client'

// v25（2026-12-11 用户定案 A）· 分屏瓦片右上角的船员。
//
// 口径：原型 docs/cabin-design/cockpit-v25.html 的 `.wactor`
//   · 每格右上角一位，半透明压在工作内容之上（不吃点击）；
//   · 位置第 1/2/3 格 = 汐音 / 青柠 / 紫苑，**第 4 格不上人**（那格是卡片堆 / 特殊格）；
//   · 只在分屏时出现；不分屏时左舷立绘那一位由 CockpitCrew 负责。
//
// 动作：与左舷 CockpitCrew 共用同一套轮播逻辑（useCrewClipRotation）——
//   · 本格会话回复中 → thinking / typing / working 洗牌袋轮换，回完播收尾动作；
//   · 舱面 mood alert / working → 主拍隔拍 + 其余 12 支穿插；
//   · 其余 → 13 支全量洗牌袋（一轮内每支都出现）。
//
// 为什么挂在 CockpitSplitDock 而不是每扇窗里：格几何（splitRects）已经在那里算好了，
// 这里只画一层 pointer-events:none 的装饰层 —— 窗组件完全不用知道船员的存在，
// 换位 / 换版式 / 单格放映时跟格子一起走。

import { useEffect, useMemo, useRef } from 'react'
import type { MoodKey } from '@/components/cabin/cockpit'
import { CREW, crewOfSlot, crewOfWin, type CrewId } from './crew-roster'
import { CREW_CLIPS } from './pose-model'
import { crewRotateMode, pickDoneClip } from './crew-motion'
import { useCrewClipRotation } from './use-crew-clip-rotation'
import { usePrefersReducedMotion } from './use-prefers-reduced-motion'
import { CockpitPoseSprite } from './CockpitPoseSprite'
import { useWinStreaming } from '../chat/win-streaming'

export interface CockpitCrewTileProps {
  crew: CrewId
  /** 这一格的盒子（与 splitRects 同一份几何）。 */
  x: number
  y: number
  w: number
  h: number
  /** 单格放映时唯一那位稍微亮一点。 */
  solo?: boolean
  /** 格位下标（0 起）—— 首拍错峰用。 */
  slotIndex?: number
  /** 这一格对应的窗口 id（split.slots[i]）；'main' = 主通讯台。 */
  winId?: string | null
  /** 主通讯台的 streaming（其余窗口由 win-streaming store 上报）。 */
  mainStreaming?: boolean
  /** 舱面派生 mood（与左舷 CockpitCrew 同一真相）。 */
  mood?: MoodKey
}

/**
 * 不透明度：原型 `--alpha .58` 实测太淡 —— 4 列格（~390px）里人物只有 130×195，
 * 再叠 mask 渐隐，截图像素统计里亮像素只有 0~7%（基本看不见）。用户 2026-12-11：
 * 「前 3 窗口里会展示不同角色的，这个我看截图没有」。
 *
 * 0.84 之后看得见了，但用户又提「文字跟角色重合时，确保文字看得清晰」——
 * 现在整层走 `mix-blend-mode: screen`（暗部穿透，见 v25-crew.css），所以
 * 这里从 0.84 降到 0.62（2026-12-11 用户定案：0.72 仍偏实，再降一档）：
 * 亮部在 screen 下依旧实，但叠在正文上整体更轻。
 */
const ALPHA_DEFAULT = 0.62
const ALPHA_SOLO = 0.82
/** 角色高度 = 格高的 34%，夹在 140–300px（原型 clamp(140px, 34%, 300px)）。 */
const HEIGHT_MIN = 140
const HEIGHT_MAX = 300
const MAIN_WIN_ID = 'main'

export function CockpitCrewTile({
  crew, x, y, w, h, solo,
  slotIndex = 0, winId = null, mainStreaming = false, mood = 'idle',
}: CockpitCrewTileProps) {
  const member = CREW[crew]
  const table = CREW_CLIPS[crew]
  const reduce = usePrefersReducedMotion()
  const otherStreaming = useWinStreaming(winId && winId !== MAIN_WIN_ID ? winId : null)
  const streaming = winId === MAIN_WIN_ID ? mainStreaming : otherStreaming
  const mode = crewRotateMode({ streaming, mood })

  const { clip, setClip } = useCrewClipRotation({
    table,
    mode,
    reduce,
    resetKey: crew,
    staggerMs: slotIndex * 1500,
  })

  // 刚回完：播一支收尾动作；下一次轮播至少要 3.5s 之后，自然接管。
  const prevStream = useRef(streaming)
  useEffect(() => {
    const was = prevStream.current
    prevStream.current = streaming
    if (was && !streaming) setClip((cur) => pickDoneClip(table, cur))
  }, [streaming, table, setClip])

  const safeClip = clip !== null && Number.isInteger(clip) && clip >= 0 && clip < table.clips.length
    ? clip
    : null
  // 回复中不让出场 / 待命片段漏进聊天期（与左舷 CockpitCrew 的 chatClip 同一规则）。
  const clipIndex = mode === 'chat'
    ? (safeClip !== null && table.chat.includes(safeClip) ? safeClip : table.poseClip('typing'))
    : (safeClip ?? table.entry)
  const item = table.clips[clipIndex] ?? table.clips[table.entry]!

  const height = Math.round(Math.min(HEIGHT_MAX, Math.max(HEIGHT_MIN, h * 0.36)))
  // 窄格（4 列 / 小屏）按宽度再收一档，避免角色横着盖住窗头按钮。
  // 0.5 → 0.64：4 列格 390px 宽下 195 → 250 高，人物才认得出来（130 → 166 宽）。
  const capped = Math.round(Math.min(height, Math.max(HEIGHT_MIN, w * 0.64)))

  const style = useMemo(() => ({
    left: x + w - capped * (2 / 3) - 5,
    top: y + 42,
    height: capped,
    width: Math.round(capped * (2 / 3)),
    opacity: solo ? ALPHA_SOLO : ALPHA_DEFAULT,
  }), [x, y, w, capped, solo])

  return (
    <div
      className="ck12-wactor"
      style={style}
      data-crew={crew}
      data-mode={mode}
      data-clip={clipIndex}
      data-clip-no={item.no}
      data-testid={`cockpit-crew-tile-${crew}`}
      aria-hidden="true"
    >
      {reduce ? (
        <img className="ck12-wactor-still" src={item.thumb} alt="" />
      ) : (
        <CockpitPoseSprite
          pose={item.pose}
          clip={clipIndex}
          reduce={false}
          clips={table.clips}
          announce={false}
          entrance={false}
          alt={member.name}
        />
      )}
      <span className="ck12-wactor-name" style={{ color: member.color }}>{member.name}</span>
    </div>
  )
}

export interface CockpitCrewTilesProps {
  /** 坞里按格序的宿主 id（`split.slots`），只用来数格子。 */
  count: number
  rects: Array<{ x: number; y: number; w: number; h: number }>
  /** 格位 → 窗口 id（split.slots，与 rects 同下标）。 */
  slots?: readonly string[]
  /**
   * v27（2026-12-17 事项 #11）：已开窗口（带绑定船员）。有它时按窗口绑定的船员出人 ——
   * 关掉一格 / 换位不再把后面格子的人重排；未命中（老数据 / 单测夹具）回落按格位。
   */
  windows?: readonly { id: string; crew?: CrewId }[]
  /** 主通讯台 streaming（瓦片按自己格子的窗口取状态）。 */
  mainStreaming?: boolean
  /** 舱面派生 mood（同一份派发到三位）。 */
  mood?: MoodKey
}

/** 整层：格 1/2/3 各一位，第 4 格起不渲染。 */
export function CockpitCrewTiles({
  count, rects, slots = [], windows = [], mainStreaming = false, mood = 'idle',
}: CockpitCrewTilesProps) {
  const tiles = []
  for (let i = 0; i < Math.min(count, 3); i++) {
    const winId = slots[i] ?? null
    const bound = winId && winId !== 'main'
      ? windows.find((win) => win.id === winId)
      : null
    // 绑定优先；'main' 固定汐音；未绑定回落旧格位规则。
    const crew = winId === 'main'
      ? crewOfSlot(0)
      : (bound?.crew ? crewOfWin(bound) : crewOfSlot(i))
    const rect = rects[i]
    if (!crew || !rect) continue
    tiles.push(
      <CockpitCrewTile
        // 溢出规则下第 3 格也可能是汐音（与主台同人）—— key 不能用 crew 单独拼。
        key={`${winId ?? i}-${crew}`}
        crew={crew}
        slotIndex={i}
        winId={winId}
        mainStreaming={mainStreaming}
        mood={mood}
        {...rect}
      />,
    )
  }
  return <div className="ck12-crewtiles" data-testid="cockpit-crew-tiles">{tiles}</div>
}
