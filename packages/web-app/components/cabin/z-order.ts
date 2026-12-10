// 共享 z 栈（design 26 §5.3）：主 chat 浮窗与问答窗共用一个递增计数器。
//
// 不做全站层级重构：模块窗沿用既有 z-40 层；这里只解决「点谁谁在上」——
// 点立绘 / 气泡 / 输入区 / ⌘K 打开的主 chat 要压得住问答窗，反过来点问答窗
// 也要能盖住 chat。起点 100，保证在两套既有层（chat 24 / 模块窗 40）之上。

let z = 100

/**
 * 窗层号段（主通讯台 / 独立窗 / 坞内格）：110–155，环形递增。
 *
 * 2026-12-09 用户定的原则：**谁最后点击开在最上层**。
 * 但「上层」只在同一层里成立 —— 窗层必须永远低于面板层
 * （右栏 160 / 浮面板 159–160 / 作战详情 200–203 / HUD 210），否则计数器一旦被
 * nextZAbove(202) 抬到 203+，主 chat 一抬层就永久压住所有固定面板
 * （点「消耗」面板出不来、点编队对话窗顶不上去）。两个号段分开，各自遵守自己的顺序。
 */
export const WIN_Z_MIN = 110
export const WIN_Z_MAX = 155
let winZ = WIN_Z_MIN

/** 窗层取号：环形递增，绝不越出 [WIN_Z_MIN, WIN_Z_MAX]。 */
export function nextWinZ(): number {
  winZ = winZ >= WIN_Z_MAX ? WIN_Z_MIN : winZ + 1
  return winZ
}

export function nextZ(): number {
  z += 1
  return z
}

/**
 * 取号且不低过 min：treewin 一族（事项 / 便签 / 目录…）原先 CSS 固定 202，
 * 需要继续压在 dossier（201）之上；同时把共享计数器抬过 min，之后谁再点都能接过顶层。
 */
export function nextZAbove(min: number): number {
  z = Math.max(z, min) + 1
  return z
}

/** 测试用：重置计数器（生产代码不调用）。 */
export function resetZForTest(): void {
  z = 100
}
