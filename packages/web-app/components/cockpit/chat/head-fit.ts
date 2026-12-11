'use client'

// v23-headfit（2026-12-11 用户 IT-6）：**窗头实测溢出 → 收进 ⋯**。
//
// 用户原话：
//   「例如 3 排、4 排的时候，像我们当前舱的 chat 窗口，或者时空隧道来的窗口，
//    因为之前横排的信息很多，基本上看不到后面的相关按钮，直接是消失了……
//    这种窗口被调小了之后，窗口的 headers 如果溢出 出现 … 然后点击开，
//    展开小菜单能看到被挤压看不见的选项」
//   「这个溢出，不单单在分屏模式才这样做。我调整了 chat 窗口宽度也是可以兼容。」
//
// 所以这里不再有任何「按断点硬隐藏」（旧口径：v22-split.css 的
// split-h-mid / split-h-slim 用 display:none 一刀切）—— 改为**实测**：
//   · 窗头是单行 flex + overflow:hidden，标题自己截断（永不进菜单）；
//   · 每一项带 data-fit-id / data-fit-priority / data-fit-label…；
//   · 每次渲染 / 每次尺寸变化量一遍 `scrollWidth > clientWidth`，
//     按优先级从小到大逐项收，直到放得下；
//   · 收掉的项进 ⋯ 菜单（CockpitHeadMore），菜单行点击 = 代理点击原节点，
//     所以「改名 / 详情 / 放映 / 落地」这些动作一个都不会丢。
//
// 两类收起态：
//   · is-fit-off   —— 动作按钮：display:none（让出宽度，代理点击仍有效）。
//   · is-fit-ghost —— 自带浮层的宿主（星核 / 遥测 / ≡ 轮次）：绝不 display:none，
//     而是压成「零尺寸 + 隐形」钉在窗头右上角 —— 浮层仍以它为锚点弹出，
//     于是从 ⋯ 里点开时，面板就落在 ⋯ 附近（正是想要的位置）。
//
// 不分屏也一样：浮窗被拖窄、主通讯台被缩、格子里被挤压，走的都是这一套。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

/**
 * 收纳优先级（数字小 = 先收）。
 *
 * 口径：**先收「信息」，最后才收「动作」** —— 用户抱怨的就是动作按钮被吞。
 * 星核 / 遥测 / 轮次索引这类「信息 + 浮层」最先收（浮层还能从 ⋯ 里打开）；
 * 放映 / 落地这类「在这扇窗里只有这一条路」的动作留到最晚。
 */
export const FIT_PRIORITY = {
  /** 星核（技能 / 分身 / MCP）。 */
  attach: 1,
  /** 遥测芯片（MODEL / CTX / TOKEN）。 */
  telemetry: 2,
  /** ≡ N 轮 对话索引。 */
  index: 3,
  /** 时空隧道的 STATUS 状态签。 */
  status: 4,
  /** 对话身份（执行者 / 作者 / 汐音 · 异地舱）。 */
  identity: 5,
  /** 线程状态表情。 */
  emo: 6,
  /** 未读角标。 */
  unread: 7,
  /** 分屏格号 ①–④。 */
  slotNo: 8,
  /** ✎ 改名。 */
  rename: 9,
  /** ▦ 详情 / 落地 ↗。 */
  detail: 10,
  /** ⌄ 出坞（只在坞内出现）。 */
  park: 11,
  /** ⛶ 放映 / 最大化 —— 窄格里最后的去处，尽量留在条上。 */
  reel: 12,
  /** ⌁ 隧道标记（隧道窗的身份，最后才收）。 */
  glyph: 13,
} as const

export type FitId = string
const EMPTY: readonly FitId[] = []

/**
 * 把一个窗头条目声明成「可收」。
 *
 * 只写在 JSX 上（不另外维护条目表）：菜单在打开时从 DOM 读回来，
 * 所以窗头增删一目了然，不存在「菜单里少了某个新按钮」这类不同步。
 */
export function fitAttrs(
  id: FitId,
  priority: number,
  label: string,
  opts?: { glyph?: string; hint?: string; ghost?: boolean },
): Record<string, string | number> {
  const attrs: Record<string, string | number> = {
    'data-fit-id': id,
    'data-fit-priority': priority,
    'data-fit-label': label,
  }
  if (opts?.glyph) attrs['data-fit-glyph'] = opts.glyph
  if (opts?.hint) attrs['data-fit-hint'] = opts.hint
  if (opts?.ghost) attrs['data-fit-ghost'] = '1'
  return attrs
}

function priorityOf(el: HTMLElement): number {
  const raw = Number(el.dataset.fitPriority)
  return Number.isFinite(raw) ? raw : 99
}

export interface HeadFitApi {
  /** 挂到窗头元素上。 */
  headRef: React.RefObject<HTMLDivElement | null>
  /** 被收进 ⋯ 的项 id（窗头里的 DOM 顺序，菜单照此排）。 */
  hidden: readonly FitId[]
  /** 手动重量一次（宿主在内容变化后可以调）。 */
  refit: () => void
}

/**
 * 窗头溢出收纳。
 *
 * 测法：把这一轮所有可收项先放出来，再按优先级一项项藏，
 * 每藏一项重读 `scrollWidth` —— 与「按固定断点算」相比，
 * 字体、图标、未读数、标题长度都自动算进去了，No magic numbers。
 *
 * 不可见时（窗收起 / 格被藏）直接跳过：那时 clientWidth 是 0，
 * 硬量会把所有项误收；可见后 ResizeObserver 会补这一次。
 */
export function useHeadFit(): HeadFitApi {
  const headRef = useRef<HTMLDivElement | null>(null)
  const [hidden, setHidden] = useState<readonly FitId[]>(EMPTY)

  const measure = useCallback(() => {
    const head = headRef.current
    if (!head || !head.clientWidth) return
    const items = Array.from(head.querySelectorAll<HTMLElement>('[data-fit-id]'))
      .sort((a, b) => priorityOf(a) - priorityOf(b))
    for (const el of items) el.classList.remove('is-fit-off', 'is-fit-ghost')

    const overflows = () => head.scrollWidth > head.clientWidth + 1
    const off: FitId[] = []
    for (const el of items) {
      if (!overflows()) break
      // 自带浮层的宿主：隐形钉在右上角（保留锚点），其余直接让出宽度。
      el.classList.add(el.dataset.fitGhost === '1' ? 'is-fit-ghost' : 'is-fit-off')
      if (el.dataset.fitId) off.push(el.dataset.fitId)
    }

    // 菜单按窗头里的原始顺序排（DOM 顺序 = 宽窗头里的顺序，肌肉记忆不丢）。
    const inDomOrder = Array.from(head.querySelectorAll<HTMLElement>('[data-fit-id]'))
      .filter((el) => el.classList.contains('is-fit-off') || el.classList.contains('is-fit-ghost'))
      .map((el) => el.dataset.fitId)
      .filter((id): id is string => !!id)

    setHidden((prev) => (
      prev.length === inDomOrder.length && prev.every((id, i) => id === inDomOrder[i])
        ? prev
        : inDomOrder.length ? inDomOrder : EMPTY
    ))
  }, [])

  // 每次渲染后都重量：未读数、标题、身份变了，能放下的项会自己回到条上。
  useLayoutEffect(() => {
    measure()
  })

  // 尺寸变化（拖窗缩窄 / 进出分屏 / 左编队开合）→ 重量。
  useEffect(() => {
    const head = headRef.current
    if (!head || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    observer.observe(head)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [measure])

  return { headRef, hidden, refit: measure }
}

export interface FitMenuEntry {
  id: FitId
  label: string
  glyph: string
  hint: string
  /** 触发的原节点（代理点击用）。 */
  el: HTMLElement
}

/**
 * 从窗头 DOM 里把被收起的项读成菜单条目。
 * 不另外维护一份「窗头条目表」—— 菜单永远是窗头的投影，不会两处不同步。
 */
export function readFitEntries(head: HTMLElement | null, hidden: readonly FitId[]): FitMenuEntry[] {
  if (!head) return []
  const entries: FitMenuEntry[] = []
  for (const id of hidden) {
    const el = head.querySelector<HTMLElement>(`[data-fit-id="${id}"]`)
    if (!el) continue
    entries.push({
      id,
      label: el.dataset.fitLabel ?? id,
      glyph: el.dataset.fitGlyph ?? '·',
      hint: el.dataset.fitHint ?? '',
      el,
    })
  }
  return entries
}

/** 菜单点一行 = 点原来那个按钮（它即使 display:none 也照样能收到 click）。 */
export function runFitEntry(entry: FitMenuEntry): void {
  const target = entry.el.matches('button, [role="button"]')
    ? entry.el
    : entry.el.querySelector<HTMLElement>('button, [role="button"]') ?? entry.el
  target.click()
}
