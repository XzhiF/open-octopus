/**
 * 子代理并发闸门（2026-12-08 P1）。
 *
 * pi-agent-core 的 agent-loop 默认**并行**执行同一轮的多个 tool call
 * （`executeToolCallsParallel` → `Promise.all`），所以「一次发 3 个 Task」天然并发。
 * 但每个 Task 都是一次真实 LLM 调用 —— 十个八个一起放出去会打爆网关限流，
 * 所以在工具层加一道有界闸门。
 *
 * 闸门与 pi 的 import 链解耦单独测：它只关心「同时在跑的个数不超过 limit」。
 */
import { describe, it, expect, vi } from 'vitest'
import { createSemaphore } from '../../pi/extensions/sub-agent-tool'

/** 用可控的 promise 记录峰值并发。 */
async function runWithSemaphore(limit: number, jobs: number) {
  const sem = createSemaphore(limit)
  let active = 0
  let peak = 0
  const gates: Array<() => void> = []

  const started: number[] = []
  const all = Array.from({ length: jobs }, (_, i) =>
    (async () => {
      const release = await sem.acquire()
      active += 1
      peak = Math.max(peak, active)
      started.push(i)
      await new Promise<void>((resolve) => gates.push(() => resolve()))
      active -= 1
      release()
    })(),
  )

  return {
    all,
    started,
    get peak() {
      return peak
    },
    releaseOne() {
      const g = gates.shift()
      g?.()
    },
    get queued() {
      return gates.length
    },
  }
}

describe('createSemaphore（子代理并发闸门）', () => {
  it('同时在跑的数量不超过上限，超出的排队', async () => {
    const run = await runWithSemaphore(2, 4)
    await vi.waitFor(() => expect(run.started).toHaveLength(2))
    expect(run.peak).toBe(2)

    run.releaseOne()
    await vi.waitFor(() => expect(run.started).toHaveLength(3))
    expect(run.peak).toBe(2)

    run.releaseOne()
    await vi.waitFor(() => expect(run.started).toHaveLength(4))
    run.releaseOne()
    run.releaseOne()
    await Promise.all(run.all)
    expect(run.peak).toBe(2)
  })

  it('释放一个立刻放行一个（不攒批）', async () => {
    const run = await runWithSemaphore(1, 2)
    await vi.waitFor(() => expect(run.started).toHaveLength(1))
    run.releaseOne()
    await vi.waitFor(() => expect(run.started).toHaveLength(2))
    run.releaseOne()
    await Promise.all(run.all)
  })

  it('上限大于并发数时不排队', async () => {
    const run = await runWithSemaphore(5, 3)
    await vi.waitFor(() => expect(run.started).toHaveLength(3))
    expect(run.peak).toBe(3)
    run.releaseOne()
    run.releaseOne()
    run.releaseOne()
    await Promise.all(run.all)
  })

  it('重复 release 不会多放行（幂等）', async () => {
    const sem = createSemaphore(1)
    const r1 = await sem.acquire()
    r1()
    r1() // 重复调用应被忽略
    r1()
    // 槽位已经空出来，下一次 acquire 应立即返回
    let acquired = false
    const r2 = await sem.acquire().then((rel) => {
      acquired = true
      return rel
    })
    expect(acquired).toBe(true)
    r2()
  })

  it('pending 反映排队数', async () => {
    const sem = createSemaphore(2)
    const rel1 = await sem.acquire()
    const rel2 = await sem.acquire()
    const blocked = [sem.acquire(), sem.acquire(), sem.acquire()]
    await new Promise((r) => setTimeout(r, 10))
    expect(sem.pending).toBe(3)
    rel1()
    rel2()
    for (const p of blocked) (await p)()
  })
})
