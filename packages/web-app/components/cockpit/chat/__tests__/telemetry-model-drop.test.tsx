// 通讯台 MODEL 弹层：切换模型只换模型，思考强度 / 上下文跟随该模型保存的预设。

import { render, fireEvent, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { CockpitStateProvider } from '../../state/CockpitStateProvider'
import type { CockpitChatApi } from '../../state/cockpit-state'
import { CockpitConsoleTelemetry } from '../CockpitConsoleTelemetry'

vi.mock('../../bridge/use-cabin-usage', () => ({
  useCabinUsage: () => ({ usage: null, stale: false }),
}))

function chatWith(spies: {
  setModel: (id: string) => void
  setEffort: (effort: CockpitChatApi['effort']) => void
  setContext: (context: CockpitChatApi['contextWindow']) => void
}): CockpitChatApi {
  return {
    model: 'se',
    effort: 'low',
    contextWindow: '200k',
    presets: {
      'pro-max': { effort: 'high', context: '1m' },
      pro: { effort: 'max', context: '1m' },
      se: { effort: 'low', context: '200k' },
    },
    streaming: false,
    queueDepth: 0,
    canSend: true,
    contextUsage: null,
    usage: null,
    submit() {},
    stop() {},
    ...spies,
  }
}

function renderTelemetry(chat: CockpitChatApi) {
  const { container } = render(
    <CockpitStateProvider entryCabinId="cabin-1">
      <div className="ck12-comms">
        <CockpitConsoleTelemetry chat={chat} />
      </div>
    </CockpitStateProvider>,
  )
  return container
}

describe('通讯台 MODEL 弹层 — 每模型预设不被切换覆盖', () => {
  it('点 pro 只调 setModel；思考强度 / 上下文留给它自己的预设', () => {
    const spies = { setModel: vi.fn(), setEffort: vi.fn(), setContext: vi.fn() }
    renderTelemetry(chatWith(spies))

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    fireEvent.click(screen.getByTestId('cockpit-model-pro'))

    expect(spies.setModel).toHaveBeenCalledWith('pro')
    expect(spies.setEffort).not.toHaveBeenCalled()
    expect(spies.setContext).not.toHaveBeenCalled()
  })

  it('列表里的预设列读本机保存值（pro = 极深 · 1M）', () => {
    renderTelemetry(chatWith({ setModel() {}, setEffort() {}, setContext() {} }))

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    expect(screen.getByTestId('cockpit-model-pro')).toHaveTextContent('极深 · 1M')
  })
})
