import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SetupStateResponse, SetupStatusResponse } from '@/lib/setup-api'

const mocks = vi.hoisted(() => ({
  fetchSetupState: vi.fn(),
  fetchSetupStatus: vi.fn(),
  completeSetup: vi.fn(),
  resetSetup: vi.fn(),
}))

vi.mock('@/lib/setup-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/setup-api')>()
  return {
    ...actual,
    fetchSetupState: mocks.fetchSetupState,
    fetchSetupStatus: mocks.fetchSetupStatus,
    completeSetup: mocks.completeSetup,
    resetSetup: mocks.resetSetup,
  }
})

import { DesktopSetupGate } from '../DesktopSetupGate'

function makeState(overrides: Partial<SetupStateResponse> = {}): SetupStateResponse {
  return {
    active: true,
    completed: false,
    skipped: false,
    preferredAgent: 'pi',
    completedAt: null,
    wizardVersion: 1,
    ...overrides,
  }
}

function makeStatus(overrides: Partial<SetupStatusResponse> = {}): SetupStatusResponse {
  return {
    active: true,
    completed: false,
    skipped: false,
    preferredAgent: 'pi',
    completedAt: null,
    wizardVersion: 1,
    recommended: 'pi',
    agents: [
      { id: 'pi', label: 'Pi', status: 'not_configured', detected: false, detail: '未找到 ~/.octopus/models.yaml', source: '无', models: 0 },
      { id: 'claude', label: 'Claude Code', status: 'not_configured', detected: false, detail: '未发现 Claude 登录态 / API Key', source: '无' },
    ],
    paths: { modelsYaml: '/h/.octopus/models.yaml', claudeSettings: '/h/.claude/settings.json', claudeJson: '/h/.claude.json', piAgentDir: '/h/.pi/agent' },
    checkedAt: '2026-12-17T00:00:00.000Z',
    ...overrides,
  }
}

describe('DesktopSetupGate', () => {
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
    mocks.completeSetup.mockResolvedValue({ ok: true, active: true, state: { completed: true, skipped: true, preferredAgent: 'pi', completedAt: 'x', wizardVersion: 1 } })
  })

  it('shows children when setup is inactive without running detection', async () => {
    mocks.fetchSetupState.mockResolvedValue(makeState({ active: false }))
    render(<DesktopSetupGate><div data-testid="main-app">main</div></DesktopSetupGate>)
    expect(screen.getByTestId('main-app')).toBeInTheDocument()
    await waitFor(() => expect(mocks.fetchSetupState).toHaveBeenCalled())
    expect(mocks.fetchSetupStatus).not.toHaveBeenCalled()
    expect(screen.queryByTestId('desktop-setup-wizard')).not.toBeInTheDocument()
  })

  it('shows children when setup already completed without running detection', async () => {
    mocks.fetchSetupState.mockResolvedValue(makeState({ completed: true, skipped: true }))
    render(<DesktopSetupGate><div data-testid="main-app">main</div></DesktopSetupGate>)
    await waitFor(() => expect(mocks.fetchSetupState).toHaveBeenCalled())
    await waitFor(() => expect(mocks.fetchSetupState).toHaveBeenCalledTimes(1))
    expect(mocks.fetchSetupStatus).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId('desktop-setup-wizard')).not.toBeInTheDocument())
    expect(screen.getByTestId('main-app')).toBeInTheDocument()
  })

  it('shows children when state request fails (never blocks entry)', async () => {
    mocks.fetchSetupState.mockRejectedValue(new Error('offline'))
    render(<DesktopSetupGate><div data-testid="main-app">main</div></DesktopSetupGate>)
    expect(screen.getByTestId('main-app')).toBeInTheDocument()
    await waitFor(() => expect(mocks.fetchSetupState).toHaveBeenCalled())
    expect(mocks.fetchSetupStatus).not.toHaveBeenCalled()
  })

  it('shows wizard when active & not completed; skip enters main app without overriding provider', async () => {
    window.localStorage.clear()
    mocks.fetchSetupState.mockResolvedValue(makeState())
    mocks.fetchSetupStatus.mockResolvedValue(makeStatus())
    render(<DesktopSetupGate><div data-testid="main-app">main</div></DesktopSetupGate>)
    await waitFor(() => expect(screen.getByTestId('desktop-setup-wizard')).toBeInTheDocument())
    expect(mocks.fetchSetupState).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSetupStatus).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('main-app')).not.toBeInTheDocument()

    // wizard initially scans; wait until step 1 done
    await waitFor(() => expect(screen.getByTestId('setup-skip')).toBeEnabled())
    fireEvent.click(screen.getByTestId('setup-skip'))
    await waitFor(() => {
      expect(mocks.completeSetup).toHaveBeenCalledWith({ action: 'skipped', preferredAgent: 'pi' })
      expect(screen.getByTestId('main-app')).toBeInTheDocument()
    })
    expect(window.localStorage.getItem('octopus.composer.provider.v1')).toBeNull()
  })

  it('falls back to children when status detection fails after state says wizard is needed', async () => {
    mocks.fetchSetupState.mockResolvedValue(makeState())
    mocks.fetchSetupStatus.mockRejectedValue(new Error('offline'))
    render(<DesktopSetupGate><div data-testid="main-app">main</div></DesktopSetupGate>)
    expect(screen.getByTestId('main-app')).toBeInTheDocument()
    await waitFor(() => expect(mocks.fetchSetupStatus).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByTestId('desktop-setup-wizard')).not.toBeInTheDocument())
    expect(screen.getByTestId('main-app')).toBeInTheDocument()
  })

  it('completing wizard applies preferredAgent as default composer provider', async () => {
    window.localStorage.clear()
    mocks.completeSetup.mockResolvedValue({ ok: true, active: true, state: { completed: true, skipped: false, preferredAgent: 'pi', completedAt: 'x', wizardVersion: 1 } })
    mocks.fetchSetupState.mockResolvedValue(makeState())
    mocks.fetchSetupStatus.mockResolvedValue(makeStatus({
      agents: [
        { id: 'pi', label: 'Pi', status: 'ready', detected: true, detail: '3 个模型可用 · GW_API_KEY 已设置', source: '~/.octopus/models.yaml', models: 3 },
        { id: 'claude', label: 'Claude Code', status: 'not_configured', detected: false, detail: '未发现 Claude 登录态 / API Key', source: '无' },
      ],
    }))
    render(<DesktopSetupGate><div data-testid="main-app">main</div></DesktopSetupGate>)
    await waitFor(() => expect(screen.getByTestId('desktop-setup-wizard')).toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('setup-next')).toBeEnabled())
    fireEvent.click(screen.getByTestId('setup-next')) // step 2
    fireEvent.click(screen.getByTestId('setup-next')) // step 3
    fireEvent.click(screen.getByTestId('setup-next')) // step 4
    expect(screen.getByTestId('setup-step-4')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('setup-enter'))
    await waitFor(() => {
      expect(mocks.completeSetup).toHaveBeenCalledWith({ action: 'completed', preferredAgent: 'pi' })
      expect(screen.getByTestId('main-app')).toBeInTheDocument()
    })
    expect(window.localStorage.getItem('octopus.composer.provider.v1')).toBe('pi')
  })
})
