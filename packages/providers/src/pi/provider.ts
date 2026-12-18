import type { IAgentProvider, SendQueryOptions, MessageChunk, SystemPromptInput, SubagentEvent } from '../types'
import type { LLMCallRecord } from '../llm-call-tracker'
import { LLMCallTracker } from '../llm-call-tracker'
import { AsyncEventBridge } from './async-bridge'
import { mapPiEventToChunks, MapperState, buildContextUsageChunk } from './event-mapper'
import { loadModelAliasConfig, resolveModelAlias, resolveDefaultModelFromConfig } from '@octopus/shared'
import type { TokenUsage, ModelUsage } from '@octopus/shared'
import { TokenAggregator } from './token-aggregator'
import { SessionCache } from './session-cache'
import { buildSessionEnv } from './security'
import { resolveModel } from './model-resolver'
import { parseVarsUpdate } from './prompt-enhancer'
import { createOctopusHooks } from './extensions/octopus-hooks'
import { toTaskTool } from './extensions/sub-agent-tool'
import type { BackgroundSubagentHandle } from './extensions/sub-agent-tool'
import { mcpServersToPiTools } from './mcp-tools-bridge'
import { createInteractionTools } from './interaction-tools'
import { parseLocalCommand, type PiLocalCommand } from './local-commands'
import { BackgroundTaskManager, toTaskInfo, type BackgroundTaskRecord } from './background-tasks'
import { createBackgroundTasksExtension } from './extensions/background-tasks-tool'
import { classifyProviderError } from '../errors'
import {
  DEFAULT_BACKGROUND_WAIT_TIMEOUT_MS,
  DEFAULT_FIRST_EVENT_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  IdleTimeoutError,
  guardIdle,
  ToolActivityTracker,
} from '../idle-watchdog'
import { trackPiToolEvent } from './tool-activity'
import * as PiSdk from './pi-sdk-adapter'
import { formatCompactTokens } from '../compact-format'

/**
 * pi 的 `Usage`（`@earendil-works/pi-ai`）在结构上就是 token-aggregator 的
 * `PiUsage`：input/output/cacheRead/cacheWrite + cost.total。这里只取用得到的
 * 字段，避免让 providers 多引一个 pi-ai 类型依赖。
 */
type PiUsageLike = {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  cost?: { total?: number }
}

/**
 * 把压缩那次 LLM 调用的 usage 转成宿主记账用的形状（result.usage + modelUsages）。
 * 为什么不用 tokenAgg：tokenAgg 是**整个 turn 的累计**，轮末压缩时它已经含了
 * 本轮正常轮次的量 —— 直接拿它再发一个 result，账本上就把整轮记两遍。
 * 压缩自己的账只能用 `CompactionResult.usage` 这个增量。
 * 0 价 = 未定价（pi 注册表没填价），按 C2 宁缺不猜。
 */
function compactUsageFields(
  usage: PiUsageLike | undefined,
  model: string | undefined,
): { usage: TokenUsage; modelUsages: ModelUsage[]; costUsd?: number } | null {
  if (!usage) return null
  const inputTokens = usage.input ?? 0
  const outputTokens = usage.output ?? 0
  const cacheReadTokens = usage.cacheRead ?? 0
  const cacheCreationTokens = usage.cacheWrite ?? 0
  const total = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens
  if (total <= 0) return null
  const cost = usage.cost?.total ?? 0
  return {
    usage: { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens },
    modelUsages: [{
      model: model ?? 'unknown',
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      ...(cost > 0 ? { costUsd: cost } : {}),
    }],
    ...(cost > 0 ? { costUsd: cost } : {}),
  }
}

const PROVIDER_ENV_MAP: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_API_KEY',
  dashscope: 'DASHSCOPE_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  xai: 'XAI_API_KEY',
  groq: 'GROQ_API_KEY',
  together: 'TOGETHER_API_KEY',
  fireworks: 'FIREWORKS_API_KEY',
}

/**
 * Map Octopus effort levels to Pi SDK thinkingLevel values.
 * Numeric effort values are passed as-is.
 *
 * Implementation lives in ./effort so the MoA runner can share it without
 * importing this module; re-exported here for existing callers.
 */
export { effortToThinkingLevel } from './effort'
import { effortToThinkingLevel } from './effort'

function extractProvider(model: string | undefined): string | undefined {
  if (!model) return undefined
  const slash = model.indexOf('/')
  return slash > 0 ? model.slice(0, slash) : undefined
}

/** S-8: Resolve SystemPromptInput to a plain string for Pi SDK session creation. */
export function resolveSystemPrompt(input: SystemPromptInput | undefined, modelId?: string): string | undefined {
  if (!input) return undefined
  if (typeof input === 'string') return input
  // preset: inject Octopus platform context + actual model name
  const modelInfo = modelId ? ` Your underlying model is ${modelId}.` : ''
  const octopusIdentity = `You are running on the Octopus platform.${modelInfo} When asked about your identity or model, always state this model name. Do not claim to be Claude, GPT, or any other model.`
  const userAppend = input.append ? `\n\n${input.append}` : ''
  return octopusIdentity + userAppend
}

/**
 * Pi manual compaction — shared by prompt-time `/compact` and the same command
 * injected through the background-wait channel. Returns the receipt text plus
 * the post-compaction token estimate (Pi refuses to report usage until the next
 * assistant turn, so the host needs this to refresh the ctx chip immediately),
 * and the real usage of the summarization call itself.
 *
 * 那个 usage 是压缩的**成本**（`CompactionResult.usage`，pi 注释原文：
 * "Usage from the LLM call(s) that generated this summary"）：压缩摘要本身是
 * 一次真实 LLM 调用，整段待压缩历史当 input。不当账就没有这轮的消耗。
 * 入账统一走 `compaction_end` 事件（见 bridge 转换回调），这里只回传给调用方
 * 做兜底/诊断，**不要在这里再 tokenAgg.add**，否则与事件双计。
 */
async function compactSession(
  session: any,
  model: unknown,
  instructions?: string,
): Promise<{ output: string; tokensAfter?: number; usage?: PiUsageLike }> {
  let output = '上下文已压缩。'
  let tokensAfter: number | undefined
  let usage: PiUsageLike | undefined
  try {
    if (model) {
      try { await session.setModel(model) } catch { /* model clamp is non-fatal */ }
    }
    if (PiSdk.getEntryCount(session) === 0) return { output: '当前没有可压缩的上下文。' }
    const res: any = await session.compact(instructions)
    if (res?.usage) usage = res.usage
    if (typeof res?.tokensBefore === 'number') {
      if (typeof res.estimatedTokensAfter === 'number') tokensAfter = res.estimatedTokensAfter
      const after = typeof res.estimatedTokensAfter === 'number'
        ? formatCompactTokens(res.estimatedTokensAfter)
        : '?'
      output = `上下文已压缩：${formatCompactTokens(res.tokensBefore)} → ${after} tokens`
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    output = /nothing to compact|too small/i.test(msg) ? '当前上下文太小，无需压缩。' : `上下文压缩失败：${msg}`
  }
  return { output, tokensAfter, usage }
}

/**
 * 给按轮工具加「本轮是否激活」守卫。
 *
 * 包在 execute 外层而不是改各工具实现：sub-agent、MCP 桥、interaction 三类工具
 * 共用一套语义，单点维护不漂移。`getActive` 是**惰性求值**的 —— session 复用时
 * 工具定义是旧的，必须在每次调用时去查当前轮的工具集，不能在建 tool 时捕获。
 */
function withTurnGuard(
  tool: any,
  getActive: () => Set<string> | undefined,
  getLive?: () => Map<string, any> | undefined,
): any {
  const exec = tool?.execute
  const name = tool?.name
  if (typeof exec !== 'function' || typeof name !== 'string') return tool
  return {
    ...tool,
    execute: async (...args: any[]) => {
      const active = (() => {
        try { return getActive() } catch { return undefined }
      })()
      if (active && !active.has(name)) {
        return {
          content: [{
            type: 'text',
            text: `Tool "${name}" is not available in this turn — it was mounted for an earlier turn only ` +
              `(e.g. a previous /moa turn) and is no longer active. Do not retry it; continue without it.`,
          }],
          isError: true,
        }
      }
      // session 复用时 pi 里留的是建会话那一轮的工具对象；执行前换成**本轮**
      // 新建的同名工具，否则 handler 闭包还绑着上一轮的桥 / 流 / 选项
      // （例如 moa_run 会写进已关闭的 SSE）。
      const live = (() => {
        try { return getLive?.()?.get(name) } catch { return undefined }
      })()
      if (live && live !== tool && typeof live.execute === 'function') return live.execute(...args)
      return exec(...args)
    },
  }
}

/**
 * 单个 pi 会话的运行时挂钩。会话创建时工具定义固化并闭包引用这个对象，
 * 后续每轮只更新对象里的字段（当轮桥的出口 / 电平回调 / 工具集 / 子代理表）。
 */
interface SessionRuntimeHooks {
  subagentSink?: (event: SubagentEvent) => void
  subagentLevelCb?: () => void
  activeToolNames?: Set<string>
  /** 本轮新建的工具（按名）：session 复用时守卫把调用转给这里，见 withTurnGuard。 */
  toolExecByName?: Map<string, any>
  bgSubagents?: Map<string, BackgroundSubagentHandle>
}

export class PiAgentProvider implements IAgentProvider {
  private sessionCache: SessionCache
  private llmTracker = new LLMCallTracker()
  private cachedConfig: any = undefined
  private configLoaded = false
  /** Background shell tasks started by this provider's sessions (bg_run). */
  private bgTasks = new BackgroundTaskManager()
  /** Session ids with a prompt in flight — the cache must not evict them mid-turn. */
  private activePrompts = new Set<string>()
  /**
   * 每个 pi 会话当前的运行时挂钩（按会话 id 分）。
   *
   * 以前这些按 cwd 存：一个舱里常同时开着多个会话（舱主对话 + 独立会话窗），
   * 它们共享同一个 cwd —— 别的会话开一轮会覆盖当前会话的出口，结束一轮再把它
   * 删掉，正在跑的子代理事件就全断了（真机 2026-12-15：另一会话 /compact 结束
   * 的瞬间，主会话的子代理永远 running、token 恒 0、尾部日志丢）。
   *
   * 工具定义在会话创建时固化（缓存命中不重建），所以这里每个会话存一个**可变
   * 对象**：每轮只更新对象里的字段，旧工具闭包也能接到当轮的桥。
   */
  private sessionHooks = new Map<string, SessionRuntimeHooks>()

  /**
   * 派出去的子代理（异步，唯一形态）挂在会话的 hooks.bgSubagents 上。
   *
   * 用途：`Task.execute` 立即返回让模型继续干活，轮末（prompt 结算后）由
   * `joinBackgroundSubagents()` 等它们完成并把报告作为一条提醒注入、再跑一轮 ——
   * 这就是「主代理看情况继续做还是等」的兼现：有事就去做，没事时轮末自然等到。
   * node 进程级 Map，不落库：进程挂了子代理也该没。
   */

  /** 轮末 join 的总超时（单个子代理自己的 timeoutMs 仍然独立生效）。 */
  private static readonly BG_JOIN_TIMEOUT_MS = 10 * 60_000
  /**
   * 最多注入几轮后台结果。防止「子代理完成 → 模型又派新子代理 → 又完成…」
   * 把一轮无限延长（单轮变长比子代理跑丢更烦人）。
   */
  private static readonly BG_MAX_ROUNDS = 2

  /**
   * 本轮「应当可用」的工具名（按轮工具的护栏，挂在会话 hooks.activeToolNames 上）。
   *
   * 为什么需要：pi 的 customTools 只能在 createSession 时固化，而 MoA /
   * octopus-compact-plan 是**按轮挂载**的。SessionCache 只在「本轮要求新增」时
   * 重建，所以 `/moa` 那一轮之后，`moa_*` 会留在 session 里被后续普通轮看到。
   * 那些工具的 handler 闭包绑的是**已收口的那一轮**（SSE 流已关），误调会往死流写。
   *
   * 因此：每个按轮工具执行前先查本轮集合，不在集合里就返回错误而不是真的执行。
   */

  /** 子代理事件 → 当轮 bridge。桥已结束时 pushChunk 自身会丢弃，不额外判空。 */
  private emitSubagentEvent(hooks: SessionRuntimeHooks, event: SubagentEvent): void {
    try {
      hooks.subagentSink?.(event)
    } catch {
      // 观测面失败不能影响子代理执行
    }
  }

  // ── 派出去的子代理（异步，唯一形态）────────────────────────────

  private registerBackgroundSubagent(hooks: SessionRuntimeHooks, handle: BackgroundSubagentHandle): void {
    const bucket = hooks.bgSubagents ?? (hooks.bgSubagents = new Map())
    bucket.set(handle.id, handle)
    // 完成时就地打标，但**不删表项** —— join 还要靠它取结果。
    void handle.done.finally(() => {
      handle.settled = true
      this.notifySubagentLevel(hooks)
    })
    this.notifySubagentLevel(hooks)
  }

  /** 本会话是否还有未结束的子代理（quiesce 靠它别提前关流）。 */
  private hasRunningSubagents(hooks: SessionRuntimeHooks): boolean {
    const bucket = hooks.bgSubagents
    if (!bucket) return false
    for (const h of bucket.values()) if (!h.settled) return true
    return false
  }

  /** 未结束子代理的任务描述（并入 `background_tasks` 电平，chat 才能显示「后台运行中」）。 */
  private runningSubagentInfos(hooks: SessionRuntimeHooks): Array<{ id: string; description: string; taskType?: string }> {
    const bucket = hooks.bgSubagents
    if (!bucket) return []
    const out: Array<{ id: string; description: string; taskType?: string }> = []
    for (const h of bucket.values()) {
      if (h.settled) continue
      // 描述要在 chat 流尾那一行里放得下（后面还要跟计时）—— 模型写的 description
      // 可能很长，这里截到 20 字，与 Task 参数说明里的上限对齐。
      const short = h.description.length > 20 ? `${h.description.slice(0, 20)}…` : h.description
      out.push({
        id: h.id,
        description: `${h.agentName}：${short}`,
        taskType: 'subagent',
      })
    }
    return out
  }

  /** 子代理生命周期变化 → 让当轮 sendQuery 重发 `background_tasks` 电平。 */
  private notifySubagentLevel(hooks: SessionRuntimeHooks): void {
    try {
      hooks.subagentLevelCb?.()
    } catch {
      // 电平推送失败不影响执行
    }
  }

  /** 取走本会话所有登记的后台子代理（取走即清，避免残留被下一轮重复 join）。 */
  private takeBackgroundSubagents(hooks: SessionRuntimeHooks): BackgroundSubagentHandle[] {
    const bucket = hooks.bgSubagents
    if (!bucket) return []
    hooks.bgSubagents = undefined
    return [...bucket.values()]
  }

  /** 中止本会话所有后台子代理（主轮被中断时跟死）。 */
  private abortBackgroundSubagents(hooks: SessionRuntimeHooks): void {
    const bucket = hooks.bgSubagents
    if (!bucket) return
    for (const h of bucket.values()) {
      try {
        h.abort()
      } catch {
        // 已结束就忽略
      }
    }
  }

  /**
   * 轮末 join：等后台子代理完成（带超时），把报告拼成一条提醒交回模型。
   * 返回 null = 没有可注入的内容（全部超时或空输出）。
   */
  private async joinBackgroundSubagents(hooks: SessionRuntimeHooks): Promise<string | null> {
    const handles = this.takeBackgroundSubagents(hooks)
    if (handles.length === 0) return null

    const joined = await Promise.all(
      handles.map(async (h) => {
        const timeout = new Promise<null>((resolve) => {
          const t = setTimeout(() => resolve(null), PiAgentProvider.BG_JOIN_TIMEOUT_MS)
          ;(t as unknown as { unref?: () => void }).unref?.()
        })
        const res = await Promise.race([h.done, timeout])
        return res ? { handle: h, ...res } : null
      }),
    )

    const done = joined.filter((x): x is NonNullable<typeof x> => x !== null)
    if (done.length === 0) return null

    const sections = done.map(({ handle, status, output }) => {
      const secs = Math.max(1, Math.round((Date.now() - handle.startedAt) / 1000))
      const body = output.length > 8_000 ? `${output.slice(0, 8_000)}\n…（已截断）` : output
      return `### ${handle.agentName} · ${handle.description}\n状态：${status} · 耗时 ${secs}s\n\n${body}`
    })

    return (
      '[后台子代理完成报告]\n' +
      '以下是你之前派到后台的子代理的结果。这**不是**用户消息，也不是让你重做一遍 —— ' +
      '请基于这些结果继续推进：能定论就直接给用户结论，缺什么就补什么。\n\n' +
      sections.join('\n\n---\n\n')
    )
  }

  /** Lazy-load models config from models.yaml on first use */
  private loadConfig(): any {
    if (!this.configLoaded) {
      this.configLoaded = true
      try {
        this.cachedConfig = loadModelAliasConfig()
      } catch {
        // Config load may fail — skip silently
      }
    }
    return this.cachedConfig
  }

  /** 强制重读 models.yaml 一次（仅当缓存里找不到传入模型时使用） */
  private reloadConfig(): any {
    this.configLoaded = true
    try {
      this.cachedConfig = loadModelAliasConfig()
    } catch {
      this.cachedConfig = undefined
    }
    return this.cachedConfig
  }

  /** Get custom providers for adapter */
  private getCustomProviders(): any {
    const config = this.loadConfig()
    const cp = config?.custom_providers
    return cp && Object.keys(cp).length > 0 ? cp : undefined
  }

  /** Resolve model tier alias to actual model ID (e.g. "pro-max" → "my-ai/glm-5.2").
   *  No model → models.yaml `default_model` → latest `default` tier. */
  private resolveModelName(model: string | undefined): string | undefined {
    const config = this.loadConfig()
    if (!model) return config ? resolveDefaultModelFromConfig('pi', config) : undefined
    if (!config) return model
    // Try resolving as a tier alias for the pi provider
    const resolved = resolveModelAlias(model, 'pi', config)
    return resolved ?? model
  }

  /**
   * 传进来的模型在已有缓存里是否「读不到」：
   * - 显式 provider/model：provider 在缓存 custom_providers 里但模型 id 不在；
   * - 或者 provider 既不在 custom_providers 也不在内置映射里（可能是手改新增的 custom provider）。
   * 命中时 sendQuery 会立即重读一次 models.yaml 再解析。
   */
  private isModelMissingFromCachedConfig(model: string | undefined, resolved: string | undefined): boolean {
    if (!model) return false
    const config = this.loadConfig()
    if (!config) return false
    const custom = (config.custom_providers ?? {}) as Record<string, { models?: Array<{ id?: string }> }>
    const check = (ref: string): boolean => {
      const slash = ref.indexOf('/')
      if (slash <= 0) return false
      const provider = ref.slice(0, slash)
      const id = ref.slice(slash + 1)
      const customDef = custom[provider]
      if (customDef) return !(customDef.models ?? []).some((m) => m?.id === id)
      return !(provider in PROVIDER_ENV_MAP)
    }
    return (resolved ? check(resolved) : false) || check(model)
  }

  /**
   * 先按缓存解析；若传入模型在缓存里找不到，立即重读一次 models.yaml 再解析。
   * 平时仍然只读一次（懒缓存），只有「读不到模型」时才刷新。
   */
  private resolveModelNameWithFallback(model: string | undefined): string | undefined {
    const resolved = this.resolveModelName(model)
    if (model && this.isModelMissingFromCachedConfig(model, resolved)) {
      this.reloadConfig()
      return this.resolveModelName(model)
    }
    return resolved
  }

  constructor() {
    this.sessionCache = new SessionCache(async (cwd, resumeSessionId, opts) => {
      const extensions: any[] = [
        createOctopusHooks(),
        createBackgroundTasksExtension(this.bgTasks),
      ]
      const customTools: any[] = opts?.subAgentTools ?? []
      // ticket 13: pass the full SessionOptions into findSession so the
      // reconstructed AgentSession matches a fresh session's wiring
      // (extensions/systemPrompt/customTools/skills/customProviders/filteredEnv).
      // Pre-fix, findSession returned a bare SessionManager and these were lost.
      const resumeOpts = {
        cwd,
        filteredEnv: opts?.filteredEnv ?? {},
        systemPrompt: opts?.systemPrompt,
        extensions,
        customTools,
        skills: opts?.skills,
        customProviders: opts?.customProviders ?? this.getCustomProviders(),
      }
      if (resumeSessionId) {
        const restored = await PiSdk.findSession(cwd, resumeSessionId, resumeOpts)
        if (restored) return restored
        console.warn(`[PiProvider] Session '${resumeSessionId}' not found, creating new session`)
      }
      return PiSdk.createSession(resumeOpts)
    }, {
      // A session that still owns running background work must not be evicted
      // silently — its wake path lives in that session. Same for a prompt still
      // in flight: eviction would dispose the stream without notifying the bridge.
      isBusy: (result) =>
        this.bgTasks.hasRunning(result.sessionId) || this.activePrompts.has(result.sessionId),
      onEvict: (result) => {
        this.bgTasks.disposeSession(result.sessionId)
        this.sessionHooks.delete(result.sessionId)
      },
    })
  }

  getType(): string {
    return 'pi'
  }

  getLLMCalls(): LLMCallRecord[] {
    return this.llmTracker.getLLMCalls()
  }

  /**
   * /rewind support: branch the persisted Pi session so it ends at the user
   * message recorded for `upToMessageId`, returning the new session id.
   */
  async forkProviderSessionAt(
    sessionId: string,
    cwd: string,
    upToMessageId: string,
  ): Promise<{ sessionId: string }> {
    return PiSdk.forkSessionAt(cwd, sessionId, upToMessageId)
  }

  async *sendQuery(
    prompt: string,
    cwd: string,
    resumeSessionId?: string,
    options?: SendQueryOptions,
  ): AsyncGenerator<MessageChunk> {
    const localCommand = parseLocalCommand(prompt)

    // `/clear`: forget the provider transcript pointer (chat rows stay). Emit
    // `conversation_reset` and a result without a sessionId so the host clears
    // its stored pointer and the next turn starts cold.
    if (localCommand?.kind === 'clear') {
      this.sessionCache.evict(cwd, resumeSessionId)
      yield { type: 'conversation_reset' }
      yield { type: 'local_command_output', content: '已清空上下文（对话记录保留）。' }
      yield { type: 'result', content: '' }
      return
    }

    // E-1: API Key pre-check
    const providerName = extractProvider(options?.model)
    if (providerName) {
      const envVar = PROVIDER_ENV_MAP[providerName]
      if (envVar) {
        const env = buildSessionEnv(options)
        if (!env[envVar]) {
          yield {
            type: 'error',
            code: 'auth_missing',
            message: `API key not found. Set ${envVar} environment variable for ${providerName} provider.`,
          }
          return
        }
      }
    }

    // Pre-aborted signal check
    if (options?.abortSignal?.aborted) {
      yield { type: 'error', code: 'aborted', message: 'Request was aborted before execution started.' }
      return
    }

    // Build safe env
    const filteredEnv = buildSessionEnv(options)

    // Resolve model name early (before bridge) for token tracking and identity injection.
    // 传入模型在懒缓存里读不到时，这里会立即重读一次 models.yaml 再解析。
    const resolvedModelName = this.resolveModelNameWithFallback(options?.model)

    // Inject custom provider API keys into filteredEnv
    // (buildSessionEnv only allows known prefixes like DASHSCOPE_, OPENAI_, etc.)
    const customProviders = this.getCustomProviders()
    if (customProviders) {
      for (const [name, config] of Object.entries(customProviders as Record<string, any>)) {
        const envKey = config.env_key ?? `${name.toUpperCase()}_API_KEY`
        const val = process.env[envKey]
        if (val) filteredEnv[envKey] = val
      }
    }

    // S15: Build sub-agent tools if agents are provided
    //
    // 2026-12-08（P0 可观测）：emit 走 provider 的 cwd→sink 表，而不是直接闭包
    // 捕获下面的 bridge —— 恢复会话时 session（连同自定义 tool）是复用的，
    // 闭包会绑死在第一轮的桥上。
    //
    // 2026-12-08（P0 形态）：从「一 agent 一工具」换成单个 `Task` —— 与 Claude
    // Agent SDK 同形同参，工具表不再随分身数量膨胀，模型也认得这个工具名。
    // 本会话当轮的 hooks：新建会话时它的工具闭包引用 turnHooks；缓存命中时
    // 会话里留着建会话那一轮的旧工具，下面按会话 id 找到并接管它（见 sessionHooks）。
    const turnHooks: SessionRuntimeHooks = {}
    let hooks: SessionRuntimeHooks = turnHooks
    const subAgentTools: any[] = []
    if ((options?.agents && Object.keys(options.agents).length > 0) || options?.resolveAgent) {
      subAgentTools.push(
        toTaskTool(options.agents ?? {}, {
          cwd,
          maxConcurrency: options.subagentConcurrency,
          resolveAgent: options.resolveAgent,
          registerBackground: (handle) => this.registerBackgroundSubagent(hooks, handle),
          emit: (event) => this.emitSubagentEvent(hooks, event),
        }),
      )
    }
    // Bridge in-process MCP control tools (workflow / task / memory / cabin) to
    // Pi custom tools, so a pi session can drive the same workspace controls.
    subAgentTools.push(...mcpServersToPiTools(options?.mcpServers))

    // Reset tracker for this query
    this.llmTracker.reset()

    // Create bridge with event mapper
    const mapperState = new MapperState()
    mapperState.model = resolvedModelName
    const tokenAgg = new TokenAggregator()
    let sessionResult: PiSdk.SessionResult | null = null
    // result 是否已经发过（中断/异常收轮时靠它决定要不要补一笔只带账的 result）
    let resultEmitted = false
    /** 自动压缩点（token）：resolvedModel 就绪后按窗口百分比算好，事件映射时带上。 */
    let autoCompactPoint: number | undefined

    const bridge = new AsyncEventBridge<any, MessageChunk>((event) => {
      // Track message lifecycle for LLMCallTracker (S19)
      if (event.type === 'message_start') {
        const msgId = event.messageId ?? event.id ?? mapperState.messageId
        this.llmTracker.onMessageStart(msgId, resolvedModelName)
      } else if (event.type === 'message_update') {
        const sub = event.assistantMessageEvent
        if (sub?.type === 'text_delta' || sub?.type === 'thinking_delta') {
          this.llmTracker.onTextDelta()
        }
      } else if (event.type === 'message_end') {
        // C5：Pi per-message 实测 usage 接线 llm_calls 明细（与 tokenAgg 同源）——
        // 此前 onMessageDelta 不带 usage，Pi 的 llm_calls 行四字段恒 0（明细失真）。
        const usage = event.message?.usage
        this.llmTracker.onMessageDelta(event.stopReason, usage ? {
          inputTokens: usage.input ?? 0,
          outputTokens: usage.output ?? 0,
          cacheReadTokens: usage.cacheRead ?? 0,
          cacheCreationTokens: usage.cacheWrite ?? 0,
        } : undefined)
        this.llmTracker.onMessageStop(mapperState.messageId)
        // Capture token usage from message (Pi SDK stores usage per-message, not per-agent)
        if (usage) {
          tokenAgg.add(resolvedModelName ?? 'unknown', usage)
        }
      }

      // C5 探针定夺（读源 pi-agent-core@0.80.3）：agent_end 的所有 emit 点恒为
      // { type, messages }，从不携带 usage——原「agent_end 也喂 aggregator」分支是
      // 永不命中的僵尸双源，已结构性删除（保留 = 上游一加 usage 字段即变双计）。

      // 压缩摘要本身是一次真金白银的 LLM 调用：pi 的 compact() 内部跑
      // generateSummaryWithUsage（整段待压缩历史作 input、摘要作 output；长历史还会
      // 拆成「前缀 + 尾部」两次调用后用 combineUsage 合并）。它**不产生 message_end**，
      // 所以不在这里入账，/compact 这一轮在账本上就是零消耗 —— 用户 2026-12-04 实机
      // 看到的「已完成 1 步 / 工具 0 / 思考 0」正是这一轮（只有一条回执 + 空 result）。
      // 手动与阈值触发的 auto 压缩都走这条事件，两条路一起补。
      if (event.type === 'compaction_end') {
        const compactUsage = event.result?.usage
        if (compactUsage && !event.aborted) {
          tokenAgg.add(resolvedModelName ?? 'unknown', compactUsage)
        }
      }

      const chunks = mapPiEventToChunks(event, mapperState)
      if (chunks === null) return null

      // BL-3: Enrich result chunk with tokens/costUsd/sessionId
      const arr = Array.isArray(chunks) ? chunks : [chunks]
      const enriched = arr.map(chunk => {
        if (chunk.type === 'result') {
          resultEmitted = true
          const tokenUsage = tokenAgg.toTokenUsage()
          const modelUsages = tokenAgg.toModelUsages()
          return {
            ...chunk,
            sessionId: sessionResult?.sessionId,
            model: resolvedModelName,
            usage: (tokenUsage.inputTokens + tokenUsage.outputTokens + tokenUsage.cacheReadTokens + tokenUsage.cacheCreationTokens) > 0 ? tokenUsage : undefined,
            costUsd: tokenAgg.totalCost() || undefined,
            modelUsages: modelUsages.length > 0 ? modelUsages : undefined,
          }
        }
        // pi 的失败收口（agent_end stopReason=error）也走 error chunk：把本轮已
        // 完成的模型调用用量带上，否则这轮的账随着 error 收口一起丢（2026-12-14）。
        if (chunk.type === 'error') {
          const tokenUsage = tokenAgg.toTokenUsage()
          const billed =
            tokenUsage.inputTokens + tokenUsage.outputTokens + tokenUsage.cacheReadTokens + tokenUsage.cacheCreationTokens
          if (billed > 0) {
            const modelUsages = tokenAgg.toModelUsages()
            return {
              ...chunk,
              usage: tokenUsage,
              costUsd: tokenAgg.totalCost() || undefined,
              modelUsages: modelUsages.length > 0 ? modelUsages : undefined,
            }
          }
          return chunk
        }
        // 自动压缩回执要显示「压缩点 500K」：按窗口百分比算好的 token 随 chunk 带出。
        if (chunk.type === 'compaction' && autoCompactPoint != null) {
          return { ...chunk, point: autoCompactPoint }
        }
        return chunk
      })
      return Array.isArray(chunks) ? enriched : enriched[0]
    })

    // 子代理事件出口：挂到本会话的 hooks（见 sessionHooks 注释）。
    // 必须在 session 创建（tool 注册）之前就位，否则首个 delegate 调用会丢事件。
    const subagentSink = (event: SubagentEvent) => {
      try {
        bridge.pushChunk({ type: 'subagent', event })
      } catch {
        // 桥已结束（轮已收口）—— 子代理事件静默丢弃，不影响主轮
      }
    }
    turnHooks.subagentSink = subagentSink
    /** 本轮的重发电平回调；在 try 外声明，finally 才能比值撤销。 */
    let subagentLevelCb: (() => void) | undefined
    // Interaction tools (parity with Claude's built-in AskUserQuestion /
    // complete_interaction). Pi has neither, so register equivalents when the
    // caller asked for an interaction session. Each tool pushes its chunk and
    // returns `terminate: true`, ending the turn so the model cannot invent an
    // answer — the same effect as Claude's deny path.
    if (options?.interactionSession) {
      subAgentTools.push(
        ...createInteractionTools(
          (toolCallId, questions) =>
            bridge.pushChunk({ type: 'ask_user_question', toolCallId, questions }),
          (toolCallId, payload) =>
            bridge.pushChunk({ type: 'complete_interaction', toolCallId, ...payload }),
        ),
      )
    }

    // Abort handling
    //
    // 2026-12-07（用户报的「pi 中断后拿不到 token / 没有计费」）：
    // 原实现 abort 时直接 `bridge.end()`，把事件流当场截断。但 pi 的账走的是
    //   message_end（usage 入 tokenAgg）→ turn_end → agent_end（mapper 在这里产
    //   result chunk，再被富化成 usage/costUsd）
    // 而 pi-agent-core 的 agent-loop 在检测到 abort 时**仍会走完**这条链
    // （agent-loop.js: 流结束必 emit message_end，stopReason==='aborted' 时 emit
    //   turn_end + agent_end 后 return）。抢在 agent_end 之前 end，等于把这一轮
    // 已完成模型调用的 usage 全丢掉 —— 这正是 pi 有、claude 没有的差别：
    // claude 侧走 q.interrupt() + INTERRUPT_DRAIN_MS=2000 的「排水」窗口等 SDK 把
    // 带 usage 的 result 吐出来，pi 侧从来没做这一步。
    //
    // 现在：只发 abort 信号，让事件流自然收尾（settle() 会在 prompt 结算时关流）；
    // 另加一个与 claude 对齐的兜底窗口，防 SDK 不收敛时流永远不关。
    const PI_INTERRUPT_DRAIN_MS = 2_000
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    const abortHandler = () => {
      if (sessionResult) PiSdk.abortSession(sessionResult.session)
      // 后台子代理跟死：主轮都中断了，再让它们继续烧 token 没道理。
      this.abortBackgroundSubagents(hooks)
      if (drainTimer) return
      drainTimer = setTimeout(() => { bridge.end() }, PI_INTERRUPT_DRAIN_MS)
      ;(drainTimer as unknown as { unref?: () => void }).unref?.()
    }
    // 按轮工具护栏：本轮该有哪些工具名（见 activeToolNames 注释）。
    // 所有类别（delegate / MCP 桥 / interaction）已 push 完，此处一次收集。
    // 必须在 try 之前定义 —— finally 里要比对同一个引用再清理。
    const activeToolNames = new Set(
      subAgentTools.map((t) => t?.name).filter((n): n is string => typeof n === 'string'),
    )
    const toolExecByName = new Map<string, any>()
    for (const t of subAgentTools) {
      if (typeof t?.name === 'string') toolExecByName.set(t.name, t)
    }
    const guardedTools = subAgentTools.map((t) =>
      withTurnGuard(t, () => hooks.activeToolNames, () => hooks.toolExecByName),
    )

    options?.abortSignal?.addEventListener('abort', abortHandler, { once: true })

    try {
      // S-8: Resolve systemPrompt from options (inject resolved model name for identity)
      const resolvedSystemPrompt = resolveSystemPrompt(options?.systemPrompt, resolvedModelName)

      // Recover bg_run records persisted by a previous provider process (once
      // per cwd). Restored running tasks have no child handle; they are
      // liveness-polled and closed without faking a wake turn.
      this.bgTasks.restoreFromCwd(cwd)

      // Step 1: Get or create session (with extensions S14/S15 and filteredEnv)
      const sr = await this.sessionCache.getOrCreate(cwd, resumeSessionId, {
        filteredEnv,
        subAgentTools: guardedTools,
        systemPrompt: resolvedSystemPrompt,
        skills: options?.skills,
        customProviders: options?.customProviders,
      })
      sessionResult = sr
      this.activePrompts.add(sr.sessionId)
      // 按会话 id 归属运行时挂钩：缓存命中时会话里是建会话那一轮的旧工具，
      // 它们闭包引用旧 hooks 对象 —— 取出来把当轮出口 / 工具集登记进去。
      const existingHooks = this.sessionHooks.get(sr.sessionId)
      if (existingHooks) {
        hooks = existingHooks
      } else {
        hooks = turnHooks
        this.sessionHooks.set(sr.sessionId, hooks)
      }
      hooks.subagentSink = subagentSink
      hooks.activeToolNames = activeToolNames
      hooks.toolExecByName = toolExecByName

      // Context-window usage (composer ctx chip) — Pi exposes it directly.
      mapperState.getContextUsage = () => PiSdk.getContextUsageRaw(sr.session)
      // Per-category split is not in Pi's SDK; reconstruct an approximate one
      // (system prompt / tools / skills / memory) so the ctx panel isn't a
      // single opaque number like under Claude.
      mapperState.getContextBreakdown = () => PiSdk.getContextBreakdown(sr.session)

      // `/compact` 后转录已缩小：立即重读占用并推给宿主，角标不用等下一轮
      // assistant 消息（与 Claude 的 compact_boundary 同口径）。Pi 压缩后会
      // 返回 tokens:null（要等压缩后的第一条 assistant usage），此时用压缩
      // 结果里的估算值顶上，否则角标要等到下一轮才回落。
      const pushContextUsageAfterCompact = (estimatedTokens?: number) => {
        let usage = PiSdk.getContextUsageRaw(sr.session)
        if (usage && usage.tokens == null && typeof estimatedTokens === 'number' && usage.contextWindow > 0) {
          usage = {
            tokens: estimatedTokens,
            contextWindow: usage.contextWindow,
            percent: (estimatedTokens / usage.contextWindow) * 100,
          }
        }
        const chunk = buildContextUsageChunk(
          usage,
          PiSdk.getContextBreakdown(sr.session),
          resolvedModelName ?? '',
        )
        if (chunk) bridge.pushChunk(chunk)
      }

      // Advertise the skills/prompts this session loaded so the composer `/`
      // menu behaves like under Claude (where it rides on `system:init`). Pi has
      // no system:init event, so build one from the resource loader. Emitted
      // once, before the turn's event stream. Always emitted: the debug
      // inspector reads the effective system prompt from it, and a session with
      // no skills still has a prompt worth showing.
      const commands = PiSdk.listSlashCommands(sr.session, sr.resourceLoader)
      const skillNames = (sr.resourceLoader?.getSkills?.()?.skills ?? [])
        .map((s: any) => s?.name)
        .filter((n: unknown): n is string => typeof n === 'string')
      let effectiveSystemPrompt: string | undefined
      try {
        const prompt = (sr.session as any)?.systemPrompt
        if (typeof prompt === 'string' && prompt.length > 0) effectiveSystemPrompt = prompt
      } catch { /* getter can throw while the session is mid-run — non-fatal */ }
      // The debug inspector shows this list; report pi's live tool names rather
      // than the host filter (which is often absent → misleading empty list).
      let activeTools: string[] = options?.tools ?? []
      try {
        const names = (sr.session as any)?.getActiveToolNames?.()
        if (Array.isArray(names) && names.length > 0) activeTools = names as string[]
      } catch { /* non-fatal */ }
      yield {
        type: 'system_init',
        data: {
          ...(resolvedModelName ? { model: resolvedModelName } : {}),
          ...(effectiveSystemPrompt ? { systemPrompt: effectiveSystemPrompt } : {}),
          tools: activeTools,
          mcpServers: [],
          agents: Object.keys(options?.agents ?? {}),
          skills: skillNames,
          plugins: [],
          slashCommands: commands,
        },
      }
      if (commands.length) {
        yield { type: 'slash_commands', commands }
      }

      // Ensure custom providers are registered in the modelRegistry
      // (cached sessions may not have them if API keys were set after session creation)
      PiSdk.ensureCustomProvidersRegistered(
        sr.modelRegistry,
        filteredEnv,
        this.getCustomProviders(),
      )

      // S13: Resolve model via alias registry
      // Use the alias-resolved name (tier alias pro/se → provider/model). The
      // raw `options.model` is often a tier alias (e.g. 'pro') that is NOT a
      // registry id, so passing it straight to resolveModel() failed with
      // model_not_found. resolvedModelName already went through the tier map.
      const resolvedModel = resolveModel(resolvedModelName ?? options?.model, sr.modelRegistry)
      if (!resolvedModel && options?.model) {
        yield {
          type: 'error',
          code: 'model_not_found',
          message: `Model "${options.model}" not found in registry. Check that the provider is registered and the API key is set.`,
        }
        return
      }

      // 自动压缩点（composer 百分比）→ token，供回执展示与 reserveTokens 换算共用。
      if (options?.autoCompactPercent != null) {
        const windowSize = Number((resolvedModel as any)?.contextWindow)
        if (Number.isFinite(windowSize) && windowSize > 0) {
          autoCompactPoint = Math.round((windowSize * options.autoCompactPercent) / 100)
        }
      }

      // Skills are handled natively by Pi SDK's resource loader (noSkills: false)
      // which injects skill listings into the system prompt via formatSkillsForPrompt
      const effectivePrompt = prompt

      // Background tasks (`bg_run`) belong to this pi session. The host can read
      // tails / stop jobs through the control object, same contract as Claude's
      // background Bash.
      const piSessionId = sr.sessionId
      options?.onBackgroundControl?.({
        getTaskOutput: async (taskId: string) => this.bgTasks.readOutput(piSessionId, taskId),
        stopTask: async (taskId: string) => { this.bgTasks.stop(piSessionId, taskId, 'stopped by host') },
      })

      // Step 2: Subscribe to events (push → bridge)
      let budgetExceeded = false
      let turnActive = false
      let turnEndHook: (() => void) | null = null
      /** 注入的本地命令（/compact）：每轮结束/注入时尝试执行，见 runPendingCompact。 */
      let runPendingCompact: (() => void) | null = null
      /** 前台工具在途：执行期间模型没有事件，看门狗按工具预算放行（2026-12-14）。 */
      const toolActivity = new ToolActivityTracker()
      const unsub = PiSdk.subscribeEvents(sr.session, (event: any) => {
        if (budgetExceeded) return // stop processing after budget limit
        trackPiToolEvent(event, toolActivity, {
          defaultMs: options?.toolWaitTimeoutMs,
          floorMs: options?.streamIdleTimeoutMs,
        })
        bridge.push(event)

        if (event.type === 'agent_start') turnActive = true
        else if (event.type === 'agent_end') {
          turnActive = false
          runPendingCompact?.()
          turnEndHook?.()
        }

        // S08-6: Best-effort budget enforcement — check after each agent_end
        if (options?.maxBudgetUsd && event.type === 'agent_end' && event.usage) {
          if (tokenAgg.totalCost() >= options.maxBudgetUsd) {
            budgetExceeded = true
            bridge.end()
          }
        }
      })

      // `/compact`: Pi's manual compaction entry point. `compact()` emits
      // compaction_start/end, which the mapper turns into status + compaction
      // chunks for the host (same path as auto compaction).
      if (localCommand?.kind === 'compact') {
        const { output, tokensAfter, usage } = await compactSession(sr.session, resolvedModel, localCommand.instructions)
        pushContextUsageAfterCompact(tokensAfter)
        unsub()
        bridge.end()
        yield* bridge.generator()
        yield { type: 'local_command_output', content: output }
        // 这一轮只有一条回执，没有 assistant 正文/工具/思考 —— 若 result 也不带
        // usage，宿主那边就是「1 步 / 工具 0 / 思考 0」且账本零行：压缩的成本
        // 完全隐形。用量取 `CompactionResult.usage`（这次摘要调用的实测值）。
        const compactBilling = compactUsageFields(usage, resolvedModelName)
        yield {
          type: 'result',
          content: '',
          ...(compactBilling ?? {}),
        }
        return
      }

      // Background task level + terminal edges, live for the whole turn. A fast
      // task can finish before the first turn ends; the host still needs both
      // edges, so these listeners are not conditional on draining.
      let levelDirty = false
      let backgroundListenersDropped = false
      let scheduleQuiesce: (() => void) | null = null
      /** sendUserMessage 在途计数：别让 quiescence 在注入轮起步前关流。 */
      let injectionsPending = 0

      const emitBackgroundLevel = () => {
        // 子代理也算「后台在干活」：chat 的「后台运行中：xxx」靠这条电平，
        // 只算 bg_run 的话用户派了子代理却看不到任何提示（2026-12-08 用户报）。
        const tasks = [
          ...this.bgTasks.running(piSessionId).map(toTaskInfo),
          ...this.runningSubagentInfos(hooks),
        ]
        levelDirty = tasks.length > 0
        bridge.pushChunk({ type: 'background_tasks', tasks })
      }
      subagentLevelCb = () => {
        emitBackgroundLevel()
        // 子代理全跑完时再排一次收尾（quiesce 的 tryFinish 会重查）
        if (!this.hasRunningSubagents(hooks) && !this.bgTasks.hasRunning(piSessionId)) scheduleQuiesce?.()
      }
      hooks.subagentLevelCb = subagentLevelCb
      const onBackgroundChanged = (event: { sessionId?: string }) => {
        if (event?.sessionId !== piSessionId) return
        emitBackgroundLevel()
        if (!this.bgTasks.hasRunning(piSessionId)) scheduleQuiesce?.()
      }
      const onBackgroundEnded = (event: { sessionId?: string; task: BackgroundTaskRecord }) => {
        if (event?.sessionId !== piSessionId) return
        const task = event.task
        bridge.pushChunk({
          type: 'background_task_ended',
          task: {
            id: task.id,
            status: task.status === 'stopped' ? 'stopped' : task.status === 'failed' ? 'failed' : 'completed',
            ...(task.summary ? { summary: task.summary } : {}),
            outputFile: task.outputPath,
          },
        })
      }
      const dropBackgroundListeners = () => {
        if (backgroundListenersDropped) return
        backgroundListenersDropped = true
        this.bgTasks.off('changed', onBackgroundChanged)
        this.bgTasks.off('ended', onBackgroundEnded)
      }
      this.bgTasks.on('changed', onBackgroundChanged)
      this.bgTasks.on('ended', onBackgroundEnded)
      if (this.bgTasks.hasRunning(piSessionId)) emitBackgroundLevel()

      // 后台等待期的追加输入（2026-11-23 用户 #8 的 Pi 侧补齐）：与 Claude 的
      // onInputChannel 同契约 —— 起一轮新 prompt，事件仍走同一条 bridge / SSE。
      //
      // 注入的 `/clear`、`/compact` 不能打断在途轮次：先记下来，等本轮空闲
      // （quiescence）再执行 —— 语义同 Claude CLI 的排队本地命令；绝不当普通
      // 文本交给模型（2026-12-03 用户实机：/clear 被模型当正文回答）。
      // `/compact` 只需要模型空闲，不必等后台 shell 任务退出（2026-12-04 用户
      // 实机：dev server 常驻时 quiescence 永远不到，/compact 石沉大海）。
      let pendingInjectedCommand: PiLocalCommand | null = null
      let localCommandRunning = false
      const runInjectedCompact = (cmd: Extract<PiLocalCommand, { kind: 'compact' }>) => {
        localCommandRunning = true
        void (async () => {
          try {
            const { output, tokensAfter } = await compactSession(sr.session, resolvedModel, cmd.instructions)
            pushContextUsageAfterCompact(tokensAfter)
            bridge.pushChunk({ type: 'local_command_output', content: output })
            // 后台等待期的注入 compact：这里的用量已由 compaction_end 进了 tokenAgg，
            // 不在这里单独收轮 —— 流还开着，下一次 result（用户下一轮 / 唤醒轮）会把它
            // 带走记账。若用户不再说话就关页，这一笔会随流丢弃（流一关就没有
            // result 了），是已知残留：宁可少数不算，也不在这个相位多发一个 result
            // 去抢 turn 收尾信号。
          } finally {
            localCommandRunning = false
            runPendingCompact?.()
            scheduleQuiesce?.()
          }
        })()
      }
      runPendingCompact = () => {
        if (pendingInjectedCommand?.kind !== 'compact') return
        if (turnActive || localCommandRunning || (sr.session as any)?.isStreaming) return
        const cmd = pendingInjectedCommand
        pendingInjectedCommand = null
        runInjectedCompact(cmd)
      }
      options?.onInputChannel?.((text, uuid) => {
        if (!text.trim()) return false
        // 2026-12-04 用户实机（舱事项 IT-1，pi→零回复的那条消息）：压缩进行中
        // pi 自己的 `sendUserMessage` 会抛「Cannot submit a prompt while
        // compaction is in progress」。但那是**异步**的 —— 我们这里已经同步
        // 返回 true，宿主据此把用户消息落进了转录（/chat/inject 是「先注入再
        // 落库」），于是这句话永远躺在对话里、没人回、也没人重试；用户只能
        // 手动重发一遍。
        // 压缩 / 本地命令在跑时必须**当场拒绝**：返回 false → 宿主返回 409 且
        // **不落库** → 前端把这条转成排队，本轮收口后再补发。
        if (localCommandRunning) return false
        if ((sr.session as any)?.isStreaming) return false
        const injected = parseLocalCommand(text)
        if (injected) {
          pendingInjectedCommand = injected
          runPendingCompact?.()
          scheduleQuiesce?.()
          return true
        }
        if (typeof (sr.session as any)?.sendUserMessage !== 'function') return false
        const startCount = PiSdk.getEntryCount(sr.session)
        injectionsPending += 1
        try {
          void (sr.session as any)
            .sendUserMessage(text, { deliverAs: 'followUp' })
            // 与首轮同口径落 rewind 检查点（宿主给的 uuid = /chat/inject 的 DB 行 id）。
            .then(() => PiSdk.recordUserMessageCheckpoint(sr.session, uuid, startCount))
            .catch((err: unknown) => {
              const reason = err instanceof Error ? err.message : String(err)
              console.warn('[pi] injected message failed:', reason)
              // 竞态窗口（上面两道检查之后、sendUserMessage 之前压缩又开始了）：
              // 宿主已经把这条落了库 —— 至少让它在界面上现形，而不是静默蒸发。
              try {
                bridge.pushChunk({
                  type: 'error',
                  code: 'inject_failed',
                  message: `注入未进入模型：${reason}`,
                })
              } catch { /* bridge 已关：流都结束了，没什么可通知的 */ }
            })
            .finally(() => {
              injectionsPending -= 1
              scheduleQuiesce?.()
            })
          return true
        } catch {
          injectionsPending -= 1
          return false
        }
      })

      // Once the prompt settles, keep the stream open until no task runs and no
      // (wake) turn is active. The grace window lets a queued wake turn start
      // before the bridge closes.
      const waitForQuiescence = (): Promise<void> => new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | null = null
        let capTimer: ReturnType<typeof setTimeout> | null = null
        let done = false
        const cleanup = () => {
          done = true
          if (timer) { clearTimeout(timer); timer = null }
          if (capTimer) { clearTimeout(capTimer); capTimer = null }
          scheduleQuiesce = null
          turnEndHook = null
          options?.abortSignal?.removeEventListener('abort', onAbort)
        }
        const tryFinish = () => {
          timer = null
          if (done) return
          if (this.bgTasks.hasRunning(piSessionId) || this.hasRunningSubagents(hooks) || turnActive || localCommandRunning || injectionsPending > 0 || (sr.session as any)?.isStreaming) {
            return // still busy — a later change or agent_end re-checks
          }
          cleanup()
          if (levelDirty) bridge.pushChunk({ type: 'background_tasks', tasks: [] })
          resolve()
        }
        const schedule = () => {
          if (done) return
          if (timer) clearTimeout(timer)
          // Must fire to close the stream; do not unref.
          timer = setTimeout(tryFinish, 800)
        }
        const onAbort = () => { cleanup(); resolve() }

        // A background shell that never exits must not keep the turn open forever.
        const backgroundCapMs = options?.backgroundWaitTimeoutMs ?? DEFAULT_BACKGROUND_WAIT_TIMEOUT_MS
        capTimer = setTimeout(() => {
          if (done) return
          console.warn(`[pi] background wait exceeded ${backgroundCapMs}ms — closing the turn`)
          cleanup()
          resolve()
        }, backgroundCapMs)
        ;(capTimer as unknown as { unref?: () => void }).unref?.()

        scheduleQuiesce = schedule
        turnEndHook = schedule
        options?.abortSignal?.addEventListener('abort', onAbort, { once: true })
        schedule()
      })

      const settle = async (failure?: unknown) => {
        PiSdk.recordUserMessageCheckpoint(sr.session, options?.messageUuid, entryCountBeforePrompt)
        try {
          if (failure === undefined) await waitForQuiescence()
        } catch { /* never block turn teardown on quiescence bookkeeping */ }
        // 排队等着的注入本地命令：此刻已空闲，按正常 /clear、/compact 同一口径执行。
        let pendingClear = false
        if (failure === undefined && pendingInjectedCommand) {
          const cmd = pendingInjectedCommand
          pendingInjectedCommand = null
          try {
            if (cmd.kind === 'compact') {
              const { output, tokensAfter, usage } = await compactSession(sr.session, resolvedModel, cmd.instructions)
              pushContextUsageAfterCompact(tokensAfter)
              bridge.pushChunk({ type: 'local_command_output', content: output })
              // 轮末排队的 compact：本轮的 result 早在正常轮次里发过了，流马上关。
              // 压缩用量如果只停在 tokenAgg 里就永远到不了账本，所以这里补一个
              // 只带 usage 的 result（手动 /compact 也是这么收轮的）。
              // **只能发压缩这一笔的增量**：tokenAgg 是全 turn 累计，发它 = 整轮双计。
              const tailBilling = compactUsageFields(usage, resolvedModelName)
              if (tailBilling) {
                bridge.pushChunk({
                  type: 'result',
                  content: '',
                  sessionId: sessionResult?.sessionId,
                  ...tailBilling,
                })
              }
            } else {
              bridge.pushChunk({ type: 'conversation_reset' })
              bridge.pushChunk({ type: 'local_command_output', content: '已清空上下文（对话记录保留）。' })
              pendingClear = true
            }
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err)
            bridge.pushChunk({ type: 'local_command_output', content: `命令执行失败：${msg}` })
          }
        }
        dropBackgroundListeners()
        unsub()
        if (failure === undefined) {
          bridge.end()
        } else {
          // 异常/中断收轮：agent_end 可能根本没走到（prompt reject、SDK 报错），
          // 这一轮**已完成**的模型调用 usage 只停在 tokenAgg 里。不补这一笔，
          // 用户看到的账就是零 —— 中断丢 token 就是从这里漏的。
          // 只在还没发过 result 时补，避免与正常 agent_end 双计。
          if (!resultEmitted) {
            const billing = tokenAgg.toTokenUsage()
            const billed = billing.inputTokens + billing.outputTokens + billing.cacheReadTokens + billing.cacheCreationTokens
            if (billed > 0) {
              const modelUsages = tokenAgg.toModelUsages()
              bridge.pushChunk({
                type: 'result',
                content: mapperState.getTextBuffer(),
                sessionId: sessionResult?.sessionId,
                usage: billing,
                costUsd: tokenAgg.totalCost() || undefined,
                modelUsages: modelUsages.length > 0 ? modelUsages : undefined,
              })
            }
          }
          bridge.fail(failure instanceof Error ? failure : new Error(String(failure)))
        }
        // /clear 的缓存清理放在关流之后：dispose 会打断仍被消费的会话句柄。
        if (pendingClear) {
          this.sessionCache.evict(cwd, resumeSessionId)
          this.sessionCache.evict(cwd, piSessionId)
        }
      }

      // Step 3: Fire-and-forget prompt (ADR-1: parallel with bridge consumer)
      // Snapshot the entry count so the turn's user message can be mapped to its
      // Pi entry id for /rewind (see recordUserMessageCheckpoint).
      const entryCountBeforePrompt = PiSdk.getEntryCount(sr.session)

      // 派出去的子代理的「完成通知」就在这里接上：
      //
      // 第一轮 prompt 结算后，如果本轮有子代理还在后台跑，等它们（带超时），
      // 把报告作为一条提醒再喂给同一个 session —— 于是模型会接着开口汇报，
      // 观众看到的是一条连续的回答，而不是「子代理跑完了但没人收」。
      //
      // 这与 claude 侧的 `awaitBackgroundTasks` + 注入是同一个思路，
      // 区别是那边由 SDK 管，这里由我们自己管（pi 是 in-process session）。
      const runPromptTurn = (prompt: string) =>
        PiSdk.promptSession(sr.session, prompt, {
          model: resolvedModel,
          thinkingLevel: effortToThinkingLevel(options?.effort),
          ...(options?.autoCompactPercent != null
            ? { autoCompactPercent: options.autoCompactPercent }
            : {}),
        })

      const runTurnWithBackgroundJoin = async (firstPrompt: string): Promise<void> => {
        await runPromptTurn(firstPrompt)
        // 上限轮数：防「子代理完成 → 模型又派新的 → 又完成」把一轮无限拉长。
        for (let round = 0; round < PiAgentProvider.BG_MAX_ROUNDS; round++) {
          const notify = await this.joinBackgroundSubagents(hooks)
          if (!notify) return
          await runPromptTurn(notify)
        }
        // 还有残留（超过轮数上限）—— 抛掉，不能把整轮挂在这里。
        this.takeBackgroundSubagents(hooks)
      }

      runTurnWithBackgroundJoin(effectivePrompt).then(
        () => { void settle() },
        (err: unknown) => { void settle(err) },
      )

      // Step 4: Yield chunks in real-time (parallel with promptSession)
      //
      // Same watchdog as the Claude provider: a model stream that stops
      // producing without throwing (gateway stall, dropped body read) must not
      // hold the chat turn forever. Silence is only "legitimate" while no
      // prompt is in flight and background work explains it — and even that is
      // capped at backgroundWaitTimeoutMs.
      const guarded = guardIdle(bridge.generator(), {
        firstEventMs: options?.firstEventTimeoutMs ?? DEFAULT_FIRST_EVENT_TIMEOUT_MS,
        idleMs: () => {
          // 前台工具在跑：模型此时本就不会有事件（git push / 构建 / sleep）。
          if (toolActivity.running) return toolActivity.budgetMs
          if (turnActive || (sr.session as any)?.isStreaming || localCommandRunning || injectionsPending > 0) {
            return options?.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
          }
          if (this.bgTasks.hasRunning(piSessionId) || this.hasRunningSubagents(hooks)) {
            return options?.backgroundWaitTimeoutMs ?? DEFAULT_BACKGROUND_WAIT_TIMEOUT_MS
          }
          return options?.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
        },
        onTimeout: () => {
          try { PiSdk.abortSession(sr.session) } catch { /* already closed */ }
          this.abortBackgroundSubagents(hooks)
          // A wedged turn has no wake path left; don't orphan the shell jobs.
          try { this.bgTasks.disposeSession(piSessionId) } catch { /* best-effort */ }
        },
      })
      try {
        yield* guarded
      } catch (err: unknown) {
        if (!(err instanceof IdleTimeoutError)) throw err
        dropBackgroundListeners()
        try { unsub() } catch { /* already unsubscribed */ }
        bridge.end()
        yield {
          type: 'error',
          code: err.code,
          message: err.message,
          sdkTerminalReason: 'idle_timeout',
        }
        return
      }

      // S08-6: If budget was exceeded during streaming, emit warning
      if (budgetExceeded) {
        yield {
          type: 'error',
          code: 'budget_exceeded',
          message: `Budget limit exceeded. Accumulated cost $${tokenAgg.totalCost().toFixed(6)} >= maxBudgetUsd $${options!.maxBudgetUsd}. Increase maxBudgetUsd or reduce usage.`,
        }
      }

      // S15: Parse vars_update from accumulated agent text output
      if (options?.varsUpdate !== false) {
        const agentText = mapperState.getTextBuffer()
        if (agentText) {
          const varsUpdate = parseVarsUpdate(agentText)
          if (Object.keys(varsUpdate).length > 0) {
            yield {
              type: 'status',
              status: null,
              varsUpdate,
            }
          }
        }
      }
    } catch (err: unknown) {
      const classified = classifyProviderError(err, {
        provider: providerName,
        envKeyName: providerName ? PROVIDER_ENV_MAP[providerName] : undefined,
      })
      yield { type: 'error', code: classified.code, message: classified.message }
    } finally {
      options?.abortSignal?.removeEventListener('abort', abortHandler)
      if (drainTimer) {
        clearTimeout(drainTimer)
        drainTimer = undefined
      }
      if (sessionResult) this.activePrompts.delete(sessionResult.sessionId)
      // 收轮：撤掉本会话当轮的子代理事件出口（缓存 session 的 tool 仍按 hooks 取，
      // 取不到就丢）。只撤自己这一轮登记的值 —— 会话 id 唯一，不会误伤别的会话。
      if (hooks.subagentLevelCb === subagentLevelCb) hooks.subagentLevelCb = undefined
      if (hooks.subagentSink === subagentSink) hooks.subagentSink = undefined
      // 同理撤掉本轮工具集会：下一轮的 guard 读新集合；残留工具将被拦。
      if (hooks.activeToolNames === activeToolNames) hooks.activeToolNames = undefined
      // 后台子代理：正常路径已被轮末 join 取走；走到这里还剩的就是异常收尾。
      // 先 abort 再清表 —— 否则任务还在跑，事件会打到已关的桥上。
      this.abortBackgroundSubagents(hooks)
      hooks.bgSubagents = undefined
    }
  }

  dispose(): void {
    this.sessionCache.dispose()
    this.bgTasks.dispose()
    this.sessionHooks.clear()
  }
}
