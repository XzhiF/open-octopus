import { describe, expect, it } from 'vitest'
import { LONG_LIVED_BUDGET, chatStreamCount, onChatStreamChange, openChatStream } from '../conn-budget'

describe('conn-budget', () => {
  it('开流 / 释放成对计数，重复释放不重复扣', () => {
    const before = chatStreamCount()
    const release = openChatStream()
    expect(chatStreamCount()).toBe(before + 1)
    release()
    release()
    expect(chatStreamCount()).toBe(before)
  })

  it('开流与释放都通知监听者', () => {
    let calls = 0
    const off = onChatStreamChange(() => { calls += 1 })
    const release = openChatStream()
    expect(calls).toBe(1)
    release()
    expect(calls).toBe(2)
    off()
    expect(LONG_LIVED_BUDGET).toBe(4)
  })
})
