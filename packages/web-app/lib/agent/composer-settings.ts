import type { EffortLevel } from '@octopus/shared'

/** Composer 可调的思考强度（Claude Agent SDK effort；xhigh 暂不进 UI）。 */
export type ComposerEffort = Extract<EffortLevel, 'low' | 'medium' | 'high' | 'max'>

/** 对话可选的运行引擎；模型按引擎各记各的。 */
export type ComposerProvider = 'claude' | 'pi'

export const DEFAULT_COMPOSER_PROVIDER: ComposerProvider = 'claude'

/** 各引擎的模型记忆初值：档位别名，选项就绪后由 ChatPane 映射成真实模型。 */
export const DEFAULT_COMPOSER_MODEL = 'pro'

/** 最大上下文两档：默认窗口 / 1M 模型变体（模型名后缀 `[1m]`）。 */
export type ComposerContext = '200k' | '1m'

export interface ModelPreset {
  effort: ComposerEffort
  context: ComposerContext
  /**
   * Claude：自动压缩点绝对值（200K–800K tokens）。null/缺省 = 跟随默认
   * （不传 env，由 CLI 自己决定）。只有 context='1m' 时才有意义。
   */
  autoCompactWindow?: number | null
  /**
   * Pi：自动压缩点 = 模型窗口的百分比（20–maxPct）。null/缺省 = 跟随默认
   * （不覆盖 reserveTokens，用 pi 的 16K 默认余量）。
   */
  autoCompactPercent?: number | null
}

// ── 自动压缩点（auto-compact）────────────────────────────────────────
//
// Claude：压缩点是**绝对 token 数**，只用 env 通道传给 CLI；CLI 预留约 33K，
// 所以实际触发 ≈ 设定值 − 33K（1M→967K / 400K→367K / 300K→267K / 200K→167K
// 四组实测）。档位 200K 时没有可调空间，必须切到 1M 才能启用。
export const CLAUDE_AUTO_COMPACT_MIN = 200_000
export const CLAUDE_AUTO_COMPACT_MAX = 800_000
export const CLAUDE_AUTO_COMPACT_STEP = 25_000
export const CLAUDE_AUTO_COMPACT_DEFAULT = 400_000
/** CLI 自己的预留量：触发点 = 设定值 − 33K。 */
export const CLAUDE_AUTO_COMPACT_HEADROOM = 33_000

// Pi：压缩点按**模型窗口百分比**存，换模型时天然按新窗口重算（绝不复用旧绝对值）。
// 换算成 pi 的 reserveTokens = 窗口 − 压缩点。
export const PI_AUTO_COMPACT_MIN_PCT = 20
export const PI_AUTO_COMPACT_MAX_PCT = 80
export const PI_AUTO_COMPACT_DEFAULT_PCT = 40
/** 压缩后要保留的最近上下文（pi 的 keepRecentTokens 默认量级）——百分比上限据此收紧。 */
export const PI_KEEP_RECENT_TOKENS = 20_000
/** pi 未设置时的默认余量（不勾选时用它，几乎等于不压）。 */
export const PI_DEFAULT_COMPACT_RESERVE = 16_384

export function clampClaudeAutoCompactWindow(value: number): number {
  if (!Number.isFinite(value)) return CLAUDE_AUTO_COMPACT_DEFAULT
  return Math.round(
    Math.min(CLAUDE_AUTO_COMPACT_MAX, Math.max(CLAUDE_AUTO_COMPACT_MIN, value)),
  )
}

/** 小窗口自动收紧上限：压缩后剩不下 keepRecentTokens 就没有意义。 */
export function piAutoCompactMaxPercent(window: number | undefined): number {
  if (!window || window <= 0) return PI_AUTO_COMPACT_MAX_PCT
  const roomy = ((window - PI_KEEP_RECENT_TOKENS) / window) * 100
  return Math.max(
    PI_AUTO_COMPACT_MIN_PCT,
    Math.min(PI_AUTO_COMPACT_MAX_PCT, Math.floor(roomy)),
  )
}

export function clampPiAutoCompactPercent(percent: number, window?: number): number {
  if (!Number.isFinite(percent)) return PI_AUTO_COMPACT_DEFAULT_PCT
  const max = piAutoCompactMaxPercent(window)
  return Math.min(max, Math.max(PI_AUTO_COMPACT_MIN_PCT, Math.round(percent)))
}

/** 百分比 → 压缩点绝对值（token），0 位小数。 */
export function percentToTokens(percent: number, window: number): number {
  return Math.round((window * percent) / 100)
}

/** 压缩点绝对值 → 百分比（给 Pi 的输入换算用）。窗口未知时返回 null。 */
export function tokensToPercent(tokens: number, window: number | undefined): number | null {
  if (!window || window <= 0) return null
  return clampPiAutoCompactPercent((tokens / window) * 100, window)
}

/** Pi：压缩点 → reserveTokens = 窗口 − 压缩点，最低 1K（防 0 余量每轮触发）。 */
export function percentToReserveTokens(percent: number, window: number): number {
  const point = percentToTokens(clampPiAutoCompactPercent(percent, window), window)
  return Math.max(1_000, window - point)
}

/**
 * 自动压缩点（token）：设了值时「上下文角标分母」跟着它走（原型口径：分母 = 压缩点）。
 * Claude 是绝对值且只在 1M 档位有意义；Pi 是窗口百分比 → 换算成 token。
 * 单源：classic composer 与全舱遥测都用它，避免两套口径各自漂移。
 */
export function autoCompactPointOf(input: {
  provider: 'claude' | 'pi'
  claudeWindow?: number | null
  piPercent?: number | null
  context?: ComposerContext
  modelWindow?: number | null
}): number | null {
  if (input.provider === 'pi') {
    if (input.piPercent == null || !input.modelWindow || input.modelWindow <= 0) return null
    return percentToTokens(input.piPercent, input.modelWindow)
  }
  if ((input.context ?? '200k') !== '1m') return null
  return input.claudeWindow != null ? input.claudeWindow : null
}

export const COMPOSER_EFFORT_OPTIONS: Array<{ id: ComposerEffort; label: string }> = [
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' },
  { id: 'max', label: '最大' },
]

export const COMPOSER_CONTEXT_OPTIONS: Array<{ id: ComposerContext; label: string; hint: string }> = [
  { id: '200k', label: '200K', hint: '默认窗口' },
  { id: '1m', label: '1M', hint: '模型变体 [1m]' },
]

/** 每个模型自己的默认预设（可在弹层里逐模型改动并本机记忆）。 */
export const DEFAULT_MODEL_PRESETS: Record<string, ModelPreset> = {
  'pro-max': { effort: 'high', context: '1m' },
  pro: { effort: 'high', context: '200k' },
  se: { effort: 'low', context: '200k' },
}

export const FALLBACK_MODEL_PRESET: ModelPreset = { effort: 'high', context: '200k' }

export function modelPreset(
  model: string,
  presets: Record<string, ModelPreset> | undefined,
): ModelPreset {
  return presets?.[model] ?? DEFAULT_MODEL_PRESETS[model] ?? FALLBACK_MODEL_PRESET
}

export function effortLabel(effort: ComposerEffort): string {
  return COMPOSER_EFFORT_OPTIONS.find((option) => option.id === effort)?.label ?? effort
}

export function contextLabel(context: ComposerContext): string {
  return context === '1m' ? '1M' : '200K'
}

/** 模型自带的上下文窗口 → 人类可读：1048576 → 1M，131072 → 128K。 */
export function contextWindowLabel(size: number): string {
  if (size >= 1048576) {
    const m = size / 1048576
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  if (size >= 1024) return `${Math.round(size / 1024)}K`
  return String(size)
}
