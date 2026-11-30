// 2026-11-30 用户：新会话窗头不要裸 slice 截断串 —— 派生口径与服务端
// services/agent/session-title.ts 对齐（去客套 / 切在第一个句读 / 最多 40 字）。
import { describe, expect, it } from 'vitest'
import { deriveSessionTitle } from '../session-title'

describe('deriveSessionTitle — 与服务端自动标题同口径', () => {
  it('去掉对话式开头，切在第一个句读', () => {
    expect(deriveSessionTitle('帮我看看登录接口为什么 401，日志在 .scratch 里'))
      .toBe('登录接口为什么 401')
  })

  it('没有句读时按 40 字封顶（不是 24 字裸截断）', () => {
    const title = deriveSessionTitle('一'.repeat(60))
    expect(title).toHaveLength(40)
  })

  it('英文客套同样去掉；只有客套时回落到原文', () => {
    expect(deriveSessionTitle('please fix the login bug')).toBe('fix the login bug')
    expect(deriveSessionTitle('帮我')).toBe('帮我')
  })
})
