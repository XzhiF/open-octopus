// packages/server/src/services/chat/moa-session-state.ts
//
// `/moa` 的 pending 状态（进程内存 + TTL）。和 compactPlanRegistry 同定位：
// 重启丢失只影响「等用户答模型」这一小段，不影响已经落盘的 run。

import crypto from 'crypto'
import type { MoaSpaceResolution } from './moa-space'

export interface PendingMoa {
  sessionId: string
  topic: string
  runId: string
  /** 发起空间解析结果（目录 + 来源 + 是否回退），见 moa-space.ts。 */
  space: MoaSpaceResolution
  /** --models 指定时直接带上。 */
  models?: string[]
  /** --count 指定时用于校验。 */
  count?: number
  /** 系统级确认闸门：用户是否已经给过模型选择。 */
  modelsConfirmed: boolean
  /** /moa 之后用户又说了几轮话；续轮 +1。 */
  userTurns: number
  /** 一次 run 正在执行，防止主 Agent 重复调用 moa_run。 */
  running?: boolean
  createdAt: number
  expiresAt: number
}

/** `20261206-153012-a1b2c3` —— 排序友好、撞车概率低、可读。 */
export function newMoaRunId(now = new Date()): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${stamp}-${crypto.randomBytes(3).toString('hex')}`
}

export class MoaSessionState {
  private map = new Map<string, PendingMoa>()
  private ttlMs: number

  constructor(opts?: { ttlMs?: number }) {
    this.ttlMs = opts?.ttlMs ?? 30 * 60 * 1000
  }

  begin(input: Omit<PendingMoa, 'createdAt' | 'expiresAt'>): PendingMoa {
    const now = Date.now()
    const pending: PendingMoa = { ...input, createdAt: now, expiresAt: now + this.ttlMs }
    this.map.set(input.sessionId, pending)
    return pending
  }

  /** 续轮：用户又说了一句话（系统级确认闸门用）。 */
  noteUserTurn(sessionId: string): void {
    const p = this.get(sessionId)
    if (p) p.userTurns += 1
  }

  get(sessionId: string): PendingMoa | null {
    const p = this.map.get(sessionId)
    if (!p) return null
    if (Date.now() > p.expiresAt) {
      this.map.delete(sessionId)
      return null
    }
    return p
  }

  complete(sessionId: string, runId?: string): void {
    const p = this.map.get(sessionId)
    if (p && (!runId || p.runId === runId)) this.map.delete(sessionId)
  }

  cancel(sessionId: string): void {
    this.map.delete(sessionId)
  }
}

export const moaState = new MoaSessionState()
