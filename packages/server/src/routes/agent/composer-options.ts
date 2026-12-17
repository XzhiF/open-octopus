// packages/server/src/routes/agent/composer-options.ts
//
// Composer 模型选项解析：Claude Agent SDK 的 effort 直接透传；1M 上下文通过
// 模型 ID 的 `[1m]` 变体启用（官方文档：append the suffix to the model ID）。

import * as path from 'path'
import {
  loadAgentDefaultModel,
  loadModelAliasConfig,
  resolveModelAlias,
  resolveDefaultModelFromConfig,
  type EffortLevel,
} from '@octopus/shared'

const COMPOSER_EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

export type ComposerContext = '200k' | '1m'
export type ChatProvider = 'claude' | 'pi'


export function parseComposerEffort(value: unknown): EffortLevel | undefined {
  return typeof value === 'string' && COMPOSER_EFFORTS.includes(value)
    ? value as EffortLevel
    : undefined
}

export function parseComposerContext(value: unknown): ComposerContext | undefined {
  return value === '200k' || value === '1m' ? value : undefined
}

/** context 缺省 → 原样保留（兼容配置里已带 `[1m]` 的模型）。 */
export function applyContextVariant(
  model: string | undefined,
  context: ComposerContext | undefined,
): string | undefined {
  if (!model || context === undefined) return model
  const base = model.replace(/\[\d+[mk]\]$/i, '')
  return context === '1m' ? `${base}[1m]` : base
}

const CONTEXT_WINDOW_TOKENS: Record<ComposerContext, number> = {
  '200k': 200_000,
  '1m': 1_000_000,
}

/** UI 上 Claude 自动压缩点的可设区间（与 composer-settings 同源）。 */
const AUTO_COMPACT_MIN = 200_000
const AUTO_COMPACT_MAX = 800_000
/** Pi 自动压缩点的窗口百分比区间。 */
const AUTO_COMPACT_PCT_MIN = 20
const AUTO_COMPACT_PCT_MAX = 80

/**
 * 解析 Composer 的「自动压缩点」（Claude，绝对 token 数）。
 * 用户偏好不是命令：非数字 / 越界一律 → undefined（= 跟随默认，不传 env）。
 */
export function parseAutoCompactWindow(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return undefined
  if (n < AUTO_COMPACT_MIN || n > AUTO_COMPACT_MAX) return undefined
  return Math.round(n)
}

/** 解析 Pi 的自动压缩点（窗口百分比）。越界 → undefined = 跟随默认。 */
export function parseAutoCompactPercent(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return undefined
  if (n < AUTO_COMPACT_PCT_MIN || n > AUTO_COMPACT_PCT_MAX) return undefined
  return Math.round(n)
}

/**
 * 把 Composer 的上下文档钉成 SDK 的有效窗口（env 优先级高于 CLI 的远端默认，
 * 否则 SDK 入口默认 400K 会盖掉用户在对话窗里的 200K / 1M 选择）。
 *
 * `autoCompact`（自动压缩点）优先：它表达的是用户明确设置的触发点，比档位更有
 * 语义。未设置时回落到旧的档位映射 —— 注意此时若 context 也未设置，必须返回
 * undefined（不要给默认值），否则「跟随默认」会被钉死。
 */
export function contextWindowEnv(
  context: ComposerContext | undefined,
  autoCompact?: number,
): Record<string, string> | undefined {
  if (autoCompact != null) {
    return { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(autoCompact) }
  }
  if (context === undefined) return undefined
  return { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(CONTEXT_WINDOW_TOKENS[context]) }
}

/**
 * 解析本轮的运行模型。模型选择未知（undefined / 空串）时依次回落：
 *   1. models.yaml 的 `default_model`（可写字符串或按 provider 映射）
 *   2. Agent 配置 `~/.octopus/agent/config.yaml` 的 `model`（支持 pi/pro-max 形式）
 *   3. models.yaml 既有 `default` tier（默认 pro → 当前 provider 的映射）
 * Claude 会再拼上下文变体（`[1m]`）；Pi 不拼（窗口由模型自身配置决定）。
 */
export function resolveChatModel(
  model: string | undefined,
  context: ComposerContext | undefined,
  org?: string,
  provider: ChatProvider = 'claude',
): string | undefined {
  const requested = typeof model === 'string' ? model.trim() : ''
  try {
    const orgDir = org
      ? path.join(process.env.HOME ?? '~', '.octopus', 'orgs', org)
      : undefined
    const cfg = loadModelAliasConfig(orgDir ? { orgDir } : undefined)
    const effective = requested || resolveDefaultModelFromConfig(provider, cfg, loadAgentDefaultModel())
    const resolved = effective ? (resolveModelAlias(effective, provider, cfg) ?? effective) : undefined
    return provider === 'claude' ? applyContextVariant(resolved, context) : resolved
  } catch {
    return provider === 'claude' ? applyContextVariant(requested || undefined, context) : (requested || undefined)
  }
}
