// 时空隧道窗口 store：同舱去重 / 4 扇上限 / 收起恢复 / 汇报标注 / 未读。
// 只验本地界面状态；窗里的消息属于目标舱主会话（服务端真源），不在这里造。

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bumpGateUnread, clearGateUnread, closeAllGates, closeGate, focusGate,
  gatePickerOpenSnapshot, gateWinsSnapshot, openGateWindow, patchGateRect, resetGateStoreForTests,
  setGateMark, setGateMin, setGatePickerOpen, toggleGatePicker,
} from '../gate-store'
import { GATE_LIMIT } from '../gate-model'

const rect = { x: 10, y: 20, w: 800, h: 600 }

describe('gate-store', () => {
  beforeEach(() => {
    resetGateStoreForTests()
    vi.restoreAllMocks()
  })

  it('开第一扇：几何照传、默认编队汇报、fresh、未收起', () => {
    expect(openGateWindow('obs', rect)).toBe('opened')
    const [gate] = gateWinsSnapshot()
    expect(gateWinsSnapshot()).toHaveLength(1)
    expect(gate).toMatchObject({ cabinId: 'obs', rect, min: false, mark: '编队汇报', unread: 0, fresh: true })
  })

  it('同舱再开 = 聚焦已有窗（恢复最小化），不重复开', () => {
    openGateWindow('obs', rect)
    const id = gateWinsSnapshot()[0]!.id
    setGateMin(id, true)
    expect(openGateWindow('obs', rect)).toBe('focused')
    expect(gateWinsSnapshot()).toHaveLength(1)
    expect(gateWinsSnapshot()[0]!.min).toBe(false)
  })

  it(`同时最多 ${GATE_LIMIT} 扇：第 5 扇返回 full`, () => {
    for (let i = 0; i < GATE_LIMIT; i += 1) {
      expect(openGateWindow(`cabin-${i}`, rect)).toBe('opened')
    }
    expect(openGateWindow('cabin-extra', rect)).toBe('full')
    expect(gateWinsSnapshot()).toHaveLength(GATE_LIMIT)
  })

  it('收起 / 聚焦 / 关闭', () => {
    openGateWindow('obs', rect)
    const id = gateWinsSnapshot()[0]!.id
    setGateMin(id, true)
    expect(gateWinsSnapshot()[0]!.min).toBe(true)
    focusGate(id)
    expect(gateWinsSnapshot()[0]!.min).toBe(false)
    closeGate(id)
    expect(gateWinsSnapshot()).toHaveLength(0)
  })

  it('聚焦广播 octopus:gate-focus（窗自己 bump z）', () => {
    openGateWindow('obs', rect)
    const id = gateWinsSnapshot()[0]!.id
    const listener = vi.fn()
    window.addEventListener('octopus:gate-focus', listener)
    focusGate(id)
    window.removeEventListener('octopus:gate-focus', listener)
    expect(listener).toHaveBeenCalled()
    const event = listener.mock.calls[0]![0] as CustomEvent<{ id: string }>
    expect(event.detail.id).toBe(id)
  })

  it('汇报标注 / 未读 / 几何就地更新', () => {
    openGateWindow('obs', rect)
    const id = gateWinsSnapshot()[0]!.id
    setGateMark(id, '任务汇报')
    expect(gateWinsSnapshot()[0]!.mark).toBe('任务汇报')

    bumpGateUnread(id)
    bumpGateUnread(id)
    expect(gateWinsSnapshot()[0]!.unread).toBe(2)
    clearGateUnread(id)
    expect(gateWinsSnapshot()[0]!.unread).toBe(0)

    patchGateRect(id, { x: 4, y: 52, w: 1200, h: 800 })
    expect(gateWinsSnapshot()[0]!.rect).toEqual({ x: 4, y: 52, w: 1200, h: 800 })
  })

  it('换入口舱整层清空', () => {
    openGateWindow('obs', rect)
    openGateWindow('mobile', rect)
    closeAllGates()
    expect(gateWinsSnapshot()).toHaveLength(0)
  })

  it('星门选择器开合是独立信号', () => {
    expect(gatePickerOpenSnapshot()).toBe(false)
    toggleGatePicker()
    expect(gatePickerOpenSnapshot()).toBe(true)
    setGatePickerOpen(false)
    expect(gatePickerOpenSnapshot()).toBe(false)
  })
})
