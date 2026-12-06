// packages/server/src/services/chat/moa-wake.ts
//
// MoA 完成后的「唤醒汇总」：后台 run 收口时，内部 POST 一轮 chat（wake:true,
// ephemeral:true），让主 Agent 只依据摘要 + 产物路径做汇总。
//
// 与 ChatEventBridge.wake 同款信道（Authorization: Bearer agent）。区别：
// 这里没有 execution 事件，只有一次性的 MoA 结果；遇到 409（主轮还在收尾）
// 或会话仍在流式 → 固定间隔退避重试，仍失败就放弃 —— 确定性系统行已经把
// 路径写进转录，汇总缺席不等于结果丢失。

import { isStreamActive } from '../agent/agent-service'

export interface MoaWakeInput {
  sessionId: string
  org?: string | null
  message: string
  /** 最大尝试次数（含首次）。 */
  attempts?: number
  /** 两次尝试之间的间隔。 */
  delayMs?: number
}

const sleep = (ms: number) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms)
  if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
    (timer as unknown as { unref: () => void }).unref()
  }
})

/**
 * 返回 true = 唤醒轮已投递（服务端已开始跑）；false = 放弃（路径仍在系统行里）。
 * 测试环境默认关闭，避免单测打真实 HTTP；可用 OCTOPUS_MOA_WAKE=0 显式关掉。
 */
export async function wakeMoaSession(input: MoaWakeInput): Promise<boolean> {
  if (process.env.NODE_ENV === 'test') return false
  if (process.env.OCTOPUS_MOA_WAKE === '0') return false

  const port = process.env.PORT ?? '3001'
  const attempts = input.attempts ?? 12
  const delayMs = input.delayMs ?? 3_000

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await sleep(delayMs)
    // 主轮还在生成（用户在说话 / 汇总回执未收）→ 等它空闲，别打断。
    if (isStreamActive(input.sessionId)) continue
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/agent/sessions/${input.sessionId}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer agent',
          'X-Octopus-Org': input.org ?? '',
        },
        body: JSON.stringify({ message: input.message, wake: true, ephemeral: true }),
      })
      // 并发闸：预检之后、POST 之前又起了一轮。排回退避，不打断用户。
      if (res.status === 409) {
        await res.body?.cancel().catch(() => undefined)
        continue
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined)
        return false
      }
      // 把 SSE 流读干净，服务端回合才会真正跑完（与 bridge 同口径）。
      const reader = res.body?.getReader()
      if (reader) {
        for (;;) {
          const { done } = await reader.read()
          if (done) break
        }
      }
      return true
    } catch (err: unknown) {
      console.warn(
        '[moa] wake failed (non-fatal):',
        err instanceof Error ? err.message : String(err),
      )
    }
  }
  console.warn(`[moa] wake gave up after ${attempts} attempts · session ${input.sessionId}`)
  return false
}
