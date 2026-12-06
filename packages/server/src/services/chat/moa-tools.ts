// packages/server/src/services/chat/moa-tools.ts
//
// `/moa` 的 in-process MCP 工具集（服务端 → Pi 桥接 / Claude 原生 MCP 共用）：
//   moa_list_models  给主 Agent 拿候选与预设组合（去问用户）
//   moa_run          校验确认闸门 → 并行拉起专家 → 落 manifest/账本 → 返回摘要+路径
//   moa_cancel       清 pending
//
// 工具只返回摘要与产物绝对路径，**不返回产物正文** —— 主 Agent 不需要、
// 也不该把 2–5 份长文塞进自己的上下文。

import fs from 'fs'
import path from 'path'
import { z } from 'zod'
import { createSdkMcpServer, tool, runMoa, DEFAULT_ARTIFACT_CONTRACT } from '@octopus/providers'
import type { MoaExpertEvent, MoaRunResult } from '@octopus/providers'
import { resolveModelAlias } from '@octopus/shared'
import type { ModelAliasConfig, MoaConfig } from '@octopus/shared'
import { recordLlmCall } from '../llm-call-ledger'
import type { TokenUsageDAO } from '../../db/dao/token-usage-dao'
import type { MoaSessionState, PendingMoa } from './moa-session-state'
import type { MoaSpaceResolution } from './moa-space'
import { moaRuns, type MoaRunRegistry } from './moa-runs'

export interface MoaToolOptions {
  sessionId: string
  org?: string
  state: MoaSessionState
  config: MoaConfig
  /** 完整 models.yaml 配置（custom_providers 给 runMoa 注册 provider）。 */
  configFull: ModelAliasConfig
  space: MoaSpaceResolution
  tokenUsageDao?: TokenUsageDAO
  /** 确定性系统行（服务端落盘，不依赖模型是否听话）。背景 run 收口时调用。 */
  onComplete?: (result: MoaRunResult) => Promise<void> | void
  /** run 收口后（成功 / 部分失败 / 抛错）调用 —— 唤醒主 Agent 做汇总。 */
  onFinished?: (result: MoaRunResult | null, error?: string) => Promise<void> | void
  /** 专家运行事件：服务端据此落 subagent_runs（右栏「活动」）。 */
  onExpertEvent?: (event: MoaExpertEvent, runId: string) => void
  /** 本次触发轮的 assistant 消息 id（账本精确归属；异步 run 在收口时取）。 */
  getMessageId?: () => string | null
  /** 测试注入点：默认进程级注册表。 */
  runs?: MoaRunRegistry
  /** 测试注入点：默认就是 providers 的 runMoa。 */
  runMoaImpl?: typeof runMoa
}

interface CandidateModel {
  /** provider/model 全称。 */
  id: string
  label: string
  role?: string
  effort?: string
}

export interface MoaCandidates {
  available: CandidateModel[]
  unavailable: Array<{ id: string; label: string }>
}

const text = (data: unknown) => ({
  content: [{
    type: 'text' as const,
    text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
  }],
})

function fail(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true }
}

function normKey(value: string): string {
  return value.trim().toLowerCase()
}

/**
 * custom_providers 的模型表，一个模型登记多个键：
 *   - 全称 provider/model
 *   - 裸 model id（模型 id 自身可能带 `/`，如 ZHIPU/GLM-5.3-Flash）
 *   - label
 *   - id 的最后一段（glm-5.3-flash → miyuanai/ZHIPU/GLM-5.3-Flash）
 * 不能简单按第一个 `/` 切 —— 那正是 resolveModel 的规则，而这里的 id 本身
 * 可能带 `/`。
 */
function buildCustomModelRegistry(full: ModelAliasConfig): Map<string, CandidateModel> {
  const out = new Map<string, CandidateModel>()
  for (const [provider, def] of Object.entries(full.custom_providers ?? {})) {
    const models = (def as any)?.models
    if (!Array.isArray(models)) continue
    for (const m of models) {
      if (!m || typeof m.id !== 'string') continue
      const entry: CandidateModel = {
        id: `${provider}/${m.id}`,
        label: typeof m.name === 'string' && m.name ? m.name : m.id,
      }
      out.set(normKey(entry.id), entry)
      out.set(normKey(m.id), entry)
      out.set(normKey(entry.label), entry)
      const tail = String(m.id).split('/').pop()
      if (tail) out.set(normKey(tail), entry)
    }
  }
  return out
}

function lookupModel(
  raw: string,
  registry: Map<string, CandidateModel>,
  full: ModelAliasConfig,
): CandidateModel | undefined {
  const direct = registry.get(normKey(raw))
  if (direct) return direct
  // tier 别名（pro / se / pro-max）→ 真实模型
  const aliased = resolveModelAlias(raw, 'pi', full)
  if (aliased && aliased !== raw) return registry.get(normKey(aliased))
  return undefined
}

/**
 * `moa_list_models` 与 `moa_run` 必须使用同一份候选解析，避免「问的时候有、
 * 跑的时候没有」。`moa.models` 里解析不到的条目进 unavailable，不参与 run。
 */
export function resolveMoaCandidates(config: MoaConfig, full: ModelAliasConfig): MoaCandidates {
  const registry = buildCustomModelRegistry(full)

  if (config.models.length > 0) {
    const available: CandidateModel[] = []
    const unavailable: Array<{ id: string; label: string }> = []
    const seen = new Set<string>()
    for (const ref of config.models) {
      const hit = lookupModel(ref.id, registry, full)
      if (!hit) {
        unavailable.push({ id: ref.id, label: ref.label ?? ref.id })
        continue
      }
      if (seen.has(hit.id)) continue
      seen.add(hit.id)
      available.push({
        id: hit.id,
        label: ref.label ?? hit.label,
        ...(ref.role ? { role: ref.role } : {}),
        ...(ref.effort ? { effort: ref.effort } : {}),
      })
    }
    return { available, unavailable }
  }

  // 未配置 moa.models → 回落到 custom_providers 下全部模型（按 id 去重）
  const byId = new Map<string, CandidateModel>()
  for (const entry of registry.values()) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry)
  }
  return { available: [...byId.values()], unavailable: [] }
}

function buildModelLookup(candidates: CandidateModel[]): Map<string, CandidateModel> {
  const map = new Map<string, CandidateModel>()
  for (const c of candidates) {
    map.set(normKey(c.id), c)
    map.set(normKey(c.label), c)
    // 允许裸 model id；模型 id 本身带 `/` 时，同时登记全称的最后两段与最后一段
    const bare = c.id.slice(c.id.indexOf('/') + 1)
    map.set(normKey(bare), c)
    const tail = bare.split('/').pop()
    if (tail) map.set(normKey(tail), c)
  }
  return map
}

function resolveRequestedModels(
  requested: string[],
  opts: MoaToolOptions,
  pending: PendingMoa,
): CandidateModel[] | string {
  const { available } = resolveMoaCandidates(opts.config, opts.configFull)
  const lookup = buildModelLookup(available)

  const picked: CandidateModel[] = []
  const seen = new Set<string>()
  for (const raw of requested) {
    const hit = lookup.get(normKey(raw))
    if (!hit) {
      return `模型 "${raw}" 不在 MoA 候选里。可选：${available.map((x) => x.label).join('、')}`
    }
    if (seen.has(hit.id)) continue
    seen.add(hit.id)
    picked.push(hit)
  }

  const max = opts.config.max_models
  if (picked.length < 2) return `MoA 至少需要 2 个模型，当前 ${picked.length} 个。`
  if (picked.length > max) return `MoA 最多 ${max} 个模型，当前 ${picked.length} 个。`
  if (pending.count && picked.length !== pending.count) {
    return `用户指定了 ${pending.count} 个模型，当前选了 ${picked.length} 个。`
  }

  // 用户在命令里点名过模型：主 Agent 不能换模型（只能选子集）。
  if (pending.models && pending.models.length >= 2) {
    const allowed = new Set<string>()
    for (const ref of pending.models) {
      const hit = lookup.get(normKey(ref))
      if (hit) allowed.add(hit.id)
    }
    if (allowed.size >= 2) {
      const outside = picked.find((p) => !allowed.has(p.id))
      if (outside) {
        return `用户已在命令里指定模型（${pending.models.join('、')}），不能使用 "${outside.label}"。`
      }
    }
  }

  return picked
}

/**
 * 系统级确认闸门用：扫 topic 里是否已经点名了 ≥2 个候选模型。
 * 大小写不敏感的子串匹配；宁可不认，也不要误认。
 */
export function detectExplicitModels(
  topic: string,
  candidates: Array<{ id: string; label: string }>,
): string[] {
  const hay = topic.toLowerCase()
  const hits = candidates.filter((c) => {
    const id = c.id.toLowerCase()
    const label = c.label.toLowerCase()
    const tail = id.split('/').pop()
    return hay.includes(id) || hay.includes(label) || (!!tail && hay.includes(tail))
  })
  return [...new Set(hits.map((c) => c.id))]
}

function listModels(opts: MoaToolOptions) {
  const { available, unavailable } = resolveMoaCandidates(opts.config, opts.configFull)
  const warning = available.length < 2
    ? '可用 Pi 模型少于 2 个，请先在 models.yaml 的 custom_providers / moa 段配置更多模型。'
    : unavailable.length > 0
      ? `以下 moa.models 条目不在 custom_providers 里，已忽略：${unavailable.map((u) => u.id).join('、')}`
      : null
  return {
    max_models: opts.config.max_models,
    default_count: opts.config.default_count,
    models: available.map((c) => ({
      id: c.id,
      label: c.label,
      role: c.role ?? null,
      ...(c.effort ? { effort: c.effort } : {}),
    })),
    presets: opts.config.presets,
    ...(unavailable.length > 0 ? { unavailable } : {}),
    ...(warning ? { warning } : {}),
  }
}

export function recordMoaLedger(result: MoaRunResult, opts: MoaToolOptions): void {
  if (!opts.tokenUsageDao) return
  // 异步 run 收口时取触发轮 assistant 行 id：逐轮统计按消息精确归属，
  // 不再只靠用户消息时间窗（跨用户轮的后台 run 也能算回触发轮）。
  let messageId: string | null = null
  try { messageId = opts.getMessageId?.() ?? null } catch { /* 归属失败不影响记账 */ }
  result.experts.forEach((e, i) => {
    const total = e.usage.input + e.usage.output + e.usage.cacheRead + e.usage.cacheWrite
    if (total <= 0) return
    try {
      recordLlmCall({
        id: `moa:${result.run_id}:${e.index}:${i}`,
        sourcePath: 'global_chat',
        nodeExecutionId: null,
        executionId: null,
        turnIndex: 0,
        callIndex: i,
        model: e.model,
        usage: {
          inputTokens: e.usage.input,
          outputTokens: e.usage.output,
          cacheReadTokens: e.usage.cacheRead,
          cacheCreationTokens: e.usage.cacheWrite,
        },
        timestamp: Date.parse(e.startedAt) || Date.now(),
        durationMs: e.durationMs,
        stopReason: e.status === 'completed' ? 'end_turn' : e.status,
        org: opts.org ?? null,
        sessionId: opts.sessionId,
        messageId,
      }, opts.tokenUsageDao)
    } catch (err) {
      console.error('[moa] ledger write failed (non-fatal):', err instanceof Error ? err.message : String(err))
    }
  })
}

/** 原始工具定义（单测可直接调 handler）。 */
export function buildMoaTools(opts: MoaToolOptions): any[] {
  return [
    tool(
      'moa_list_models',
      'List the Pi models available for MoA and the preset combinations. Call this first, then use AskUserQuestion to let the user choose (2–5 models).',
      {},
      async () => text(listModels(opts)),
    ),
    tool(
      'moa_run',
      [
        'Run MoA: spawn 2–5 independent Pi expert sessions on the same topic, each in its own isolated directory.',
        'Returns IMMEDIATELY with status="started" and the expert list — the experts keep running in the background.',
        'After this tool returns, do NOT wait or poll: reply to the user that the experts are running, and END your turn.',
        'When the run finishes the server wakes you with a summary; then summarize consensus / disagreements / risks and list every absolute artifact path.',
        'Each expert MUST write artifacts/report.md — markdown only by default. Only ask for report.html when the user explicitly requests HTML / a page prototype. Never read artifact bodies.',
        'Call ONLY after the user confirmed the model set.',
      ].join(' '),
      {
        models: z.array(z.string().min(1)).min(2).max(5)
          .describe('Pi model ids or labels confirmed by the user. Must be distinct.'),
        artifact_contract: z.string().optional()
          .describe('Required artifact structure/sections; default: report.md with conclusion/plan/tradeoffs/risks/steps.'),
        requirements: z.string().optional()
          .describe('Extra spec/constraints from the main agent. Do NOT include other experts’ conclusions.'),
        per_model_role: z.record(z.string(), z.string()).optional()
          .describe('Optional per-model perspective hint, keyed by model id/label.'),
      },
      async (args: any) => {
        const registry = opts.runs ?? moaRuns
        const pending = opts.state.get(opts.sessionId)
        if (!pending) {
          return fail(
            registry.findLive(opts.sessionId)
              ? 'MoA 已在执行中，请等待本次结果（可在运行卡 / 右侧活动里停止）。'
              : 'MoA 会话不存在或已过期，请让用户重新发送 /moa <需求>。',
          )
        }
        if (pending.running) return fail('MoA 已在执行中，请等待本次结果（可在运行卡上停止）。')
        if (registry.findLive(opts.sessionId)) {
          return fail('MoA 已在执行中，请等待本次结果（可在运行卡 / 右侧活动里停止）。')
        }

        // 系统级确认闸门：用户显式点名 / --models，或已经过至少一轮用户回复。
        if (!pending.modelsConfirmed && pending.userTurns < 1) {
          return fail('请先让用户确认模型选择：调用 moa_list_models，再用 AskUserQuestion 让用户选。')
        }

        const picked = resolveRequestedModels(args.models, opts, pending)
        if (typeof picked === 'string') return fail(picked)

        const experts = picked.map((r) => ({
          model: r.id,
          label: r.label,
          role: args.per_model_role?.[r.id] ?? args.per_model_role?.[r.label] ?? r.role,
          effort: r.effort as any,
        }))

        const runRoot = path.join(pending.space.dir, '.octopus', 'moa', 'runs', pending.runId)
        fs.mkdirSync(runRoot, { recursive: true })
        fs.writeFileSync(path.join(runRoot, 'topic.md'), pending.topic, 'utf-8')

        // 专家脱离请求生命周期：controller 归注册表所有，主轮收尾 / 客户端断开
        // 都不会 abort（只有卡片 / 详情里的「停止」或进程退出才会）。
        const handle = registry.start(opts.sessionId, pending.runId)
        pending.running = true
        // 本轮工具不再挂载：主 Agent 说完「已派出」就能自然结束，输入框随即解锁。
        opts.state.complete(opts.sessionId, pending.runId)

        const runMoaImpl = opts.runMoaImpl ?? runMoa
        void (async () => {
          let result: MoaRunResult | null = null
          let errorText: string | undefined
          try {
            result = await runMoaImpl({
              runDir: runRoot,
              topic: pending.topic,
              artifactContract: args.artifact_contract ?? DEFAULT_ARTIFACT_CONTRACT,
              requirements: args.requirements,
              experts,
              timeoutMs: opts.config.timeout_seconds * 1000,
              maxSummaryChars: opts.config.max_summary_chars,
              artifactRequired: opts.config.artifact_required,
              customProviders: opts.configFull.custom_providers as any,
              signal: handle.controller.signal,
              onExpertEvent: (event: MoaExpertEvent) => {
                try { opts.onExpertEvent?.(event, pending.runId) } catch { /* observer only */ }
              },
            })

            try {
              fs.writeFileSync(
                path.join(runRoot, 'manifest.json'),
                JSON.stringify({
                  schema_version: 1,
                  run_id: pending.runId,
                  space_dir: pending.space.dir,
                  space_kind: pending.space.kind,
                  space_fallback: pending.space.fallback,
                  topic: pending.topic,
                  created_at: new Date().toISOString(),
                  config: {
                    max_models: opts.config.max_models,
                    timeout_seconds: opts.config.timeout_seconds,
                  },
                  result,
                }, null, 2),
                'utf-8',
              )
            } catch {
              // manifest 只是人读清单，写不进去不影响工具结果
            }

            recordMoaLedger(result, opts)
            registry.finish(
              opts.sessionId,
              pending.runId,
              result.ok ? 'completed' : (result.experts.some((e) => e.status === 'aborted') ? 'aborted' : 'failed'),
            )

            try {
              await opts.onComplete?.(result)
            } catch (err) {
              // 展示行失败不挡结果
              console.error('[moa] onComplete failed (non-fatal):', err instanceof Error ? err.message : String(err))
            }
          } catch (err) {
            errorText = err instanceof Error ? err.message : String(err)
            console.error('[moa] background run failed:', errorText)
            registry.finish(opts.sessionId, pending.runId, 'failed')
            pending.running = false
          } finally {
            try {
              await opts.onFinished?.(result, errorText)
            } catch (err) {
              console.error('[moa] onFinished failed (non-fatal):', err instanceof Error ? err.message : String(err))
            }
          }
        })()

        return text({
          status: 'started',
          run_id: pending.runId,
          run_dir: runRoot,
          space_dir: pending.space.dir,
          space_kind: pending.space.kind,
          ...(pending.space.fallback ? { space_fallback: true } : {}),
          experts: experts.map((e, i) => ({
            index: i + 1,
            model: e.model,
            label: e.label,
            role: e.role ?? null,
          })),
          message:
            'MoA 已开始：专家在后台并行作答。本轮可以直接结束；运行中用户随时可以说话，' +
            '完成后服务端会唤醒你做汇总。不要轮询、不要再次调用 moa_run、不要读取产物正文。',
        })
      },
    ),
    tool(
      'moa_cancel',
      'Cancel the pending MoA model-selection step for this session.',
      {},
      async () => {
        opts.state.cancel(opts.sessionId)
        return text('已取消 MoA。')
      },
    ),
  ]
}

export function createMoaToolServer(opts: MoaToolOptions) {
  return createSdkMcpServer({
    name: 'octopus-moa',
    version: '1.0.0',
    tools: buildMoaTools(opts),
  })
}
