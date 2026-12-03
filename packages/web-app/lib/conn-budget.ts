/**
 * 单页长连接预算。
 *
 * 浏览器对单个源只有 6 条 HTTP/1.1 连接。聊天回合的 POST 流每条一直占住 1 条
 * 直到收尾；SSE 再多（每扇时空隧道窗 / 每个舱工作区各一条），连接池就被长连接
 * 吃满——已有流照常输出，但健康探测 / 轮询 / 发送这类普通请求全部排队到超时，
 * 壳层于是误报「后端服务未连接」（2026-12-03 用户：多开会话时必现）。
 *
 * 所以把长连接总数压到 4，固定留 2 条给普通请求；sse-manager 按剩余额度让位。
 */
export const LONG_LIVED_BUDGET = 4

let chatStreams = 0
const listeners = new Set<() => void>()

/** 开一条聊天流式连接；返回幂等的释放函数（流结束 / 中断 / 取消都要调）。 */
export function openChatStream(): () => void {
  chatStreams += 1
  notify()
  let released = false
  return () => {
    if (released) return
    released = true
    chatStreams = Math.max(0, chatStreams - 1)
    notify()
  }
}

/** 当前开着的聊天流式连接数（健康探测判「连接池排队」用）。 */
export function chatStreamCount(): number {
  return chatStreams
}

/** 预算变化通知（sse-manager 据此让位 / 补位）。 */
export function onChatStreamChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function notify(): void {
  for (const listener of listeners) {
    try { listener() } catch { /* 让位逻辑自身出错不能连累开流 */ }
  }
}
