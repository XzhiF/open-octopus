import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import type { RunningAgentSession } from '@/lib/agent/api'

const listRunningSessions = vi.fn()

vi.mock('@/lib/agent/api', () => ({
  listRunningSessions: (...args: unknown[]) => listRunningSessions(...args),
}))

import { useRunningAgents } from '../use-running-agents'

function session(id: string, phase: RunningAgentSession['phase'] = 'generating'): RunningAgentSession {
  return {
    id,
    title: 't',
    clone_name: null,
    session_type: 'cabin',
    started_at: '2026-12-16T00:00:00.000Z',
    stream_count: 1,
    cabin_id: 'c1',
    phase,
  }
}

function Probe({ name, counts }: { name: string; counts: Record<string, number> }) {
  counts[name] = (counts[name] ?? 0) + 1
  const agents = useRunningAgents()
  return <span data-testid={`probe-${name}`}>{agents.map((a) => `${a.id}:${a.phase ?? ''}`).join(',')}</span>
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('useRunningAgents（共享快照 · 值变才通知）', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('多个消费者共用一条轮询；内容不变不重渲染，变化才广播', async () => {
    vi.useFakeTimers()
    const counts: Record<string, number> = {}
    listRunningSessions
      .mockResolvedValueOnce({ items: [session('s1')] })
      .mockResolvedValueOnce({ items: [session('s1')] })
      .mockResolvedValueOnce({ items: [session('s1', 'background-wait')] })

    render(
      <div>
        <Probe name="a" counts={counts} />
        <Probe name="b" counts={counts} />
      </div>,
    )
    await flush()
    expect(screen.getByTestId('probe-a').textContent).toBe('s1:generating')
    expect(screen.getByTestId('probe-b').textContent).toBe('s1:generating')
    // 两个消费者只触发一次加载（模块级单例轮询）
    expect(listRunningSessions).toHaveBeenCalledTimes(1)

    const rendersA = counts.a!
    const rendersB = counts.b!

    // 第二次轮询返回内容相同的新对象/新数组 → 不通知、不重渲染
    await act(async () => {
      vi.advanceTimersByTime(2000)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(listRunningSessions).toHaveBeenCalledTimes(2)
    expect(counts.a).toBe(rendersA)
    expect(counts.b).toBe(rendersB)

    // 内容真变了才广播
    await act(async () => {
      vi.advanceTimersByTime(2000)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByTestId('probe-a').textContent).toBe('s1:background-wait')
    expect(screen.getByTestId('probe-b').textContent).toBe('s1:background-wait')
    expect(counts.a!).toBeGreaterThan(rendersA)
    expect(counts.b!).toBeGreaterThan(rendersB)
  })
})
