'use client'

// Composer 模型/思考强度/上下文的本地记忆。
// v3：模型按引擎分开存（claude / pi 各记各的），切引擎、重开都不再互相覆盖。
// localStorage 只在客户端读，避免 SSR/水合不一致。
//
// 2026-12-03：setter 必须引用稳定 —— ChatPane 的遥测 useMemo 依赖它们，若每次
// 渲染都换新函数，会 reportChat → Provider 重渲染 → ChatPane 重渲染 → 新遥测
// 的无限渲染环（表现为 React「Maximum update depth exceeded」黑屏）。
//
// 2026-12-04：改成模块级 store + useSyncExternalStore —— 同一页面里多个 ChatPane
// （分屏 / 舱聊 / 指挥舱弹窗）共享同一份状态，不再各自持有旧副本互相覆盖；
// 跨窗口同步靠 storage 事件。

import { useCallback, useRef, useSyncExternalStore } from 'react'
import {
  CLAUDE_AUTO_COMPACT_MAX,
  CLAUDE_AUTO_COMPACT_MIN,
  COMPOSER_CONTEXT_OPTIONS,
  COMPOSER_EFFORT_OPTIONS,
  DEFAULT_COMPOSER_MODEL,
  DEFAULT_MODEL_PRESETS,
  PI_AUTO_COMPACT_MAX_PCT,
  PI_AUTO_COMPACT_MIN_PCT,
  clampClaudeAutoCompactWindow,
  modelPreset,
  type ComposerContext,
  type ComposerEffort,
  type ComposerProvider,
  type ModelPreset,
} from '@/lib/agent/composer-settings'

const STORAGE_KEY = 'octopus.composer.settings.v3'
const LEGACY_V2_KEY = 'octopus.composer.settings.v2'
const LEGACY_V1_KEY = 'octopus.composer.settings.v1'

interface SettingsState {
  /** provider → 上次选的模型 id（真实模型名或档位别名）。 */
  models: Record<string, string>
  presets: Record<string, ModelPreset>
}

const DEFAULT_STATE: SettingsState = {
  models: { claude: DEFAULT_COMPOSER_MODEL, pi: DEFAULT_COMPOSER_MODEL },
  presets: { ...DEFAULT_MODEL_PRESETS },
}

function isEffort(value: unknown): value is ComposerEffort {
  return COMPOSER_EFFORT_OPTIONS.some((option) => option.id === value)
}

function isContext(value: unknown): value is ComposerContext {
  return COMPOSER_CONTEXT_OPTIONS.some((option) => option.id === value)
}

function normalizePreset(raw: unknown, fallback: ModelPreset): ModelPreset {
  const candidate = raw && typeof raw === 'object' ? raw as Partial<ModelPreset> : {}
  const autoWindow = typeof candidate.autoCompactWindow === 'number'
    && Number.isFinite(candidate.autoCompactWindow)
    && candidate.autoCompactWindow >= CLAUDE_AUTO_COMPACT_MIN
    && candidate.autoCompactWindow <= CLAUDE_AUTO_COMPACT_MAX
    ? clampClaudeAutoCompactWindow(candidate.autoCompactWindow)
    : null
  const autoPercent = typeof candidate.autoCompactPercent === 'number'
    && Number.isFinite(candidate.autoCompactPercent)
    && candidate.autoCompactPercent >= PI_AUTO_COMPACT_MIN_PCT
    && candidate.autoCompactPercent <= PI_AUTO_COMPACT_MAX_PCT
    ? Math.round(candidate.autoCompactPercent)
    : null
  return {
    effort: isEffort(candidate.effort) ? candidate.effort : fallback.effort,
    context: isContext(candidate.context) ? candidate.context : fallback.context,
    autoCompactWindow: autoWindow,
    autoCompactPercent: autoPercent,
  }
}

function readPresets(raw: unknown): Record<string, ModelPreset> {
  const presets: Record<string, ModelPreset> = { ...DEFAULT_MODEL_PRESETS }
  if (raw && typeof raw === 'object') {
    for (const [model, preset] of Object.entries(raw)) {
      presets[model] = normalizePreset(preset, modelPreset(model, presets))
    }
  }
  return presets
}

/** v1/v2 只有一个全局 model：带 `/` 的是 pi 的 provider 前缀模型，其余归 claude。 */
function modelsFromLegacyModel(value: unknown): Record<string, string> {
  const models = { ...DEFAULT_STATE.models }
  if (typeof value === 'string' && value) {
    models[value.includes('/') ? 'pi' : 'claude'] = value
  }
  return models
}

function readState(): SettingsState {
  if (typeof window === 'undefined') return DEFAULT_STATE
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { models?: unknown; presets?: unknown }
      return {
        models: { ...DEFAULT_STATE.models, ...normalizeModels(parsed.models) },
        presets: readPresets(parsed.presets),
      }
    }

    const legacyV2 = window.localStorage.getItem(LEGACY_V2_KEY)
    if (legacyV2) {
      const parsed = JSON.parse(legacyV2) as { model?: unknown; presets?: unknown }
      return {
        models: modelsFromLegacyModel(parsed.model),
        presets: readPresets(parsed.presets),
      }
    }

    const legacyV1 = window.localStorage.getItem(LEGACY_V1_KEY)
    if (legacyV1) {
      const legacy = JSON.parse(legacyV1) as { model?: unknown; effort?: unknown; context?: unknown }
      const model = typeof legacy.model === 'string' && legacy.model
        ? legacy.model
        : DEFAULT_COMPOSER_MODEL
      const models = modelsFromLegacyModel(model)
      const fallback = modelPreset(model, DEFAULT_MODEL_PRESETS)
      return {
        models,
        presets: {
          ...DEFAULT_MODEL_PRESETS,
          [model]: {
            effort: isEffort(legacy.effort) ? legacy.effort : fallback.effort,
            context: isContext(legacy.context) ? legacy.context : fallback.context,
          },
        },
      }
    }
  } catch {
    /* storage unavailable / corrupt → defaults */
  }
  return DEFAULT_STATE
}

function normalizeModels(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {}
  const models: Record<string, string> = {}
  for (const [provider, model] of Object.entries(raw)) {
    if (typeof model === 'string' && model) models[provider] = model
  }
  return models
}

// ── 模块级 store ─────────────────────────────────────────────────────
// localStorage 是唯一真相；首次读取后按原始字符串缓存，读写都先更新缓存再广播。
let cachedToken: string | null = null
let cachedState: SettingsState = DEFAULT_STATE
let primed = false

/** v3 优先；没有 v3 时用 v1/v2 的原文当缓存键，老数据也能在首次读取时被认出来。 */
function storageToken(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY)
      ?? window.localStorage.getItem(LEGACY_V2_KEY)
      ?? window.localStorage.getItem(LEGACY_V1_KEY)
  } catch {
    return null
  }
}

function getSnapshot(): SettingsState {
  if (typeof window === 'undefined') return DEFAULT_STATE
  const token = storageToken()
  if (!primed || token !== cachedToken) {
    cachedToken = token
    cachedState = readState()
    primed = true
  }
  return cachedState
}

const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

if (typeof window !== 'undefined') {
  // 跨窗口（分屏可能在各自窗口）：别的窗口写入时重新读一次。
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === STORAGE_KEY
      || event.key === LEGACY_V2_KEY || event.key === LEGACY_V1_KEY) {
      for (const listener of listeners) listener()
    }
  })
}

function commitState(next: SettingsState): void {
  const raw = JSON.stringify(next)
  cachedState = next
  try {
    window.localStorage.setItem(STORAGE_KEY, raw)
    cachedToken = raw
  } catch {
    // 存储不可用：状态留在内存里，token 对齐现存内容，避免把自己读回默认值。
    cachedToken = storageToken()
  }
  for (const listener of listeners) listener()
}

function withPreset(
  prev: SettingsState,
  provider: ComposerProvider,
  patch: Partial<ModelPreset>,
): SettingsState {
  const model = prev.models[provider] ?? DEFAULT_COMPOSER_MODEL
  const current = modelPreset(model, prev.presets)
  return { ...prev, presets: { ...prev.presets, [model]: { ...current, ...patch } } }
}

export function useComposerSettings(provider: ComposerProvider) {
  const state = useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_STATE)
  // setter 是稳定引用，provider 走 ref 取最新值。
  const providerRef = useRef(provider)
  providerRef.current = provider

  const commit = useCallback((updater: (prev: SettingsState) => SettingsState) => {
    commitState(updater(getSnapshot()))
  }, [])

  const setModel = useCallback((model: string) => {
    commit((prev) => ({ ...prev, models: { ...prev.models, [providerRef.current]: model } }))
  }, [commit])

  const setEffort = useCallback((effort: ComposerEffort) => {
    commit((prev) => withPreset(prev, providerRef.current, { effort }))
  }, [commit])

  const setContext = useCallback((context: ComposerContext) => {
    commit((prev) => withPreset(prev, providerRef.current, { context }))
  }, [commit])

  /** Claude：设置自动压缩点；传 null = 跟随默认（不传 env）。 */
  const setAutoCompactWindow = useCallback((window: number | null) => {
    const value = window == null ? null : clampClaudeAutoCompactWindow(window)
    commit((prev) => withPreset(prev, providerRef.current, { autoCompactWindow: value }))
  }, [commit])

  /** Pi：设置窗口百分比；传 null = 跟随默认（不覆盖 reserveTokens）。 */
  const setAutoCompactPercent = useCallback((percent: number | null) => {
    const value = percent == null
      ? null
      : Math.min(PI_AUTO_COMPACT_MAX_PCT, Math.max(PI_AUTO_COMPACT_MIN_PCT, Math.round(percent)))
    commit((prev) => withPreset(prev, providerRef.current, { autoCompactPercent: value }))
  }, [commit])

  const model = state.models[provider] ?? DEFAULT_COMPOSER_MODEL
  const current = modelPreset(model, state.presets)

  return {
    model,
    effort: current.effort,
    context: current.context,
    autoCompactWindow: current.autoCompactWindow ?? null,
    autoCompactPercent: current.autoCompactPercent ?? null,
    presets: state.presets,
    setModel,
    setEffort,
    setContext,
    setAutoCompactWindow,
    setAutoCompactPercent,
  }
}
