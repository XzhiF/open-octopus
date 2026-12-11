// 焦点栈（focus stack）：舱内浮窗「谁最后被点，谁就在最上层」的唯一真相源。
//
// ── 为什么重写（2026-12-09 用户：现在的实现很脆弱，一改动就错）────────────────
// 旧实现是「模块级递增计数器 + 每个窗各自 useState 存 z」：
//   1. 取号时机分散（挂载 / 点击 / 自定义事件）：新窗挂载时若 listener 还没挂上，
//      事件丢掉 → 那扇窗 z 停在默认值，永远沉底。
//   2. z 是各窗自己的 state：一次渲染里可能出现两扇窗同为最大值，DOM 顺序决定谁在上，
//      表现为「点了却不一定抬起来」—— 不可预测。
//   3. 计数器全局单调递增、无上界：`nextZAbove(202)` 把计数器抬过固定面板层后，
//      主通讯台再抬一次就永久压住所有面板（点「消耗」面板出不来）。
//   4. 序号会回绕 / 撞号，没有不变量可断言。
//
// ── 现在的模型 ────────────────────────────────────────────────────────────
// 一个**有序数组**（末尾 = 最近聚焦 = 最上），z 由「在数组里的位置」派生：
//     z = WINDOW_Z_BASE + index
// 因此：
//   · 单一真相源 —— 同一快照下所有窗的 z 一定互不相同（不可能两个最大）。
//   · 新窗注册 = push 到末尾 = 天然最上（不依赖任何事件时序）。
//   · 聚焦 = 把 id 移到末尾：`raise`。
//   · 位置数量受「同时存在的窗数」约束（≤ CAP），**永不回绕**（旧实现的病根）。
//   · 全部是纯函数，规则可被单测穷举。
//
// ── 分层（跨族靠族基线，族内靠栈序）─────────────────────────────────────────
//   窗层 window : [100, 150)  —— 主通讯台 / 独立会话窗（本文件管理）
//   右栏   160  : 常驻侧栏（CSS 固定）
//   面板   159 / 200–203 : 浮动面板 / 作战详情（CSS 固定，模态）
//   工具窗 202  : treewin 一族（useFloatingZ）
//   HUD    210  : 固定
// 窗层永远低于面板层 —— 这是「点消耗面板能盖住窗」的前提；
// 面板是模态（带 scrim），点它时窗不可能被点到，所以两层互不抢「最后点击」。

/** 窗层基线：主通讯台的 z 起始值。 */
export const WINDOW_Z_BASE = 100

/** 栈容量。舱内同时存在的窗最多 5 扇 + 主通讯台 1 扇，50 足够且保证不回绕。 */
export const WINDOW_Z_CAP = 50

export type FocusFamily = 'window'

export interface FocusEntry {
  id: string
  family: FocusFamily
}

/** 栈：数组末尾 = 最近聚焦（最上层）。 */
export type FocusStack = readonly FocusEntry[]

const EMPTY: FocusStack = []

export function emptyStack(): FocusStack {
  return EMPTY
}

/**
 * 规整：同 id 只留最后一次出现（栈序以最近一次为准），并裁到最近 CAP 条。
 * 纯函数，幂等。
 */
export function normalize(stack: FocusStack): FocusStack {
  const seen = new Set<string>()
  const kept: FocusEntry[] = []
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const entry = stack[i]
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    kept.push(entry)
  }
  kept.reverse()
  return kept.length > WINDOW_Z_CAP ? kept.slice(kept.length - WINDOW_Z_CAP) : kept
}

/** 注册：同 id 已存在则先摘掉，再压到栈顶（新窗 = 最上）。 */
export function registerTop(stack: FocusStack, entry: FocusEntry): FocusStack {
  const next = stack.filter((item) => item.id !== entry.id)
  return normalize([...next, entry])
}

/** 聚焦：把 id 移到栈顶。未注册过的 id 视作注册（新窗直接点 = 最上）。 */
export function raiseToTop(stack: FocusStack, id: string): FocusStack {
  const hit = normalize(stack).find((item) => item.id === id)
  return registerTop(stack, hit ?? { id, family: 'window' })
}

/** 注销：窗口卸载 / 关闭时移除（不留空洞号）。 */
export function release(stack: FocusStack, id: string): FocusStack {
  const next = stack.filter((item) => item.id !== id)
  return next.length === stack.length ? stack : normalize(next)
}

/**
 * z 派生：位置即层级。
 * 未注册（理论上不会渲染出来）时给栈顶之上一个号，让新窗短暂渲染也不会沉底。
 */
export function zOf(stack: FocusStack, id: string): number {
  const index = normalize(stack).findIndex((item) => item.id === id)
  if (index < 0) return WINDOW_Z_BASE + WINDOW_Z_CAP - 1
  return WINDOW_Z_BASE + index
}

/** 当前最上层（末尾）。主要给测试与调试用。 */
export function topOf(stack: FocusStack): string | null {
  const norm = normalize(stack)
  return norm.length ? norm[norm.length - 1].id : null
}

/** 栈序（底 → 顶）的 id 列表。调试 / 断言用。 */
export function orderOf(stack: FocusStack): string[] {
  return normalize(stack).map((item) => item.id)
}

/**
 * 不变量自检：开发期 / 测试用。
 *  1. 无重复 id；2. 长度 ≤ CAP；3. 相邻 id 的 z 严格递增；4. z 全部落在窗层区间内。
 */
export function checkInvariants(stack: FocusStack): { ok: boolean; errors: string[] } {
  const errors: string[] = []
  const norm = normalize(stack)
  const ids = norm.map((item) => item.id)
  if (new Set(ids).size !== ids.length) errors.push('duplicate id')
  if (norm.length > WINDOW_Z_CAP) errors.push('stack over capacity')
  let prev = -Infinity
  for (const item of norm) {
    const z = zOf(norm, item.id)
    if (z < WINDOW_Z_BASE || z >= WINDOW_Z_BASE + WINDOW_Z_CAP) errors.push(`z out of band: ${item.id}=${z}`)
    if (z <= prev) errors.push(`z not increasing at ${item.id}`)
    prev = z
  }
  return { ok: errors.length === 0, errors }
}
