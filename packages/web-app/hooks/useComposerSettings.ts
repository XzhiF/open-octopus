'use client'

// Composer 模型/思考强度/上下文的本地记忆。
// v2：每个模型各自一套 preset（effort + context），切换模型不会串味。
// localStorage 只在客户端 effect 里读，避免 SSR/水合不一致。
//
// 2026-12-03：setter 必须引用稳定 —— ChatPane 的遥测 useMemo 依赖它们，若每次
// 渲染都换新函数，会 reportChat → Provider 重渲染 → ChatPane 重渲染 → 新遥测
// 的无限渲染环（表现为 React「Maximum update depth exceeded」黑屏）。

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  COMPOSER_CONTEXT_OPTIONS,
  COMPOSER_EFFORT_OPTIONS,
  DEFAULT_MODEL_PRESETS,
  FALLBACK_MODEL_PRESET,
  modelPreset,
  type ComposerContext,
  type ComposerEffort,
  type ModelPreset,
} from '@/lib/agent/composer-settings'

const STORAGE_KEY = 'octopus.composer.settings.v2'
const LEGACY_KEY = 'octopus.composer.settings.v1'

interface SettingsState {
  model: string
  presets: Record<string, ModelPreset>
}

const DEFAULT_STATE: SettingsState = {
  model: 'pro',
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
  return {
    effort: isEffort(candidate.effort) ? candidate.effort : fallback.effort,
    context: isContext(candidate.context) ? candidate.context : fallback.context,
  }
}

function readState(): SettingsState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SettingsState>
      const presets: Record<string, ModelPreset> = { ...DEFAULT_MODEL_PRESETS }
      if (parsed.presets && typeof parsed.presets === 'object') {
        for (const [model, preset] of Object.entries(parsed.presets)) {
          presets[model] = normalizePreset(preset, modelPreset(model, presets))
        }
      }
      return {
        model: typeof parsed.model === 'string' && parsed.model ? parsed.model : DEFAULT_STATE.model,
        presets,
      }
    }

    // v1 单套设置 → 迁移到当前模型名下；其他模型用各自默认。
    const legacyRaw = window.localStorage.getItem(LEGACY_KEY)
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as { model?: unknown; effort?: unknown; context?: unknown }
      const model = typeof legacy.model === 'string' && legacy.model ? legacy.model : DEFAULT_STATE.model
      const fallback = modelPreset(model, DEFAULT_MODEL_PRESETS)
      return {
        model,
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

export function useComposerSettings() {
  const [state, setState] = useState<SettingsState>(DEFAULT_STATE)
  // 同步镜像：setter 是稳定引用，不能靠渲染闭包里的 state 取最新值。
  const stateRef = useRef(state)
  stateRef.current = state

  useEffect(() => {
    const next = readState()
    stateRef.current = next
    setState(next)
  }, [])

  const commit = useCallback((next: SettingsState) => {
    stateRef.current = next
    setState(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      /* storage unavailable */
    }
  }, [])

  const setModel = useCallback((model: string) => {
    commit({ ...stateRef.current, model })
  }, [commit])

  const setEffort = useCallback((effort: ComposerEffort) => {
    const prev = stateRef.current
    const current = modelPreset(prev.model, prev.presets)
    commit({ ...prev, presets: { ...prev.presets, [prev.model]: { ...current, effort } } })
  }, [commit])

  const setContext = useCallback((context: ComposerContext) => {
    const prev = stateRef.current
    const current = modelPreset(prev.model, prev.presets)
    commit({ ...prev, presets: { ...prev.presets, [prev.model]: { ...current, context } } })
  }, [commit])

  const current = modelPreset(state.model, state.presets)

  return {
    model: state.model,
    effort: current.effort,
    context: current.context,
    presets: state.presets,
    setModel,
    setEffort,
    setContext,
  }
}
