import { describe, expect, it } from 'vitest'
import { CREW_CLIPS, createClipBag } from '../pose-model'
import {
  crewRotateMode, doneClips, drawRotationClip, pickDoneClip, rotationDelay,
  type RotationBags,
} from '../crew-motion'

function makeBags(): RotationBags {
  return {
    ambient: createClipBag(),
    waiting: createClipBag(),
    working: createClipBag(),
    chat: createClipBag(),
  }
}

describe('crew-motion · 状态 → 轮播模式', () => {
  it('streaming 优先 chat；mood alert → waiting、working → working；其余 ambient', () => {
    expect(crewRotateMode({ streaming: true, mood: 'alert' })).toBe('chat')
    expect(crewRotateMode({ streaming: false, mood: 'alert' })).toBe('waiting')
    expect(crewRotateMode({ streaming: false, mood: 'working' })).toBe('working')
    expect(crewRotateMode({ streaming: false, mood: 'idle' })).toBe('ambient')
    expect(crewRotateMode({ streaming: false, mood: 'worried' })).toBe('ambient')
    expect(crewRotateMode({ streaming: false, mood: 'sleep' })).toBe('ambient')
  })
})

describe('crew-motion · 洗牌袋轮播', () => {
  for (const crew of ['xiyin', 'qingning', 'ziyuan'] as const) {
    it(`${crew} 待命一轮覆盖全部 13 支，且相邻两次不重复`, () => {
      const table = CREW_CLIPS[crew]
      const bags = makeBags()
      const seen = new Set<number>()
      let current: number | null = null
      for (let i = 0; i < table.clips.length; i++) {
        const next = drawRotationClip({
          mode: 'ambient', table, bags,
          waitingMain: { current: false }, workingMain: { current: false }, current,
        })
        expect(next).toBeGreaterThanOrEqual(0)
        expect(next).toBeLessThan(table.clips.length)
        if (current !== null) expect(next).not.toBe(current)
        seen.add(next)
        current = next
      }
      expect(seen.size).toBe(13)
    })
  }

  it('等待模式 alert 主拍隔拍 + 其余 12 支穿插，24 拍看全 13 支', () => {
    const table = CREW_CLIPS.xiyin
    const bags = makeBags()
    const waitingMain = { current: false }
    const seen = new Set<number>()
    let current: number | null = null
    for (let i = 0; i < 24; i++) {
      const next = drawRotationClip({
        mode: 'waiting', table, bags,
        waitingMain, workingMain: { current: false }, current,
      })
      seen.add(next)
      current = next
    }
    expect(seen.size).toBe(13)
    expect(seen.has(table.poseClip('alert'))).toBe(true)
  })

  it('作业模式 working 主拍隔拍 + 其余 12 支穿插，24 拍看全 13 支', () => {
    const table = CREW_CLIPS.xiyin
    const bags = makeBags()
    const workingMain = { current: false }
    const seen = new Set<number>()
    let current: number | null = null
    for (let i = 0; i < 24; i++) {
      const next = drawRotationClip({
        mode: 'working', table, bags,
        waitingMain: { current: false }, workingMain, current,
      })
      seen.add(next)
      current = next
    }
    expect(seen.size).toBe(13)
    expect(seen.has(table.poseClip('working'))).toBe(true)
  })

  it('回复中只在 thinking / typing / working 三支里轮换', () => {
    const table = CREW_CLIPS.xiyin
    const bags = makeBags()
    const allowed = new Set(table.chat)
    const seen = new Set<number>()
    let current: number | null = null
    for (let i = 0; i < 6; i++) {
      const next = drawRotationClip({
        mode: 'chat', table, bags,
        waitingMain: { current: false }, workingMain: { current: false }, current,
      })
      expect(allowed.has(next)).toBe(true)
      seen.add(next)
      current = next
    }
    expect([...seen].sort()).toEqual([...allowed].sort())
  })
})

describe('crew-motion · 收尾动作与节拍', () => {
  it('收尾候选是 cheer / smile / wink 去重后的片段，且尽量避开当前片段', () => {
    const table = CREW_CLIPS.xiyin
    expect(doneClips(table)).toEqual([8, 0, 11])
    expect(pickDoneClip(table, 8, () => 0)).toBe(0)
    expect(pickDoneClip(table, null, () => 0)).toBe(8)
    const qn = CREW_CLIPS.qingning
    expect(doneClips(qn).length).toBeGreaterThan(0)
    expect(doneClips(qn)).toContain(pickDoneClip(qn, null, () => 0))
  })

  it('首拍按模式收紧，瓦片可加 stagger 错峰', () => {
    expect(rotationDelay('ambient', true, () => 0)).toBe(3500)
    expect(rotationDelay('ambient', true, () => 0, 1500)).toBe(5000)
    expect(rotationDelay('ambient', false, () => 0, 1500)).toBe(5500)
    expect(rotationDelay('waiting', true, () => 0)).toBe(4200)
    expect(rotationDelay('working', true, () => 0)).toBe(5000)
    expect(rotationDelay('chat', true, () => 0)).toBe(2400)
  })
})
