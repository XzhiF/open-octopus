import type Database from "better-sqlite3"
import { getSubagentMessages } from '@octopus/providers'
import type { MoaExpertEvent, SubagentEvent, SubagentLogBlock } from '@octopus/providers'
import { pricePreviewSql } from '../../db/price-sql'
import { SubagentRunDAO, type SubagentRunRow, type SubagentRunSummaryRow } from '../../db/dao'

/** 单个日志块 / 一次运行的存储上限 —— transcript 可能极长，作业坞只要「看得到」。 */
const MAX_BLOCK_CHARS = 20_000
const MAX_STEPS = 400

export interface SubagentArtifact {
  path: string
  bytes?: number
}

export type SubagentRunView = Omit<SubagentRunSummaryRow, 'artifacts'> & {
  /** 产物清单（MoA 专家；原生子代理为空数组）。 */
  artifacts: SubagentArtifact[]
  steps?: SubagentLogBlock[]
  /**
   * 读时派生、**不落库**（与主 chat 同构：账本存 token，费用查询时按价表算）。
   * 子代理只有一个模型时 = 全部 token × 该模型单价；null = 无用量或未定价。
   */
  cost_usd: number | null
  /** 1 = 模型已配价；0 = 未定价（formatCost 会渲染成「—」）。 */
  cost_complete: number
}

interface SubagentRunContext {
  /** 会话 cwd（task-thread 用 effectiveCwd）—— transcript 目录的定位依据。 */
  cwd?: string
}

function clampBlock(block: SubagentLogBlock): SubagentLogBlock {
  if (block.content && block.content.length > MAX_BLOCK_CHARS) {
    return { ...block, content: `${block.content.slice(0, MAX_BLOCK_CHARS)}\n…（已截断）` }
  }
  return block
}

function parseSteps(raw: string | null | undefined): SubagentLogBlock[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as SubagentLogBlock[]) : []
  } catch {
    return []
  }
}

/**
 * 追加日志块，并把**相邻同类**的 thinking / text 合并成一段。
 *
 * pi 侧观察者按 250ms / 160 字攒批吐块（每批只是一小截增量），不合并的话同一段
 * 思考/正文会被切成几十块：详情窗渲染成一串「片段」，400 步上限也很快被吃光。
 * 工具块天然把它们隔开，所以只会合并真正连续的同段文本。
 */
function appendBlocks(steps: SubagentLogBlock[], incoming: SubagentLogBlock[]): SubagentLogBlock[] {
  const out = [...steps]
  for (const raw of incoming) {
    const block = clampBlock(raw)
    const last = out[out.length - 1]
    const mergeable = last != null
      && (block.kind === 'thinking' || block.kind === 'text')
      && last.kind === block.kind
    if (mergeable) {
      out[out.length - 1] = { ...last, text: `${last.text ?? ''}${block.text ?? ''}` }
    } else {
      out.push(block)
    }
  }
  return out
}

function parseArtifacts(raw: string | null | undefined): SubagentArtifact[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((a): a is { path: string; bytes?: number } => !!a && typeof a.path === 'string')
      .map((a) => ({ path: a.path, ...(typeof a.bytes === 'number' ? { bytes: a.bytes } : {}) }))
  } catch {
    return []
  }
}

/**
 * 费用读时派生（不入库）：与主 chat 账本**同一张价表、同一段 SQL** ——
 * `billing_price_config` 窗口匹配 + `pricePreviewSql`（price-sql 的公式零复制）。
 * 无用量（运行中尚未回填）→ null，避免先闪一个假的 ¥0；模型没配价 → null。
 * 聚合 token 用一个时间点（结束/开始）匹配价窗：单次子代理作业跨价窗改价极罕见。
 */
function parseEpoch(iso: string | null | undefined): number {
  if (!iso) return Date.now()
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : Date.now()
}

function sumTranscriptUsage(messages: unknown[]): {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  model?: string
} {
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheCreationTokens = 0
  let model: string | undefined
  for (const raw of messages) {
    const msg = (raw as { message?: { usage?: Record<string, unknown>; model?: string } }).message
    const usage = msg?.usage
    if (!usage) continue
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    inputTokens += num(usage.input_tokens)
    outputTokens += num(usage.output_tokens)
    cacheReadTokens += num(usage.cache_read_input_tokens)
    cacheCreationTokens += num(usage.cache_creation_input_tokens)
    if (typeof msg?.model === 'string' && msg.model) model = msg.model
  }
  return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, model }
}

/**
 * 子代理运行记录服务（2026-11-04 作业坞「子代理」）。
 *
 * - 实时数据：chat 路由消费 provider 的 `subagent` chunk，逐事件 upsert；
 * - 历史数据：DB 行（刷新 / 重开 / 服务重启后仍在）；
 * - 单代理 token：真机验证 SDK 的 `task_progress.usage.total_tokens` 在代理
 *   端点恒为 0，权威来源是子代理 transcript（`subagents/agent-<id>.jsonl`）
 *   的逐条 usage —— 这里在读取时按需汇总回填。
 */
export class SubagentRunService {
  private db: Database.Database
  private dao: SubagentRunDAO
  /** 同一子代理的 transcript 汇总节流（读取轮询 2s 一次，不必每次读盘）。 */
  private lastRefreshAt = new Map<string, number>()
  /** transcript 连续读空/读零的次数 —— 已结束的行读不到就放弃，别一直读盘。 */
  private usageMisses = new Map<string, number>()
  /** 完成后的延迟对账定时器。 */
  private reconcileTimers = new Map<string, ReturnType<typeof setTimeout>[]>()

  constructor(db: Database.Database) {
    this.db = db
    this.dao = new SubagentRunDAO(db)
    // 进程重启后，上一进程里在跑的子代理不可能再收口：把孤儿行标成 aborted，
    // 否则右栏 / 运行卡会永远显示「运行中」。MoA 专家与原生子代理同理。
    try {
      db.prepare(`
        UPDATE subagent_runs
           SET status = 'aborted',
               ended_at = COALESCE(ended_at, ?),
               summary = COALESCE(summary, '（服务重启，运行已中止）')
         WHERE status = 'running'
      `).run(new Date().toISOString())
    } catch {
      // 老库 / 测试库缺表 —— 启动清理不是关键路径
    }
  }

  /**
   * 行上的聚合 token → USD 费用（展示值，不落库）。
   * 走 price-sql 的试算 SQL：价表窗口、币种折算与账本视图是同一套公式。
   */
  private deriveCost(row: SubagentRunSummaryRow): { cost_usd: number | null; cost_complete: number } {
    const total = row.input_tokens + row.output_tokens + row.cache_read_tokens + row.cache_creation_tokens
    if (total <= 0 || !row.model) return { cost_usd: null, cost_complete: 0 }
    try {
      const priced = this.db.prepare(pricePreviewSql()).get({
        model: row.model,
        timestamp: parseEpoch(row.ended_at ?? row.started_at),
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        cacheCreationTokens: row.cache_creation_tokens,
        cacheReadTokens: row.cache_read_tokens,
      }) as { cost_usd: number | null } | undefined
      const cost = priced?.cost_usd ?? null
      return { cost_usd: cost, cost_complete: cost == null ? 0 : 1 }
    } catch {
      // 价表不可用（老库/测试库缺表）→ 按未定价处理，不影响作业记录本身。
      return { cost_usd: null, cost_complete: 0 }
    }
  }

  applyEvent(sessionId: string, event: SubagentEvent, ctx: SubagentRunContext = {}): void {
    const now = new Date().toISOString()
    switch (event.phase) {
      case 'started': {
        this.dao.upsert({
          id: event.id,
          session_id: sessionId,
          parent_tool_use_id: event.parentToolUseId ?? null,
          agent_type: event.agentType ?? null,
          description: event.description ?? null,
          prompt: event.prompt ?? null,
          status: 'running',
          started_at: now,
          model: event.model ?? null,
          cwd: ctx.cwd ?? null,
          sdk_session_id: event.sdkSessionId ?? null,
        })
        break
      }
      case 'progress': {
        this.dao.upsert({
          id: event.id,
          session_id: sessionId,
          started_at: now,
          description: event.description ?? null,
          status: 'running',
          tool_uses: event.toolUses,
          duration_ms: event.durationMs ?? null,
          // 运行中的实时 token（2026-12-08 用户要）：子代理每轮 message_end 都
          // 把累计用量随 progress 推上来，卡片就能边跑边看，不用等结束。
          ...(event.usage
            ? {
                input_tokens: event.usage.input ?? 0,
                output_tokens: event.usage.output ?? 0,
                cache_read_tokens: event.usage.cacheRead ?? 0,
                cache_creation_tokens: event.usage.cacheWrite ?? 0,
              }
            : {}),
          model: event.model ?? null,
          cwd: ctx.cwd ?? null,
          sdk_session_id: event.sdkSessionId ?? null,
        })
        break
      }
      case 'log': {
        const existing = this.dao.findById(event.id)
        const steps = parseSteps(existing?.steps)
        if (!event.blocks || event.blocks.length === 0) return
        const merged = appendBlocks(steps, event.blocks)
        const capped = merged.length > MAX_STEPS ? merged.slice(merged.length - MAX_STEPS) : merged
        this.dao.upsert({
          id: event.id,
          session_id: sessionId,
          started_at: existing?.started_at ?? now,
          status: existing?.status === 'running' || !existing ? 'running' : existing.status,
          steps: JSON.stringify(capped),
          step_count: capped.length,
          model: event.model ?? null,
          cwd: ctx.cwd ?? null,
          sdk_session_id: event.sdkSessionId ?? null,
        })
        break
      }
      case 'completed': {
        this.dao.upsert({
          id: event.id,
          session_id: sessionId,
          started_at: now,
          status: event.status ?? 'completed',
          ended_at: now,
          summary: event.summary ?? null,
          model: event.model ?? null,
          tool_uses: event.toolUses,
          duration_ms: event.durationMs ?? null,
          cwd: ctx.cwd ?? null,
          sdk_session_id: event.sdkSessionId ?? null,
          // 2026-12-08 P2：pi 侧子代理的 token 现在由 `completed` 事件自带
          // （provider 用 `sumUsage()` 汇总子会话 messages，与 MoA 同一函数）。
          ...(event.usage ? {
            input_tokens: event.usage.input,
            output_tokens: event.usage.output,
            cache_read_tokens: event.usage.cacheRead,
            cache_creation_tokens: event.usage.cacheWrite,
          } : {}),
          ...(event.artifacts ? { artifacts: JSON.stringify(event.artifacts) } : {}),
        })
        // 事件带了真实用量就不必再读 transcript（pi 侧没有 `subagents/*.jsonl`，
        // 读也是空；反过来会用 0 覆盖掉刚写进去的真值）。
        if (!event.usage) {
          void this.refreshUsage(event.id, true)
          this.scheduleReconcile(event.id)
        }
        break
      }
    }
  }

  /**
   * MoA 专家事件 → 与原生子代理同一张 `subagent_runs` 表。
   *
   * id 用 `moa:<runId>:<index>`（稳定、可读）；`agent_type='moa'` 让右栏分组 /
   * 详情窗 / 活动日志直接复用子代理那套，不需要第二套观测面。
   * token 来自专家事件本身（Pi 会话实测），不读 transcript，所以 sdk_session_id
   * 恒为 null —— `refreshUsage` 会跳过。
   */
  applyMoaEvent(
    sessionId: string,
    runId: string,
    event: MoaExpertEvent,
    ctx: SubagentRunContext = {},
  ): void {
    const id = `moa:${runId}:${event.expertIndex}`
    const now = new Date().toISOString()
    const existing = this.dao.findById(id)
    switch (event.phase) {
      case 'started': {
        this.dao.upsert({
          id,
          session_id: sessionId,
          agent_type: 'moa',
          description: event.label,
          prompt: event.prompt ?? null,
          status: 'running',
          started_at: now,
          model: event.model,
          cwd: event.dir ?? ctx.cwd ?? null,
        })
        break
      }
      case 'progress': {
        this.dao.upsert({
          id,
          session_id: sessionId,
          started_at: existing?.started_at ?? now,
          status: 'running',
          tool_uses: event.toolUses,
          duration_ms: event.durationMs ?? null,
          model: event.model,
          ...(existing?.cwd ? { cwd: existing.cwd } : {}),
        })
        break
      }
      case 'log': {
        const steps = parseSteps(existing?.steps)
        if (!event.blocks || event.blocks.length === 0) return
        const merged = appendBlocks(steps, event.blocks)
        const capped = merged.length > MAX_STEPS ? merged.slice(merged.length - MAX_STEPS) : merged
        this.dao.upsert({
          id,
          session_id: sessionId,
          started_at: existing?.started_at ?? now,
          status: existing?.status === 'running' || !existing ? 'running' : existing.status,
          steps: JSON.stringify(capped),
          step_count: capped.length,
          model: event.model,
          ...(existing?.cwd ? { cwd: existing.cwd } : {}),
        })
        break
      }
      case 'usage': {
        this.dao.upsert({
          id,
          session_id: sessionId,
          started_at: existing?.started_at ?? now,
          input_tokens: event.usage.input,
          output_tokens: event.usage.output,
          cache_read_tokens: event.usage.cacheRead,
          cache_creation_tokens: event.usage.cacheWrite,
          model: event.model,
          ...(existing?.cwd ? { cwd: existing.cwd } : {}),
        })
        break
      }
      case 'completed': {
        this.dao.upsert({
          id,
          session_id: sessionId,
          started_at: existing?.started_at ?? now,
          status: event.status ?? 'completed',
          ended_at: now,
          summary: event.summary ?? null,
          model: event.model,
          tool_uses: event.toolUses ?? existing?.tool_uses ?? 0,
          duration_ms: event.durationMs ?? existing?.duration_ms ?? null,
          ...(event.usage ? {
            input_tokens: event.usage.input,
            output_tokens: event.usage.output,
            cache_read_tokens: event.usage.cacheRead,
            cache_creation_tokens: event.usage.cacheWrite,
          } : {}),
          ...(event.artifacts ? { artifacts: JSON.stringify(event.artifacts) } : {}),
          ...(existing?.cwd ? { cwd: existing.cwd } : {}),
        })
        break
      }
      case 'failed': {
        this.dao.upsert({
          id,
          session_id: sessionId,
          started_at: existing?.started_at ?? now,
          status: event.status === 'aborted' || event.status === 'timeout' ? event.status : 'failed',
          ended_at: now,
          summary: event.error ?? null,
          model: event.model,
          ...(existing?.cwd ? { cwd: existing.cwd } : {}),
        })
        break
      }
    }
  }

  list(sessionId: string): SubagentRunView[] {
    const rows = this.dao.listBySession(sessionId)
    for (const row of rows) {
      if (this.needsUsage(row)) void this.refreshUsage(row.id).catch(() => { /* 读侧对账失败不能影响列表 */ })
    }
    return rows.map((row) => {
      const { artifacts, ...rest } = row
      return { ...rest, artifacts: parseArtifacts(artifacts), ...this.deriveCost(row) }
    })
  }

  find(sessionId: string, id: string): SubagentRunView | null {
    const row = this.dao.findById(id)
    if (!row || row.session_id !== sessionId) return null
    if (this.needsUsage(row)) void this.refreshUsage(id, row.status !== "running").catch(() => { /* 同上 */ })
    const { artifacts, ...rest } = row
    return {
      ...rest,
      artifacts: parseArtifacts(artifacts),
      steps: parseSteps(row.steps),
      ...this.deriveCost(row),
    }
  }

  /** 完成后的延迟对账：3s / 10s 各读一次 transcript，覆盖「写入滞后」。 */
  private scheduleReconcile(id: string): void {
    const prev = this.reconcileTimers.get(id)
    if (prev) for (const timer of prev) clearTimeout(timer)
    const timers = [3_000, 10_000].map((delay) => setTimeout(() => {
      void this.refreshUsage(id, true).catch(() => { /* 延迟对账：库可能已关闭（重启/测试收尾），不能抛未捕获 rejection */ })
    }, delay))
    for (const timer of timers) (timer as unknown as { unref?: () => void }).unref?.()
    this.reconcileTimers.set(id, timers)
  }

  private needsUsage(row: SubagentRunSummaryRow): boolean {
    if (!row.sdk_session_id || !row.cwd) return false
    if (row.status === 'running') return true
    if ((this.usageMisses.get(row.id) ?? 0) >= 3) return false
    // 完成瞬间 transcript 可能还没落盘完 —— 结束后 30s 内持续对账，
    // 把「部分写入」的数字纠正成最终值（真机 2026-11-04：差了几百 token）。
    const ended = row.ended_at ? Date.parse(row.ended_at) : NaN
    if (Number.isFinite(ended) && Date.now() - ended < 30_000) return true
    // 兜底：已结束但 token 全 0 —— transcript 可能晚一拍写完。
    return row.input_tokens === 0 && row.output_tokens === 0 && row.cache_read_tokens === 0
  }

  private async refreshUsage(id: string, force = false): Promise<void> {
    const row = this.dao.findById(id)
    // MoA 专家的 token 来自自身事件（Pi 会话实测），没有子代理 transcript 可读。
    if (!row || row.agent_type === 'moa' || !row.sdk_session_id || !row.cwd) return
    const now = Date.now()
    const last = this.lastRefreshAt.get(id) ?? 0
    if (!force && now - last < 1_500) return
    this.lastRefreshAt.set(id, now)
    try {
      const messages = await getSubagentMessages(row.sdk_session_id, id, { dir: row.cwd })
      if (!messages || messages.length === 0) {
        if (row.status !== 'running') this.usageMisses.set(id, (this.usageMisses.get(id) ?? 0) + 1)
        return
      }
      const usage = sumTranscriptUsage(messages)
      const total = usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens
      if (total === 0) {
        if (row.status !== 'running') this.usageMisses.set(id, (this.usageMisses.get(id) ?? 0) + 1)
        return
      }
      this.usageMisses.delete(id)
      this.dao.upsert({
        id,
        session_id: row.session_id,
        started_at: row.started_at,
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cache_read_tokens: usage.cacheReadTokens,
        cache_creation_tokens: usage.cacheCreationTokens,
        model: usage.model ?? row.model ?? null,
      })
    } catch {
      // transcript 尚未落盘 / 已被清理 —— 保留已知数字，非致命。
    }
  }
}
