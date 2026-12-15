import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { CockpitCrewTile, CockpitCrewTiles, type CockpitCrewTileProps } from '../CockpitCrewTile'
import { CREW_CLIPS } from '../pose-model'
import { doneClips } from '../crew-motion'
import { resetWinStreamingForTest, setWinStreaming } from '../../chat/win-streaming'

const reduceFlag = vi.hoisted(() => ({ value: false }))

vi.mock('../use-prefers-reduced-motion', () => ({
  usePrefersReducedMotion: () => reduceFlag.value,
}))
vi.mock('../CockpitPoseSprite', () => ({
  CockpitPoseSprite: (props: {
    pose: string
    clip?: number | null
    clips?: readonly { no: number }[]
  }) => (
    <span
      data-testid="mock-sprite"
      data-pose={props.pose}
      data-clip={props.clip}
      data-no={props.clips?.[props.clip ?? -1]?.no}
    />
  ),
}))

function tile(overrides: Partial<CockpitCrewTileProps> = {}) {
  return (
    <CockpitCrewTile crew="xiyin" x={0} y={0} w={400} h={400} winId="w1" {...overrides} />
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  reduceFlag.value = false
  resetWinStreamingForTest()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('CockpitCrewTile · 状态驱动 + 随机轮播', () => {
  it('待命瓦片按洗牌袋轮播，一轮能看到全部 13 支', () => {
    render(tile())
    const el = () => screen.getByTestId('cockpit-crew-tile-xiyin')
    expect(el().getAttribute('data-mode')).toBe('ambient')
    expect(el().querySelector('[data-testid="mock-sprite"]')).toBeTruthy()

    const seen = new Set<string | null>([el().getAttribute('data-clip')])
    for (let i = 0; i < 90; i++) {
      act(() => { vi.advanceTimersByTime(2_000) })
      seen.add(el().getAttribute('data-clip'))
    }
    expect(seen.size).toBe(13)
  })

  it('主通讯台回复中 → chat 模式，只在 thinking / typing / working 三支里轮换', () => {
    render(tile({ winId: 'main', mainStreaming: true }))
    const el = () => screen.getByTestId('cockpit-crew-tile-xiyin')
    expect(el().getAttribute('data-mode')).toBe('chat')
    // 抽到 chat 片段前先显示 typing（11 号）
    expect(el().getAttribute('data-clip-no')).toBe('11')

    const seen = new Set<string | null>([el().getAttribute('data-clip-no')])
    for (let i = 0; i < 6; i++) {
      act(() => { vi.advanceTimersByTime(7_000) })
      seen.add(el().getAttribute('data-clip-no'))
    }
    expect([...seen].every((no) => no !== null && ['2', '11', '13'].includes(no))).toBe(true)
    expect(seen.size).toBeGreaterThan(1)
  })

  it('浮窗 streaming 按窗上报：该格切 chat，停下后播收尾动作', () => {
    render(tile({ crew: 'qingning', winId: 'w2' }))
    const el = () => screen.getByTestId('cockpit-crew-tile-qingning')
    expect(el().getAttribute('data-mode')).toBe('ambient')

    act(() => { setWinStreaming('w2', true) })
    expect(el().getAttribute('data-mode')).toBe('chat')
    act(() => { vi.advanceTimersByTime(7_000) })
    const before = el().getAttribute('data-clip')

    act(() => { setWinStreaming('w2', false) })
    expect(el().getAttribute('data-mode')).toBe('ambient')
    const done = new Set(doneClips(CREW_CLIPS.qingning).map(String))
    expect(done.has(el().getAttribute('data-clip') ?? '')).toBe(true)
    expect(el().getAttribute('data-clip')).not.toBe(before)
  })

  it('舱面 mood alert / working → 等待 / 作业主拍模式', () => {
    const { rerender } = render(tile({ mood: 'alert' }))
    expect(screen.getByTestId('cockpit-crew-tile-xiyin').getAttribute('data-mode')).toBe('waiting')
    rerender(tile({ mood: 'working' }))
    expect(screen.getByTestId('cockpit-crew-tile-xiyin').getAttribute('data-mode')).toBe('working')
  })

  it('reduced-motion → 渲染当前片段缩略图，不挂视频 sprite', () => {
    reduceFlag.value = true
    render(tile())
    const el = screen.getByTestId('cockpit-crew-tile-xiyin')
    expect(el.querySelector('[data-testid="mock-sprite"]')).toBeNull()
    const img = el.querySelector('img')
    expect(img?.getAttribute('src')).toBe(CREW_CLIPS.xiyin.clips[CREW_CLIPS.xiyin.entry]!.thumb)
  })

  it('CockpitCrewTiles 按格位把窗口 id 传给对应船员', () => {
    render(
      <CockpitCrewTiles
        count={2}
        slots={['main', 'w2']}
        rects={[
          { x: 0, y: 0, w: 400, h: 400 },
          { x: 400, y: 0, w: 400, h: 400 },
        ]}
      />,
    )
    act(() => { setWinStreaming('w2', true) })
    expect(screen.getByTestId('cockpit-crew-tile-qingning').getAttribute('data-mode')).toBe('chat')
    expect(screen.getByTestId('cockpit-crew-tile-xiyin').getAttribute('data-mode')).toBe('ambient')
  })
})
