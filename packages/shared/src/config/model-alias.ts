import { z } from 'zod'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as yaml from 'js-yaml'

export const ModelTierMapSchema = z.record(z.string(), z.string())

/**
 * 思考参数形态（对应 pi SDK 的 compat.thinkingFormat）。
 * 缺省不写 → pi 按 provider/baseUrl 自动探测（自建网关通常落到 openai 风格 reasoning_effort）。
 * - openai：reasoning_effort（GLM/DeepSeek 经网关走这个）
 * - deepseek：thinking.enabled/disabled + reasoning_effort
 * - qwen / qwen-chat-template：enable_thinking（开关，**不是档位**）
 * - zai：enable_thinking（GLM 官方 z.ai 格式；GLM-5.3 这类「始终思考」模型禁用它，
 *   传 false 会被上游 400 拒，这类模型应保持缺省并配 efforts）
 * - openrouter：reasoning.effort 嵌套对象
 */
export const ThinkingFormatSchema = z.enum([
  'openai', 'deepseek', 'qwen', 'qwen-chat-template', 'zai', 'openrouter',
])

const CustomModelSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  context_window: z.number().default(32768),
  max_tokens: z.number().default(8192),
  reasoning: z.boolean().default(false),
  /**
   * 模型真实支持的思考强度档位（provider 原生取值，低→高）。
   * 例：GLM-5.3-Flash = [low, high, max]；DeepSeek = [low, high, max]。
   * providers 包会把它折叠成 pi 的 thinkingLevelMap：pi 的 5 档
   * （minimal/low/medium/high/xhigh）均匀落到这里声明的档位上，**永不向上游
   * 发送它没声明过的值**（否则 GLM 会 400）。
   * 只有显式包含 off/none/false/disabled 才算「可关闭思考」，否则 off 映射为
   * null —— 表现为「关不掉，选 off 自动 clamp 到最低档」（GLM 的真实行为）。
   */
  efforts: z.array(z.string()).optional(),
  /** 思考参数形态；缺省交给 pi 自动探测。 */
  thinking_format: ThinkingFormatSchema.optional(),
  cost: z.object({
    input: z.number().default(0),
    output: z.number().default(0),
    cacheRead: z.number().default(0),
    cacheWrite: z.number().default(0),
  }).default({}),
})

// 预设层条目（ADR-0015 §model_presets, 2026-08-30）：与 CustomModelSchema 同形但全部字段可缺省——
// 缺省即"不供给该字段"。必须无 default，否则继承判定与默认值无法区分。
export const ModelPresetSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  context_window: z.number().optional(),
  max_tokens: z.number().optional(),
  reasoning: z.boolean().optional(),
  efforts: z.array(z.string()).optional(),
  thinking_format: ThinkingFormatSchema.optional(),
  cost: z.object({
    input: z.number().optional(),
    output: z.number().optional(),
    cacheRead: z.number().optional(),
    cacheWrite: z.number().optional(),
  }).optional(),
})

const CustomProviderSchema = z.object({
  base_url: z.string(),
  api: z.string().default('openai-completions'),
  env_key: z.string().optional(),
  models: z.array(CustomModelSchema).min(1),
})

export const CustomProvidersMapSchema = z.record(z.string(), CustomProviderSchema)
export type CustomProviderDef = z.infer<typeof CustomProviderSchema>

// ── 对话 MoA（/moa）配置 ─────────────────────────────────────────────
// 只有对话侧用：主 Agent 拉起 2–5 个 Pi 专家独立作答。工作流引擎的 swarm
// mode=moa 是另一条链路，不读这段配置。

export const MoaModelRefSchema = z.object({
  /** Pi 模型引用：建议写 provider/model 全称（模型 id 自身可带 `/`）。 */
  id: z.string().min(1),
  /** 展示名；缺省用 custom_providers 里的 name。 */
  label: z.string().optional(),
  /** 可选思考强度；缺省不设置（用模型默认）。 */
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
})

export const MoaPresetSchema = z.object({
  label: z.string().min(1),
  models: z.array(z.string().min(1)).min(2).max(5),
})

export const MoaConfigSchema = z.object({
  /** 硬上限，代码里再夹一次，防止配置写大。 */
  max_models: z.number().int().min(2).max(5).default(5),
  /** 用户没指定数量时的默认数量（2–5）。 */
  default_count: z.number().int().min(2).max(5).default(3),
  /** 单个专家超时（秒）。 */
  timeout_seconds: z.number().int().positive().default(900),
  /** 没写产物是否失败（true = 重试一次后仍无产物则标 artifact_missing）。 */
  artifact_required: z.boolean().default(true),
  /** 回给主 Agent 的单专家摘要上限（字符）。 */
  max_summary_chars: z.number().int().positive().default(1200),
  /** 候选模型；为空时回落到 custom_providers 下全部模型。 */
  models: z.array(MoaModelRefSchema).default([]),
  /** AskUserQuestion 的预设组合。 */
  presets: z.array(MoaPresetSchema).default([]),
})

export type MoaConfig = z.infer<typeof MoaConfigSchema>
export type MoaModelRef = z.infer<typeof MoaModelRefSchema>
export type MoaPreset = z.infer<typeof MoaPresetSchema>

/** models.yaml 的显式默认模型增强（模型选择未知时使用）。
 *  - 字符串：可带 engine 前缀（如 "pi/gzmiyuan/deepseek-v4-flash"、"claude/sonnet"）
 *    或裸 model / tier alias（按当前 provider 解析）
 *  - 映射：{ claude: 'sonnet', pi: 'gzmiyuan/deepseek-v4-flash' }
 * 缺省（undefined）时不启用，调用方回落到 Agent 配置的 model。 */
export const DefaultModelConfigSchema = z.union([
  z.string().min(1),
  z.record(z.string(), z.string().min(1)),
])

export const ModelAliasConfigSchema = z.object({
  default: z.string().default('pro'),
  /** 显式默认模型；缺省 → Agent 配置的 model → 既有 default tier。 */
  default_model: DefaultModelConfigSchema.optional(),
  providers: z.record(z.string(), ModelTierMapSchema).default({}),
  custom_providers: CustomProvidersMapSchema.default({}),
  // 模型预设层（id 可为裸 model 名或 provider/model）：custom 条目缺省字段的供给源，
  // 兼作定价裸键终审者。见 ADR-0015 §model_presets。
  model_presets: z.array(ModelPresetSchema).default([]),
  // 对话 MoA（/moa）：老 yaml 不含这一段也能跑，全部字段有默认值。
  moa: MoaConfigSchema.default({}),
})

export type ModelAliasConfig = z.infer<typeof ModelAliasConfigSchema>

export const DEFAULT_MODEL_ALIASES: ModelAliasConfig = {
  default: 'pro',
  providers: {
    claude: {
      'pro-max': 'opus',
      pro: 'sonnet',
      se: 'haiku',
    },
    pi: {
      'pro-max': 'dashscope/qwen3.7-max',
      pro: 'dashscope/qwen3.7-plus',
      se: 'dashscope/qwen3.6-plus',
    },
  },
  custom_providers: {},
  model_presets: [],
  moa: {
    max_models: 5,
    default_count: 3,
    timeout_seconds: 900,
    artifact_required: true,
    max_summary_chars: 1200,
    models: [],
    presets: [],
  },
}

/**
 * raw 层预设继承（在 zod parse 之前执行）：CustomModelSchema 字段全带 default，
 * parse 后无法区分「没配」与「配了 0」——只有 raw 对象的 hasOwnProperty 是"没配"
 * 的精确语义。因此继承直接在 yaml 原始结构上做：
 *   custom_providers[<p>].models[<id>] 的缺失字段 ←
 *     ① model_presets 里 id 为 "<p>/<id>" 的前缀预设（厂商级）
 *     ② 否则 id 为 "<id>" 的裸名预设（跨商通用）
 * cost 块逐字段合并（条目已有字段优先）。
 */
export function applyModelPresets(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const cfg = raw as Record<string, unknown>
  const presets = Array.isArray(cfg.model_presets) ? cfg.model_presets as Array<Record<string, unknown>> : []
  if (presets.length === 0) return raw
  const prefixMap = new Map<string, Record<string, unknown>>()
  const bareMap = new Map<string, Record<string, unknown>>()
  for (let i = 0; i < presets.length; i++) {
    const p0 = presets[i]
    if (!p0 || typeof p0.id !== 'string') continue
    let p = p0
    const pid = p0.id
    // 半块 cost 若在继承时流入条目，会被 parse 的 .default(0) 补齐成"output 免费"的
    // 半假价——不完整块在收集端即剔除（其余字段照常继承），与 buildOverlay 同律。
    if (p.cost && typeof p.cost === 'object') {
      const c = p.cost as Record<string, unknown>
      const incomplete = ['input', 'output', 'cacheRead', 'cacheWrite'].some((k) => typeof c[k] !== 'number')
      if (incomplete) {
        console.warn(`[model-alias] model_presets "${pid}" 的 cost 块不完整（需四字段），该价不参与继承`)
        p = { ...p, cost: undefined }
        presets[i] = p
      }
    }
    const key = pid.trim().toLowerCase()
    if (key.includes('/')) prefixMap.set(key, p)
    else bareMap.set(key, p)
  }
  const cps = cfg.custom_providers
  if (!cps || typeof cps !== 'object') return cfg
  for (const [pname, pdef] of Object.entries(cps as Record<string, unknown>)) {
    const models = (pdef as Record<string, unknown> | undefined)?.models
    if (!Array.isArray(models)) continue
    for (const entry of models) {
      const entryId = (entry as Record<string, unknown> | null)?.id
      if (!entry || typeof entryId !== 'string') continue
      const e = entry as Record<string, unknown>
      const eid = entryId.trim().toLowerCase()
      const preset = prefixMap.get(`${pname.trim().toLowerCase()}/${eid}`) ?? bareMap.get(eid)
      if (!preset) continue
      for (const [field, value] of Object.entries(preset)) {
        if (field === 'id' || field === 'name') continue
        if (field === 'cost' && typeof value === 'object' && value !== null) {
          // cost 逐字段合并：条目已写的字段优先
          const mergedCost = { ...(value as Record<string, unknown>), ...((e.cost ?? {}) as Record<string, unknown>) }
          e.cost = mergedCost
          continue
        }
        if (!(field in e)) e[field] = value
      }
    }
  }
  return cfg
}

function isTierKey(model: string, config: ModelAliasConfig): boolean {
  return Object.values(config.providers).some(tierMap => model in tierMap)
}

export function resolveModelAlias(
  model: string | undefined,
  providerType: string,
  config: ModelAliasConfig,
  depth = 0,
): string | undefined {
  if (depth > 3) return model
  const effective = model ?? config.default
  if (!isTierKey(effective, config)) return effective
  const resolved = config.providers[providerType]?.[effective]
  if (!resolved) return effective
  if (isTierKey(resolved, config)) return resolveModelAlias(resolved, providerType, config, depth + 1)
  return resolved
}

/**
 * 解析一条「模型引用」：支持可选 engine 前缀（claude/、pi/）。
 * - engine 与当前 provider 匹配（或没写）：按当前 provider 解析 tier alias。
 * - engine 不匹配：只有当剩余部分是已知 tier alias 时才采用
 *   （例如 agent 配置 pi/pro-max 落到 claude 会话 → opus）；否则返回 undefined，
 *   避免把另一个引擎的模型 id 传错引擎。
 */
export function resolveConfiguredModelRef(
  ref: string | undefined,
  providerType: string,
  config: ModelAliasConfig,
): string | undefined {
  const raw = ref?.trim()
  if (!raw) return undefined
  let engine: string | undefined
  let model = raw
  const slash = raw.indexOf('/')
  if (slash > 0) {
    const head = raw.slice(0, slash)
    if (head === 'claude' || head === 'pi') {
      engine = head
      model = raw.slice(slash + 1)
    }
  }
  if (!model) return undefined
  if (engine && engine !== providerType) {
    const currentTiers = config.providers?.[providerType] ?? {}
    const otherTierMaps = config.providers ?? {}
    const isKnownTier = model in currentTiers
      || Object.values(otherTierMaps).some((m) => model in m)
    if (!isKnownTier) return undefined
  }
  return resolveModelAlias(model, providerType, config) ?? model
}

/** 读取 Agent 配置的默认模型（~/.octopus/agent/config.yaml 的 model）。
 *  与 loadModelAliasConfig 同口径：优先 OCTOPUS_HOME，否则取第一个真实存在的家目录
 *  （避免 Git Bash POSIX HOME 与 Windows 用户目录双读）。 */
export function loadAgentDefaultModel(opts?: {
  homeDirs?: string[]
  globalDir?: string
}): string | undefined {
  const paths: string[] = []
  if (opts?.globalDir) paths.push(path.join(opts.globalDir, 'agent', 'config.yaml'))
  if (process.env.OCTOPUS_HOME) {
    // OCTOPUS_HOME 显式指定时与 server getAgentConfigPath 同律：只看它，不回落家目录。
    paths.push(path.join(process.env.OCTOPUS_HOME, 'agent', 'config.yaml'))
  } else if (!opts?.globalDir) {
    const homes = opts?.homeDirs ?? Array.from(new Set(
      [process.env.HOME, os.homedir()].filter((h): h is string => !!h),
    ))
    const home = homes.find((h) => fs.existsSync(h)) ?? homes[0]
    if (home) paths.push(path.join(home, '.octopus', 'agent', 'config.yaml'))
  }
  for (const p of paths) {
    try {
      if (!fs.existsSync(p)) continue
      const doc = yaml.load(fs.readFileSync(p, 'utf-8')) as { model?: unknown } | null
      const model = typeof doc?.model === 'string' ? doc.model.trim() : ''
      if (model) return model
    } catch { /* 损坏 / 不可读 → 跳过 */ }
  }
  return undefined
}

/**
 * 未知模型选择时的统一默认解析（不落库）：
 *   1. models.yaml 显式 `default_model`（字符串或按 provider 映射）
 *   2. 调用方传入的 Agent 默认模型（config.yaml 的 model，如 pi/pro-max）
 *   3. 既有 models.yaml `default` tier（默认 pro → 当前 provider 的映射）
 */
export function resolveDefaultModelFromConfig(
  providerType: string,
  config: ModelAliasConfig,
  agentModel?: string,
): string | undefined {
  const dm = config.default_model
  const ref = typeof dm === 'string'
    ? dm
    : dm && typeof dm === 'object'
      ? dm[providerType]
      : undefined
  const fromConfig = resolveConfiguredModelRef(ref, providerType, config)
  if (fromConfig) return fromConfig
  const fromAgent = resolveConfiguredModelRef(agentModel ?? loadAgentDefaultModel(), providerType, config)
  if (fromAgent) return fromAgent
  return resolveModelAlias(undefined, providerType, config)
}

export interface AgentModelRefOptions {
  /** 当前机器的 Pi 是否已配置（models.yaml 有可用 Pi 模型）。 */
  piConfigured?: boolean
  /** 当前机器是否检测到 Claude 登录态 / API Key。 */
  claudeConfigured?: boolean
  /** 初始化向导等场景明确选择的引擎；仅在已配置时优先。 */
  preferredProvider?: 'pi' | 'claude'
}

function hasTierInProviders(config: ModelAliasConfig, provider: string, tier: string): boolean {
  const tiers = config.providers?.[provider]
  return Boolean(tiers && tier in tiers)
}

/**
 * 把一个可解析出的真实模型反查成 Agent 配置里的存储形态：
 *   - 优先 `engine/<tier alias>`（如 pi/pro-max，可读且随 models.yaml 改映射）；
 *   - 找不到对应 alias 时退回 `engine/<真实模型引用>`（如 pi/gzmiyuan/deepseek-v4-flash）。
 */
function toAgentModelRef(
  provider: 'pi' | 'claude',
  rawRef: string,
  resolved: string,
  config: ModelAliasConfig,
): string {
  let rawModel = rawRef.trim()
  const slash = rawModel.indexOf('/')
  if (slash > 0) {
    const head = rawModel.slice(0, slash)
    if (head === 'claude' || head === 'pi') rawModel = rawModel.slice(slash + 1)
  }
  if (rawModel && hasTierInProviders(config, provider, rawModel)) {
    return `${provider}/${rawModel}`
  }
  const tiers = config.providers?.[provider] ?? {}
  for (const alias of Object.keys(tiers)) {
    if (resolveModelAlias(alias, provider, config) === resolved) {
      return `${provider}/${alias}`
    }
  }
  return `${provider}/${resolved}`
}

/**
 * 给 `~/.octopus/agent/config.yaml` 选一个默认 model（初始化 / 缺失自愈用）。
 * 优先级：
 *   1. models.yaml `default_model`（字符串或按 provider 映射）
 *   2. models.yaml 既有 `default` tier
 * 候选 provider 只取「当前已配置」的引擎；未显式 preferred 时 Pi 优先（纯 Pi 环境不会落到 Claude）。
 * 返回值优先 `engine/tier` 别名；没有对应 alias 时才返回 `engine/provider/model` 完整引用。
 */
export function resolveAgentModelRef(
  config: ModelAliasConfig,
  opts: AgentModelRefOptions = {},
): string | undefined {
  const hasTiers = (provider: string) => Object.keys(config.providers?.[provider] ?? {}).length > 0
  const configured: Record<'pi' | 'claude', boolean> = {
    pi: opts.piConfigured ?? hasTiers('pi'),
    claude: opts.claudeConfigured ?? hasTiers('claude'),
  }
  const order: Array<'pi' | 'claude'> = []
  if (opts.preferredProvider && configured[opts.preferredProvider]) order.push(opts.preferredProvider)
  for (const provider of ['pi', 'claude'] as const) {
    if (configured[provider] && !order.includes(provider)) order.push(provider)
  }
  if (order.length === 0) return undefined

  const dm = config.default_model
  if (typeof dm === 'string' && dm.trim()) {
    for (const provider of order) {
      const resolved = resolveConfiguredModelRef(dm, provider, config)
      if (resolved) return toAgentModelRef(provider, dm, resolved, config)
    }
  } else if (dm && typeof dm === 'object' && !Array.isArray(dm)) {
    for (const provider of order) {
      const ref = (dm as Record<string, string>)[provider]
      if (typeof ref !== 'string' || !ref.trim()) continue
      const resolved = resolveConfiguredModelRef(ref, provider, config)
      if (resolved) return toAgentModelRef(provider, ref, resolved, config)
    }
  }

  for (const provider of order) {
    const ref = config.default || 'pro'
    const resolved = resolveConfiguredModelRef(ref, provider, config)
    if (resolved) return toAgentModelRef(provider, ref, resolved, config)
  }
  return undefined
}

export function loadModelAliasConfig(opts?: {
  orgDir?: string
  globalDir?: string
  /** Override the home-dir candidates (tests isolate this to avoid real config). */
  homeDirs?: string[]
}): ModelAliasConfig {
  // Consider BOTH the HOME env and the OS profile dir. Windows desktop processes
  // often have no HOME (→ os.homedir()), while Git Bash sets a POSIX HOME
  // (`/c/Users/…`) that Node-on-Windows resolves to a bogus `C:\c\…` path. Trying
  // both lets the user-level ~/.octopus/models.yaml — where custom gateway
  // providers live — load in either environment.
  const homeDirs = opts?.homeDirs ?? Array.from(new Set(
    [process.env.HOME, os.homedir()].filter((h): h is string => !!h),
  ))
  const searchPaths = [
    opts?.orgDir && path.join(opts.orgDir, 'models.yaml'),
    opts?.globalDir && path.join(opts.globalDir, 'models.yaml'),
    ...homeDirs.map((h) => path.join(h, '.octopus', 'models.yaml')),
  ].filter(Boolean) as string[]

  for (const filePath of searchPaths) {
    const resolved = path.resolve(filePath)
    const trusted = homeDirs.some((h) => resolved.startsWith(h))
      || resolved.startsWith('/etc/')
      || resolved.startsWith(process.cwd())
    if (!trusted) {
      console.warn(`[model-alias] Skipping suspicious path: ${resolved}`)
      continue
    }
    try {
      const content = fs.readFileSync(resolved, 'utf-8')
      const raw = yaml.load(content)
      const result = ModelAliasConfigSchema.safeParse(applyModelPresets(raw))
      if (result.success) {
        console.log(`[model-alias] Loaded config from ${resolved}`)
        return result.data
      }
      console.warn(`[model-alias] Warning: ${resolved} validation failed, using built-in defaults`)
    } catch (err: unknown) {
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[model-alias] Warning: ${resolved} parse error, using built-in defaults`)
      }
    }
  }
  return DEFAULT_MODEL_ALIASES
}

interface NodeLike {
  id: string
  type: string
  engine?: string
  experts?: Array<{ name: string; engine?: string }>
}

export function collectNodeEngines(nodes: NodeLike[]): string[] {
  const engines = new Set<string>()
  for (const node of nodes) {
    if (node.type === 'agent' || node.type === 'swarm') {
      engines.add(node.engine ?? 'claude')
    }
    if (node.experts) {
      for (const expert of node.experts) {
        engines.add(expert.engine ?? 'claude')
      }
    }
  }
  if (engines.size === 0) engines.add('claude')
  return [...engines]
}
