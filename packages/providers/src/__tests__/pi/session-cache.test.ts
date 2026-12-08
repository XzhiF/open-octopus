import { describe, it, expect, vi } from 'vitest'
import { SessionCache } from '../../pi/session-cache'

describe('SessionCache', () => {
  it('creates session on first call, reuses on second with same resume id (TC-021)', async () => {
    let createCount = 0
    const mockFactory = async (cwd: string) => {
      createCount++
      return { session: { id: `session-${createCount}` }, sessionId: `session-${createCount}`, modelRegistry: null }
    }
    const cache = new SessionCache(mockFactory)

    const result1 = await cache.getOrCreate('/project-a', 'resume-1')
    const result2 = await cache.getOrCreate('/project-a', 'resume-1')
    expect(result1).toBe(result2)
    expect(createCount).toBe(1)
  })

  it('without resumeSessionId always creates a fresh session (no cross-workflow reuse)', async () => {
    let createCount = 0
    const mockFactory = async () => {
      createCount++
      return { session: { id: `session-${createCount}` }, sessionId: `session-${createCount}`, modelRegistry: null }
    }
    const cache = new SessionCache(mockFactory)

    const result1 = await cache.getOrCreate('/project-a')
    const result2 = await cache.getOrCreate('/project-a')
    expect(result1).not.toBe(result2)
    expect(createCount).toBe(2)
  })

  it('different resumeSessionId creates new session (TC-022)', async () => {
    let createCount = 0
    const mockFactory = async (cwd: string, resumeId?: string) => {
      createCount++
      return { session: { id: `session-${createCount}` }, sessionId: `session-${createCount}`, modelRegistry: null }
    }
    const cache = new SessionCache(mockFactory)

    await cache.getOrCreate('/project-a')
    await cache.getOrCreate('/project-a', 'session-123')
    expect(createCount).toBe(2)
  })

  it('withSession serializes access (E-3)', async () => {
    let createCount = 0
    const mockFactory = async (cwd: string) => {
      createCount++
      return { session: { id: `session-${createCount}` }, sessionId: `session-${createCount}`, modelRegistry: null }
    }
    const cache = new SessionCache(mockFactory)

    const order: number[] = []
    const task1 = cache.withSession('/p', async () => {
      await new Promise(r => setTimeout(r, 10))
      order.push(1)
      return 'a'
    })
    const task2 = cache.withSession('/p', async () => {
      order.push(2)
      return 'b'
    })

    const [r1, r2] = await Promise.all([task1, task2])
    expect(r1).toBe('a')
    expect(r2).toBe('b')
    expect(order).toEqual([1, 2])
  })

  it('dispose clears all cached sessions', async () => {
    const disposed: string[] = []
    const mockFactory = async (cwd: string) => ({
      session: { id: cwd, dispose: () => disposed.push(cwd) },
      sessionId: cwd,
      modelRegistry: null,
    })
    const cache = new SessionCache(mockFactory)
    await cache.getOrCreate('/a', 'r-a')
    await cache.getOrCreate('/b', 'r-b')
    cache.dispose()
    expect(disposed).toContain('/a')
    expect(disposed).toContain('/b')
  })

  it('P1-3: evicts LRU when exceeding maxSessions', async () => {
    const disposed: string[] = []
    const mockFactory = async (cwd: string) => ({
      session: { id: cwd, dispose: () => disposed.push(cwd) },
      sessionId: cwd,
      modelRegistry: null,
    })
    const cache = new SessionCache(mockFactory, { maxSessions: 2 })
    await cache.getOrCreate('/a', 'r-a')
    await cache.getOrCreate('/b', 'r-b')
    await cache.getOrCreate('/c', 'r-c')
    expect(disposed).toContain('/a')
    expect(disposed).not.toContain('/b')
    expect(disposed).not.toContain('/c')
  })

  it('P1-3: idle timeout disposes expired sessions', async () => {
    vi.useFakeTimers()
    const disposed: string[] = []
    const mockFactory = async (cwd: string) => ({
      session: { id: cwd, dispose: () => disposed.push(cwd) },
      sessionId: cwd,
      modelRegistry: null,
    })
    const cache = new SessionCache(mockFactory, { idleTimeoutMs: 1000 })
    await cache.getOrCreate('/idle', 'r-idle')
    vi.advanceTimersByTime(1500)
    cache.evictIdle()
    expect(disposed).toContain('/idle')
    vi.useRealTimers()
  })

  it('BL-2: deduplicates concurrent session creation for same key', async () => {
    let createCount = 0
    let resolveFactory: (() => void) | null = null
    const mockFactory = async (cwd: string) => {
      createCount++
      // Simulate slow factory — both calls should hit inflight
      await new Promise<void>(r => { resolveFactory = r })
      return { session: { id: cwd }, sessionId: cwd, modelRegistry: null }
    }
    const cache = new SessionCache(mockFactory)

    const p1 = cache.getOrCreate('/concurrent', 'resume-1')
    const p2 = cache.getOrCreate('/concurrent', 'resume-1')

    // Resolve the factory
    resolveFactory!()

    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toBe(r2) // Same session object
    expect(createCount).toBe(1) // Factory called only once
  })

  it('keeps busy sessions and reports evictions', async () => {
    const evicted: string[] = []
    let busy = true
    const cache = new SessionCache(
      async (cwd: string, resumeId?: string) => ({
        session: { id: `${cwd}:${resumeId}`, dispose() {} },
        sessionId: `${cwd}:${resumeId}`,
        modelRegistry: null,
      }),
      {
        idleTimeoutMs: -1,
        isBusy: () => busy,
        onEvict: (result) => evicted.push(result.sessionId),
      },
    )

    await cache.getOrCreate('/p', 'r1')
    cache.evictIdle()
    expect(evicted).toEqual([]) // busy session survives idle eviction

    busy = false
    cache.evictIdle()
    expect(evicted).toEqual(['/p:r1'])

    await cache.getOrCreate('/p', 'r2')
    cache.evict('/p', 'r2')
    expect(evicted).toEqual(['/p:r1', '/p:r2'])
    cache.dispose()
  })
})

/**
 * 工具集变更回归（2026-12-08，`moa_*` 未挂载 bug）。
 *
 * 事实链：MoA（`/moa` 那一轮）与 octopus-compact-plan 是**按轮挂载**的，
 * 而 pi 的 customTools 是**按会话固化**的 —— session 一旦被创建，之后命中缓存
 * 就会把本轮的 `subAgentTools` 整个丢掉，模型从此看不到 `moa_*`。
 * 判据：本轮要求的工具里，只要有一个不在该 session 注册过的集合里 → 逐出重建。
 *
 * ⚠️ toolsSig 语义是「当前 session 实际注册的集合」，不是历史并集。
 * 否则重建后「签名比实际大」会让后续轮次误判已有工具而不重建（见 ⑦）。
 */
describe('SessionCache — 工具集只增比对 + 按需重建', () => {
  const tool = (name: string) => ({ name, label: name, description: '', promptSnippet: '', parameters: {}, execute: async () => ({}) })

  function setup(init?: { isBusy?: () => boolean }) {
    const calls: Array<{ subAgentTools?: any[] } | undefined> = []
    const evicted: string[] = []
    let createCount = 0
    const cache = new SessionCache(
      async (cwd: string, resumeId?: string, options?: any) => {
        createCount += 1
        calls.push(options)
        return {
          session: { id: `${cwd}:${resumeId}`, dispose() {} },
          sessionId: `s-${createCount}`,
          modelRegistry: null,
        }
      },
      {
        isBusy: init?.isBusy,
        onEvict: (result) => evicted.push(result.sessionId),
      },
    )
    return { cache, calls, evicted, count: () => createCount }
  }

  it('① 同样的工具集：复用，不重建', async () => {
    const { cache, count } = setup()
    const opts = { subAgentTools: [tool('read'), tool('delegate_to_scout')] }
    const r1 = await cache.getOrCreate('/p', 'r1', opts)
    const r2 = await cache.getOrCreate('/p', 'r1', opts)
    expect(r1).toBe(r2)
    expect(count()).toBe(1)
    cache.dispose()
  })

  it('② 出现新工具（moa_*）：逐出重建，且新 session 收到本轮工具集', async () => {
    const { cache, calls, count } = setup()
    await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read')] })
    const r2 = await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read'), tool('moa_run')] })

    expect(count()).toBe(2)
    expect(calls[1]?.subAgentTools?.map((t: any) => t.name)).toContain('moa_run')
    expect(r2.sessionId).toBe('s-2')
    cache.dispose()
  })

  it('③ 工具集变少（wake / ephemeral 轮少挂 compact-plan）：不重建，避免抖动', async () => {
    const { cache, count } = setup()
    await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read'), tool('compact_plan')] })
    await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read')] })
    expect(count()).toBe(1)
    cache.dispose()
  })

  it('④ 会话忙（有后台任务）：本轮降级不重建，忙完的下一轮再重建', async () => {
    let busy = true
    const { cache, count } = setup({ isBusy: () => busy })

    const r1 = await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read')] })
    const r2 = await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read'), tool('moa_run')] })
    expect(count()).toBe(1)
    expect(r2).toBe(r1)

    busy = false
    const r3 = await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read'), tool('moa_run')] })
    expect(count()).toBe(2)
    expect(r3).not.toBe(r1)
    cache.dispose()
  })

  it('⑤ 没有 resumeSessionId：每次都新建，不进缓存不比对', async () => {
    const { cache, count } = setup()
    const r1 = await cache.getOrCreate('/p', undefined, { subAgentTools: [tool('read')] })
    const r2 = await cache.getOrCreate('/p', undefined, { subAgentTools: [tool('moa_run')] })
    expect(r1).not.toBe(r2)
    expect(count()).toBe(2)
    cache.dispose()
  })

  it('⑥ 重建时 onEvict 被调用一次，参数是旧 session', async () => {
    const { cache, evicted } = setup()
    const r1 = await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read')] })
    await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('read'), tool('moa_run')] })
    expect(evicted).toEqual([r1.sessionId])
    cache.dispose()
  })

  it('⑦ 重建后签名必须重置为本轮集合（不是历史并集）', async () => {
    // 第 1 轮 {a,b} → 第 2 轮 {a,c}（新增 c、缺 b）触发重建；
    // 重建后 session 实际只有 {a,c}。签名若并集成 {a,b,c}，
    // 第 3 轮要 {a,b} 时会判定「已有 b」而不重建 —— 模型看不到 b。
    const { cache, count } = setup()
    await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('a'), tool('b')] })
    await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('a'), tool('c')] })
    expect(count()).toBe(2)

    await cache.getOrCreate('/p', 'r1', { subAgentTools: [tool('a'), tool('b')] })
    expect(count()).toBe(3)
    cache.dispose()
  })
})
