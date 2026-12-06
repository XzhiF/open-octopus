# /moa 实现细节（可直接照做）

> 配套设计：`docs/specs/moa-chat-design.md`（决策、流程、取舍看那份）
> 本文件只写「落到哪个文件、什么签名、怎么接、怎么测」。
> 状态：实现稿 v2 · 2026-12-06 · **已实现并完成验收（见 §14）**

---

## 0. 已确认前提

- 所有会话都支持：自由主对话 / 作战舱 / 任务线程。
- MoA run 目录跟随发起空间：`<spaceDir>/.octopus/moa/runs/<runId>/`。
- 产物只要求 `artifacts/report.md`，`report.html` 按需，**不做 report.json**。
- 逻辑隔离：每次新会话 + 工具白名单 + 路径守卫。
- `miyuanai` 网关新增 `qwen3.8-flash`、`ZHIPU/GLM-5.3-Flash`，实测 200。
- 模型选择：主 Agent + `AskUserQuestion`；支持 `/moa --models=`。

---

## 1. 落地顺序

```
① shared 配置 schema
② 配置 & 连通性（两个新模型）
③ providers: runMoa + guard + artifacts + prompt
④ server: command / state / space / tools / chat-routes 接线
⑤ web: 菜单 + 系统行
⑥ 真机验收（自由 → 舱 → 任务）
```

每一步都可以单独跑测试；③ 不依赖 ④，④ 不依赖 ⑤。

---

## 2. shared：配置 schema

### 2.1 `packages/shared/src/config/model-alias.ts`

```ts
import { z } from 'zod'

export const MoaModelRefSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  /** 可选视角提示，拼进该专家的 system prompt。 */
  role: z.string().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
})

export const MoaPresetSchema = z.object({
  label: z.string().min(1),
  models: z.array(z.string().min(1)).min(2).max(5),
})

export const MoaConfigSchema = z.object({
  max_models: z.number().int().min(2).max(5).default(5),
  default_count: z.number().int().min(2).max(5).default(3),
  timeout_seconds: z.number().int().positive().default(900),
  artifact_required: z.boolean().default(true),
  max_summary_chars: z.number().int().positive().default(1200),
  models: z.array(MoaModelRefSchema).default([]),
  presets: z.array(MoaPresetSchema).default([]),
})

export const ModelAliasConfigSchema = z.object({
  default: z.string().default('pro'),
  providers: z.record(z.string(), ModelTierMapSchema).default({}),
  custom_providers: CustomProvidersMapSchema.default({}),
  model_presets: z.array(ModelPresetSchema).default([]),
  // 新增
  moa: MoaConfigSchema.default({}),
})
```

`DEFAULT_MODEL_ALIASES` 增加：

```ts
moa: {
  max_models: 5,
  default_count: 3,
  timeout_seconds: 900,
  artifact_required: true,
  max_summary_chars: 1200,
  models: [],
  presets: [],
},
```

`packages/shared/src/index.ts` 导出：

```ts
export { MoaConfigSchema, MoaModelRefSchema, MoaPresetSchema } from './config/model-alias'
export type { MoaConfig } from './config/model-alias'   // z.infer
```

### 2.2 兼容性

- 老 yaml 不含 `moa` → `.default({})` 填满默认值。
- `PUT /api/system/models` 的 `ModelAliasConfigSchema.safeParse` 自动接纳新段。
- 不需要迁移 DB。

---

## 3. 运行配置（2026-12-06 已写入 `~/.octopus/models.yaml`）

`~/.octopus/models.yaml` 最终形态：

```yaml
default: pro

providers:
  pi:
    pro-max: miyuanai/deepseek-v4-flash
    pro: miyuanai/deepseek-v4-flash
    se: miyuanai/deepseek-v4-flash
  claude:
    pro-max: opus
    pro: sonnet
    se: haiku

custom_providers:
  miyuanai:
    base_url: https://ai-gateway.gzmiyuan.com/v1
    api: openai-completions
    env_key: MIYUANAI_API_KEY
    models:
      - id: deepseek-v4-flash
        name: DeepSeek V4 Flash
        context_window: 1048576
        max_tokens: 393216
        reasoning: true
        efforts: [low, high, max]
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

      - id: qwen3.8-flash
        name: Qwen3.8 Flash
        context_window: 1048576   # 用户确认 1M；max_tokens 保守值
        max_tokens: 65536
        reasoning: true
        efforts: [low, medium, high]
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

      - id: ZHIPU/GLM-5.3-Flash
        name: GLM-5.3 Flash
        context_window: 1048576   # 用户确认 1M；max_tokens 保守值
        max_tokens: 131072
        reasoning: true
        efforts: [low, medium, high]
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

moa:
  max_models: 5
  default_count: 3
  timeout_seconds: 900
  artifact_required: true
  max_summary_chars: 1200
  models:
    - id: miyuanai/deepseek-v4-flash
      label: DeepSeek V4 Flash
    - id: miyuanai/qwen3.8-flash
      label: Qwen3.8 Flash
    - id: miyuanai/ZHIPU/GLM-5.3-Flash
      label: GLM-5.3 Flash
      role: 中文/工程实现视角
      effort: high
  presets:
    - label: 推荐 3 模型
      models:
        - miyuanai/deepseek-v4-flash
        - miyuanai/qwen3.8-flash
        - miyuanai/ZHIPU/GLM-5.3-Flash
    - label: 轻量 2 模型
      models:
        - miyuanai/deepseek-v4-flash
        - miyuanai/qwen3.8-flash
```

### 3.1 连通性回归

`POST /api/system/models/test`：

```json
{ "provider": "miyuanai", "model": "qwen3.8-flash" }
{ "provider": "miyuanai", "model": "ZHIPU/GLM-5.3-Flash" }
```

期望 `success: true`。注意该端点要求服务端 `process.env.MIYUANAI_API_KEY`
存在；本机 dev server 当前没有该 env（key 只在交互式 zsh 里），所以要么在启动
dev server 前 `export`，要么先改 `~/.octopus/models.yaml` 后再用真实 UI 的
`/api/system/models/test`。**不要**把 key 写进仓库。

实测（2026-12-06，与 dev server 同 env）：

```
POST /api/system/models/test {"provider":"miyuanai","model":"qwen3.8-flash"}
→ {"success":true,"latency":2079}
POST /api/system/models/test {"provider":"miyuanai","model":"ZHIPU/GLM-5.3-Flash"}
→ {"success":true,"latency":1051}
GET  /api/system/models/available
→ pi 列表含两个新模型，contextWindow=1048576
```

更接近实现层的验证（已做，2026-12-06）：直接用 `packages/providers/dist` 的
`PiAgentProvider.sendQuery`，传入含三模型的 `customProviders`，cwd 用临时空目录：

| model | 正文 | usage（input / output） |
|---|---|---|
| `miyuanai/qwen3.8-flash` | `pong` | 2428 / 17 |
| `miyuanai/ZHIPU/GLM-5.3-Flash` | `pong` | 2138 / 3 |

结论：模型注册、`resolveModel`、会话创建、流式返回、token 用量都正常。
实现时只要保证 `runMoa` 像 `PiProvider` 一样把 `MIYUANAI_API_KEY` 注入
`filteredEnv`，这条链路就能复用。

---

## 4. server：命令 / 状态 / 空间

### 4.1 `packages/server/src/services/chat/moa-command.ts`（新增）

```ts
export interface MoaCommand {
  topic: string
  models?: string[]
  count?: number
  cancel?: boolean
}

const MOA_RE = /^\/moa(?:\s+([\s\S]*))?$/

/** 与 providers/pi/local-commands.ts 的 strip 同义：尾部 system-reminder 不参与命令匹配。 */
function stripTrailingReminders(text: string): string {
  let out = text.trim()
  for (;;) {
    const end = out.lastIndexOf('</system-reminder>')
    if (end < 0) return out
    if (out.slice(end + '</system-reminder>'.length).trim() !== '') return out
    const start = out.lastIndexOf('<system-reminder>', end)
    if (start < 0) return out
    out = out.slice(0, start).trim()
  }
}

export function parseMoaCommand(input: string): MoaCommand | null {
  const text = stripTrailingReminders(input)
  const m = MOA_RE.exec(text)
  if (!m) return null

  let rest = (m[1] ?? '').trim()
  if (/^cancel$/i.test(rest)) return { topic: '', cancel: true }

  let models: string[] | undefined
  let count: number | undefined

  // 支持前置 flag；flag 之后的正文整体作为 topic
  for (;;) {
    const mm = /^(--models=([^\s]+)|--count=(\d+))\s*/i.exec(rest)
    if (!mm) break
    if (mm[2]) {
      models = [...new Set(mm[2].split(',').map(s => s.trim()).filter(Boolean))]
    } else if (mm[3]) {
      count = Number(mm[3])
    }
    rest = rest.slice(mm[0].length)
  }

  return {
    topic: rest.trim(),
    ...(models && models.length > 0 ? { models } : {}),
    ...(count !== undefined ? { count } : {}),
  }
}
```

约定：

- `/moa` 空正文 → `{ topic: '' }`，路由给一条用法提示，不调 provider。
- `/moa --models=a,b 需求` → `models` 已解析，主 Agent 不再问。
- `/moa --count=2 需求` → 主 Agent 仍需问模型，但只允许 2 个。
- `--models` 的值支持带 `miyuanai/` 前缀，也支持裸 id / label；真正解析在
  `moa_run` 里做。

### 4.2 `packages/server/src/services/chat/moa-session-state.ts`（新增）

```ts
export interface PendingMoa {
  sessionId: string
  topic: string
  runId: string
  /** 发起空间解析结果（目录 + 来源 + 是否回退）。 */
  space: MoaSpaceResolution
  /** --models 指定时直接带上。 */
  models?: string[]
  count?: number
  /** 系统级确认闸门：用户是否已经给过模型选择。 */
  modelsConfirmed: boolean
  /** /moa 之后用户又说了几轮话；续轮 +1。 */
  userTurns: number
  createdAt: number
  expiresAt: number
}

class MoaSessionState {
  private map = new Map<string, PendingMoa>()
  private ttlMs = 30 * 60 * 1000

  begin(input: Omit<PendingMoa, 'createdAt' | 'expiresAt'>): PendingMoa {
    const now = Date.now()
    const pending: PendingMoa = { ...input, createdAt: now, expiresAt: now + this.ttlMs }
    this.map.set(input.sessionId, pending)
    return pending
  }

  /** 续轮：用户又说了一句话。 */
  noteUserTurn(sessionId: string): void {
    const p = this.get(sessionId)
    if (p) p.userTurns += 1
  }

  get(sessionId: string): PendingMoa | null {
    const p = this.map.get(sessionId)
    if (!p) return null
    if (Date.now() > p.expiresAt) {
      this.map.delete(sessionId)
      return null
    }
    return p
  }

  complete(sessionId: string, runId?: string): void {
    const p = this.map.get(sessionId)
    if (p && (!runId || p.runId === runId)) this.map.delete(sessionId)
  }

  cancel(sessionId: string): void {
    this.map.delete(sessionId)
  }
}

export const moaState = new MoaSessionState()
```

- 进程内存即可；重启丢失只影响「等用户答模型」这一小段。
- 测试可直接 `new MoaSessionState()`，所以把 class 也 export。

### 4.3 `packages/server/src/services/chat/moa-space.ts`（新增）

```ts
import fs from 'fs'
import path from 'path'
import type Database from 'better-sqlite3'
import { getAgentDir } from '../agent/paths'

export type MoaSpaceKind = 'cabin' | 'task' | 'workspace' | 'cwd' | 'agent'

export interface MoaSpaceResolution {
  dir: string
  kind: MoaSpaceKind
  /** true = 原空间不可写，回退到 agent 目录。 */
  fallback: boolean
}

export function resolveMoaSpaceDir(input: {
  db: Database.Database
  session: { cabin_id?: string | null; workspace_id?: string | null; cwd?: string | null }
  thread: { task: { taskHome: string } } | null
}): MoaSpaceResolution {
  const candidates: Array<{ dir: string | null; kind: MoaSpaceKind }> = []

  if (input.session.cabin_id) {
    const row = input.db.prepare(
      'SELECT path FROM cabins WHERE id = ? AND deleted_at IS NULL',
    ).get(input.session.cabin_id) as { path?: string } | undefined
    candidates.push({ dir: row?.path ?? null, kind: 'cabin' })
  }
  if (input.thread) {
    candidates.push({ dir: input.thread.task.taskHome, kind: 'task' })
  }
  if (input.session.workspace_id) {
    const row = input.db.prepare(
      'SELECT path FROM workspaces WHERE id = ?',
    ).get(input.session.workspace_id) as { path?: string } | undefined
    candidates.push({ dir: row?.path ?? null, kind: 'workspace' })
  }
  if (input.session.cwd) {
    candidates.push({ dir: input.session.cwd, kind: 'cwd' })
  }
  candidates.push({ dir: getAgentDir(), kind: 'agent' })

  for (const c of candidates) {
    if (!c.dir) continue
    try {
      const abs = path.resolve(c.dir.replace(/^~/, process.env.HOME ?? '~'))
      if (!fs.existsSync(abs)) fs.mkdirSync(abs, { recursive: true })
      fs.accessSync(abs, fs.constants.W_OK)
      return { dir: abs, kind: c.kind, fallback: false }
    } catch {
      // try next
    }
  }

  const fallback = getAgentDir()
  fs.mkdirSync(fallback, { recursive: true })
  return { dir: fallback, kind: 'agent', fallback: true }
}
```

- 优先级：舱 → 任务 → 工作区 → session.cwd → agent。
- `thread.task.taskHome` 已经是绝对路径（`TaskHomeService.homePath`）。
- 舱会话的 `session.cwd` 通常就是 `cabin.path`；显式查 `cabins.path` 更稳。
- 不可写时按顺序回退；最终 agent 目录几乎一定可写。

---

## 5. server：`octopus-moa` 工具

### 5.1 `packages/server/src/services/chat/moa-tools.ts`（新增）

```ts
import { z } from 'zod'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { createSdkMcpServer, tool } from '@octopus/providers'
import { resolveModelAlias, type MoaConfig } from '@octopus/shared'
import { runMoa, type MoaRunResult } from '@octopus/providers'
import type { TokenUsageDAO } from '../../db/dao/token-usage-dao'
import { recordLlmCall } from '../llm-call-ledger'
import type { MoaSessionState, PendingMoa } from './moa-session-state'
import type { MoaSpaceResolution } from './moa-space'

export interface MoaToolOptions {
  sessionId: string
  org?: string
  state: MoaSessionState
  config: MoaConfig
  configFull: { custom_providers?: Record<string, unknown> }   // 给 runMoa 注册 provider
  space: MoaSpaceResolution
  tokenUsageDao?: TokenUsageDAO
  onComplete?: (result: MoaRunResult) => Promise<void> | void
}

const text = (data: unknown) => ({
  content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
})

function fail(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true }
}
```

#### `moa_list_models`

```ts
function listModels(opts: MoaToolOptions) {
  const candidates = resolveMoaCandidates(opts.config, opts.configFull)
  return {
    max_models: opts.config.max_models,
    default_count: opts.config.default_count,
    models: candidates.map(c => ({ id: c.id, label: c.label, role: c.role ?? null })),
    presets: opts.config.presets,
    warning: candidates.length < 2
      ? '可用 Pi 模型少于 2 个，请先在 models.yaml 的 custom_providers/moa 配置更多模型。'
      : undefined,
  }
}

export function resolveMoaCandidates(config: MoaConfig, full: MoaToolOptions['configFull']) {
  // 1) 先把 custom_providers 铺成「可解析的真实模型表」
  const registry = buildCustomModelRegistry(full)

  // 2) moa.models 优先；每项都归一成 provider/model 全称
  const fromConfig = config.models.map(m => {
    const normalized = normalizeModelRef(m.id, registry)
    return {
      id: normalized.id,
      label: m.label ?? normalized.label,
      role: m.role,
      effort: m.effort,
    }
  })
  if (fromConfig.length > 0) return fromConfig

  // 3) 为空 → custom_providers 全部模型
  return [...registry.values()]
}

interface CustomModelEntry {
  id: string       // provider/model
  label: string
  role?: string
  effort?: string
}

/**
 * custom_providers 的模型表，支持三种键：
 *   - 全称 provider/model（大小写不敏感）
 *   - 裸 model id（大小写不敏感）
 *   - label（大小写不敏感）
 * 模型 id 本身可能带 `/`（ZHIPU/GLM-5.3-Flash），所以不能简单按第一个 `/` 切。
 */
function buildCustomModelRegistry(
  full: MoaToolOptions['configFull'],
): Map<string, CustomModelEntry> {
  const out = new Map<string, CustomModelEntry>()
  for (const [provider, def] of Object.entries(full.custom_providers ?? {})) {
    const models = (def as any)?.models
    if (!Array.isArray(models)) continue
    for (const m of models) {
      const entry: CustomModelEntry = {
        id: `${provider}/${m.id}`,
        label: m.name ?? m.id,
      }
      out.set(entry.id.toLowerCase(), entry)
      out.set(String(m.id).toLowerCase(), entry)
      out.set(entry.label.toLowerCase(), entry)
      // 最后一段也做别名：glm-5.3-flash → miyuanai/ZHIPU/GLM-5.3-Flash
      const tail = String(m.id).split('/').pop()?.toLowerCase()
      if (tail) out.set(tail, entry)
    }
  }
  return out
}

function normalizeModelRef(raw: string, registry: Map<string, CustomModelEntry>): CustomModelEntry {
  const hit = registry.get(raw.trim().toLowerCase())
  if (hit) return hit
  // 不认识的 ref 原样返回，让 runMoa 报 model_not_found（错误信息里带原值）
  return { id: raw.trim(), label: raw.trim() }
}

/**
 * 系统级确认闸门用：扫 topic 里是否已经点名了 ≥2 个候选模型。
 * 只做大小写不敏感的子串匹配；宁可不认，也不要误认。
 */
export function detectExplicitModels(
  topic: string,
  candidates: Array<{ id: string; label: string }>,
): string[] {
  const hay = topic.toLowerCase()
  const hits = candidates.filter(c => {
    const id = c.id.toLowerCase()
    const label = c.label.toLowerCase()
    const tail = id.split('/').pop()
    return hay.includes(id) || hay.includes(label) || (!!tail && hay.includes(tail))
  })
  return [...new Set(hits.map(c => c.id))]
}
```

> `moa_list_models` 和 `moa_run` 必须使用同一份候选解析，避免「问的时候有、
> 跑的时候没有」。把 `resolveMoaCandidates` 抽成模块内纯函数即可。
>
> 实现时对 `moa.models` 再做一次可用性校验：`normalizeModelRef` 命中
> `custom_providers` 才算 available；未命中的放进 `unavailable`，
> `moa_list_models` 里明确提示，且不进入 `moa_run` 候选（否则会在
> `runMoa` 里才炸 `model_not_found`）。

#### `moa_run`

```ts
tool(
  'moa_run',
  [
    'Run MoA: spawn 2–5 independent Pi expert sessions on the same topic, each in an isolated directory.',
    'Each expert MUST write artifacts/report.md (plus report.html when useful).',
    'Returns each expert summary, absolute artifact paths, usage, and failures.',
    'Call ONLY after the user confirmed the model set. Do NOT read artifact bodies yourself.',
  ].join(' '),
  {
    models: z.array(z.string().min(1)).min(2).max(5)
      .describe('Pi model ids or labels confirmed by the user. Must be distinct.'),
    artifact_contract: z.string().optional()
      .describe('Required artifact structure/sections; default: report.md with conclusion/plan/tradeoffs/risks/steps.'),
    requirements: z.string().optional()
      .describe('Extra spec/constraints from the main agent. Do NOT include other experts’ conclusions.'),
    per_model_role: z.record(z.string()).optional()
      .describe('Optional per-model perspective hint, keyed by model id/label.'),
  },
  async (args, extra) => {
    const pending = opts.state.get(opts.sessionId)
    if (!pending) return fail('MoA 会话不存在或已过期，请让用户重新发送 /moa <需求>。')

    // 系统级确认闸门：用户显式点名 / --models，或已经过至少一轮用户回复。
    if (!pending.modelsConfirmed && pending.userTurns < 1) {
      return fail('请先让用户确认模型选择：调用 moa_list_models，再用 AskUserQuestion 让用户选。')
    }

    const resolved = resolveRequestedModels(args.models, opts, pending)
    if (typeof resolved === 'string') return fail(resolved)

    const runId = pending.runId
    const runRoot = path.join(pending.space.dir, '.octopus', 'moa', 'runs', runId)
    fs.mkdirSync(runRoot, { recursive: true })
    fs.writeFileSync(path.join(runRoot, 'topic.md'), pending.topic, 'utf-8')

    const result = await runMoa({
      runDir: runRoot,
      topic: pending.topic,
      artifactContract: args.artifact_contract ?? DEFAULT_CONTRACT,
      requirements: args.requirements,
      experts: resolved.map(r => ({
        model: r.id,
        label: r.label,
        role: args.per_model_role?.[r.id] ?? args.per_model_role?.[r.label] ?? r.role,
        effort: r.effort as any,
      })),
      timeoutMs: opts.config.timeout_seconds * 1000,
      maxSummaryChars: opts.config.max_summary_chars,
      customProviders: opts.configFull.custom_providers as any,
      signal: (extra as any)?.signal,
      onExpertEvent: () => {},
    })

    fs.writeFileSync(path.join(runRoot, 'manifest.json'), JSON.stringify({
      schema_version: 1,
      run_id: runId,
      space_dir: pending.space.dir,
      space_kind: pending.space.kind,
      space_fallback: pending.space.fallback,
      topic: pending.topic,
      created_at: new Date().toISOString(),
      config: { max_models: opts.config.max_models, timeout_seconds: opts.config.timeout_seconds },
      result,
    }, null, 2), 'utf-8')

    recordMoaLedger(result, opts)
    opts.state.complete(opts.sessionId, runId)
    try { await opts.onComplete?.(result) } catch { /* 展示行失败不挡工具结果 */ }

    return text({
      ...result,
      space_dir: pending.space.dir,
      space_kind: pending.space.kind,
      ...(pending.space.fallback ? { space_fallback: true } : {}),
    })
  },
)
```

`resolveRequestedModels`：

```ts
function resolveRequestedModels(requested: string[], opts: MoaToolOptions, pending: PendingMoa) {
  const candidates = resolveMoaCandidates(opts.config, opts.configFull)
  const allowed = new Set(candidates.map(c => c.id.toLowerCase()))
  const byKey = buildModelLookup(candidates)

  const picked: typeof candidates = []
  const seen = new Set<string>()
  for (const raw of requested) {
    const c = byKey.get(raw.trim().toLowerCase())
    if (!c || !allowed.has(c.id.toLowerCase())) {
      return `模型 "${raw}" 不在 MoA 候选里。可选：${candidates.map(x => x.label).join('、')}`
    }
    if (seen.has(c.id)) continue
    seen.add(c.id)
    picked.push(c)
  }

  const max = opts.config.max_models
  if (picked.length < 2) return `MoA 至少需要 2 个模型，当前 ${picked.length} 个。`
  if (picked.length > max) return `MoA 最多 ${max} 个模型，当前 ${picked.length} 个。`
  if (pending.count && picked.length !== pending.count) {
    return `用户指定了 ${pending.count} 个模型，当前选了 ${picked.length} 个。`
  }
  return picked
}

function buildModelLookup(candidates: Array<{ id: string; label: string; role?: string; effort?: string }>) {
  const map = new Map<string, (typeof candidates)[number]>()
  for (const c of candidates) {
    map.set(c.id.toLowerCase(), c)
    map.set(c.label.toLowerCase(), c)
    // 允许裸 model id；模型 id 本身带 `/` 时，同时注册全称与最后一段
    const bare = c.id.slice(c.id.indexOf('/') + 1).toLowerCase()
    map.set(bare, c)
    const tail = bare.split('/').pop()
    if (tail) map.set(tail, c)
  }
  return map
}
```

`DEFAULT_CONTRACT`：

```ts
const DEFAULT_CONTRACT =
  'artifacts/report.md 必须包含：结论 / 方案 / 关键权衡 / 风险 / 落地步骤。中文书写，结构清晰。'
```

#### `moa_cancel`

```ts
tool('moa_cancel', 'Cancel the pending MoA model-selection step for this session.', {}, async () => {
  opts.state.cancel(opts.sessionId)
  return text('已取消 MoA。')
})
```

### 5.2 `createMoaToolServer` 装配

```ts
export function createMoaToolServer(opts: MoaToolOptions) {
  return createSdkMcpServer({
    name: 'octopus-moa',
    version: '1.0.0',
    tools: [
      tool('moa_list_models', LIST_DESC, {}, async () => text(listModels(opts))),
      /* moa_run 见上 */,
      /* moa_cancel 见上 */,
    ],
  })
}
```

### 5.3 取消传播

`mcp-tools-bridge.ts` 当前 `toPiTool.execute(_toolCallId, args)` 丢掉了 Pi 的
`signal`。改成：

```ts
execute: async (_toolCallId: string, args: Record<string, unknown>, signal?: AbortSignal) => {
  const res: any = await def.handler(args ?? {}, { signal })
  ...
}
```

`moa_run` handler 从工具注册的 `(args, extra)` 拿 `extra.signal`，传给
`runMoa({ signal })`。Pi 自定义工具签名是 `(toolCallId, args, signal, onUpdate, ctx)`；
MCP bridge 的 handler 是 `(args, extra)`，所以桥接层要把 signal 放进 `extra`。

### 5.4 账本

```ts
function recordMoaLedger(result: MoaRunResult, opts: MoaToolOptions) {
  if (!opts.tokenUsageDao) return
  result.experts.forEach((e, i) => {
    const total = e.usage.input + e.usage.output + e.usage.cacheRead + e.usage.cacheWrite
    if (total <= 0) return
    recordLlmCall({
      id: `${result.run_id}:${e.index}:${i}`,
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
    }, opts.tokenUsageDao)
  })
}
```

> `turnIndex` / `callIndex` 的精确语义可按现有 chat 落账惯例调整；关键是
> `sourcePath='global_chat'`、`sessionId`、`model`、四类 token 正确。

---

## 6. providers：`runMoa`

### 6.1 目录

```
packages/providers/src/pi/moa/
├── prompt.ts
├── isolation-guard.ts
├── artifacts.ts
└── runner.ts
```

### 6.2 `prompt.ts`

```ts
export function buildExpertSystemPrompt(input: {
  dir: string
  artifactContract: string
  role?: string
}): string {
  return [
    '你是 Octopus MoA 的独立专家之一。你只负责从自己的模型视角，对给定需求给出完整、可执行的方案。',
    '',
    '硬性规则：',
    `1. 你的隔离工作目录是：${input.dir}`,
    '   你只能读写该目录内的文件。禁止读取该目录之外的任何内容——包括父目录、其他专家的目录、',
    '   历史 MoA 产物、~/.octopus、项目仓库、记忆、技能。read/ls 只允许相对路径或该目录内的绝对路径。',
    '2. 不要询问用户，不要请求澄清。需求里的不确定处按显式假设处理，并在产物中列出假设。',
    `3. 必须在 ${input.dir}/artifacts/ 下写产物：至少 report.md。`,
    '   如果需求涉及界面、可视化、原型，另写 report.html（单文件，可直接打开）。',
    '4. 产物要求：',
    input.artifactContract,
    '5. 最终回复只给 3–8 行摘要：核心结论、关键理由、主要风险、产物路径。不要把产物全文贴回。',
    input.role ? `\n你的视角：${input.role}` : '',
  ].filter(Boolean).join('\n')
}

export function buildExpertUserPrompt(input: { topic: string; requirements?: string }): string {
  return [
    '===REQUIREMENT START===',
    input.topic,
    '===REQUIREMENT END===',
    input.requirements ? `\n补充规格/约束：\n${input.requirements}` : '',
  ].filter(Boolean).join('\n')
}

export const MISSING_ARTIFACT_RETRY_PROMPT =
  '你没有在 artifacts/ 下写任何文件。现在必须写 artifacts/report.md（按既定产物要求），' +
  '写完只回复一句“已写入 + 路径”，不要解释原因。'
```

### 6.3 `isolation-guard.ts`

```ts
import path from 'path'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'

const BLOCKED_TOOLS = new Set(['bash', 'powershell'])

export function createMoaIsolationGuard(root: string): ExtensionFactory {
  const rootAbs = path.resolve(root)
  const inside = (p: string) => {
    const abs = path.resolve(rootAbs, p)
    return abs === rootAbs || abs.startsWith(rootAbs + path.sep)
  }

  return (pi) => {
    pi.on('tool_call', (event) => {
      const name = (event as any).toolName as string
      if (BLOCKED_TOOLS.has(name)) {
        return { block: true, reason: 'MoA isolation: shell tools are not allowed.' }
      }
      const input = (event as any).input ?? {}
      const p = input.path ?? input.file_path
      if (typeof p === 'string' && !inside(p)) {
        return {
          block: true,
          reason: `MoA isolation: "${p}" is outside your workspace (${rootAbs}).`,
        }
      }
      return undefined
    })
  }
}
```

> `grep` / `find` 不在工具白名单里，即使模型调用也拿不到工具；这条守卫是
> 第二道。`read`/`ls` 省略 path 时默认 cwd = root。

### 6.4 `artifacts.ts`

```ts
import fs from 'fs'
import path from 'path'

export interface ArtifactFile {
  path: string   // absolute
  bytes: number
}

export function scanArtifacts(dir: string): ArtifactFile[] {
  const root = path.join(dir, 'artifacts')
  if (!fs.existsSync(root)) return []
  const out: ArtifactFile[] = []

  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue
      const abs = path.join(d, ent.name)
      if (ent.isDirectory()) walk(abs)
      else if (ent.isFile()) {
        try { out.push({ path: abs, bytes: fs.statSync(abs).size }) } catch { /* race: skip */ }
      }
    }
  }
  walk(root)
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export interface UsageSum {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export function sumUsage(messages: any[]): UsageSum {
  const sum: UsageSum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const raw of messages) {
    const u = raw?.message?.usage ?? raw?.usage
    if (!u) continue
    sum.input += Number(u.input ?? u.input_tokens ?? 0) || 0
    sum.output += Number(u.output ?? u.output_tokens ?? 0) || 0
    sum.cacheRead += Number(u.cacheRead ?? u.cache_read_input_tokens ?? 0) || 0
    sum.cacheWrite += Number(u.cacheWrite ?? u.cache_creation_input_tokens ?? 0) || 0
  }
  return sum
}

export function slugifyModel(model: string): string {
  return model
    .replace(/^[^/]+\//, '')          // 去 provider 前缀
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 48) || 'model'
}
```

### 6.5 `runner.ts`

```ts
import fs from 'fs'
import path from 'path'
import { buildSessionEnv } from '../security'
import { createOctopusHooks } from '../extensions/octopus-hooks'
import { createSession, promptSession, disposeSession, abortSession } from '../pi-sdk-adapter'
import { resolveModel } from '../model-resolver'
import { effortToThinkingLevel } from '../provider'
import { createMoaIsolationGuard } from './isolation-guard'
import { scanArtifacts, sumUsage, slugifyModel } from './artifacts'
import { buildExpertSystemPrompt, buildExpertUserPrompt, MISSING_ARTIFACT_RETRY_PROMPT } from './prompt'

export interface MoaExpertSpec { model: string; label: string; role?: string; effort?: any }
export interface MoaRunOptions {
  runDir: string
  topic: string
  artifactContract: string
  requirements?: string
  experts: MoaExpertSpec[]
  timeoutMs: number
  maxSummaryChars: number
  customProviders?: Record<string, any>
  signal?: AbortSignal
  /** 可选进度回调（v1 工具层传 no-op；后续接作业坞 / SSE 用）。 */
  onExpertEvent?: (event: { expertIndex: number; model: string; phase: 'started' | 'completed' | 'failed' }) => void
}

export interface MoaExpertResult {
  index: number
  model: string
  label: string
  role: string | null
  status: 'completed' | 'failed' | 'timeout' | 'aborted' | 'artifact_missing'
  summary: string
  artifacts: string[]
  dir: string
  startedAt: string
  durationMs: number
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number }
  error?: string
}

export interface MoaRunResult {
  run_id: string
  run_dir: string
  ok: boolean
  experts: MoaExpertResult[]
  failed: Array<{ model: string; error: string }>
  path_list_markdown: string
}
```

`runOne` 关键实现：

```ts
async function runOne(spec: MoaExpertSpec, index: number, opts: MoaRunOptions): Promise<MoaExpertResult> {
  const dir = path.join(opts.runDir, `${String(index + 1).padStart(2, '0')}-${slugifyModel(spec.model)}`)
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true })

  const startedAt = new Date().toISOString()
  const t0 = Date.now()
  let session: any = null
  let aborted = false
  let timedOut = false

  try {
    const env = buildSessionEnv()
    injectCustomProviderEnv(env, opts.customProviders)

    const created = await createSession({
      cwd: dir,
      filteredEnv: env,
      systemPrompt: buildExpertSystemPrompt({
        dir,
        artifactContract: opts.artifactContract,
        role: spec.role,
      }),
      extensions: [createOctopusHooks(), createMoaIsolationGuard(dir)],
      tools: ['read', 'write', 'edit', 'ls'],
      skills: [],
      customProviders: opts.customProviders,
    })
    session = created.session

    const model = resolveModel(spec.model, created.modelRegistry as any)
    if (!model) throw new Error(`model_not_found: ${spec.model}`)

    const abort = () => { aborted = true; if (session) abortSession(session) }
    opts.signal?.addEventListener('abort', abort, { once: true })
    if (opts.signal?.aborted) abort()

    const timer = setTimeout(() => {
      timedOut = true
      if (session) abortSession(session)
    }, opts.timeoutMs)

    try {
      await promptSession(session, buildExpertUserPrompt({
        topic: opts.topic,
        requirements: opts.requirements,
      }), {
        model,
        thinkingLevel: effortToThinkingLevel(spec.effort),
      })
    } finally {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', abort)
    }

    let artifacts = scanArtifacts(dir)
    if (artifacts.length === 0) {
      await promptSession(session, MISSING_ARTIFACT_RETRY_PROMPT, { model })
      artifacts = scanArtifacts(dir)
    }

    const messages = (session as any).agent?.state?.messages ?? []
    const lastAssistant = [...messages].reverse().find((m: any) => m.role === 'assistant')
    const text = (lastAssistant?.content ?? [])
      .filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join('')
      .trim()

    const summary = (text || '(专家未返回文本摘要)').slice(0, opts.maxSummaryChars)
    const status = artifacts.length === 0 ? 'artifact_missing' : 'completed'

    return {
      index: index + 1,
      model: spec.model,
      label: spec.label,
      role: spec.role ?? null,
      status,
      summary,
      artifacts: artifacts.map(a => a.path),
      dir,
      startedAt,
      durationMs: Date.now() - t0,
      usage: sumUsage(messages),
    }
  } catch (err) {
    return {
      index: index + 1,
      model: spec.model,
      label: spec.label,
      role: spec.role ?? null,
      status: aborted ? 'aborted' : timedOut ? 'timeout' : 'failed',
      summary: '',
      artifacts: [],
      dir,
      startedAt,
      durationMs: Date.now() - t0,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    if (session) disposeSession(session)
  }
}
```

`runMoa`：

```ts
export async function runMoa(opts: MoaRunOptions): Promise<MoaRunResult> {
  const results = await Promise.all(opts.experts.map((e, i) => runOne(e, i, opts)))
  const failed = results
    .filter(r => r.status !== 'completed')
    .map(r => ({ model: r.model, error: r.error ?? r.status }))

  const pathList = results.map(r => {
    const paths = r.artifacts.length > 0 ? r.artifacts : ['(无产物)']
    return `- ${r.label} (${r.model}):\n${paths.map(p => `  - ${p}`).join('\n')}`
  }).join('\n')

  return {
    run_id: path.basename(opts.runDir),
    run_dir: opts.runDir,
    ok: failed.length === 0,
    experts: results,
    failed,
    path_list_markdown: pathList,
  }
}
```

`injectCustomProviderEnv`：

```ts
function injectCustomProviderEnv(env: Record<string, string>, customProviders?: Record<string, any>) {
  if (!customProviders) return
  for (const [name, cfg] of Object.entries(customProviders)) {
    const key = cfg?.env_key ?? `${name.toUpperCase()}_API_KEY`
    const val = process.env[key]
    if (val) env[key] = val
  }
}
```

> 这一步不能省：`buildSessionEnv()` 只放行 ANTHROPIC_/OPENAI_/DASHSCOPE_ 等前缀，
> `MIYUANAI_API_KEY` 不在白名单里；不注入的话 `registerProvidersFromEnv` 会
> 跳过 custom provider，专家直接 `model_not_found`。

### 6.6 `packages/providers/src/index.ts`

```ts
export { runMoa } from './pi/moa/runner'
export { createMoaIsolationGuard } from './pi/moa/isolation-guard'
export type { MoaRunOptions, MoaRunResult, MoaExpertSpec, MoaExpertResult } from './pi/moa/runner'
```

`effortToThinkingLevel` 已在 `provider.ts` export；如果觉得从 runner 引 provider 有
循环依赖风险，可以把它抽到 `pi/effort.ts`，两处共用。

---

## 7. chat-routes 接线（逐段）

文件：`packages/server/src/routes/agent/chat-routes.ts`

### 7.1 imports

```ts
import { loadModelAliasConfig } from '@octopus/shared'
import { parseMoaCommand } from '../../services/chat/moa-command'
import { moaState } from '../../services/chat/moa-session-state'
import { resolveMoaSpaceDir } from '../../services/chat/moa-space'
import { createMoaToolServer, resolveMoaCandidates, detectExplicitModels } from '../../services/chat/moa-tools'
import { mergeServerSlashCommands } from '../../services/chat/slash-commands'
```

### 7.2 命令解析（`userContent` 之后）

现有代码在 `const userContent = itemDelivery?.content ?? body.message!` 之后继续。
插入：

```ts
const modelConfig = (() => {
  try { return loadModelAliasConfig() } catch { return { custom_providers: {} } as any }
})()
const moaConfig = modelConfig.moa ?? {
  max_models: 5,
  default_count: 3,
  timeout_seconds: 900,
  artifact_required: true,
  max_summary_chars: 1200,
  models: [],
  presets: [],
}

const moaCmd = !body.wake && !body.ephemeral ? parseMoaCommand(userContent) : null

// /moa cancel：本地处理，不调模型
if (moaCmd?.cancel) {
  moaState.cancel(id)
  // 直接落一条 system 行 + 结束本轮；实现方式与 planCancel 类似
}

const pendingMoa = moaState.get(id)
const moaActive = !!(moaCmd && moaCmd.topic) || (!moaCmd && !!pendingMoa)

// 续轮：用户又说了一句话（系统级确认闸门用）
if (!moaCmd && pendingMoa) moaState.noteUserTurn(id)

const providerContent = moaCmd?.topic ? moaCmd.topic : userContent
```

`/moa` 空正文：

```ts
if (moaCmd && !moaCmd.topic && !moaCmd.cancel) {
  // 落系统行「用法：/moa <需求> [--models=a,b] [--count=N]」，结束本轮
}
```

首次 `/moa` 建状态：

```ts
if (moaCmd?.topic) {
  const space = resolveMoaSpaceDir({
    db: sessionDao.getDb(),
    session,
    thread,
  })

  // 系统级确认闸门：--models ≥2，或 topic 里点名 ≥2 个候选模型
  const candidates = resolveMoaCandidates(moaConfig, modelConfig)
  const explicit = detectExplicitModels(moaCmd.topic, candidates)
  const modelsConfirmed = (moaCmd.models?.length ?? 0) >= 2 || explicit.length >= 2

  const runId = newRunId(moaCmd.topic)
  moaState.begin({
    sessionId: id,
    topic: moaCmd.topic,
    runId,
    space,
    models: moaCmd.models,
    count: moaCmd.count,
    modelsConfirmed,
    userTurns: 0,
  })
}
```

### 7.3 reminder

在现有 `turnReminder` 组装处追加 `moaReminder`：

```ts
const activeMoa = moaState.get(id)
const moaReminder = moaActive && activeMoa
  ? buildMoaReminder(activeMoa, moaConfig, /* isFirstTurn */ !!moaCmd?.topic)
  : null

const turnReminder = [
  roleCard,
  mentionReminder,
  playbookReminder?.text,
  cabinReminder,
  itemReminder,
  planModeReminder,
  planCancelReminder,
  moaReminder,
].filter(Boolean).join('\n\n')
```

`buildMoaReminder` 放 `moa-command.ts` 或 `moa-tools.ts`：

```ts
function buildMoaReminder(pending: PendingMoa, config: MoaConfig, firstTurn: boolean) {
  return [
    'MoA 模式（本轮由 /moa 触发）',
    `- 原始需求：${pending.topic.slice(0, 2000)}`,
    '- 可用模型：先调用 moa_list_models 获取候选与预设组合。',
    '- 模型数量：2–' + config.max_models + ' 个；用户已点名就用点名的；没有点名时：',
    '  1) 调用 moa_list_models；',
    '  2) 用 AskUserQuestion 给用户选（选项用预设组合，用户可选 Other 自定义）；',
    '  3) 得到用户确认后再调用 moa_run。',
    '- 系统闸门：模型确认是系统行为；modelsConfirmed=false 且用户还没答过时，moa_run 会被拒绝。',
    pending.models?.length ? `- 用户已在命令里指定模型：${pending.models.join('、')}；确认可用后直接 moa_run。` : '',
    '- 调用 moa_run 时：',
    '  · models 只用用户确认过的模型；',
    '  · artifact_contract 由你根据需求写清产物结构（默认 report.md；涉及界面/原型时要求 report.html）；',
    '  · requirements 只写补充规格/约束，不要把别的模型结论或你自己的结论塞进去。',
    '- 汇总纪律：',
    '  · 不要读取任何产物全文，不要用文件工具打开 artifacts/；',
    '  · 只依据 moa_run 返回的 summary 和 artifacts 路径；',
    '  · 对比要指出共识、分歧、独有洞察、风险，不要揉成温吞的平均答案；',
    '  · 最终回复必须逐条列出每个模型的全部产物完整绝对路径（原样复制 path_list_markdown 或 experts[].artifacts）；',
    '  · 有模型失败就照实说明，不要隐藏。',
    '- 用户取消时调用 moa_cancel，并简短确认。',
    firstTurn ? '' : '- 这是用户对模型选择的回答；解析后直接 moa_run，不要重复提问。',
  ].filter(Boolean).join('\n')
}
```

### 7.4 providerMessage

```ts
const providerMessage = buildProviderMessage(providerContent, {
  provider: session.provider,
  handoffPreamble,
  reminder: turnReminder,
})
```

注意：`providerContent` 在首次 `/moa` 时是 topic，不是 `/moa ...`；续轮是用户
原话（模型选择答案）。

### 7.5 注册工具（`streamSSE` 内）

在 `insertPlanRow` / `emitPlanRow` 定义之后、`turnMcpServers` 计算处：

```ts
const activeMoa = moaState.get(id)
const moaServer = activeMoa
  ? createMoaToolServer({
      sessionId: id,
      org,
      state: moaState,
      config: moaConfig,
      configFull: modelConfig,
      space: activeMoa.space,
      tokenUsageDao,
      onComplete: async (result) => {
        const row = insertPlanRow('system', formatMoaRow(result), {
          displayType: 'moa_run',
          moa: result,
        })
        await emitPlanRow(row)
      },
    })
  : null

const turnMcpServers = {
  ...(mcpServers ?? {}),
  ...(compactPlanToolServer ? { 'octopus-compact-plan': compactPlanToolServer } : {}),
  ...(moaServer ? { 'octopus-moa': moaServer } : {}),
}
```

> `PendingMoa` 现在直接存完整的 `MoaSpaceResolution`（`dir + kind + fallback`），
> 这里只做透传，不再猜 kind。

### 7.6 slash commands

`packages/server/src/services/chat/slash-commands.ts`：

```ts
export const SERVER_SLASH_COMMANDS = ['moa'] as const

export function mergeServerSlashCommands(commands: readonly string[]): string[] {
  return [...new Set([...commands, ...SERVER_SLASH_COMMANDS])]
}
```

`chat-routes.ts` 和 `main-agent-route.ts` 的 `case 'slash_commands'`：

```ts
const merged = mergeServerSlashCommands(chunk.commands)
rememberSlashCommands(sessionId, merged)
await stream.writeSSE({ event: 'slash_commands', data: JSON.stringify({ sessionId, commands: merged }) })
```

### 7.7 系统行

```ts
function formatMoaRow(result: MoaRunResult): string {
  const ok = result.experts.filter(e => e.status === 'completed').length
  const lines = [`✸ MoA 完成 · ${ok}/${result.experts.length} 个模型 · run ${result.run_id}`]
  for (const e of result.experts) {
    lines.push(`- ${e.label} (${e.model}) · ${Math.round(e.durationMs / 1000)}s · ${e.artifacts.length} 个产物`)
    for (const p of e.artifacts) lines.push(`  ${p}`)
    if (e.status !== 'completed') lines.push(`  状态：${e.status}${e.error ? ` · ${e.error}` : ''}`)
  }
  return lines.join('\n')
}
```

SSE 复用 `plan_message`，前端现有 system 行渲染即可；以后要卡片再加组件。

---

## 8. web

`packages/web-app/components/agent/chat/SlashCommandAutocomplete.tsx`：

```ts
export const COMMAND_DESCRIPTIONS: Record<string, string> = {
  // ...
  moa: '多模型独立作答并汇总对比',
}
```

- `FALLBACK_SLASH_COMMANDS` 自动包含 `moa`。
- 服务端合并 `SERVER_SLASH_COMMANDS` 后，CLI init 之后也不会把它冲掉。
- v1 不需要新组件；`displayType='moa_run'` 先按 system 文本渲染。

---

## 9. 错误码 / 状态

| 状态 | 含义 | 是否继续其它专家 |
|---|---|---|
| `completed` | 有正文摘要 + 至少一个产物 | — |
| `artifact_missing` | 有摘要但重试后仍无产物 | 是 |
| `failed` | 创建会话 / 模型解析 / prompt 抛错 | 是 |
| `timeout` | 超过 `timeout_seconds` | 是 |
| `aborted` | 用户停止 | 是（其余也 abort） |
| `model_not_found` | 模型未注册（通常在 `failed.error`） | 是 |
| `auth_missing` | custom provider env 缺失 | 是 |

工具层错误（isError=true）：

- pending 不存在 / 过期 → 「请重新 /moa」。
- 模型不在候选 / 数量不在 2–max / 与 `--count` 不一致。
- 空间目录完全不可写（连 agent 目录都失败）。

---

## 10. 测试

### 10.1 shared

`packages/shared/src/__tests__/moa-config.test.ts`

- 空 yaml → 默认 `max_models=5, default_count=3`。
- `max_models=6` → zod 失败。
- `presets` 里 1 个模型 → 失败；6 个 → 失败。
- `models` 省略 → `[]`。

### 10.2 providers

`packages/providers/src/__tests__/pi/moa-isolation-guard.test.ts`

- root 内相对路径放行。
- root 内绝对路径放行。
- `../other/file` block。
- `/etc/passwd` block。
- `bash` / `powershell` block。
- 非 path 工具（如 write 的 content）不受影响。

`packages/providers/src/__tests__/pi/moa-artifacts.test.ts`

- 递归扫描 `artifacts/`。
- 隐藏文件跳过。
- 空目录 → `[]`。
- `slugifyModel('miyuanai/ZHIPU/GLM-5.3-Flash')` → `zhipu-glm-5.3-flash`。

`runner` 的单测建议注入 fake `createSession` / `promptSession`：
把 `runner.ts` 里的依赖做成可选参数（`deps?: { createSession, promptSession, ... }`），
生产不传，测试传 fake。断言：
- 两个专家并行、目录互不相同。
- 一个抛错不影响另一个。
- 无产物时重试一次。
- usage 汇总正确。

### 10.3 server

`packages/server/src/__tests__/moa-command.test.ts`

- `/moa 需求` → topic。
- `/moa --models=a,b 需求` → models。
- `/moa --count=2 需求` → count。
- `/moa cancel` → cancel。
- `/moa` → topic 空。
- 尾部 `<system-reminder>` 被剥离。
- `/moax` 不匹配。

`packages/server/src/__tests__/moa-session-state.test.ts`

- begin/get/complete/cancel。
- TTL 过期。
- complete 的 runId 不匹配不清。

`packages/server/src/__tests__/moa-space.test.ts`

- cabin 优先。
- task 次之。
- workspace。
- cwd。
- 不可写回退 agent。

`packages/server/src/__tests__/moa-tools.test.ts`（fake `runMoa`）

- 模型候选解析：id / label / 裸 id / 带 `/` 的 id（`ZHIPU/GLM-5.3-Flash`）。
- 数量 <2 / >max / 与 count 不符 → isError。
- **系统闸门**：`modelsConfirmed=false && userTurns=0` → isError，不调用 runMoa；
  `userTurns=1` 或 `modelsConfirmed=true` → 放行。
- `detectExplicitModels`：topic 里点名 2 个候选 → 返回 2 个；点名 1 个 → 1 个。
- 成功 → runDir 创建、topic.md/manifest.json 写入、state.complete、onComplete 调用。
- 账本：每个有 usage 的专家一行（fake tokenUsageDao）。

### 10.4 web

`slash-command-list.test.ts`：

- `COMMAND_DESCRIPTIONS.moa` 存在。
- 服务端 merged 列表（或 fallback）里出现 `moa`。

---

## 11. 真机验收

1. **自由对话**：`/moa 设计离线优先笔记同步` → AskUserQuestion → 选 3 个 →
   3 个目录、3 个 report.md、回复 3 条绝对路径。
2. **显式指定**：`/moa --models=miyuanai/qwen3.8-flash,miyuanai/ZHIPU/GLM-5.3-Flash 需求`
   → 不提问、2 个专家。
3. **作战舱**：舱主会话 `/moa` → 目录在 `cabin.path/.octopus/moa/runs/...`；
   `rm -rf` 舱目录后 MoA 产物一起消失。
4. **任务线程**：任务主对话 `/moa` → 目录在 `~/.octopus/tasks/{id}/.octopus/moa/runs/...`；
   不写任务 workspace。
5. **隔离**：让专家尝试读 `~/.octopus/models.yaml` / `../02-...` / `/etc/passwd`
   → 全部被 block，摘要里会出现 guard 的 reason；产物仍正常。
6. **失败**：把其中一个模型 id 改成不存在的（临时）→ 该专家 `failed`，其余完成；
   回复明确列出失败模型。
7. **无产物**：把 artifact_contract 改成「只回复文本，不要写文件」→ 专家重试后
   仍无产物 → `artifact_missing`，不被当成成功。
8. **停止**：run 进行中按停止 → 所有子会话 abort；系统行标中断；无残留。
9. **账本**：tok/¥ 角标包含 3 个专家的用量；`llm_calls` 有 3 行。
10. **模型清单**：设置页模型列表能看到 Qwen3.8 Flash / GLM-5.3 Flash；连通性测试成功。

---

## 12. 风险 / 注意

- **不要**把 `MIYUANAI_API_KEY` 写进 `models.yaml` 或仓库；只写 `env_key`。
- dev server 启动环境需要有 `MIYUANAI_API_KEY`，否则 `/api/system/models/test`
  和 Pi 会话都会报 `auth_missing`。当前本机 shell 非交互时没有该变量，key 在
  `~/.zshrc`；启动服务时确保已 export。
- `ZHIPU/GLM-5.3-Flash` 的 id 带 `/`；`resolveModel` 只按第一个 `/` 切 provider，
  所以 `moa.models` 用 `miyuanai/ZHIPU/GLM-5.3-Flash`。
- `.octopus/moa/` 会出现在发起目录里；工作区/舱的 `.octopus/` 通常已被忽略，
  普通项目仓库建议加 `.gitignore`。
- 长时间工具调用（5–15 分钟）依赖 SSE heartbeat；公司代理若断长连接，后续再做
  异步 run（先返回 run_id）。
- 主 Agent 仍能 `read` 产物路径；v1 靠提示词约束，不额外封锁。

---

## 13. 检查单（2026-12-06 完成）

- [x] shared schema + 默认值 + 单测（7）
- [x] models.yaml 加两个模型 + `moa` 段
- [x] `/api/system/models/available` 能看到两个新模型（contextWindow 1048576）
- [x] providers: guard + artifacts + prompt + runner + 单测（24）
- [x] server: command + state + space + tools + 单测（31）+ 路由（6）
- [x] chat-routes 接线（所有会话）
- [x] slash_commands 合并 + web 菜单（4）
- [x] 自由对话真机跑通（两个新模型各出一份 report.md）
- [x] 停止按钮中断（两个专家 aborted，manifest + 系统行都落盘）
- [x] 账本对账（每个专家一行 `source_path=global_chat`）
- [x] 文档收口

---

## 14. 真机验收记录（2026-12-06）

环境：macOS，dev server `PORT=3001`（启动 shell 已 export `MIYUANAI_API_KEY`），
`~/.octopus/models.yaml` 含三个候选模型。

### 14.1 自由对话 · 成功路径

请求（真 `/api/agent/sessions/:id/chat`，provider=pi，主 Agent=deepseek-v4-flash）：

```
/moa --models=miyuanai/qwen3.8-flash,miyuanai/ZHIPU/GLM-5.3-Flash 设计离线优先笔记应用的同步冲突解决策略…
```

结果：

| 专家 | 状态 | 耗时 | 产物 |
|---|---|---|---|
| Qwen3.8 Flash | completed | 36.5s | `…/01-qwen3.8-flash/artifacts/report.md`（2939 B） |
| GLM-5.3 Flash | completed | 18.5s | `…/02-zhipu-glm-5.3-flash/artifacts/report.md`（3242 B） |

- 主 Agent 先 `moa_list_models`，再 `moa_run`，模型参数与用户 `--models` 完全一致。
- 两个专家目录互不可见；每个目录只有 `.moa-expert.json` + `artifacts/`。
- `manifest.json`：`space_kind=workspace`、`space_fallback=false`。
- 系统行 `displayType=moa_run` 逐条列出两个产物的绝对路径。
- 主 Agent 最终回复：共识 / 分歧 / 独有洞察 / 风险矩阵 / 综合建议 + 两条绝对路径。
- 账本：两条 `source_path=global_chat` 行，模型与 token 正确
  （Qwen 6316/3354/2048，GLM 3835/909/0）。

实测样例（本机）：

```
/Users/xzf/moa-acceptance-1796538551/.octopus/moa/runs/20261206-142914-38f2df/
├── 01-qwen3.8-flash/artifacts/report.md
├── 02-zhipu-glm-5.3-flash/artifacts/report.md
├── manifest.json
└── topic.md
```

### 14.2 停止按钮 · 中断路径

`moa_run` 开始 5–6 秒后 POST `/sessions/:id/stop`：

- 两个专家都在 5.5s 处 `aborted`，`.moa-expert.json` 与 `manifest.json` 仍落盘；
- 系统行 `✸ MoA 已中断 · 0/2 …`，逐条标注 `状态：aborted · Operation aborted`；
- SSE 以 `done{aborted:true}` 收尾；
- 无专家在停止后继续写产物 / 继续跑（首轮验收曾发现 createSession 窗口内漏 abort，
  已修复为「先挂监听、拿到 session 后补 abort + prompt 与 stop 信号 race」）。

### 14.3 隔离

- 单测覆盖：root 内放行、`../` 与绝对路径 block、`bash`/`powershell` block；
- 专家工具白名单只有 `read/write/edit/ls`，`skills: []`，`noContextFiles: true`；
- 真实专家目录中除自己产物外无任何外部文件副本。

### 14.4 会话形态（均已真机跑通）

- **自由对话**：14.1 已跑通（`space_kind=workspace`，发起目录被注册成工作区）。
- **作战舱**：把一条会话的 `cabin_id` 指向真实舱行后 `/moa` →
  `manifest.space_kind=cabin`，run 目录在 `cabin.path/.octopus/moa/runs/…`；
  Qwen 本次还额外写了 `report.html`（2 个产物），系统行逐条列出。
- **任务线程**：临时建一条 draft 任务并绑定会话后 `/moa` →
  `manifest.space_kind=task`，run 目录在 `~/.octopus/tasks/{id}/.octopus/moa/runs/…`，
  不写任务 workspace；验收后临时任务已清理。
- 单测另外覆盖优先级：cabin → task → workspace → cwd → agent，以及不可写回退。

### 14.5 失败路径

- 未知模型 / 数量 <2 / >max / 与 `--count` 不符：`moa_run` 返回 isError，不启动专家；
- 未确认就调用：系统闸门 isError（单测覆盖 `modelsConfirmed=false && userTurns=0`）；
- 单个专家失败：`failed` 数组 + 其余继续（runner 单测）；
- 无产物：重试一次后 `artifact_missing`（runner 单测）；
- 发起空间不可写：回退 agent 目录并标 `space_fallback`（space 单测）。
