// 「这是舱主对话吗」判据（2026-12-06 用户实机 bug 的回归锁）。
//
// bug：舱内点「开启新对话」，新会话身份被钉成汐音舰长只读、切换选择器不传、
// placeholder 写「问汐音舰长…」。根因是用 cabinId（在舱里）代替
// main_session_id（是舱主对话）。

import { describe, it, expect } from 'vitest'
import { isCabinMainThread, isCabinTaskThread } from '../cabin-thread'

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

// 2026-12-14 用户实机 bug：舱壳里左栏点开的普通会话、舱外任务全变成只读条
// 「汐音代你在与作者对话 · 你的决定都在主对话」，输入框整个消失。
// 修法：只读条整体退役（任务线也有自己的输入框），这条判据只决定「← 回主对话」
// 导航条出不出现 —— 普通会话不是任务线程，不该挂。
describe('isCabinTaskThread（舱内任务线的「← 回主对话」条）', () => {
  const base = {
    cabinId: 'cabin-1',
    cabinMainSessionId: 'sess-main',
    sessionId: 'sess-task',
    taskThread: true,
  }

  it('舱内任务线 → true', () => {
    expect(isCabinTaskThread(base)).toBe(true)
  })

  it('舱内普通会话（左栏点开）→ false —— 不是任务线程，不挂导航条', () => {
    expect(isCabinTaskThread({ ...base, taskThread: false })).toBe(false)
  })

  it('舱主会话本身 → false', () => {
    expect(isCabinTaskThread({ ...base, sessionId: 'sess-main' })).toBe(false)
  })

  it('编队直连窗 → false（这扇窗就是跟该 agent 的直聊）', () => {
    expect(isCabinTaskThread({ ...base, directThreadIdentity: '执行者 · task-doer' })).toBe(false)
  })

  it('不在舱里 → false', () => {
    expect(isCabinTaskThread({ ...base, cabinId: null, cabinMainSessionId: null })).toBe(false)
  })
})
