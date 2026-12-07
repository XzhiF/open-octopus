// 「这是舱主对话吗」判据（2026-12-06 用户实机 bug 的回归锁）。
//
// bug：舱内点「开启新对话」，新会话身份被钉成汐音舰长只读、切换选择器不传、
// placeholder 写「问汐音舰长…」。根因是用 cabinId（在舱里）代替
// main_session_id（是舱主对话）。

import { describe, it, expect } from 'vitest'
import { isCabinMainThread } from '../cabin-thread'

const base = { cabinId: 'cabin-1', cabinMainSessionId: 'sess-main' }

describe('isCabinMainThread', () => {
  it('舱主会话 → true（保留固定汐音只读的既有设计）', () => {
    expect(isCabinMainThread({ ...base, sessionId: 'sess-main' })).toBe(true)
  })

  it('舱内其它会话 → false（默认主 Agent、可切分身）', () => {
    expect(isCabinMainThread({ ...base, sessionId: 'sess-other' })).toBe(false)
  })

  it('舱内新建草稿（sessionId 为 null）→ false —— 这是本次 bug 的主场景', () => {
    expect(isCabinMainThread({ ...base, sessionId: null })).toBe(false)
    expect(isCabinMainThread({ ...base })).toBe(false)
  })

  it('任务线程 → false（身份按任务状态派生，不是舱主对话）', () => {
    expect(isCabinMainThread({ ...base, sessionId: 'sess-main', taskThread: true })).toBe(false)
  })

  it('不在舱里 → false', () => {
    expect(isCabinMainThread({ sessionId: 'sess-main', cabinMainSessionId: 'sess-main' })).toBe(false)
    expect(isCabinMainThread({ cabinId: null, cabinMainSessionId: 'sess-main', sessionId: 'sess-main' })).toBe(false)
  })

  it('老调用方没传 cabinMainSessionId → false（宁可给普通会话的默认可切，也不硬钉汐音）', () => {
    expect(isCabinMainThread({ cabinId: 'cabin-1', sessionId: 'sess-main' })).toBe(false)
  })
})
