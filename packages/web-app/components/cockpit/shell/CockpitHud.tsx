'use client'

// v21 二轮（原型 cockpit-v21.html · HUD）—— 54px 抬头条：
//
//   [← 经典模式] │ 舱籍 chip(32) │ SCENE pill(居中) │ ▤ tok │ ¥ 消耗 │ ✎ 便签
//
// 纪律：
//   · 读数全部来自真源（chat 遥测 / getCabinUsage / 舱籍）；拿不到就写「未就绪」，
//     绝不把缺失值写成 0。
//   · 右上不再有模型切换与 ♪ ◐ ✦：模型 / 上下文 / 会话 token 明细都在通讯台头部
//     （MODEL / CTX / TOKEN 下拉），消耗完整账在右栏「消耗」；设置从「更多 → 设置」进。
//   · 2026-11-23 用户 #2：上下文百分比读数删除（常被 compact，常温显示价值不大）；
//     上下文明细仍在通讯台头部 CTX 芯片。两枚读数只读：不可点、无所指弹层。
//   · 2026-11-23 用户 #3：最右新增「✎ 便签」—— classic 快速便签的入口（带条数徽标）。
//   · v21 四轮：删掉原型左上的指挥官徽（16 / 指挥官 / CMDR·ID —— 偏高且无信息量，
//     与右侧 32px chip 不齐）；导航只留一枚同高的「经典模式」返回钮。
//   · v22 #7（2026-11-23 用户）：返回钮右边加「⚛ 知识中心」—— classic 的
//     knowledge 搬进全舱（点开是舱内知识窗，不换页、不丢作战现场）。

import { useCallback, useEffect, useRef, useState } from 'react'
import { useBillingCurrency } from '@/lib/billing-currency'
import { formatCost, formatTokenCount } from '@/lib/format'
import { useCockpitEntry } from '../entry/use-cockpit-entry'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useCabinOptional } from '@/components/cabin/cabin-provider'
import { CockpitProjectsPopover } from '../projects/CockpitProjectsPopover'
import { CockpitRepoBinder } from '../projects/CockpitRepoBinder'
import { HudClock } from './HudClock'
import { CockpitSceneBar } from '../chat/CockpitSceneBar'
import { CockpitRightRail } from '../rail/CockpitRightRail'
import { useCabinProjects } from '../projects/use-cabin-projects'
import { CockpitGateEntry } from '../gate/CockpitGateEntry'
import { openCockpitKnowledge } from '../face/CockpitKnowledgeWindow'
import { useCabinUsage } from '../bridge/use-cabin-usage'
import { SCENES } from '../scene/scene-model'
import { cabinAudio } from '@/lib/cabin-audio'
import { toggleCockpitNotes, useCockpitNotesOpen, useQuickNoteCount } from './notes-store'
import { toggleCabinItems, useCabinItems, useCabinItemsOpen } from '../items/items-store'

/** 金额读数拆成「符号进六角、数字进 b」——原型 ¥ 徽 + 1.28。 */
function splitCost(label: string): { unit: string; value: string } {
  const match = label.match(/^(≈)?([¥$])(.+)$/)
  if (!match) return { unit: '¥', value: label }
  return { unit: `${match[1] ?? ''}${match[2]}`, value: match[3] }
}

export function CockpitHud() {
  const { entryCabinId, chat, sceneIndex, travel, split } = useCockpitState()
  const { exitCockpit } = useCockpitEntry()
  const cabinCtx = useCabinOptional()
  const cabinName = cabinCtx?.cabin?.name ?? '作战舱'
  const { usage, stale } = useCabinUsage(entryCabinId)
  const currency = useBillingCurrency()
  const notesOpen = useCockpitNotesOpen()
  const noteCount = useQuickNoteCount()
  const itemsOpen = useCabinItemsOpen()
  const items = useCabinItems(entryCabinId)

  const {
    projects, loading: projectsLoading, error: projectsError, refetch: refetchProjects,
  } = useCabinProjects(entryCabinId)
  const [bindOpen, setBindOpen] = useState(false)
  const closeBinder = useCallback(() => setBindOpen(false), [])

  // 2026-11-19 用户 #5：绑定新项目可能是在对话里让汐音做的 —— 本轮结束时补拉舱籍，
  // 左上角「N 项目」chip / 浮层不用整页刷新就能变。
  const streaming = chat?.streaming ?? false
  const wasStreaming = useRef(false)
  useEffect(() => {
    if (wasStreaming.current && !streaming) refetchProjects()
    wasStreaming.current = streaming
  }, [streaming, refetchProjects])

  /**
   * 2026-12-09 第 21 轮（用户：「SCENE pill 在分屏跟不分屏他的位置会动，跟左边项目绑定重合」）：
   * 之前是一个 flex 行整体居中 —— 分屏时多出「⬡ 编队 N ▾」，整体居中会把 pill 往左推
   * 约 27px，于是和舱籍 chip 挤到一起。现在 `.ck12-hud-center` 只是**零宽锚点**钉在中轴，
   * pill 自己 `left:0 + translateX(-50%)` 居中（位置与分屏无关），按钮靠这里量出的
   * 半个 pill 宽贴在它右外侧。
   */
  const pillRef = useRef<HTMLDivElement | null>(null)
  const centerRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const pill = pillRef.current
    const center = centerRef.current
    if (!pill || !center) return
    let ro: ResizeObserver | null = null
    let observedScn: HTMLElement | null = null
    const apply = () => {
      center.style.setProperty('--ck12-pillhw', `${Math.round(pill.offsetWidth / 2)}px`)
      // v25：HUD 一行里「编队 chip → 要我处理 → 作业坞」依次排开，
      // 后两项要知道编队 chip 实际宽度（分屏才出现、退分屏卸掉后归零）。
      const scn = center.querySelector<HTMLElement>('.ck12-scnbar')
      center.style.setProperty('--ck12-scnw', `${scn ? Math.round(scn.offsetWidth) + 8 : 0}px`)
      if (scn && ro && scn !== observedScn) {
        ro.observe(scn)
        observedScn = scn
      }
    }
    apply()
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(apply)
      ro.observe(pill)
    }
    // 分屏开合的那一帧编队 chip 才挂上 / 卸下 —— 拍两帧再量一次宽度。
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => requestAnimationFrame(apply))
      : 0
    return () => {
      if (raf) cancelAnimationFrame(raf)
      ro?.disconnect()
    }
  }, [split.on])

  // ── 读数（真源，缺值 → 未就绪）────────────────────────────────────────
  // 2026-11-23 用户 #12：右上两枚读数 = **本舱累计**（主对话 + 任务 + 工作流 +
  // 子代理），与右栏「消耗」同一账本（GET /api/cabins/:id/usage 的 grand）。
  // 之前 token 只读主会话账，看起来「没包含下面的任务」。
  const tokenTotal = usage == null ? null : usage.grand.totals.tokens
  const tokenLabel = tokenTotal == null ? '未就绪' : formatTokenCount(tokenTotal)

  const costUsd = usage?.grand.totals.cost.usd ?? null
  const costComplete = usage?.grand.totals.cost.complete ?? true
  const cost = splitCost(costUsd == null ? '—' : formatCost(costUsd, costComplete, currency))
  const costTitle = stale
    ? '本舱累计消耗（主对话 + 任务 + 工作流 + 子代理）· 上次读取失败，显示上次成功值'
    : '本舱累计消耗 · 含任务 / 工作流 / 子代理 · 只读（完整账在右栏 消耗）'

  const scene = SCENES[sceneIndex] ?? SCENES[0]

  return (
    <header className="ck12-hud" data-testid="cockpit-hud">
      {/* 唯一保留的导航入口：回 classic 舱页。高度与舱籍 chip 同为 32px，
          左组（经典 / 舱籍）与右组（SCENE / 三读数）在同一条中线上。 */}
      <button
        type="button"
        className="ck12-hud-classic"
        onClick={() => exitCockpit(entryCabinId)}
        title="返回 classic 模式（作战舱）"
        aria-label="返回 classic 模式（作战舱）"
        data-testid="cockpit-back"
      >
        <span className="ck12-hud-classic-i" aria-hidden="true">←</span>
        <b>经典模式</b>
      </button>

      {/* v22 #7：知识中心（classic Octopus 菜单里的那一项，换皮搬到全舱）。
          与返回钮同高同壳；点开是舱内窗口，作战现场不中断。 */}
      <button
        type="button"
        className="ck12-hud-classic ck12-hud-kc"
        onClick={() => openCockpitKnowledge()}
        title="知识中心 · 星空知识库（全局 wiki · 只读）"
        aria-label="打开知识中心"
        data-testid="cockpit-knowledge"
      >
        <span className="ck12-hud-classic-i" aria-hidden="true">⚛</span>
        <b>知识中心</b>
      </button>

      {/* 2026-11-24 用户：事项 —— 舱内零散小待办（优化 / 修复 / 想法）。
          徽标 = 未决条数（todo + delivered）；点开是舱内事项窗，投递给主对话。 */}
      <button
        type="button"
        className={`ck12-hud-classic ck12-hud-items${itemsOpen ? ' on' : ''}`}
        onClick={() => {
          toggleCabinItems()
          cabinAudio.blip(660, 0.04)
        }}
        title="事项 · 舱内小待办（投递给主对话 · 完成留记录）"
        aria-label="打开事项"
        aria-expanded={itemsOpen}
        aria-haspopup="dialog"
        data-testid="cockpit-items"
      >
        <span className="ck12-hud-classic-i" aria-hidden="true">☑</span>
        <b>事项</b>
        {items.open > 0 && (
          <i className="ck12-itn" data-testid="cockpit-items-badge">
            {items.open > 99 ? '99+' : items.open}
          </i>
        )}
      </button>

      {/* 2026-12-02 用户：时空隧道 —— 放在「绑定项目」左边（不退出本舱就能开
          其他作战舱的主对话）。 */}
      <CockpitGateEntry />

      <CockpitProjectsPopover
        cabinId={entryCabinId}
        cabinName={cabinName}
        projects={projects}
        loading={projectsLoading}
        error={projectsError}
        onRefetch={refetchProjects}
        onBind={() => setBindOpen(true)}
      />

      {/* 2026-12-09 第 17 轮：SCENE·星环 pill 保持自己居中，分屏时的「⬡ 编队 N ▾」
          挂在它**右外侧**（不进 pill 里面 —— 用户：「不是合在一起，是在右边多一个」）。
          外层只负责把 pill 钉在视口中轴，按钮用 relative 贴它的右缘。 */}
      <div className="ck12-hud-center" ref={centerRef}>
        <div
          className="ck12-sceneread"
          role="group"
          aria-label="舱景与当前时间"
          ref={pillRef}
        >
          <span className="ck12-sr-k" aria-hidden="true">SCENE</span>
          <button
            type="button"
            className="ck12-sr-scene"
            onClick={() => travel()}
            title={`当前 ${scene.name} · 点击跃迁到下一幕`}
            data-testid="cockpit-scene-pill"
          >
            <span className="ck12-sr-dot" aria-hidden="true" />
            <b>{scene.name}</b>
          </button>
          <span className="ck12-sr-sep" aria-hidden="true" />
          <HudClock />
        </div>
        <CockpitSceneBar />
        {/* v25（2026-12-11 用户）：**只有分屏时**右栏才让位 —— 「✉ 要我处理」与
            「▦ 作业坞」跟编队 chip 排成一行，编队 chip 右边缘 → 要我处理 → 作业坞。
            不分屏时右栏照旧站在右侧（CockpitShell 里渲染 rail 形态），这里不重复。 */}
        {split.on && <CockpitRightRail mode="hud" />}
      </div>

      {/* pill 是绝对定位（与底部通讯停靠 pill 同一条视口中轴），
          用弹性占位把右侧三读数钉回右缘。 */}
      <span className="ck12-hud-sp" aria-hidden="true" />

      <span
        className="ck12-hudcur is-tok"
        title={tokenTotal == null ? '本舱累计 token · 未就绪（主对话 / 任务 / 工作流 / 子代理）' : `本舱累计 ${tokenTotal.toLocaleString()} tokens · 含任务 / 工作流 / 子代理 · 明细在右栏 消耗`}
        data-testid="ck12-rig-tokens"
      >
        <span className="ck12-hudcur-i" aria-hidden="true">▤</span>
        <b>{tokenLabel}</b>
      </span>

      <span className="ck12-hudcur is-cost" title={costTitle} data-testid="ck12-rig-cost">
        <span className="ck12-hudcur-i" aria-hidden="true">{cost.unit}</span>
        <b>{cost.value}</b>
      </span>

      <button
        type="button"
        className={`ck12-hudcur is-notes${notesOpen ? ' on' : ''}`}
        aria-expanded={notesOpen}
        aria-haspopup="dialog"
        title="便签 · 快速记事（本地自动保存）"
        data-testid="cockpit-notes-btn"
        onClick={() => {
          toggleCockpitNotes()
          cabinAudio.blip(660, 0.04)
        }}
      >
        <span className="ck12-hudcur-i" aria-hidden="true">✎</span>
        <b>便签</b>
        {noteCount > 0 && (
          <i className="ck12-nbadge" data-testid="cockpit-notes-badge">
            {noteCount > 99 ? '99+' : noteCount}
          </i>
        )}
      </button>

      <CockpitRepoBinder
        open={bindOpen}
        cabinId={entryCabinId}
        cabinName={cabinName}
        cabinPath={entryCabinId === cabinCtx?.cabin?.id ? cabinCtx?.cabin?.path ?? null : null}
        projects={projects}
        onClose={closeBinder}
        onSaved={() => { refetchProjects() }}
      />
    </header>
  )
}
