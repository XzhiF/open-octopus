// 共享 z 栈（design 26 §5.3）：主 chat 浮窗与问答窗共用一个递增计数器。
//
// 不做全站层级重构：模块窗沿用既有 z-40 层；这里只解决「点谁谁在上」——
// 点立绘 / 气泡 / 输入区 / ⌘K 打开的主 chat 要压得住问答窗，反过来点问答窗
// 也要能盖住 chat。起点 100，保证在两套既有层（chat 24 / 模块窗 40）之上。

let z = 100

// 2026-12-09：窗层（主通讯台 / 独立会话窗）已迁到**焦点栈**（focus-stack.ts）——
// 位置即层级、单一真相源、永不回绕。本文件只剩 nextZ / nextZAbove 给
// cabin（非 cockpit）页的问答窗 / 模块窗用；**不要再给舱内浮窗取号**。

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
