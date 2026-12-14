// packages/providers/src/__tests__/idle-watchdog.test.ts
//
// 2026-12-14：前台工具（git push / 构建 / sleep）执行期间模型没有事件，
// 300s 静默预算把它误判成死流，整轮被 abort、后台任务一并被杀。
// 契约：等待中预算可以被抬高（工具开始执行），且只放宽不收紧。

import { describe, it, expect } from 'vitest'
import {
  DEFAULT_TOOL_WAIT_TIMEOUT_MS,
  IdleTimeoutError,
  ToolActivityTracker,
  guardIdle,
  resolveToolWaitMs,
} from '../idle-watchdog'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('guardIdle dynamic budget', () => {
  it('预算在等待中途变大会延长 deadline，不误判超时', async () => {
    const tracker = new ToolActivityTracker()
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        let i = 0
        return {
          next: async () => {
            i += 1
            if (i === 1) return { done: false as const, value: 'first' }
            if (i === 2) {
              // 第二次 demand 迟迟不来：等待开始 10ms 后「工具开始执行」，再拖 150ms
              await sleep(10)
              tracker.start('tool-1', 5_000)
              await sleep(150)
              return { done: false as const, value: 'second' }
            }
            return { done: true as const, value: undefined }
          },
          return: async () => ({ done: true as const, value: undefined }),
        }
      },
    }

    const out: string[] = []
    for await (const v of guardIdle(source, {
      firstEventMs: 1_000,
      idleMs: () => (tracker.running ? tracker.budgetMs : 40),
    })) {
      out.push(v)
    }
    expect(out).toEqual(['first', 'second'])
  })

  it('预算不变时仍按普通静默判死', async () => {
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        let i = 0
        return {
          next: async () => {
            i += 1
            if (i === 1) return { done: false as const, value: 'x' }
            await new Promise(() => {})
            return { done: true as const, value: undefined }
          },
        }
      },
    }

    await expect((async () => {
      for await (const _ of guardIdle(source, { firstEventMs: 1_000, idleMs: 40 })) {
        // drain
      }
    })()).rejects.toBeInstanceOf(IdleTimeoutError)
  })
})

describe('resolveToolWaitMs', () => {
  it('工具自报 timeout 时用「timeout + 宽限」', () => {
    expect(resolveToolWaitMs(600_000)).toBe(660_000)
  })

  it('无自报 timeout → 默认工具预算', () => {
    expect(resolveToolWaitMs(undefined)).toBe(DEFAULT_TOOL_WAIT_TIMEOUT_MS)
  })

  it('不低于普通流预算（不把既有 300s 收窄）', () => {
    expect(resolveToolWaitMs(1_000, { floorMs: 300_000 })).toBe(300_000)
  })

  it('上限 1h', () => {
    expect(resolveToolWaitMs(3_600_000)).toBe(3_600_000)
  })
})

describe('ToolActivityTracker', () => {
  it('end 幂等且不误删其它在途工具', () => {
    const tracker = new ToolActivityTracker()
    tracker.start('a', 1_000)
    tracker.start('b', 2_000)
    tracker.end('a')
    tracker.end('a')
    tracker.end('never-started')
    expect(tracker.running).toBe(true)
    expect(tracker.budgetMs).toBe(2_000)
    tracker.end('b')
    expect(tracker.running).toBe(false)
    expect(tracker.budgetMs).toBe(0)
  })
})
