import { load as loadYaml } from 'js-yaml'

/**
 * Agent 配置页的模型选项 / 归一化（models.yaml → engine/alias 优先）。
 *
 * 存储口径（A 方案）：
 *  - 优先存 `engine/<tier alias>`（如 pi/pro-max），config.yaml 可读且跟随 models.yaml 映射；
 *  - 没有对应 alias 的完整模型引用（如 pi/gzmiyuan/deepseek-v4-flash）在建 schema 放宽后
 *    也能直接展示/保存（找不到 alias 时展示真实模型）。
 */
export interface AgentModelCatalog {
  /** 下拉选项：engine/alias 在前，未匹配 alias 的 default_model 真实引用补在后。 */
  options: string[]
  /** 真实模型引用 → 首选 alias 选项，例如 pi/gzmiyuan/deepseek-v4-flash → pi/pro-max。 */
  aliasIndex: Record<string, string>
}

function emptyCatalog(): AgentModelCatalog {
  return { options: [], aliasIndex: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function splitEngine(ref: string): { engine?: string; model: string } {
  const slash = ref.indexOf('/')
  if (slash > 0) {
    const head = ref.slice(0, slash)
    if (head === 'claude' || head === 'pi') {
      return { engine: head, model: ref.slice(slash + 1) }
    }
  }
  return { model: ref }
}

export function parseAgentModelCatalog(content: string): AgentModelCatalog {
  let parsed: unknown
  try {
    parsed = loadYaml(content)
  } catch {
    return emptyCatalog()
  }
  if (!isRecord(parsed)) return emptyCatalog()

  const options: string[] = []
  const aliasIndex: Record<string, string> = {}
  const addOption = (option: string) => {
    if (option && !options.includes(option)) options.push(option)
  }

  const providers = isRecord(parsed.providers) ? parsed.providers : {}
  for (const [engine, aliases] of Object.entries(providers)) {
    if (!isRecord(aliases)) continue
    for (const [alias, rawTarget] of Object.entries(aliases)) {
      if (typeof rawTarget !== 'string' || !rawTarget.trim()) continue
      const option = `${engine}/${alias}`
      addOption(option)
      const target = rawTarget.trim()
      const targetRef = `${engine}/${target}`
      if (!(targetRef in aliasIndex)) aliasIndex[targetRef] = option
      const split = splitEngine(target)
      if (split.engine === engine) {
        const normalizedRef = `${engine}/${split.model}`
        if (!(normalizedRef in aliasIndex)) aliasIndex[normalizedRef] = option
      }
    }
  }

  const addDefaultModelRef = (engineHint: string | undefined, rawValue: string) => {
    const value = rawValue.trim()
    if (!value) return
    const split = splitEngine(value)
    const engine = split.engine ?? engineHint
    if (!engine) {
      addOption(value)
      return
    }
    const key = `${engine}/${split.model}`
    addOption(aliasIndex[key] ?? key)
  }

  const defaultModel = parsed.default_model
  if (typeof defaultModel === 'string') {
    addDefaultModelRef(undefined, defaultModel)
  } else if (isRecord(defaultModel)) {
    for (const [engine, value] of Object.entries(defaultModel)) {
      if (typeof value === 'string') addDefaultModelRef(engine, value)
    }
  }

  return { options, aliasIndex }
}

export function canonicalAgentModel(value: string, catalog: AgentModelCatalog): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (catalog.options.includes(trimmed)) return trimmed
  const exact = catalog.aliasIndex[trimmed]
  if (exact) return exact
  const split = splitEngine(trimmed)
  if (split.engine) {
    const aliased = catalog.aliasIndex[`${split.engine}/${split.model}`]
    if (aliased) return aliased
  }
  return trimmed
}
