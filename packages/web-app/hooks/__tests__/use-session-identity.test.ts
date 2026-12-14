// 会话身份贴纸（2026-12-14 用户实机 bug）：新建会话选的分身，输入框下方却显示
// 「主 Agent」。根因是建会话的时序 —— useSessionIdentity 的首次 GET 先于
// setSessionRole 的 PUT，返回 null 后就再没有刷新；写卡完必须补读一次。

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

vi.mock('@/lib/agent/api', () => ({
  getSessionRole: vi.fn(),
  setSessionRole: vi.fn(),
  getCloneSessionRole: vi.fn(),
}))

import * as api from '@/lib/agent/api'
import { useSessionIdentity } from '../use-session-identity'

const emptyState = {
  session_id: 's1',
  active_expert: null,
  active_kind: 'clone',
  expert: null,
  clone: null,
  revision: 0,
  delivered_revision: 0,
}

const cloneState = {
  ...emptyState,
  active_expert: 'kjm-dev',
  clone: { id: 'kjm-dev', display_name: '康家铭开发分身' },
  revision: 1,
  delivered_revision: 1,
}

const getRole = vi.mocked(api.getSessionRole)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useSessionIdentity', () => {
  it('写卡后 refresh 能补到分身身份（首次 GET 早于 PUT 返回 null）', async () => {
    getRole.mockResolvedValueOnce(emptyState as never)
    getRole.mockResolvedValueOnce(cloneState as never)

    const { result } = renderHook(() => useSessionIdentity({ kind: 'agent', sessionId: 's1' }))
    await waitFor(() => expect(result.current.loaded).toBe(true))
    expect(result.current.activeName).toBeNull()
    expect(result.current.label).toBeNull()

    await act(async () => { await result.current.refresh() })

    expect(result.current.activeName).toBe('kjm-dev')
    expect(result.current.label).toBe('康家铭开发分身')
  })

  it('并发读取时旧响应不覆盖新响应', async () => {
    let resolveOld!: (value: unknown) => void
    getRole.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }) as never)
    getRole.mockResolvedValueOnce(cloneState as never)

    const { result } = renderHook(() => useSessionIdentity({ kind: 'agent', sessionId: 's1' }))
    // 第二次请求（refresh）先返回分身身份
    await act(async () => { await result.current.refresh() })
    expect(result.current.activeName).toBe('kjm-dev')

    // 第一次请求后返回 null —— 序号守卫必须丢掉它
    await act(async () => {
      resolveOld(emptyState)
      await Promise.resolve()
    })
    expect(result.current.activeName).toBe('kjm-dev')
  })

  it('无会话（sessionId=null）→ 基础身份且 loaded=true', async () => {
    const { result } = renderHook(() => useSessionIdentity({ kind: 'agent', sessionId: null }))
    await waitFor(() => expect(result.current.loaded).toBe(true))
    expect(result.current.activeName).toBeNull()
    expect(getRole).not.toHaveBeenCalled()
  })
})
