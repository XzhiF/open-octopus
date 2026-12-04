// 新会话草稿的引擎选择（本机记忆）。已有会话的引擎仍以服务端 sessions.provider 为准。
// 2026-12-04：不存的话每次重开草稿都回落 claude，浮空的模型选择会被映射走。

import { DEFAULT_COMPOSER_PROVIDER, type ComposerProvider } from './composer-settings'

const KEY = 'octopus.composer.provider.v1'

export function readComposerProvider(): ComposerProvider {
  if (typeof window === 'undefined') return DEFAULT_COMPOSER_PROVIDER
  try {
    const raw = window.localStorage.getItem(KEY)
    return raw === 'pi' || raw === 'claude' ? raw : DEFAULT_COMPOSER_PROVIDER
  } catch {
    return DEFAULT_COMPOSER_PROVIDER
  }
}

export function writeComposerProvider(provider: ComposerProvider): void {
  try {
    window.localStorage.setItem(KEY, provider)
  } catch {
    /* storage unavailable */
  }
}
