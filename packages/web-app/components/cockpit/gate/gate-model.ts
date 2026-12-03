// 时空隧道（design 37 · 2026-12-01 用户）—— 纯模型。
//
// 一个「异地作战舱」在 HUD / 星门选择器 / 通道窗三处出现，状态文案必须同源：
// 服务端 CabinView 已经派生好 attention 与 health（K3），这里只做展示映射，
// 不再猜「哪个舱有活」。所有函数无 React / 无 DOM，便于单测。

import type {
  CabinAttentionItem, CabinStatus, CabinView,
} from '@octopus/shared'
import type { CabinDetail } from '@/lib/cabin-api'

/** 原型 cockpit-v22 · 同时最多 4 扇通道窗（生产仍是独立窗之外的独立上限）。 */
export const GATE_LIMIT = 4

/** 汇报标注三档（原型 .gmark .gm-tag）。 */
export const GATE_MARKS = ['编队汇报', '任务汇报', '问询'] as const
export type GateMark = (typeof GATE_MARKS)[number]

/** 视觉状态：与原型 .gst / .gm-st / .gt-state 的 class 一一对应。 */
export type GateState = 'run' | 'review' | 'wait' | 'blocked' | 'idle'

/** 跨舱正在流式的会话读数（`/agent/sessions/running` 按 cabin_id 归拢，与编队同源）。 */
export interface GateLiveInfo {
  /** 这个舱此刻在流式的会话数（主对话 / 任务作者 / 独立会话）。 */
  count: number
  /** 这一轮流式的真实起点（毫秒）；null = 服务端没给可解析时间。 */
  since: number | null
}

export interface GateCabinInfo {
  cabin: CabinDetail
  /** 舱代号（原型 OBS / FIN）：路径尾段的大写字母，中文目录退回首两字。 */
  code: string
  /** 目标舱主色（原型 --gc）：与编队窗同一个锚点算法。 */
  color: string
  state: GateState
  /** `在跑 2` / `运行中` / `待验收 1` / `待你 2` / `受阻 1` / `待命` / `草稿`。 */
  stateText: string
  attention: CabinAttentionItem[]
  /** 等你处理的条数（awaiting = person）。HUD 徽标 = 有值的舱数。 */
  needCount: number
  /** 运行中的**工作流执行**数（health.running）。 */
  running: number
  /** 正在流式的会话数；主对话在跑时行上挂活秒表。 */
  live: number
  /** 流式起点（毫秒）；null = 只显示状态不画计时。 */
  liveSince: number | null
  /** 星门列表里的「最近一句」：优先当前最紧要的待办标题。 */
  headline: string
  /** `ORG · 路径尾段`，只拼真实字段。 */
  metaLine: string
  lastActive: string | null
}

/** 路径尾段（Windows / POSIX 都吃）。 */
export function pathTail(path: string | null | undefined): string {
  if (!path) return ''
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

/** 舱代号：名字里的字母优先，其次路径尾段；`cabin-<ts>` 这类自动目录退回首两字。 */
export function cabinCodeOf(cabin: Pick<CabinDetail, 'name' | 'path'>): string {
  const nameAscii = cabin.name.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (nameAscii.length >= 2) return nameAscii.slice(0, 5)
  const tailAscii = pathTail(cabin.path).replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  // ~/.octopus/workspaces/cabin-1116-075809-22fd25 是服务端自动生成的工作区，
  // 直接念 CABIN 没有信息量 —— 退回舱名本身。
  if (tailAscii.length >= 2 && !/^CABIN\d/.test(tailAscii)) return tailAscii.slice(0, 5)
  const name = cabin.name.replace(/\s+/g, '')
  return (name.slice(0, 2) || tailAscii.slice(0, 2) || '··').toUpperCase()
}

const REVIEW_STAGES = new Set<CabinAttentionItem['stage']>(['review', 'approval'])
const WAIT_STAGES = new Set<CabinAttentionItem['stage']>(['answer', 'adjudicate', 'start'])

function attentionOf(view: CabinView | null | undefined): CabinAttentionItem[] {
  return view?.attention ?? []
}

/** 视觉状态优先级：受阻 > 待验收 > 在跑（作业或会话流式）> 待你 > 待命。 */
export function gateStateOf(
  view: CabinView | null | undefined,
  status?: CabinStatus,
  live = 0,
): GateState {
  const attention = attentionOf(view)
  if (attention.some((item) => item.stage === 'blocked')) return 'blocked'
  if (attention.some((item) => REVIEW_STAGES.has(item.stage))) return 'review'
  // health.running 只数工作流执行；主对话 / 会话在流式要另看 running sessions，
  // 否则人在隧道里正聊着的舱会一直显示「待命」。
  if ((view?.health.running ?? 0) > 0 || live > 0) return 'run'
  if (attention.some((item) => WAIT_STAGES.has(item.stage) && item.awaiting === 'person')) return 'wait'
  if (status === 'draft' || status === 'initializing') return 'idle'
  return 'idle'
}

/** 状态文案；数字全来自服务端派生值，缺值时不写 0。 */
export function gateStateText(
  state: GateState,
  view: CabinView | null | undefined,
  status?: CabinStatus,
  live = 0,
): string {
  const attention = attentionOf(view)
  const countOf = (stages: Set<CabinAttentionItem['stage']>) => attention.filter((item) => stages.has(item.stage)).length
  if (state === 'blocked') {
    const n = attention.filter((item) => item.stage === 'blocked').length
    return n > 0 ? `受阻 ${n}` : '受阻'
  }
  if (state === 'review') {
    const n = countOf(REVIEW_STAGES)
    return n > 0 ? `待验收 ${n}` : '待验收'
  }
  if (state === 'run') {
    const n = view?.health.running ?? 0
    if (n > 0) return `在跑 ${n}`
    return live > 0 ? '运行中' : '在跑'
  }
  if (state === 'wait') {
    const n = countOf(WAIT_STAGES)
    return n > 0 ? `待你 ${n}` : '待你'
  }
  if (status === 'draft') return '草稿'
  if (status === 'initializing') return '初始化'
  if (status === 'dormant') return '休眠'
  return '待命'
}

/** 「要我处理」的条数：awaiting=person 才算；结束 / 机器在干的都不算。 */
export function gateNeedCount(view: CabinView | null | undefined): number {
  return attentionOf(view).filter((item) => item.awaiting === 'person').length
}

/** 星门列表的最后一行：优先最紧要的待办，其次运行中作业 / 主对话，最后「暂无待办」。 */
export function gateHeadline(
  view: CabinView | null | undefined,
  status?: CabinStatus,
  live = 0,
): string {
  const attention = attentionOf(view)
  const urgent = attention.find((item) => item.awaiting === 'person')
    ?? attention.find((item) => item.stage !== 'notice')
  if (urgent) return urgent.title
  const running = view?.health.running ?? 0
  if (running > 0) return `在跑 ${running} 项作业`
  if (live > 0) return '主对话在跑'
  if (status === 'draft') return '舱还是草稿 · 还没有主对话'
  if (status === 'initializing') return '正在初始化 · 稍后可用'
  if (status === 'dormant') return '舱在休眠 · 唤醒后才能对话'
  return '暂无待你处理的事'
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const MIN_MS = 60 * 1000

/** 最近活跃的紧凑读数：刚刚 / 12m前 / 3h前 / 2d前 / 08-21。 */
export function lastActiveLabel(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '未活跃'
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return '未活跃'
  const delta = Math.max(0, now - at)
  if (delta < MIN_MS) return '刚刚'
  if (delta < HOUR_MS) return `${Math.floor(delta / MIN_MS)}m前`
  if (delta < DAY_MS) return `${Math.floor(delta / HOUR_MS)}h前`
  if (delta < WEEK_MS) return `${Math.floor(delta / DAY_MS)}d前`
  const date = new Date(at)
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 星门列表的搜索：舱名 / 代号 / 路径 / org 一起匹配。 */
export function matchesGateQuery(info: GateCabinInfo, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [info.cabin.name, info.code, info.cabin.path, info.cabin.org ?? '', info.metaLine]
    .join(' ')
    .toLowerCase()
    .includes(q)
}
