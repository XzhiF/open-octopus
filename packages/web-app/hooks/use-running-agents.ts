'use client'

import { useSyncExternalStore } from 'react'
import { listRunningSessions, type RunningAgentSession } from '@/lib/agent/api'

const POLL_MS = 2_000

/**
 * 运行中会话的共享快照。
 *
 * 2026-12-16 分屏窗头抖动修复：以前每个 useRunningAgents() 各起一条 2s 轮询，
 * 且每次 setAgents(新数组) —— 内容没变也会让所有消费者重渲染；全舱里
 * CockpitChatHost / CockpitPopWindowsBody / RunningAgents 同时挂，等于每 ~1s
 * 把一个全新的 shared.runningAgents 灌进每扇窗，窗头 useHeadFit 跟着全量重量。
 *
 * 现在改成模块级单例：全局一条轮询，同一份快照引用；只有规范化后的内容
 * 真的变了才通知订阅者（浅比较用稳定 JSON key 完成）。
 */
const EMPTY_AGENTS: RunningAgentSession[] = []
let snapshot: RunningAgentSession[] = EMPTY_AGENTS
let snapshotKey = '[]'
const listeners = new Set<() => void>()
let timer: number | null = null
let inFlight = false

function normalize(items: unknown): RunningAgentSession[] {
  return Array.isArray(items) ? (items as RunningAgentSession[]) : EMPTY_AGENTS
}

function snapshotKeyOf(items: RunningAgentSession[]): string {
  try {
    // 顺序不敏感：服务端返回顺序抖动不算变化。
    return JSON.stringify(
      [...items].sort((a, b) => String(a.id).localeCompare(String(b.id))),
    )
  } catch {
    return ''
  }
}

function publish(items: RunningAgentSession[]) {
  const key = snapshotKeyOf(items)
  if (key && key === snapshotKey) return
  snapshot = items
  snapshotKey = key
  for (const listener of listeners) listener()
}

async function load() {
  if (inFlight) return
  if (typeof document !== 'undefined' && document.hidden) return
  inFlight = true
  try {
    const { items } = await listRunningSessions()
    publish(normalize(items))
  } catch {
    /* server unavailable — keep the previous snapshot */
  } finally {
    inFlight = false
  }
}

function onVisibility() {
  if (typeof document !== 'undefined' && !document.hidden) void load()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    void load()
    timer = window.setInterval(() => void load(), POLL_MS)
    document.addEventListener('visibilitychange', onVisibility)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      if (timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }
}

function getSnapshot(): RunningAgentSession[] {
  return snapshot
}

/** Agent sessions with a live generation stream. Failures keep the last good list. */
export function useRunningAgents(): RunningAgentSession[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
