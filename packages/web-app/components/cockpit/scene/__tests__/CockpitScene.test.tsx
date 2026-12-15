// 舱景切幕回归：桌面端 <img> 直连原 URL 要 ~15s 才回响应 → 文字变了背景不换。
// 改成 fetch → blob URL 后，切幕应立即挂上目标幕（blob 优先，失败回退原 URL）。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'

const state = vi.hoisted(() => ({ sceneIndex: 0 }))

vi.mock('../../state/CockpitStateProvider', () => ({
  useCockpitState: () => ({ sceneIndex: state.sceneIndex }),
}))

import { CockpitScene } from '../CockpitScene'
import { SCENES } from '../scene-model'
import { __resetSceneMediaCache } from '../scene-blob'

class FakeImage {
  src = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  decode() { return Promise.resolve() }
}

function sceneImgs() {
  return [...document.querySelectorAll('.ck12-scene-img')].map((im) => ({
    scene: im.getAttribute('data-scene'),
    src: im.getAttribute('src'),
  }))
}

beforeEach(() => {
  state.sceneIndex = 0
  __resetSceneMediaCache()
  vi.stubGlobal('Image', FakeImage)
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as unknown as { matchMedia?: unknown }).matchMedia
})

describe('CockpitScene · 切幕', () => {
  it('场景图先 fetch 成 blob URL 再挂到 <img>', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['x']) })
    vi.stubGlobal('fetch', fetchMock)
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn((blob: Blob) => `blob:scene-${(blob as Blob & { size: number }).size}`),
    })

    const { rerender } = render(<CockpitScene />)
    await waitFor(() => {
      expect(sceneImgs()[0]?.src).toBe('blob:scene-1')
    })
    expect(fetchMock).toHaveBeenCalledWith(SCENES[0]!.file, { cache: 'force-cache' })

    state.sceneIndex = 1
    rerender(<CockpitScene />)
    await waitFor(() => {
      const imgs = sceneImgs()
      expect(imgs.find((i) => i.scene === 'in')?.src).toBe('blob:scene-1')
    })
    delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL
  })

  it('fetch 失败回退原 URL，切幕照常翻面', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const { rerender } = render(<CockpitScene />)
    state.sceneIndex = 1
    await act(async () => {
      rerender(<CockpitScene />)
      await Promise.resolve()
      await Promise.resolve()
    })
    await waitFor(() => {
      const imgs = sceneImgs()
      expect(imgs.find((i) => i.scene === 'in')?.src).toBe(SCENES[1]!.file)
      expect(imgs.find((i) => i.scene === 'out')?.src).toBe(SCENES[0]!.file)
    })
  })

  it('HUD 文案已切但场景不该停在旧幕（无 blob 环境兜底同样换图）', async () => {
    const { rerender } = render(<CockpitScene />)
    expect(screen.getByTestId('cockpit-scene').querySelector('[data-scene="in"]')?.getAttribute('src'))
      .toBe(SCENES[0]!.file)
    state.sceneIndex = 2
    await act(async () => {
      rerender(<CockpitScene />)
      await Promise.resolve()
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(screen.getByTestId('cockpit-scene').querySelector('[data-scene="in"]')?.getAttribute('src'))
        .toBe(SCENES[2]!.file)
    })
  })
})
