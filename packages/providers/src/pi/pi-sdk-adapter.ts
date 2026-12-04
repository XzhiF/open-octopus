/**
 * Pi SDK API isolation layer (I8-I10, S18).
 * All @earendil-works/* calls go through this module.
 * Pi SDK version upgrades only need to modify this file.
 *
 * Note: provider.ts should NOT directly import @earendil-works/* (TC-044).
 *
 * ── 1.7.0 migration (2026-12) ───────────────────────────────────────
 * The SDK's session-construction API was reworked. The old wiring compiled
 * against 0.80.3 but parts of it were silently inert; this file now uses the
 * 1.7.0 first-class options and fixes two pre-existing dead paths:
 *
 *   1. Model wiring: `AuthStorage.inMemory()` + `ModelRegistry.inMemory(auth)`
 *      no longer exist. 1.7.0 builds a `ModelRuntime` and wraps it with
 *      `new ModelRegistry(runtime)` (which still exposes find()/getAll(), so
 *      model-resolver.ts is unchanged). Credentials are kept hermetic: we point
 *      authPath at a temp file and disable models.json/network, so we never read
 *      the user's real ~/.pi/agent. API keys are injected explicitly from the
 *      sandboxed env via registerProvider.
 *   2. Extensions / system prompt / skill filter now go through
 *      DefaultResourceLoader options (`extensionFactories`, `systemPrompt`,
 *      `skillsOverride`). Previously `extensions` was NOT a createAgentSession
 *      option (it was ignored — dead wiring) and systemPrompt was applied with a
 *      getSystemPrompt monkey-patch.
 *   3. Per-prompt model/thinking: PromptOptions never carried model/thinkingLevel,
 *      so they were ignored. promptSession now calls setModel()/setThinkingLevel()
 *      before prompt().
 */

import os from 'os'
import path from 'path'
import { PI_LOCAL_COMMAND_NAMES } from './local-commands'

let piModule: typeof import('@earendil-works/pi-coding-agent') | null = null

/**
 * pi 注册表的 cost 单位是 USD/MTok。只透传 models.yaml 填的价 ——
 * 全 0 价就是「未定价」，pi SDK 算出的 0 成本由 token-aggregator 归一为
 * undefined（C2：宁可未定价，不静默猜价）。账本费用与这里无关，由
 * server 的 billing_price_config 查询时派生。
 */
function resolvePiCost(
  cost: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } | undefined,
): { input: number; output: number; cacheRead: number; cacheWrite: number } {
  return {
    input: cost?.input ?? 0,
    output: cost?.output ?? 0,
    cacheRead: cost?.cacheRead ?? 0,
    cacheWrite: cost?.cacheWrite ?? 0,
  }
}

async function getPiModule() {
  if (!piModule) {
    piModule = await import('@earendil-works/pi-coding-agent')
  }
  return piModule
}

export interface SessionOptions {
  cwd: string
  filteredEnv?: Record<string, string>
  systemPrompt?: string
  /** Extension factories: `(pi) => void` (InlineExtension). See octopus-hooks.ts. */
  extensions?: any[]
  customTools?: any[]
  /** Skill name filter — undefined = all discovered skills, [] = none, ["a","b"] = only those */
  skills?: string[]
  /** Allowed tool names (Pi SDK lowercase names: "read", "bash", etc.) — undefined = all tools */
  tools?: string[]
  /**
   * Pre-opened SessionManager for resuming an existing session.
   * When provided, createAgentSession adopts its resumed state (messages,
   * thinking level, model) instead of creating a new session file.
   * Used by findSession() to reconstruct a usable AgentSession (ticket 13).
   */
  sessionManager?: any
  /** Custom provider definitions from models.yaml custom_providers */
  customProviders?: Record<string, {
    base_url: string
    api?: string
    env_key?: string
    models: Array<{
      id: string
      name?: string
      context_window?: number
      max_tokens?: number
      reasoning?: boolean
      cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
    }>
  }>
}

export interface SessionResult {
  session: any
  sessionId: string
  modelRegistry: any
  /** Resource loader for enumerating skills/prompts (slash-command mirror). */
  resourceLoader?: any
}

/**
 * Build a hermetic ModelRuntime: no user auth.json, no models.json, no network.
 * Providers are registered explicitly from the sandboxed env afterwards.
 */
async function buildModelRuntime(pi: Awaited<ReturnType<typeof getPiModule>>) {
  const runtime = await (pi as any).ModelRuntime.create({
    authPath: path.join(os.tmpdir(), `octopus-pi-auth-${process.pid}-${Date.now()}.json`),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  })
  return runtime
}

export async function createSession(opts: SessionOptions): Promise<SessionResult> {
  const pi = await getPiModule()

  // 1) Hermetic runtime + registry (registry keeps find()/getAll() for model-resolver).
  const runtime = await buildModelRuntime(pi)
  const modelRegistry = new (pi as any).ModelRegistry(runtime)

  if (opts.filteredEnv) {
    registerProvidersFromEnv(modelRegistry, opts.filteredEnv, opts.customProviders)
  }

  // 2) Resource loader — first-class extension/system-prompt/skill hooks.
  const allowSkills = opts.skills !== undefined ? new Set(opts.skills) : undefined
  const resourceLoader = new (pi.DefaultResourceLoader as any)({
    cwd: opts.cwd,
    agentDir: `${opts.cwd}/.claude`,
    noExtensions: true,
    noSkills: false,
    noContextFiles: true,
    noPromptTemplates: true,
    noThemes: true,
    // Inline extension factories run regardless of noExtensions.
    extensionFactories: (opts.extensions ?? []) as any,
    systemPrompt: opts.systemPrompt,
    skillsOverride: allowSkills
      ? (base: any) => ({
          skills: (base.skills ?? []).filter((s: any) => allowSkills.has(s.name)),
          diagnostics: base.diagnostics,
        })
      : undefined,
  })
  await resourceLoader.reload()

  // 3) Create the session. 1.7.0 takes modelRuntime (not modelRegistry) and has
  //    no systemPrompt/extensions options — those live on the resource loader.
  const result = await (pi as any).createAgentSession({
    cwd: opts.cwd,
    modelRuntime: runtime,
    resourceLoader,
    ...(opts.sessionManager ? { sessionManager: opts.sessionManager } : {}),
    ...(opts.customTools ? { customTools: opts.customTools } : {}),
    ...(opts.tools ? { tools: opts.tools } : {}),
  })

  const agentSession = (result as any).session ?? result

  return {
    session: agentSession,
    sessionId: (agentSession as any).sessionId ?? `session-${Date.now()}`,
    modelRegistry,
    resourceLoader,
  }
}

/** Env var → provider name mapping. */
const PROVIDER_ENV_KEYS: Record<string, string> = {
  ANTHROPIC_API_KEY: 'anthropic',
  OPENAI_API_KEY: 'openai',
  GOOGLE_API_KEY: 'google',
  DASHSCOPE_API_KEY: 'dashscope',
  DEEPSEEK_API_KEY: 'deepseek',
  MISTRAL_API_KEY: 'mistral',
  XAI_API_KEY: 'xai',
  GROQ_API_KEY: 'groq',
  TOGETHER_API_KEY: 'together',
  FIREWORKS_API_KEY: 'fireworks',
}

/**
 * Extra provider definitions for providers NOT in Pi SDK's built-in catalog.
 * Built-in providers (anthropic, openai, etc.) only need an API key.
 * Non-builtin providers need baseUrl + model definitions.
 *
 * To add a new provider: add an entry here with its baseUrl, api type, and models.
 */
const EXTRA_PROVIDERS: Record<string, {
  name: string
  baseUrl: string
  api: string
  models: Array<{
    id: string; name: string; api: string; reasoning: boolean
    input: ('text' | 'image')[]
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
    contextWindow: number; maxTokens: number
  }>
}> = {
  dashscope: {
    name: 'DashScope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    api: 'openai-completions',
    models: [
      { id: 'qwen3.7-max', name: 'Qwen 3.7 Max', api: 'openai-completions', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 16384 },
      { id: 'qwen3.7-plus', name: 'Qwen 3.7 Plus', api: 'openai-completions', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 16384 },
      { id: 'qwen3.6-plus', name: 'Qwen 3.6 Plus', api: 'openai-completions', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 16384 },
      { id: 'qwen3-max', name: 'Qwen 3 Max', api: 'openai-completions', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 8192 },
    ],
  },
}

/**
 * Register all available providers into the model registry.
 * Priority: customProviders (YAML) > EXTRA_PROVIDERS (hardcoded) > built-in (API key only)
 *
 * ModelRegistry.registerProvider delegates to the underlying ModelRuntime, so the
 * calls below are unchanged from the 0.80.3 version.
 */
function registerProvidersFromEnv(
  registry: any,
  env: Record<string, string>,
  customProviders?: SessionOptions['customProviders'],
): void {
  // 1. Built-in providers — API key is enough
  for (const [envKey, providerName] of Object.entries(PROVIDER_ENV_KEYS)) {
    const apiKey = env[envKey]
    if (!apiKey) continue

    try {
      const extra = EXTRA_PROVIDERS[providerName]
      if (extra) {
        registry.registerProvider(providerName, {
          ...extra,
          models: extra.models.map(mm => ({ ...mm, cost: resolvePiCost(mm.cost) })),
          apiKey,
        })
      } else {
        registry.registerProvider(providerName, { apiKey })
      }
    } catch {
      // Provider registration may fail — skip silently
    }
  }

  // 2. Custom providers from models.yaml — override any with same name
  if (customProviders) {
    for (const [providerName, config] of Object.entries(customProviders)) {
      const envKey = config.env_key ?? `${providerName.toUpperCase()}_API_KEY`
      const apiKey = env[envKey]
      if (!apiKey) continue

      try {
        const api = config.api ?? 'openai-completions'
        registry.registerProvider(providerName, {
          name: providerName,
          baseUrl: config.base_url,
          api,
          apiKey,
          models: config.models.map(m => ({
            id: m.id,
            name: m.name ?? m.id,
            api,
            reasoning: m.reasoning ?? false,
            input: ['text'] as ('text' | 'image')[],
            cost: resolvePiCost(m.cost),
            contextWindow: m.context_window ?? 32768,
            maxTokens: m.max_tokens ?? 8192,
          })),
        })
      } catch {
        // Registration may fail — skip silently
      }
    }
  }
}

/**
 * Register custom providers from models.yaml into an existing model registry.
 * Called on every sendQuery to ensure cached sessions have up-to-date providers.
 *
 * 1.7.0's ModelRegistry has no listProviders(); dedup via getAll() (each model
 * carries its provider id) instead.
 */
export function ensureCustomProvidersRegistered(
  registry: any,
  env: Record<string, string>,
  customProviders?: SessionOptions['customProviders'],
): void {
  if (!customProviders) return

  const registered = new Set<string>(
    (registry.getAll?.() ?? []).map((m: any) => m.provider),
  )

  for (const [providerName, config] of Object.entries(customProviders)) {
    const envKey = config.env_key ?? `${providerName.toUpperCase()}_API_KEY`
    const apiKey = env[envKey]
    if (!apiKey) continue
    if (registered.has(providerName)) continue

    try {
      const api = config.api ?? 'openai-completions'
      registry.registerProvider(providerName, {
        name: providerName,
        baseUrl: config.base_url,
        api,
        apiKey,
        models: config.models.map(m => ({
          id: m.id,
          name: m.name ?? m.id,
          api,
          reasoning: m.reasoning ?? false,
          input: ['text'] as ('text' | 'image')[],
          cost: resolvePiCost(m.cost),
          contextWindow: m.context_window ?? 32768,
          maxTokens: m.max_tokens ?? 8192,
        })),
      })
    } catch {
      // Registration may fail — skip silently
    }
  }
}

export function subscribeEvents(
  session: any,
  callback: (event: any) => void,
): () => void {
  return session.subscribe(callback)
}

/**
 * Apply per-prompt model/thinking, then run the prompt.
 *
 * 1.7.0's PromptOptions has no model/thinkingLevel fields — they must be set on
 * the session first (setModel is async, setThinkingLevel is sync + clamped).
 */
export async function promptSession(
  session: any,
  prompt: string,
  options?: { model?: any; thinkingLevel?: string },
): Promise<void> {
  if (options?.model) {
    await session.setModel(options.model)
  }
  if (options?.thinkingLevel) {
    try {
      session.setThinkingLevel(options.thinkingLevel)
    } catch {
      // Thinking level clamps to model capabilities; a bad value is non-fatal.
    }
  }
  await session.prompt(prompt)
}

export function disposeSession(session: any): void {
  try {
    session.dispose()
  } catch {
    // Session may already be disposed
  }
}

/**
 * Hard-abort the running agent loop (stop button). Calling session.abort()
 * actually cancels the in-flight model call / tool execution; merely ending the
 * event bridge (the old behavior) left Pi burning tokens in the background.
 */
export function abortSession(session: any): void {
  try {
    (session as any)?.abort?.()
  } catch {
    // Session may be idle or already disposed
  }
}

/** Raw distance-to-context-limit, in the SDK's own shape. */
export function getContextUsageRaw(
  session: any,
): { tokens: number | null; contextWindow: number; percent: number | null } | undefined {
  try {
    return (session as any)?.getContextUsage?.()
  } catch {
    return undefined
  }
}

/** Coarse token estimate using Pi's own heuristic (chars / 4). */
function estimateChars(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 4)
}

/**
 * Best-effort per-category context breakdown for Pi.
 *
 * Pi's SDK only exposes an aggregate `getContextUsage()` (tokens/window/percent) —
 * it never reports how much the system prompt, tool schemas, skills or memory
 * files take. Unlike Claude's SDK there is no control request for a real
 * per-category token count, so we reconstruct one from what the live session
 * *does* expose (`systemPrompt`, `getAllTools()`, the resource loader) using the
 * same chars/4 heuristic Pi itself uses for its estimate. All values are
 * approximate and callers must label them as estimated.
 */
export interface PiContextBreakdown {
  systemTokens: number
  toolTokens: number
  skillTokens: number
  memoryTokens: number
  memoryFiles: { path: string; type: string; tokens: number }[]
}

export function getContextBreakdown(session: any): PiContextBreakdown | undefined {
  try {
    const systemPrompt = typeof session?.systemPrompt === 'string' ? session.systemPrompt : ''
    const tools: any[] = session?.getAllTools?.() ?? []
    const skills: any[] = session?.resourceLoader?.getSkills?.()?.skills ?? []
    const agentsFiles: any[] = session?.resourceLoader?.getAgentsFiles?.()?.agentsFiles ?? []

    if (!systemPrompt && tools.length === 0 && skills.length === 0 && agentsFiles.length === 0) {
      return undefined
    }

    const skillChars = skills.reduce(
      (n, s) => n + String(s?.name ?? '').length + String(s?.description ?? '').length + String(s?.filePath ?? '').length,
      0,
    )
    const skillTokens = estimateChars(skillChars)

    const memoryFiles = agentsFiles.map((f) => ({
      path: String(f?.path ?? ''),
      type: 'memory',
      tokens: estimateChars(String(f?.content ?? '').length),
    }))
    const memoryTokens = memoryFiles.reduce((n, f) => n + f.tokens, 0)

    const toolChars = tools.reduce((n, t) => n + JSON.stringify({
      name: t?.name,
      description: t?.description,
      parameters: t?.parameters,
      promptGuidelines: t?.promptGuidelines,
    }).length, 0)
    const toolTokens = estimateChars(toolChars)

    // The system prompt already carries the skills + memory files (Pi inlines
    // their name/description/path and the AGENTS.md bodies), so subtract those
    // out to avoid double counting.
    const systemTokens = Math.max(0, estimateChars(systemPrompt.length) - skillTokens - memoryTokens)

    return { systemTokens, toolTokens, skillTokens, memoryTokens, memoryFiles }
  } catch {
    return undefined
  }
}

/**
 * Advertised slash commands for this session, mirroring what the interactive
 * Pi CLI paints: skills as `skill:<name>` plus prompt-template names. This is
 * what fills the composer's `/` menu when provider=pi (the CLI's system:init
 * does the same job for Claude).
 */
export function listSlashCommands(session: any, resourceLoader?: any): string[] {
  const loader = resourceLoader ?? (session as any)?.resourceLoader
  // The commands Pi answers itself (provider-side, see local-commands.ts).
  // Advertise them first so the menu matches what the provider actually runs.
  const names: string[] = [...PI_LOCAL_COMMAND_NAMES]
  try {
    const skills = loader?.getSkills?.()?.skills ?? []
    for (const s of skills) if (s?.name) names.push(`skill:${s.name}`)
  } catch {
    // ignore — skill enumeration is best-effort
  }
  try {
    const prompts = loader?.getPrompts?.()?.prompts ?? []
    for (const p of prompts) if (p?.name) names.push(p.name)
  } catch {
    // ignore
  }
  return [...new Set(names)]
}

/**
 * Find a persisted session by id (prefix match) and reconstruct a usable
 * AgentSession from it (ticket 13).
 *
 * SessionManager is a file handle, NOT an AgentSession — it lacks
 * subscribe/prompt/abort/dispose. We open the SessionManager to get the resumed
 * state, then rebuild an AgentSession via createAgentSession with
 * `options.sessionManager = <opened>` so it carries the resumed history and the
 * same extensions/systemPrompt/customTools wiring as a fresh session.
 *
 * 1.7.0: SessionManager.list(cwd) / open(path) signatures are compatible
 * (open is synchronous now; awaiting it is a no-op). open() without a
 * sessionDir resolves to the default session dir of the session's cwd.
 */
export async function findSession(
  cwd: string,
  id: string,
  opts?: SessionOptions,
): Promise<SessionResult | null> {
  try {
    const pi = await getPiModule()
    if (!pi.SessionManager) return null
    const sessions = await pi.SessionManager.list(cwd)
    const match = sessions?.find((s: any) => s.id?.startsWith(id))
    if (!match) return null
    const sessionManager = await (pi.SessionManager as any).open(match.path)
    const reconstructed = await createSession({
      cwd,
      filteredEnv: opts?.filteredEnv,
      systemPrompt: opts?.systemPrompt,
      extensions: opts?.extensions,
      customTools: opts?.customTools,
      skills: opts?.skills,
      tools: opts?.tools,
      customProviders: opts?.customProviders,
      sessionManager,
    })
    return {
      session: reconstructed.session,
      sessionId: reconstructed.sessionId ?? match.id,
      modelRegistry: reconstructed.modelRegistry,
      resourceLoader: reconstructed.resourceLoader,
    }
  } catch {
    // Session restore not available
  }
  return null
}

/** Entry count snapshot — take before a prompt to find what the turn appended. */
export function getEntryCount(session: any): number {
  try {
    const sm = session?.sessionManager
    if (typeof sm?.getEntryCount === 'function') return sm.getEntryCount()
    if (typeof sm?.getEntries === 'function') return sm.getEntries().length
  } catch {
    // best-effort
  }
  return 0
}

/**
 * Persist a DB message id → Pi entry id mapping for `/rewind`.
 *
 * Pi's user messages carry no id of their own; the session entry id is
 * generated on append. After a turn, we scan the entries appended during it for
 * the first user message and store the mapping as a custom entry (ignored by
 * the LLM context). `forkSessionAt()` later looks this up to branch precisely.
 */
export function recordUserMessageCheckpoint(
  session: any,
  dbId: string | undefined,
  startCount: number,
): void {
  if (!dbId) return
  try {
    const sm = session?.sessionManager
    if (!sm?.getEntries || !sm?.appendCustomEntry) return
    const entries = sm.getEntries() as any[]
    const userEntry = entries
      .slice(Math.max(0, startCount))
      .find((e) => e?.type === 'message' && e?.message?.role === 'user')
    if (!userEntry?.id) return
    sm.appendCustomEntry('octopus_msg_map', { dbId, entryId: userEntry.id })
  } catch {
    // best-effort — a missing checkpoint only disables rewind for this turn
  }
}

/**
 * Fork a persisted session so its transcript ends at the user message recorded
 * for `upToDbMessageId`. Mirrors Claude's `forkSession(upToMessageId)`.
 */
export async function forkSessionAt(
  cwd: string,
  sessionId: string,
  upToDbMessageId: string,
): Promise<{ sessionId: string }> {
  const pi = await getPiModule()
  if (!pi.SessionManager) throw new Error('Pi SessionManager unavailable')

  const sessions = await pi.SessionManager.list(cwd)
  const match = sessions?.find((s: any) => s.id?.startsWith(sessionId))
  if (!match) throw new Error(`Pi session '${sessionId}' not found`)

  const sm: any = (pi.SessionManager as any).open(match.path)
  const entries = sm.getEntries() as any[]
  const hit = entries.find(
    (e) =>
      e?.type === 'custom' &&
      e?.customType === 'octopus_msg_map' &&
      e?.data?.dbId === upToDbMessageId,
  )
  const entryId = hit?.data?.entryId
  if (!entryId) throw new Error('Checkpoint not found in Pi transcript')

  const newPath = sm.createBranchedSession(entryId)
  if (!newPath) throw new Error('Pi session is not persisted; cannot fork')

  const newSm: any = (pi.SessionManager as any).open(newPath, sm.getSessionDir(), cwd)
  const newId = newSm.getSessionId?.()
  if (!newId) throw new Error('Forked Pi session has no id')
  return { sessionId: newId }
}
