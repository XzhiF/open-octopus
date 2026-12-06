// packages/server/src/services/chat/moa-runs.ts
//
// `/moa` 的后台运行注册表（2026-12-06）。
//
// 之前的 `moa_run` 是阻塞工具：主 Agent 卡在调用里，用户想说话只能中断整轮。
// 现在工具立即返回 started，专家在后台跑；这里持有每次 run 的 AbortController，
// 提供「只停本次 MoA」的取消入口（运行卡 / 右栏详情）。
//
// 进程内存状态与 moaState 同定位：重启丢失只影响运行中的 run（进程都重启了），
// 已经落盘的 subagent_runs / manifest / 账本不受影响。

import type { MoaExpertStatus } from '@octopus/providers'

export interface MoaRunMeta {
  sessionId: string
  runId: string
  startedAt: number
  status: 'running' | MoaExpertStatus
  controller: AbortController
}

function keyOf(sessionId: string, runId: string): string {
  return `${sessionId}\u0000${runId}`
}

export class MoaRunRegistry {
  private map = new Map<string, MoaRunMeta>()

  start(sessionId: string, runId: string): MoaRunMeta {
    // 同一 runId 重复启动（重试 / 竞态）先把旧的收掉，避免注册表里留下孤儿。
    this.abort(sessionId, runId)
    const meta: MoaRunMeta = {
      sessionId,
      runId,
      startedAt: Date.now(),
      status: 'running',
      controller: new AbortController(),
    }
    this.map.set(keyOf(sessionId, runId), meta)
    return meta
  }

  get(sessionId: string, runId: string): MoaRunMeta | null {
    return this.map.get(keyOf(sessionId, runId)) ?? null
  }

  /** 该会话当前是否还有专家在跑（工具侧防重复派工）。 */
  findLive(sessionId: string): MoaRunMeta | null {
    for (const meta of this.map.values()) {
      if (meta.sessionId === sessionId && meta.status === 'running') return meta
    }
    return null
  }

  listLive(sessionId: string): MoaRunMeta[] {
    return [...this.map.values()].filter(
      (meta) => meta.sessionId === sessionId && meta.status === 'running',
    )
  }

  /** 只中断本次 run 的专家；主对话与其它会话不受影响。 */
  abort(sessionId: string, runId: string): boolean {
    const key = keyOf(sessionId, runId)
    const meta = this.map.get(key)
    if (!meta) return false
    if (meta.status === 'running') {
      meta.status = 'aborted'
      try { meta.controller.abort() } catch { /* already aborted */ }
    }
    return true
  }

  abortAllForSession(sessionId: string): number {
    let n = 0
    for (const meta of this.map.values()) {
      if (meta.sessionId === sessionId && meta.status === 'running') {
        meta.status = 'aborted'
        try { meta.controller.abort() } catch { /* already aborted */ }
        n += 1
      }
    }
    return n
  }

  finish(sessionId: string, runId: string, status: MoaExpertStatus | 'completed' = 'completed'): void {
    const meta = this.map.get(keyOf(sessionId, runId))
    if (!meta) return
    meta.status = status
    this.map.delete(keyOf(sessionId, runId))
  }
}

export const moaRuns = new MoaRunRegistry()
