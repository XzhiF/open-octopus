import {
  loadModelAliasConfig,
  resolveAgentModelRef,
  type ModelAliasConfig,
} from '@octopus/shared'
import { detectSetup } from '../setup/detection'

export type AgentModelProvider = 'pi' | 'claude'

export interface ResolveAgentDefaultModelOptions {
  /** 向导 / 调用方明确选中的引擎；仅在已配置时优先。 */
  preferredProvider?: AgentModelProvider
  /** 测试注入：不读真实 models.yaml。 */
  modelConfig?: ModelAliasConfig
  /** 测试注入：跳过环境检测。 */
  piConfigured?: boolean
  claudeConfigured?: boolean
  env?: NodeJS.ProcessEnv
  homeDir?: string
}

export interface ConfiguredProviders {
  pi: boolean
  claude: boolean
}

/**
 * 当前机器上「有配置」的引擎：
 * - Pi：models.yaml 存在且 providers.pi 至少有一个可解析模型（needs_env 也算已配置 ——
 *   env_key 稍后设置/重启即可用，不应因此回落到 Claude）。
 * - Claude：检测到登录态 / API Key（与 chat 模型列表过滤同口径）。
 */
export function detectConfiguredProviders(opts: {
  env?: NodeJS.ProcessEnv
  homeDir?: string
} = {}): ConfiguredProviders {
  try {
    const detection = detectSetup({
      env: opts.env,
      homeDir: opts.homeDir,
      hasCli: () => false,
    })
    const pi = detection.agents.find((agent) => agent.id === 'pi')
    const claude = detection.agents.find((agent) => agent.id === 'claude')
    return {
      pi: pi?.status === 'ready' || pi?.status === 'needs_env',
      claude: claude?.status === 'ready',
    }
  } catch {
    return { pi: false, claude: false }
  }
}

/**
 * 给 Agent 配置的 `model` 解析一个可用默认值（存 engine/tier 别名优先）。
 * 纯 Pi 环境不会落到 Claude；两个引擎都未配置时返回 undefined（调用方不写假值）。
 */
export function resolveAgentDefaultModel(
  opts: ResolveAgentDefaultModelOptions = {},
): string | undefined {
  try {
    const modelConfig = opts.modelConfig ?? loadModelAliasConfig()
    const detected = opts.piConfigured !== undefined || opts.claudeConfigured !== undefined
      ? {
          pi: opts.piConfigured ?? false,
          claude: opts.claudeConfigured ?? false,
        }
      : detectConfiguredProviders({ env: opts.env, homeDir: opts.homeDir })

    return resolveAgentModelRef(modelConfig, {
      piConfigured: detected.pi,
      claudeConfigured: detected.claude,
      preferredProvider: opts.preferredProvider,
    })
  } catch {
    return undefined
  }
}
