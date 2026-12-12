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

import { useEffect, useMemo, useState } from 'react'
import { CREW, crewOfSlot, type CrewId } from './crew-roster'
import { clipMediaUrl } from './clip-blob'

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

export function CockpitCrewTile({ crew, x, y, w, h, solo }: CockpitCrewTileProps) {
  const member = CREW[crew]
  /**
   * 走 blob URL，别直接把素材路径塞给 <video>。
   *
   * `clip-blob.ts` 头注释记的现场：同一支 webm，fetch 0.3s，但 `<video src>` 走
   * Chromium 媒体 HTTP 管线要 ~18s 才 readyState 4 —— 桌面端上视频层长期停在
   * opacity:0，人就「没了」。分屏瓦片原来正是直接塞路径：实测 three tiles 里
   * 汐音那格截图亮像素 0%、青柠 7%，用户「我看截图没有」就是这么来的。
   * 主人物（CockpitPoseSprite）早走 blob 所以一直正常。
   */
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let dead = false
    setSrc(null)
    void clipMediaUrl(member.idle).then((url) => { if (!dead) setSrc(url) })
    return () => { dead = true }
  }, [member.idle])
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
      data-testid={`cockpit-crew-tile-${crew}`}
      aria-hidden="true"
    >
      {src && <video src={src} muted loop autoPlay playsInline preload="auto" />}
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
