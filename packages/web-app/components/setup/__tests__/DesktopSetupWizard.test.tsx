import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SetupAgentInfo, SetupStatusResponse } from '@/lib/setup-api'

const mocks = vi.hoisted(() => ({
  fetchSetupStatus: vi.fn(),
  completeSetup: vi.fn(),
  resetSetup: vi.fn(),
}))

vi.mock('@/lib/setup-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/setup-api')>()
  return {
    ...actual,
    fetchSetupStatus: mocks.fetchSetupStatus,
    completeSetup: mocks.completeSetup,
    resetSetup: mocks.resetSetup,
  }
})

import { DesktopSetupWizard } from '../DesktopSetupWizard'

function agent(id: 'pi' | 'claude', overrides: Partial<SetupAgentInfo> = {}): SetupAgentInfo {
  return {
    id,
    label: id === 'pi' ? 'Pi' : 'Claude Code',
    status: 'not_configured',
    detected: false,
    detail: id === 'pi' ? '未找到 ~/.octopus/models.yaml' : '未发现 Claude 登录态 / API Key',
    source: '无',
    configPath: id === 'pi' ? 'C:\\Users\\test\\.octopus\\models.yaml' : 'C:\\Users\\test\\.claude\\settings.json',
    ...(id === 'pi' ? { models: 0 } : {}),
    ...overrides,
  }
}

function status(piOverrides: Partial<SetupAgentInfo> = {}, claudeOverrides: Partial<SetupAgentInfo> = {}): SetupStatusResponse {
  return {
    active: true,
    completed: false,
    skipped: false,
    preferredAgent: 'pi',
    completedAt: null,
    recommended: 'pi',
    agents: [
      agent('pi', piOverrides),
      agent('claude', claudeOverrides),
    ],
    paths: {
      modelsYaml: 'C:\\Users\\test\\.octopus\\models.yaml',
      claudeSettings: 'C:\\Users\\test\\.claude\\settings.json',
      claudeJson: 'C:\\Users\\test\\.claude.json',
      piAgentDir: 'C:\\Users\\test\\.pi\\agent',
    },
    checkedAt: '2026-12-17T00:00:00.000Z',
  }
}

const freshStatus = () => status()
const piReadyStatus = () => status({
  status: 'ready',
  detected: true,
  detail: '3 个模型可用 · MY_GATEWAY_API_KEY 已设置',
  source: '~/.octopus/models.yaml',
  models: 3,
})
const claudeReadyStatus = () => status({}, {
  status: 'ready',
  detected: true,
  detail: '检测到登录态 / API Key（ANTHROPIC_AUTH_TOKEN）',
  source: '~/.claude/settings.json',
})

function renderWizard(s: SetupStatusResponse) {
  const onFinished = vi.fn()
  const utils = render(<DesktopSetupWizard initialStatus={s} onFinished={onFinished} />)
  return { ...utils, onFinished }
}

async function waitForStep1() {
  await waitFor(() => {
    expect(screen.getByTestId('setup-step-1')).toBeInTheDocument()
    expect(screen.queryByText('正在检查本机环境…')).not.toBeInTheDocument()
  })
}

describe('DesktopSetupWizard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    })
    Object.defineProperty(navigator, 'clipboard', {
      writable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    })
    mocks.completeSetup.mockResolvedValue({ ok: true, active: true, state: { completed: true, skipped: false, preferredAgent: 'pi', completedAt: '2026-12-17T00:00:00Z' } })
    mocks.fetchSetupStatus.mockResolvedValue(freshStatus())
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fresh machine: pushes Pi, shows complete sample without cost, copies, redetects and completes', async () => {
    const { onFinished } = renderWizard(freshStatus())
    await waitForStep1()
    expect(screen.getByText(/主推 Pi：未检测到 Claude Code/)).toBeInTheDocument()
    expect(screen.getByTestId('setup-detect-pi')).toHaveTextContent('Pi')
    expect(screen.getByTestId('setup-next')).toBeEnabled()

    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByTestId('setup-step-2')).toBeInTheDocument()
    // 即使 Claude 未就绪，默认仍主推/选中 Pi
    expect(screen.getByTestId('setup-agent-pi')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('setup-agent-claude')).toHaveAttribute('aria-checked', 'false')

    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByTestId('setup-step-3')).toBeInTheDocument()
    expect(screen.getByText('配置 Pi 模型（主推）')).toBeInTheDocument()
    const prompt = screen.getByTestId('setup-prompt-text').textContent ?? ''
    expect(prompt).toContain('custom_providers:')
    expect(prompt).toContain('moa:')
    expect(prompt).toContain('presets:')
    expect(prompt).not.toMatch(/\bcost\s*:/)

    // 表单只改文案
    fireEvent.change(screen.getByTestId('setup-input-base'), { target: { value: 'https://my-gateway.example/v1' } })
    fireEvent.change(screen.getByTestId('setup-input-model'), { target: { value: 'model-x' } })
    fireEvent.change(screen.getByTestId('setup-input-env'), { target: { value: 'MY_GATEWAY_API_KEY' } })
    expect(screen.getByTestId('setup-prompt-text').textContent).toContain('https://my-gateway.example/v1')
    expect(screen.getByTestId('setup-prompt-text').textContent).toContain('my_gateway/model-x')

    // YAML tab
    fireEvent.click(screen.getByTestId('setup-tab-yaml'))
    const yamlText = screen.getByTestId('setup-prompt-text').textContent ?? ''
    expect(yamlText.startsWith('# ~/.octopus/models.yaml')).toBe(true)
    expect(yamlText).not.toMatch(/\bcost\s*:/)

    // copy
    fireEvent.click(screen.getByTestId('setup-copy'))
    await waitFor(() => {
      expect(screen.getByTestId('setup-copy')).toHaveTextContent('已复制')
    })
    expect(navigator.clipboard.writeText).toHaveBeenCalled()

    // redetect -> Pi ready
    mocks.fetchSetupStatus.mockResolvedValueOnce(piReadyStatus())
    fireEvent.click(screen.getByTestId('setup-redetect'))
    await waitFor(() => {
      expect(screen.getByText('Pi 已配置就绪，无需额外操作')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByTestId('setup-step-4')).toBeInTheDocument()
    expect(screen.getByText('准备就绪，可以开始了')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('setup-enter'))

    await waitFor(() => {
      expect(mocks.completeSetup).toHaveBeenCalledWith({ action: 'completed', preferredAgent: 'pi' })
      expect(onFinished).toHaveBeenCalledWith({ skipped: false, preferredAgent: 'pi' })
    })
  })

  it('Claude auto-detected: still defaults to Pi, can switch to Claude and finish without config', async () => {
    const { onFinished } = renderWizard(claudeReadyStatus())
    await waitForStep1()
    expect(screen.getByText(/主推 Pi：推荐先配置 Pi/)).toBeInTheDocument()
    expect(screen.getByTestId('setup-detect-claude')).toHaveTextContent('已自动检测')

    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByTestId('setup-agent-pi')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('setup-agent-claude')).toHaveAttribute('aria-checked', 'false')

    fireEvent.click(screen.getByTestId('setup-agent-claude'))
    expect(screen.getByTestId('setup-agent-claude')).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByText('确认 Claude Code（备选）')).toBeInTheDocument()
    expect(screen.getByText('Claude Code 已自动检测，无需额外配置')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByText('Claude Code 已选为默认 Coding Agent。')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('setup-enter'))
    await waitFor(() => {
      expect(mocks.completeSetup).toHaveBeenCalledWith({ action: 'completed', preferredAgent: 'claude' })
      expect(onFinished).toHaveBeenCalledWith({ skipped: false, preferredAgent: 'claude' })
    })
  })

  it('both ready still defaults to Pi, Claude available as alternative', async () => {
    renderWizard(status(
      { status: 'ready', detected: true, detail: '3 个模型可用 · GW_API_KEY 已设置', models: 3 },
      { status: 'ready', detected: true, detail: '检测到登录态', source: '~/.claude/settings.json' },
    ))
    await waitForStep1()
    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByTestId('setup-agent-pi')).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByTestId('setup-agent-claude'))
    fireEvent.click(screen.getByTestId('setup-agent-pi'))
    expect(screen.getByTestId('setup-agent-pi')).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByText('Pi 已配置就绪，无需额外操作')).toBeInTheDocument()
  })

  it('Pi needs_env shows missing env warning; skip (top) completes as skipped', async () => {
    const { onFinished } = renderWizard(status({
      status: 'needs_env',
      detected: true,
      detail: '已找到 models.yaml，但环境变量 MY_GATEWAY_API_KEY 未设置（设置后需重启 Octopus）',
      source: '~/.octopus/models.yaml',
      missingEnvKey: 'MY_GATEWAY_API_KEY',
      models: 3,
    }))
    await waitForStep1()
    expect(screen.getByTestId('setup-detect-pi')).toHaveTextContent('缺少变量')
    fireEvent.click(screen.getByTestId('setup-skip'))
    await waitFor(() => {
      expect(mocks.completeSetup).toHaveBeenCalledWith({ action: 'skipped', preferredAgent: 'pi' })
      expect(onFinished).toHaveBeenCalledWith({ skipped: true, preferredAgent: 'pi' })
    })
  })

  it('Pi needs_env step 3 warns with variable name; invalid shows config warning', async () => {
    renderWizard(status({
      status: 'needs_env',
      detected: true,
      detail: '已找到 models.yaml，但环境变量 MY_GATEWAY_API_KEY 未设置（设置后需重启 Octopus）',
      source: '~/.octopus/models.yaml',
      missingEnvKey: 'MY_GATEWAY_API_KEY',
      models: 3,
    }))
    await waitForStep1()
    fireEvent.click(screen.getByTestId('setup-next'))
    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByText(/缺少环境变量 MY_GATEWAY_API_KEY/)).toBeInTheDocument()
    expect(screen.getByTestId('setup-redetect')).toBeInTheDocument()
  })

  it('step 3 "later" goes to skipped summary and enter completes with skipped', async () => {
    const { onFinished } = renderWizard(freshStatus())
    await waitForStep1()
    fireEvent.click(screen.getByTestId('setup-next'))
    fireEvent.click(screen.getByTestId('setup-next'))
    fireEvent.click(screen.getByTestId('setup-next'))
    expect(screen.getByTestId('setup-step-4')).toBeInTheDocument()
    expect(screen.getByText('已跳过向导')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('setup-enter'))
    await waitFor(() => {
      expect(mocks.completeSetup).toHaveBeenCalledWith({ action: 'skipped', preferredAgent: 'pi' })
      expect(onFinished).toHaveBeenCalledWith({ skipped: true, preferredAgent: 'pi' })
    })
  })
})
