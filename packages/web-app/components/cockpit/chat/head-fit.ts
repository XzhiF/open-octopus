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
 * 星核 / 轮次索引这类「信息 + 浮层」最先收（浮层还能从 ⋯ 里打开）；
 * 放映 / 落地这类「在这扇窗里只有这一条路」的动作留到最晚。
 *
 * 2026-12-11（用户第二轮）：**模型 / CTX 压到最晚才收** ——
 * 「主会话 chat 省略得有点多，在最小宽度模式，至少能看模型与 ctx」。
 * 所以遥测从「一块」拆成三块独立收：TOKEN 用量最先收（数字能从 ⋯ 里看），
 * MODEL 与 CTX 排到 14 / 15，只有连标题都要挤没了才会进 ⋯。
 * （用户第三轮定稿）两者之间 **模型先走、CTX 最后** ——
 * 上下文占用是「要不要压缩 / 还能聊多久」的决策数字，比模型名更该留着。
 */
export const FIT_PRIORITY = {
  /** 星核（技能 / 分身 / MCP）。 */
  attach: 1,
  /** TOKEN 用量（本次会话 token / 费用）。 */
  token: 2,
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
  /** 模型名 —— 倒数第二才收（窄窗先让位给 CTX）。 */
  model: 14,
  /** 上下文占用 —— 最后一个才收：它是「要不要压缩 / 还能聊多久」的决策数字。 */
  ctx: 15,
  /**
   * ⤺ 后台（卡片堆点开的那一扇才有）—— **比 ctx 还晚收**。
   *
   * 2026-12-11 用户：「回后台的按钮样式不明显，所以我以为切不了第 4 格后台了」。
   * 它不只是一枚按钮，是那一格**唯一**的回程：收掉就等于把用户关在第 4 格里。
   * 窄格（4v 每列 ~365px）本来就会把它挤出可视区，所以既加高对比样式，也把它
   * 排到最后才收；真到了极限也只是进 ⋯ 菜单，不会没有。
   */
  back: 16,
} as const

export type FitId = string
const EMPTY: readonly FitId[] = []

/** 低于这个宽度就进「最窄档」：遥测芯片压成紧凑形态（模型名截断 + 只留 CTX%）。 */
export const TIGHT_WIDTH = 430
/** 再往下（≈ 3/4 列格宽）进「极窄档」：芯片间距 / 内边距再收一轮，模型名截得更短。 */
export const NARROW_WIDTH = 350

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
  opts?: { glyph?: string; hint?: string; ghost?: boolean; force?: boolean },
): Record<string, string | number> {
  const attrs: Record<string, string | number> = {
    'data-fit-id': id,
    'data-fit-priority': priority,
    'data-fit-label': label,
  }
  if (opts?.glyph) attrs['data-fit-glyph'] = opts.glyph
  if (opts?.hint) attrs['data-fit-hint'] = opts.hint
  if (opts?.ghost) attrs['data-fit-ghost'] = '1'
  // 无论窗多宽都收进 ⋯（与汐音窗头对齐后，分身 / 星环不再占会话窗头）。
  if (opts?.force) attrs['data-fit-force'] = '1'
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
  /** 上一次成功测量的「布局签名」。只改值不改宽度的渲染（如 CTX/TOKEN 数字）
   *  不再触发重量，也就不再反复写 fit classList（2026-12-16 窗头抖动）。 */
  const lastSigRef = useRef('')

  const measure = useCallback(() => {
    const head = headRef.current
    if (!head || !head.clientWidth) return
    lastSigRef.current = headSignature(head)

    // 最窄档（2026-12-11 用户）：宽度不够时先把遥测芯片压成「模型名 + CTX%」
    // 两小截（CSS 见 v23-headfit.css 的 [data-head-tight]），再开始逐项收 ——
    // 用户要的是「最小宽度也至少能看模型与 ctx」，压得下就别收走。
    // clientWidth 只跟窗宽有关，压字不会改它，所以不会和 ResizeObserver 打转。
    const width = head.clientWidth
    const tight = width < NARROW_WIDTH ? '2' : width < TIGHT_WIDTH ? '1' : ''
    if (tight) {
      if (head.dataset.headTight !== tight) head.dataset.headTight = tight
    } else if (head.dataset.headTight !== undefined) {
      delete head.dataset.headTight
    }

    const items = Array.from(head.querySelectorAll<HTMLElement>('[data-fit-id]'))
      .sort((a, b) => priorityOf(a) - priorityOf(b))
    for (const el of items) el.classList.remove('is-fit-off', 'is-fit-ghost')

    // ⋯ 按钮本身也占宽度：它是 React 按 hidden 状态渲染的，量的时候先把「它会占位」算进去，
    // 否则会出现「收了 3 项 → ⋯ 出现 → 又溢出 → 再收 1 项 → ⋯ 又缩小」的反复横跳。
    // 实测顺序：先按「没有 ⋯」的量收（零项就不必占位），再带上 ⋯ 复核一次。
    const moreBtn = head.querySelector<HTMLElement>('[data-fit-more]')
    if (moreBtn) moreBtn.hidden = true

    const overflows = () => head.scrollWidth > head.clientWidth + 1
    const off: FitId[] = []
    const collect = (el: HTMLElement) => {
      // 自带浮层的宿主：隐形钉在右上角（保留锚点），其余直接让出宽度。
      el.classList.add(el.dataset.fitGhost === '1' ? 'is-fit-ghost' : 'is-fit-off')
      if (el.dataset.fitId) off.push(el.dataset.fitId)
    }
    // 强制项先收（不看溢出）：先把它们宽度让出来，后续量得准。
    for (const el of items) {
      if (el.dataset.fitForce === '1') collect(el)
    }
    for (const el of items) {
      if (!overflows()) break
      if (el.classList.contains('is-fit-off') || el.classList.contains('is-fit-ghost')) continue
      collect(el)
    }
    // 复核：⋯ 一旦出现就要占位，再把它的宽度一起量。
    if (off.length && moreBtn) {
      moreBtn.hidden = false
      for (const el of items) {
        if (!overflows()) break
        if (el.classList.contains('is-fit-off') || el.classList.contains('is-fit-ghost')) continue
        collect(el)
      }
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

  // 每次渲染后只做一次**廉价的签名比对**；只有宽度 / 标题 / 可收项文案 /
  // 窗头形态真的变了才重测。遥测数字（CTX / TOKEN）在固定槽里刷新不会改签名，
  // 因此不再出现「每次轮询或每帧都全量卸下 fit class 再装回去」的 DOM 抖动。
  useLayoutEffect(() => {
    const head = headRef.current
    if (!head || !head.clientWidth) return
    if (headSignature(head) !== lastSigRef.current) measure()
  })

  // 尺寸变化（拖窗缩窄 / 进出分屏 / 左编队开合）→ 签名变了才重量。
  useEffect(() => {
    const head = headRef.current
    if (!head || typeof ResizeObserver === 'undefined') return
    const onSize = () => {
      const cur = headRef.current
      if (!cur || !cur.clientWidth) return
      if (headSignature(cur) === lastSigRef.current) return
      measure()
    }
    const observer = new ResizeObserver(onSize)
    observer.observe(head)
    window.addEventListener('resize', onSize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', onSize)
    }
  }, [measure])

  return { headRef, hidden, refit: measure }
}

/**
 * 窗头「会影响收纳结果」的布局签名。
 *
 * 必含：窗宽（容量）+ 窗头 className（is-slot / is-duo / split tier 决定
 * padding、gap、标题弹性）+ 标题文案 + 每个可收项的身份与文案（未读数、
 * 身份、格号、是否出现改名/详情/放映…）。
 *
 * 刻意**跳过**遥测里持续刷新的 CTX / TOKEN 读数：分屏/并排下这两枚芯片在
 * CSS 里已经固定槽宽（v25-dock.css），数值变化不会推动相邻项；把它们算进
 * 签名只会让每次遥测更新都重测一遍。MODEL 的模型名变化会影响截断宽度
 *（data-fit-hint 带完整模型名），所以保留。
 */
function headSignature(head: HTMLElement): string {
  const parts: string[] = [String(head.clientWidth), head.className]
  const title = head.querySelector<HTMLElement>('.ck12-cwin-title, .ck12-cwin-title-in')
  if (title) parts.push(`title:${title.textContent ?? ''}`)
  for (const el of head.querySelectorAll<HTMLElement>('[data-fit-id]')) {
    const id = el.dataset.fitId
    if (!id) continue
    if (el.closest('.ck12-telem')) {
      parts.push(id === 'model' ? `model:${el.dataset.fitHint ?? ''}` : `${id}:*`)
    } else {
      parts.push(`${id}:${el.textContent ?? ''}`)
    }
  }
  return parts.join('\u001f')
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
