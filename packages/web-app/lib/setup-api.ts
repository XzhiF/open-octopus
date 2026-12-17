import { getServerUrl } from '@/lib/server-config'
import { apiFetch, handleResponse } from '@/lib/api-client'

/**
 * 桌面端首次启动向导 API 客户端。
 * 契约见 docs/cabin-design/design/42-desktop-setup.md §6.3 / §4.2。
 */

export type SetupAgentId = 'pi' | 'claude'
export type SetupAgentStatus = 'ready' | 'not_configured' | 'needs_env' | 'invalid' | 'error'
export type SetupPreferredAgent = 'pi' | 'claude'

export interface SetupAgentInfo {
  id: SetupAgentId
  label: string
  status: SetupAgentStatus
  detected: boolean
  detail: string
  source?: string
  configPath?: string
  missingEnvKey?: string
  models?: number
}

export interface SetupPaths {
  modelsYaml: string
  claudeSettings: string
  claudeJson: string
  piAgentDir: string
}

export interface SetupStatusResponse {
  active: boolean
  completed: boolean
  skipped: boolean
  preferredAgent: SetupPreferredAgent
  completedAt: string | null
  wizardVersion?: number
  recommended: 'pi'
  agents: SetupAgentInfo[]
  paths: SetupPaths
  checkedAt: string
}

export interface SetupStateResponse {
  active: boolean
  completed: boolean
  skipped: boolean
  preferredAgent: SetupPreferredAgent
  completedAt: string | null
  wizardVersion?: number
}

export interface SetupCompleteResponse {
  ok: boolean
  active: boolean
  state: {
    completed: boolean
    skipped: boolean
    preferredAgent: SetupPreferredAgent
    completedAt: string | null
    wizardVersion?: number
  }
}

const base = () => `${getServerUrl()}/api/setup`

function timeoutSignal(): AbortSignal | undefined {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(6000)
    }
  } catch {
    // ignore
  }
  return undefined
}

export async function fetchSetupStatus(): Promise<SetupStatusResponse> {
  const res = await apiFetch(`${base()}/status`, { signal: timeoutSignal() })
  return handleResponse<SetupStatusResponse>(res)
}

export async function fetchSetupState(): Promise<SetupStateResponse> {
  const res = await apiFetch(`${base()}/state`, { signal: timeoutSignal() })
  return handleResponse<SetupStateResponse>(res)
}

export async function completeSetup(input: {
  action: 'completed' | 'skipped'
  preferredAgent?: SetupPreferredAgent
}): Promise<SetupCompleteResponse> {
  const res = await apiFetch(`${base()}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return handleResponse<SetupCompleteResponse>(res)
}

export async function resetSetup(): Promise<SetupCompleteResponse> {
  const res = await apiFetch(`${base()}/reset`, { method: 'POST' })
  return handleResponse<SetupCompleteResponse>(res)
}
