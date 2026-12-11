'use client'

// v25（2026-12-11 用户定案 A）· 分屏瓦片右上角的船员。
//
// 口径：原型 docs/cabin-design/cockpit-v25.html 的 `.wactor`
//   · 每格右上角一位，半透明压在工作内容之上（不吃点击）；
//   · 位置第 1/2/3 格 = 汐音 / 青柠 / 紫苑，**第 4 格不上人**（那格是卡片堆 / 特殊格）；
//   · 只在分屏时出现；不分屏时左舷立绘那一位由 CockpitCrew 负责。
//
// 为什么挂在 CockpitSplitDock 而不是每扇窗里：格几何（splitRects）已经在那里算好了，
// 这里只画一层 pointer-events:none 的装饰层 —— 窗组件完全不用知道船员的存在，
// 换位 / 换版式 / 单格放映时跟格子一起走。

import { useMemo } from 'react'
import { CREW, crewOfSlot, type CrewId } from './crew-roster'

export interface CockpitCrewTileProps {
  crew: CrewId
  /** 这一格的盒子（与 splitRects 同一份几何）。 */
  x: number
  y: number
  w: number
  h: number
  /** 单格放映时唯一那位稍微亮一点。 */
  solo?: boolean
}

/** 半透明值：原型 --alpha .58；放映时提到 .72（那格没有别的窗抢注意力）。 */
const ALPHA_DEFAULT = 0.58
const ALPHA_SOLO = 0.72
/** 角色高度 = 格高的 34%，夹在 140–300px（原型 clamp(140px, 34%, 300px)）。 */
const HEIGHT_MIN = 140
const HEIGHT_MAX = 300

export function CockpitCrewTile({ crew, x, y, w, h, solo }: CockpitCrewTileProps) {
  const member = CREW[crew]
  const height = Math.round(Math.min(HEIGHT_MAX, Math.max(HEIGHT_MIN, h * 0.34)))
  // 窄格（4 列 / 小屏）按宽度再收一档，避免角色横着盖住窗头按钮
  const capped = Math.round(Math.min(height, Math.max(HEIGHT_MIN, w * 0.5)))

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
      data-testid={`cockpit-crew-tile-${crew}`}
      aria-hidden="true"
    >
      <video src={member.idle} muted loop autoPlay playsInline preload="metadata" />
      <img src={member.still} alt="" />
      <span className="ck12-wactor-name" style={{ color: member.color }}>{member.name}</span>
    </div>
  )
}

export interface CockpitCrewTilesProps {
  /** 坞里按格序的宿主 id（`split.slots`），只用来数格子。 */
  count: number
  rects: Array<{ x: number; y: number; w: number; h: number }>
}

/** 整层：格 1/2/3 各一位，第 4 格起不渲染。 */
export function CockpitCrewTiles({ count, rects }: CockpitCrewTilesProps) {
  const tiles = []
  for (let i = 0; i < Math.min(count, 3); i++) {
    const crew = crewOfSlot(i)
    const rect = rects[i]
    if (!crew || !rect) continue
    tiles.push(<CockpitCrewTile key={crew} crew={crew} {...rect} />)
  }
  return <div className="ck12-crewtiles" data-testid="cockpit-crew-tiles">{tiles}</div>
}
