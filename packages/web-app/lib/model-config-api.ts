import { getServerUrl } from "@/lib/server-config"
import { apiFetch } from "@/lib/api-client"

export interface ModelConfigResponse {
  content: string
  path: string
}

export interface SaveModelConfigResponse {
  success: boolean
  path: string
}

export interface ValidationError {
  path: string
  message: string
  code: string
}

export interface ApiError {
  error: {
    code: string
    message: string
    details?: ValidationError[]
  }
}

export interface ConnectivityResult {
  provider: string
  model?: string
  success: boolean
  latency?: number
  error?: string
}

const base = () => `${getServerUrl()}/api/system`

/** tier 别名 → 真实模型名，按 provider 分组：{ pi: { pro: 'deepseek-v4-flash' } } */
export type ResolvedModelTiers = Record<string, Record<string, string>>

export async function fetchResolvedModelTiers(): Promise<ResolvedModelTiers> {
  try {
    const res = await apiFetch(`${base()}/models/resolved`)
    if (!res.ok) return {}
    return await res.json()
  } catch {
    return {}
  }
}

export interface AvailableModel {
  /** 传给服务端的模型 id（带 provider 前缀，如 gzmiyuan/deepseek-v4-flash）。 */
  id: string
  /** 展示名（models.yaml 的 name，如 DeepSeek V4 Flash）。 */
  label: string
  provider: string
  /** 该模型是否接受思考强度（models.yaml reasoning）；缺省按支持处理。 */
  reasoning?: boolean
  /** 模型实际支持的思考强度档位（如 DeepSeek = low/high/max）；缺省 = 四档全给。 */
  efforts?: string[]
  /** 该模型自己的上下文窗口（pi 走模型配置，不做 200K/1M 选择）。 */
  contextWindow?: number
}

/** 按 provider 列出可选真实模型（pi 用；claude 仍走 pro-max/pro/se 档位）。 */
export type AvailableModels = Record<string, AvailableModel[]>

export async function fetchAvailableModels(): Promise<AvailableModels> {
  try {
    const res = await apiFetch(`${base()}/models/available`)
    if (!res.ok) return {}
    return await res.json()
  } catch {
    return {}
  }
}

export async function fetchModelConfig(): Promise<ModelConfigResponse> {
  const res = await apiFetch(`${base()}/models`)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error?.message ?? `HTTP ${res.status}`)
  }
  return res.json()
}

export async function saveModelConfig(
  content: string
): Promise<SaveModelConfigResponse> {
  const res = await apiFetch(`${base()}/models`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    const err = new Error(body.error?.message ?? `HTTP ${res.status}`) as Error & { details?: ValidationError[]; code?: string }
    err.code = body.error?.code
    err.details = body.error?.details
    throw err
  }
  return res.json()
}

export async function testProvider(
  provider: string,
  model?: string
): Promise<ConnectivityResult> {
  const res = await apiFetch(`${base()}/models/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, model }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error?.message ?? `HTTP ${res.status}`)
  }
  return res.json()
}

export async function testAllProviders(): Promise<{ results: ConnectivityResult[] }> {
  const res = await apiFetch(`${base()}/models/test-all`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error?.message ?? `HTTP ${res.status}`)
  }
  return res.json()
}
