import fs from 'fs'
import path from 'path'
import { buildSessionEnv } from '../security'
import { createOctopusHooks } from '../extensions/octopus-hooks'
import { createSession, promptSession, disposeSession, abortSession } from '../pi-sdk-adapter'
import type { SessionOptions } from '../pi-sdk-adapter'
import { resolveModel } from '../model-resolver'
import { effortToThinkingLevel } from '../effort'
import { createMoaIsolationGuard } from './isolation-guard'
import { scanArtifacts, sumUsage, slugifyModel, type UsageSum } from './artifacts'
import {
  buildExpertSystemPrompt,
  buildExpertUserPrompt,
  MISSING_ARTIFACT_RETRY_PROMPT,
} from './prompt'

export type MoaExpertStatus = 'completed' | 'failed' | 'timeout' | 'aborted' | 'artifact_missing'

export interface MoaExpertSpec {
  /** 已解析的真实 id（provider/model）。 */
  model: string
  label: string
  role?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
}

export interface MoaExpertEvent {
  expertIndex: number
  model: string
  phase: 'started' | 'completed' | 'failed'
  status?: MoaExpertStatus
}

export interface MoaRunOptions {
  /** Root of this run: `<spaceDir>/.octopus/moa/runs/<runId>`. */
  runDir: string
  topic: string
  artifactContract: string
  requirements?: string
  experts: MoaExpertSpec[]
  timeoutMs: number
  maxSummaryChars: number
  /** Default true: retry once, then mark artifact_missing. */
  artifactRequired?: boolean
  customProviders?: SessionOptions['customProviders']
  /** 主对话的停止按钮 / 客户端断开。 */
  signal?: AbortSignal
  onExpertEvent?: (event: MoaExpertEvent) => void
}

export interface MoaExpertResult {
  index: number
  model: string
  label: string
  role: string | null
  status: MoaExpertStatus
  summary: string
  artifacts: string[]
  dir: string
  startedAt: string
  durationMs: number
  usage: UsageSum
  error?: string
}

export interface MoaRunResult {
  run_id: string
  run_dir: string
  ok: boolean
  experts: MoaExpertResult[]
  failed: Array<{ model: string; error: string }>
  /** 给主 Agent 原样复制的路径清单。 */
  path_list_markdown: string
}

/**
 * 测试注入点：生产不传，单测传 fake。默认就是真实的 Pi SDK 适配层。
 */
export interface MoaRunnerDeps {
  createSession?: (opts: SessionOptions) => Promise<any>
  promptSession?: (session: any, prompt: string, options?: any) => Promise<void>
  disposeSession?: (session: any) => void
  abortSession?: (session: any) => void
  buildSessionEnv?: () => Record<string, string>
  createOctopusHooks?: () => any
}

const EMPTY_USAGE = (): UsageSum => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

/**
 * `buildSessionEnv()` 只放行 ANTHROPIC_/OPENAI_/DASHSCOPE_ 等前缀；custom provider
 * 的 key（MIYUANAI_API_KEY 等）不在白名单里。PiProvider.sendQuery 会显式注入，
 * 这里必须同口径 —— 否则 registerProvidersFromEnv 跳过 provider，专家直接
 * model_not_found。
 */
function injectCustomProviderEnv(
  env: Record<string, string>,
  customProviders?: SessionOptions['customProviders'],
): void {
  if (!customProviders) return
  for (const [name, cfg] of Object.entries(customProviders)) {
    const key = cfg?.env_key ?? `${name.toUpperCase()}_API_KEY`
    const val = process.env[key]
    if (val) env[key] = val
  }
}

function extractSummary(messages: any[], maxChars: number): string {
  const lastAssistant = [...messages].reverse().find((m: any) => m?.role === 'assistant')
  if (!lastAssistant) return ''
  const content = lastAssistant.content
  let text = ''
  if (typeof content === 'string') {
    text = content
  } else if (Array.isArray(content)) {
    text = content
      .filter((c: any) => c?.type === 'text')
      .map((c: any) => c.text)
      .join('')
  }
  return text.trim().slice(0, maxChars)
}

/**
 * 有些模型（实测 GLM-5.3-Flash）写完文件后只回一句「已写入 <path>」，主 Agent
 * 拿这样的摘要没法汇总。此时用产物开头补一份有界摘要 —— 仍然是「摘要」，
 * 不是把全文塞进主 Agent 上下文。
 */
function summaryFromReport(dir: string, maxChars: number): string {
  try {
    const file = path.join(dir, 'artifacts', 'report.md')
    if (!fs.existsSync(file)) return ''
    const raw = fs.readFileSync(file, 'utf-8')
    const text = raw
      .replace(/^#{1,6}\s+/gm, '') // drop heading markers, keep the words
      .replace(/\s+/g, ' ')
      .trim()
    return text.slice(0, maxChars)
  } catch {
    return ''
  }
}

function isWeakSummary(summary: string): boolean {
  // CJK 摘要 60 字符已能表达结论；低于这个长度或只是「已写入 <path>」的回执，
  // 都从产物开头补一份有界摘要。
  return summary.length < 60 || /^已写入|^written\b/i.test(summary)
}

function writeExpertMeta(dir: string, result: MoaExpertResult): void {
  try {
    fs.writeFileSync(
      path.join(dir, '.moa-expert.json'),
      JSON.stringify({
        model: result.model,
        label: result.label,
        role: result.role,
        status: result.status,
        startedAt: result.startedAt,
        endedAt: new Date().toISOString(),
        durationMs: result.durationMs,
        usage: result.usage,
        artifacts: result.artifacts,
        error: result.error ?? null,
      }, null, 2),
      'utf-8',
    )
  } catch {
    // meta 只是诊断信息，写不进去不影响 run
  }
}

async function runOne(
  spec: MoaExpertSpec,
  index: number,
  opts: MoaRunOptions,
  deps: MoaRunnerDeps,
): Promise<MoaExpertResult> {
  const mkSession = deps.createSession ?? createSession
  const doPrompt = deps.promptSession ?? promptSession
  const doDispose = deps.disposeSession ?? disposeSession
  const doAbort = deps.abortSession ?? abortSession
  const envOf = deps.buildSessionEnv ?? buildSessionEnv
  const hooksOf = deps.createOctopusHooks ?? createOctopusHooks

  const dir = path.join(opts.runDir, `${String(index + 1).padStart(2, '0')}-${slugifyModel(spec.model)}`)
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true })

  const startedAt = new Date().toISOString()
  const t0 = Date.now()
  let session: any = null
  let aborted = false
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  let rejectStop: ((err: Error) => void) | undefined
  // Race every prompt against the stop/timeout signal. session.abort() normally
  // rejects session.prompt(), but that is the SDK's behavior to promise, not
  // ours: the live cancel test showed one expert hanging after abort. The race
  // guarantees the run settles and the system row/ledger still get written.
  const stopPromise = new Promise<never>((_, reject) => { rejectStop = reject })
  stopPromise.catch(() => { /* raced out normally */ })

  const buildResult = (
    status: MoaExpertStatus,
    summary: string,
    artifacts: string[],
    usage: UsageSum,
    error?: string,
  ): MoaExpertResult => ({
    index: index + 1,
    model: spec.model,
    label: spec.label,
    role: spec.role ?? null,
    status,
    summary,
    artifacts,
    dir,
    startedAt,
    durationMs: Date.now() - t0,
    usage,
    ...(error ? { error } : {}),
  })

  /** Stop/timeout path: keep whatever the expert already wrote and whatever usage it burned. */
  const stoppedResult = (status: MoaExpertStatus, note: string): MoaExpertResult => {
    const artifacts = scanArtifacts(dir).map((a) => a.path)
    const messages = (session as any)?.agent?.state?.messages ?? []
    const result = buildResult(
      status,
      extractSummary(messages, opts.maxSummaryChars) || '(未完成)',
      artifacts,
      sumUsage(messages),
      note,
    )
    writeExpertMeta(dir, result)
    opts.onExpertEvent?.({ expertIndex: index + 1, model: spec.model, phase: 'failed', status })
    return result
  }

  const racePrompt = async (prompt: string, promptOpts: any): Promise<void> => {
    const p = doPrompt(session, prompt, promptOpts)
    p.catch(() => { /* abort/timeout won the race — handled below */ })
    await Promise.race([p, stopPromise])
  }

  opts.onExpertEvent?.({ expertIndex: index + 1, model: spec.model, phase: 'started' })

  try {
    if (opts.signal?.aborted) {
      aborted = true
      const result = buildResult('aborted', '', [], EMPTY_USAGE(), 'aborted before start')
      writeExpertMeta(dir, result)
      return result
    }

    const env = envOf()
    injectCustomProviderEnv(env, opts.customProviders)

    // 停止按钮 / 超时可能落在 createSession 尚未返回的窗口里：监听器先挂上，
    // 拿到 session 后再补一次 abort，否则专家会在主对话已经停下后继续烧 token。
    onAbort = () => {
      aborted = true
      if (session) doAbort(session)
      rejectStop?.(new Error('Operation aborted'))
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    timer = setTimeout(() => {
      timedOut = true
      if (session) doAbort(session)
      rejectStop?.(new Error('MoA expert timeout'))
    }, opts.timeoutMs)

    const created = await mkSession({
      cwd: dir,
      filteredEnv: env,
      systemPrompt: buildExpertSystemPrompt({
        dir,
        artifactContract: opts.artifactContract,
        role: spec.role,
      }),
      extensions: [hooksOf(), createMoaIsolationGuard(dir)],
      tools: ['read', 'write', 'edit', 'ls'],
      skills: [],
      customProviders: opts.customProviders,
    })
    session = created?.session ?? created

    if (aborted || timedOut) {
      doAbort(session)
      return stoppedResult(
        aborted ? 'aborted' : 'timeout',
        aborted ? 'aborted during startup' : 'timeout during startup',
      )
    }

    const model = resolveModel(spec.model, created.modelRegistry)
    if (!model) throw new Error(`model_not_found: ${spec.model}`)

    const promptOpts = { model, thinkingLevel: effortToThinkingLevel(spec.effort) }
    await racePrompt(buildExpertUserPrompt({
      topic: opts.topic,
      requirements: opts.requirements,
    }), promptOpts)

    if (aborted || timedOut) {
      return stoppedResult(aborted ? 'aborted' : 'timeout', aborted ? 'aborted by user' : 'timeout')
    }

    let artifacts = scanArtifacts(dir)
    if (artifacts.length === 0 && (opts.artifactRequired ?? true)) {
      await racePrompt(MISSING_ARTIFACT_RETRY_PROMPT, { model })
      artifacts = scanArtifacts(dir)
    }

    if (aborted || timedOut) {
      return stoppedResult(aborted ? 'aborted' : 'timeout', aborted ? 'aborted by user' : 'timeout')
    }

    const messages = (session as any)?.agent?.state?.messages ?? []
    let summary = extractSummary(messages, opts.maxSummaryChars)
    if (isWeakSummary(summary)) {
      const fromReport = summaryFromReport(dir, opts.maxSummaryChars)
      if (fromReport) summary = fromReport
    }
    const usage = sumUsage(messages)

    let status: MoaExpertStatus
    if (aborted) status = 'aborted'
    else if (timedOut) status = 'timeout'
    else if (artifacts.length === 0 && (opts.artifactRequired ?? true)) status = 'artifact_missing'
    else status = 'completed'

    const result = buildResult(
      status,
      summary || '(专家未返回文本摘要)',
      artifacts.map((a) => a.path),
      usage,
      status === 'completed' ? undefined : status,
    )
    writeExpertMeta(dir, result)
    opts.onExpertEvent?.({ expertIndex: index + 1, model: spec.model, phase: 'completed', status })
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Stop/timeout rejections land here (the race). Keep any partial artifacts
    // and usage the expert already produced instead of reporting an empty run.
    if (aborted || timedOut) {
      return stoppedResult(aborted ? 'aborted' : 'timeout', message)
    }
    const result = buildResult('failed', '', [], EMPTY_USAGE(), message)
    writeExpertMeta(dir, result)
    opts.onExpertEvent?.({ expertIndex: index + 1, model: spec.model, phase: 'failed', status: 'failed' })
    return result
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort)
    if (session) doDispose(session)
  }
}

export async function runMoa(opts: MoaRunOptions, deps: MoaRunnerDeps = {}): Promise<MoaRunResult> {
  fs.mkdirSync(opts.runDir, { recursive: true })

  const results = await Promise.all(
    opts.experts.map((expert, index) => runOne(expert, index, opts, deps)),
  )

  const failed = results
    .filter((r) => r.status !== 'completed')
    .map((r) => ({ model: r.model, error: r.error ?? r.status }))

  const pathList = results
    .map((r) => {
      const paths = r.artifacts.length > 0 ? r.artifacts : ['(无产物)']
      return `- ${r.label} (${r.model}):\n${paths.map((p) => `  - ${p}`).join('\n')}`
    })
    .join('\n')

  return {
    run_id: path.basename(opts.runDir),
    run_dir: opts.runDir,
    ok: failed.length === 0,
    experts: results,
    failed,
    path_list_markdown: pathList,
  }
}
