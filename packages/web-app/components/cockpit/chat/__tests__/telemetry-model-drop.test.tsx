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
    seed() {},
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

describe('通讯台 MODEL 弹层 — 引擎维度（2026-12-03）', () => {
  it('点 Pi SDK 只调 setProvider(pi)，不直接改模型', () => {
    const setProvider = vi.fn()
    const setModel = vi.fn()
    renderTelemetry({
      ...chatWith({ setModel, setEffort() {}, setContext() {} }),
      provider: 'claude',
      pendingProvider: null,
      setProvider,
    })

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    fireEvent.click(screen.getByTestId('cockpit-provider-pi'))

    expect(setProvider).toHaveBeenCalledWith('pi')
    expect(setModel).not.toHaveBeenCalled()
  })

  it('有待生效引擎 → 芯片显示「⇄ pi 待生效」，弹层标「发送后生效」', () => {
    renderTelemetry({
      ...chatWith({ setModel() {}, setEffort() {}, setContext() {} }),
      provider: 'claude',
      pendingProvider: 'pi',
      setProvider() {},
    })

    expect(screen.getByTestId('cockpit-con-model-pending')).toHaveTextContent('pi 待生效')
    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    expect(screen.getByText('发送后生效')).toBeTruthy()
  })
})

describe('通讯台 MODEL 弹层 — 自动压缩点（2026-12-11）', () => {
  // 全舱 chat 的模型弹层是独立实现（不是 classic 的 ComposerModelPopover），
  // 自动压缩点曾只在 classic 落地 —— 这条锁住全舱也必须有同一个控件。
  it('Claude 200K：控件在但禁用，提示先切 1M；标题已改名「模型窗口」', () => {
    renderTelemetry({
      ...chatWith({ setModel() {}, setEffort() {}, setContext() {} }),
      provider: 'claude',
      contextWindow: '200k',
    })

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    const box = screen.getByLabelText('启用自动压缩点')
    expect(box).toBeDisabled()
    expect(screen.getByText('模型窗口')).toBeTruthy()
    expect(screen.queryByText('最大上下文')).toBeNull()
  })

  it('Claude 1M：勾上启用 → 写入默认压缩点 400K', () => {
    const setAutoCompactWindow = vi.fn()
    renderTelemetry({
      ...chatWith({ setModel() {}, setEffort() {}, setContext() {} }),
      provider: 'claude',
      contextWindow: '1m',
      autoCompactWindow: null,
      setAutoCompactWindow,
    })

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    fireEvent.click(screen.getByLabelText('启用自动压缩点'))
    expect(setAutoCompactWindow).toHaveBeenCalledWith(400_000)
  })

  it('Pi：按窗口百分比给出滑块，拖动写回百分比', () => {
    const setAutoCompactPercent = vi.fn()
    renderTelemetry({
      ...chatWith({ setModel() {}, setEffort() {}, setContext() {} }),
      provider: 'pi',
      modelContextWindow: 1_048_576,
      autoCompactPercent: 40,
      setAutoCompactPercent,
    })

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    const slider = screen.getByLabelText('自动压缩点')
    fireEvent.change(slider, { target: { value: '60' } })
    expect(setAutoCompactPercent).toHaveBeenCalledWith(60)
  })
})

describe('通讯台 MODEL 弹层 — 未配置引擎隐藏（2026-12-17）', () => {
  it('只配置 Pi 时不显示双引擎切换，只列 Pi 模型', () => {
    renderTelemetry({
      ...chatWith({ setModel() {}, setEffort() {}, setContext() {} }),
      provider: 'pi',
      model: 'gw/deepseek-v4-flash',
      modelDisplay: 'deepseek-v4-flash',
      availableProviders: ['pi'],
      setProvider() {},
      modelOptions: [
        { id: 'gw/deepseek-v4-flash', label: 'DeepSeek V4 Flash', provider: 'gw' },
      ],
    })

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    expect(screen.queryByTestId('cockpit-provider-claude')).toBeNull()
    expect(screen.queryByTestId('cockpit-provider-pi')).toBeNull()
    expect(screen.getByText('DeepSeek V4 Flash')).toBeTruthy()
  })

  it('两个引擎都没配置时不回落假档位，芯片显示未配置模型', () => {
    renderTelemetry({
      ...chatWith({ setModel() {}, setEffort() {}, setContext() {} }),
      provider: 'claude',
      availableProviders: [],
      setProvider() {},
      modelOptions: [],
    })

    expect(screen.getByTestId('cockpit-con-model')).toHaveTextContent('未配置模型')
    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    expect(screen.getByTestId('cockpit-model-unconfigured')).toBeTruthy()
    expect(screen.queryByTestId('cockpit-model-pro-max')).toBeNull()
  })
})

describe('通讯台 MODEL 芯片 — pi 显示真实模型名（2026-12-03）', () => {
  it('芯片与列表都显示解析后的真实模型，别名退为小标签', () => {
    renderTelemetry({
      ...chatWith({ setModel() {}, setEffort() {}, setContext() {} }),
      provider: 'pi',
      model: 'pro',
      modelDisplay: 'deepseek-v4-flash',
      modelTiers: {
        'pro-max': 'deepseek-v4-flash',
        pro: 'deepseek-v4-flash',
        se: 'deepseek-v4-flash',
      },
    })

    expect(screen.getByTestId('cockpit-con-model')).toHaveTextContent('pi · deepseek-v4-flash')

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    const row = screen.getByTestId('cockpit-model-pro')
    expect(row).toHaveTextContent('deepseek-v4-flash')
    expect(row).toHaveTextContent('pro')
  })

  it('有真实模型列表时，不再出现 pro-max / pro / se 档位行', () => {
    renderTelemetry({
      ...chatWith({ setModel() {}, setEffort() {}, setContext() {} }),
      provider: 'pi',
      model: 'gzmiyuan/deepseek-v4-flash',
      modelDisplay: 'deepseek-v4-flash',
      modelOptions: [
        { id: 'gzmiyuan/deepseek-v4-flash', label: 'DeepSeek V4 Flash', provider: 'gzmiyuan' },
      ],
    })

    fireEvent.click(screen.getByTestId('cockpit-con-model'))
    expect(screen.queryByTestId('cockpit-model-pro')).toBeNull()
    expect(screen.queryByTestId('cockpit-model-pro-max')).toBeNull()
    expect(screen.queryByTestId('cockpit-model-se')).toBeNull()
    expect(screen.getByText('DeepSeek V4 Flash')).toBeTruthy()
  })
})
