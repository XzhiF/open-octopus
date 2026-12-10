import { describe, it, expect } from 'vitest'
import {
  WINDOW_Z_BASE,
  WINDOW_Z_CAP,
  checkInvariants,
  emptyStack,
  normalize,
  orderOf,
  raiseToTop,
  registerTop,
  release,
  topOf,
  zOf,
} from '../focus-stack'

const reg = (ids: string[]) => ids.reduce((s, id) => registerTop(s, { id, family: 'window' }), emptyStack())

describe('focus-stack · 位置即层级', () => {
  it('空栈：top 为 null，z 落在窗层区间', () => {
    expect(topOf(emptyStack())).toBeNull()
    expect(orderOf(emptyStack())).toEqual([])
    expect(zOf(emptyStack(), 'x')).toBeGreaterThanOrEqual(WINDOW_Z_BASE)
    expect(zOf(emptyStack(), 'x')).toBeLessThan(WINDOW_Z_BASE + WINDOW_Z_CAP)
  })

  it('注册即栈顶（新窗天然最上，不依赖任何事件时序）', () => {
    const s = reg(['w1', 'w2', 'w3'])
    expect(orderOf(s)).toEqual(['w1', 'w2', 'w3'])
    expect(topOf(s)).toBe('w3')
    expect(zOf(s, 'w3')).toBeGreaterThan(zOf(s, 'w2'))
    expect(zOf(s, 'w2')).toBeGreaterThan(zOf(s, 'w1'))
  })

  it('raise：把已有项移到栈顶，不改变其他项的相对顺序', () => {
    const s = raiseToTop(reg(['w1', 'w2', 'w3']), 'w1')
    expect(orderOf(s)).toEqual(['w2', 'w3', 'w1'])
    expect(topOf(s)).toBe('w1')
  })

  it('raise 未注册的 id：视作注册并置顶', () => {
    const s = raiseToTop(reg(['w1']), 'ww9')
    expect(orderOf(s)).toEqual(['w1', 'ww9'])
  })

  it('重复 raise 幂等（连点同一扇窗不会堆重复项）', () => {
    let s = reg(['w1', 'w2'])
    s = raiseToTop(s, 'w1')
    s = raiseToTop(s, 'w1')
    s = raiseToTop(s, 'w1')
    expect(orderOf(s)).toEqual(['w2', 'w1'])
  })

  it('重复 register 同一个 id 只保留一次，并置顶（StrictMode 双挂载安全）', () => {
    let s = reg(['w1', 'w2'])
    s = registerTop(s, { id: 'w1', family: 'window' })
    s = registerTop(s, { id: 'w1', family: 'window' })
    expect(orderOf(s)).toEqual(['w2', 'w1'])
  })

  it('release 幂等；释放后其余项仍然严格递增', () => {
    let s = reg(['w1', 'w2', 'w3'])
    s = release(s, 'w2')
    expect(orderOf(s)).toEqual(['w1', 'w3'])
    const again = release(s, 'w2')
    expect(again).toBe(s)
    expect(checkInvariants(s).ok).toBe(true)
  })

  it('任意操作序列下：z 唯一、严格递增、全部落在窗层区间（不变量）', () => {
    const ops: Array<(s: ReturnType<typeof reg>) => ReturnType<typeof reg>> = [
      (s) => registerTop(s, { id: 'w4', family: 'window' }),
      (s) => raiseToTop(s, 'w1'),
      (s) => release(s, 'w2'),
      (s) => raiseToTop(s, 'w4'),
      (s) => registerTop(s, { id: 'w5', family: 'window' }),
      (s) => raiseToTop(s, 'w3'),
    ]
    let s = reg(['w1', 'w2', 'w3'])
    for (const op of ops) {
      s = op(s)
      const inv = checkInvariants(s)
      expect(inv.ok, inv.errors.join('; ')).toBe(true)
      const zs = orderOf(s).map((id) => zOf(s, id))
      expect(new Set(zs).size).toBe(zs.length)
    }
  })

  it('回绕不再是问题：注册满 CAP 次后 z 仍在区间内且严格递增', () => {
    const ids = Array.from({ length: WINDOW_Z_CAP }, (_, i) => `w${i}`)
    const s = reg(ids)
    expect(orderOf(s)).toHaveLength(WINDOW_Z_CAP)
    expect(checkInvariants(s).ok).toBe(true)
    expect(zOf(s, ids[ids.length - 1])).toBe(WINDOW_Z_BASE + WINDOW_Z_CAP - 1)
  })

  it('超过 CAP：只保留最近注册的 CAP 条（老的早被遮挡，丢弃不影响观感）', () => {
    const ids = Array.from({ length: WINDOW_Z_CAP + 5 }, (_, i) => `w${i}`)
    const s = reg(ids)
    expect(orderOf(s)).toHaveLength(WINDOW_Z_CAP)
    expect(orderOf(s)[0]).toBe('w5')
    expect(topOf(s)).toBe(`w${WINDOW_Z_CAP + 4}`)
    expect(checkInvariants(s).ok).toBe(true)
  })

  it('normalize 幂等', () => {
    const s = reg(['w1', 'w2', 'w1'])
    expect(orderOf(normalize(s))).toEqual(orderOf(s))
    expect(orderOf(normalize(normalize(s)))).toEqual(orderOf(s))
  })

  it('z 与栈位置一一对应：index 0 = BASE', () => {
    const s = reg(['a', 'b', 'c'])
    expect(zOf(s, 'a')).toBe(WINDOW_Z_BASE)
    expect(zOf(s, 'b')).toBe(WINDOW_Z_BASE + 1)
    expect(zOf(s, 'c')).toBe(WINDOW_Z_BASE + 2)
  })
})
