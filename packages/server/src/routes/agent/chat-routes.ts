// packages/server/src/routes/agent/chat-routes.ts
//
// Agent chat SSE streaming endpoint + stop generation.
// The chat handler orchestrates intent classification, LLM streaming (Claude SDK),
// session compression, workspace rules injection, and debug logging.
//
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { getProvider } from '@octopus/providers'
import type { OctopusAgentDef } from '@octopus/providers'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { createAgentError } from './middleware'
import { formatStatusForSSE } from './status-sse'
import { createTurnStream, DEFAULT_HEARTBEAT_MS } from '../../services/agent/turn-stream'
import { SystemPromptAssembler } from '../../services/agent/system-prompt-assembler'
import { getNotificationService } from '../../services/agent/notification-service'
import { getSessionCompressService } from '../../services/agent/session-compress-service'
import { buildHandoffPreamble, countHandoffMessages, providerLabel, summarizeForHandoff } from '../../services/agent/session-handoff-service'
import { getAgentService, getActiveStreamBackgroundTasks, getActiveStreamPhase, getActiveStreamControl, isStreamActive, listActiveStreams, registerActiveStream, setActiveStreamBackgroundTasks, attachActiveStreamInput, attachActiveStreamControl, setActiveStreamPhase, findBackgroundWaitStream, unregisterActiveStream, markLocalCommandResumePhase, takeLocalCommandResumePhase } from '../../services/agent/agent-service'
import { getSafetyInterceptor } from '../../services/agent/safety-interceptor'
import { getAgentDir, getDailyMemoryDir, getExperiencesDir, getDebugTracesDir } from '../../services/agent/paths'
import { deriveSessionTitle } from '../../services/agent/session-title'
import { isResumeFailureMessage, migrateProviderTranscript, resumeIdForProvider } from '../../services/agent/resume'
import { RewindError, RewindService } from '../../services/agent/rewind-service'
import type { AgentSessionDAO, SafetyDAO, ScheduleConfigDAO } from '../../db/dao'
import { SessionCacheContextDAO } from '../../db/dao/session-cache-context-dao'
import { resolveSessionExpertRoster } from '../../services/agent/session-expert-roster'
import { parseCloneMentions, resolveCloneInfo, resolveCloneSubagents, resolveAnySubagent } from '../../services/agent/clone-resolver'
import { pendingRoleCard } from '../../services/agent/role-card'
import { appendRoleSwitchEvent, roleSwitchEventPayload } from '../../services/agent/role-switch-event'
import { buildProviderMessage } from '../../services/agent/prompt-reminder'
import { buildTaskPlaybookReminder } from '../../services/agent/turn-context'
import { recordProviderResultUsage, recordLlmCall, ledgerStopReason } from '../../services/llm-call-ledger'
import { SubagentRunService } from '../../services/agent/subagent-runs'
import { BackgroundRunService } from '../../services/agent/background-runs'
import { BillingDAO, SessionTurnDebugDAO, hashPrompt } from '../../db/dao'
import { TurnDebugRecorder, type TurnDebugIdentity } from '../../services/agent/turn-debug-recorder'
import { expertName, sanitizeLogText, loadModelAliasConfig } from '@octopus/shared'
import type { ModelAliasConfig, MoaConfig } from '@octopus/shared'
import { createWorkflowToolServer } from '../../services/chat/workflow-tools'
import { createTaskToolServer } from '../../services/chat/task-tools'
import { getChatEventBridge } from '../../services/activity/chat-event-bridge'
import { createMemoryToolServer, resolveLongTermConsent } from '../../services/chat/memory-tools'
import { createWikiCurationToolServer } from '../../services/chat/wiki-tools'
import { createCabinToolServer, createCabinDelegationToolServer, getCabinToolsProvider, buildCabinSummaryReminder } from '../../services/chat/cabin-tools'
import { compactPlanRegistry, createCompactPlanToolServer, doneSteps, compactContinuePrompt, compactPlanCancelText, compactPlanHaltText, deriveCompactPlanFromTranscript, isOpenCompactPlan, summaryOf, type CompactPlanSummary, DEFAULT_COMPACT_MAX_TURNS } from '../../services/chat/compact-plan'
import { parseDecisionEnvelope } from '../../services/cabin/cabin-brief'
import { CabinItemService } from '../../services/cabin/cabin-item-service'
import { expandItemDelivery } from '../../services/cabin/cabin-item-delivery'
import { getSlashCommands, rememberSlashCommands, mergeServerSlashCommands } from '../../services/chat/slash-commands'
import { parseMoaCommand, buildMoaReminder, formatMoaRow, buildMoaWakeMessage, MOA_USAGE_TEXT } from '../../services/chat/moa-command'
import { moaState, newMoaRunId, type PendingMoa } from '../../services/chat/moa-session-state'
import { resolveMoaSpaceDir } from '../../services/chat/moa-space'
import { createMoaToolServer, resolveMoaCandidates, detectExplicitModels } from '../../services/chat/moa-tools'
import { moaRuns } from '../../services/chat/moa-runs'
import { wakeMoaSession } from '../../services/chat/moa-wake'
import type { TokenUsageDAO } from '../../db/dao/token-usage-dao'
import type { EffortLevel } from '@octopus/shared'
import { contextWindowEnv, parseAutoCompactPercent, parseAutoCompactWindow, parseComposerContext, parseComposerEffort, resolveChatModel, type ComposerContext } from './composer-options'
import type { TaskThreadService } from '../../services/tasks/task-thread-service'
import { commitWorkspaceEdits, quickEditMarkerFor } from '../../services/tasks/quick-edit'
import type { TurnModelContext } from '../../services/agent/turn-model'

/** 读取文件末尾 ≤ maxBytes（后台作业 output_file 的兜底；UTF-8 截断丢掉首行残片）。 */
function readFileTail(
  file: string,
  maxBytes: number,
): { output: string; total_bytes: number; truncated: boolean } | null {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return null
    const start = Math.max(0, stat.size - maxBytes)
    const len = stat.size - start
    if (len <= 0) return { output: '', total_bytes: stat.size, truncated: false }
    const buf = Buffer.alloc(len)
    const fd = fs.openSync(file, 'r')
    try { fs.readSync(fd, buf, 0, len, start) } finally { fs.closeSync(fd) }
    let output = buf.toString('utf8')
    if (start > 0) {
      const nl = output.indexOf('\n')
      if (nl >= 0) output = output.slice(nl + 1)
    }
    // CLI / 构建工具的输出带 ANSI 颜色，直接给 UI 就是乱码。
    return { output: sanitizeLogText(output), total_bytes: stat.size, truncated: start > 0 }
  } catch {
    return null
  }
}

export interface ChatRouteDeps {
  sessionDAO: AgentSessionDAO
  safetyDAO: SafetyDAO
  scheduleConfigDAO: ScheduleConfigDAO
  /** 会话 token 角标（llm_calls 账本）—— 与 clone / main-agent 路由共用落账 helper。 */
  tokenUsageDao?: TokenUsageDAO
  /** 服务端唤醒（ChatEventBridge）→ 前端 session SSE 通知。 */
  sse?: import('../../services/sse').SSEService
  /** 2026-10-28 task-thread: one main chat per task, identity by task state. */
  taskThread?: TaskThreadService
  /** Keep-alive interval for the chat SSE (default 15s; tests pass a small value). */
  heartbeatMs?: number
}

/** Structured failure kept on the turn outcome and persisted on the message. */
export type TurnErrorInfo = {
  code: string
  message: string
  /** Advisory for a future retry layer — P0 only surfaces it. */
  retryable?: boolean
}

type TryClaudeSDKOutcome = {
  generated: boolean
  /** The turn ended in a provider/stream failure (never a canned "success"). */
  failed?: boolean
  /** The user stopped the turn — finalized as interrupted. */
  aborted?: boolean
  error?: TurnErrorInfo
  /** Payload for the terminal `done` frame. */
  done?: Record<string, unknown>
}

/** Transient failure classes a future retry policy may act on. */
const RETRYABLE_ERROR_CODES = new Set([
  'IDLE_TIMEOUT',
  'TIMEOUT',
  'timeout',
  'RATE_LIMIT',
  'rate_limited',
  'TRANSPORT',
  'SERVER',
  'EMPTY_RESPONSE',
  'network_error',
  'overloaded',
])

/** 会话最后一次的 Composer 上下文档：内部唤醒轮不带这些参数，沿用用户的选择。 */
const lastSessionContext = new Map<string, ComposerContext>()
/** 会话最后一次的 Claude 自动压缩点（绝对值）：唤醒轮沿用，避免掉回默认。 */
const lastSessionAutoCompact = new Map<string, number>()

function isRetryableErrorCode(code: string | undefined): boolean {
  if (!code) return false
  return RETRYABLE_ERROR_CODES.has(code) || RETRYABLE_ERROR_CODES.has(code.toLowerCase())
}

/** Debug inspector identity for this turn (base / legacy expert / clone). */
function turnDebugIdentity(
  session: { clone_name?: string | null },
  roleState: { activeExpert: string | null; activeKind: 'expert' | 'clone'; revision: number },
): TurnDebugIdentity {
  if (roleState.activeExpert) {
    if (roleState.activeKind === 'clone') {
      const info = resolveCloneInfo(roleState.activeExpert)
      return {
        id: roleState.activeExpert,
        kind: 'clone',
        name: info?.display_name ?? roleState.activeExpert,
        revision: roleState.revision,
        skills: info?.skills,
        memoryScope: info?.memory_scope,
      }
    }
    return {
      id: roleState.activeExpert,
      kind: 'expert',
      name: expertName(roleState.activeExpert),
      revision: roleState.revision,
    }
  }
  const baseClone = session.clone_name ? resolveCloneInfo(session.clone_name) : null
  return {
    id: session.clone_name ?? null,
    kind: baseClone ? 'clone' : 'base',
    name: baseClone?.display_name ?? session.clone_name ?? '主 Agent',
    revision: roleState.revision,
    skills: baseClone?.skills,
    memoryScope: baseClone?.memory_scope,
  }
}

export function createChatRoutes(deps: ChatRouteDeps): Hono {
  const { sessionDAO: sessionDao, safetyDAO, scheduleConfigDAO, tokenUsageDao, sse, taskThread, heartbeatMs } = deps
  const app = new Hono()
  // 子代理作业记录（作业坞「子代理」）：provider subagent chunk → DB，
  // 读侧按需从 SDK transcript 回填单代理 token。
  // Lazy: route factories run at import time, before tests init the DB.
  let subagentRuns: SubagentRunService | null = null
  const getSubagentRuns = () => (subagentRuns ??= new SubagentRunService(sessionDao.getDb()))
  // 后台作业记录（2026-11-24 用户 #1 · 活动日志）：电平 → running 行，
  // 结束边沿 → 收口。与子代理同一套路，读侧还有 output 路由。
  let backgroundRuns: BackgroundRunService | null = null
  const getBackgroundRuns = () => (backgroundRuns ??= new BackgroundRunService(sessionDao.getDb()))

  // ── design 38 · 计划取消（唯一服务端动作）────────────────────────────
  // 三条触发共用：显式说「取消这个多任务」、卡片上的 ✕、已停止后用户发新指令。
  // 账本只在进程内存里；重启/热重载后从转录重建，保证「没记状态」也能取消。
  // 只取计划相关的少数几行（metadata 里 displayType 以 compact_ 开头）——
  // 不去整表拉一份长会话的全部消息。
  const loadPlanTranscriptRows = (sessionId: string) => sessionDao.getDb().prepare(
    `SELECT content, metadata FROM messages
      WHERE session_id = ? AND metadata LIKE '%"displayType":"compact_%'
      ORDER BY created_at ASC, rowid ASC`,
  ).all(sessionId) as Array<{ content: string; metadata: string | null }>

  const cancelOpenCompactPlan = (sessionId: string): CompactPlanSummary | null => {
    const reg = compactPlanRegistry.get(sessionId)
    if (reg && !reg.cancelled && !reg.finished && doneSteps(reg) < reg.steps.length) {
      const cancelled = compactPlanRegistry.cancel(sessionId)
      return cancelled ? summaryOf(cancelled) : null
    }
    if (reg) compactPlanRegistry.clear(sessionId)
    const state = deriveCompactPlanFromTranscript(loadPlanTranscriptRows(sessionId))
    return isOpenCompactPlan(state) ? summaryOf(state) : null
  }

  const insertPlanSystemRow = (
    sessionId: string,
    content: string,
    meta: Record<string, unknown>,
  ): Record<string, unknown> => {
    const rid = crypto.randomUUID()
    const at = new Date().toISOString()
    sessionDao.insertMessage({
      id: rid, session_id: sessionId, role: 'system', content, created_at: at,
      metadata: JSON.stringify(meta),
    })
    sessionDao.updateLastMessageAt(sessionId, at)
    return {
      id: rid, session_id: sessionId, role: 'system', content, created_at: at,
      is_summary: false, is_compressed: false, is_edited: false,
      ...meta,
    }
  }

  // 卡片 ✕ 取消后模型还没被告知（没有对应的用户轮）：下一轮聊天取走这条待办，
  // 在 turnReminder 里告诉模型计划已取消、不要再续跑。只取一次。
  const takePendingPlanCancelAck = (sessionId: string): { done: number; total: number } | null => {
    try {
      const row = sessionDao.getDb().prepare(
        `SELECT id, metadata FROM messages
          WHERE session_id = ? AND metadata LIKE '%"displayType":"compact_plan_cancel"%'
          ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      ).get(sessionId) as { id: string; metadata: string | null } | undefined
      if (!row?.metadata) return null
      const meta = JSON.parse(row.metadata) as {
        ackPending?: boolean; plan?: { done?: number; total?: number }
      }
      if (!meta.ackPending) return null
      sessionDao.updateMessage(row.id, { metadata: JSON.stringify({ ...meta, ackPending: false }) })
      return { done: Number(meta.plan?.done ?? 0), total: Number(meta.plan?.total ?? 0) }
    } catch {
      return null
    }
  }

  // ── Session running state（"关闭不丢失"）──────────────────────────
  // running = 内存里仍有该会话的生成流；partial = DB 里还有 streaming partial。
  // 刷新/重开页面时前端先探测这里，再轮询 messages 续看上一条回复。
  app.get('/sessions/:id/running', (c) => {
    const id = c.req.param('id')
    const session = sessionDao.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    const active = listActiveStreams().find((entry) => entry.sessionId === id)
    return c.json({
      running: isStreamActive(id),
      partial: sessionDao.hasStreamingMessage(id),
      // 本轮真实起点：手机接上尾随时工作行的秒表从这里接着数，不从 0 开始。
      started_at: active ? new Date(active.startedAt).toISOString() : null,
      // 会话最后一条消息的落库时间：手机空闲时拿它和自己那份快照比，
      // 变了就说明这边（桌面 / 别的设备）又说了话，该补拉最近一页。
      last_message_at: session.last_message_at ?? null,
      // resume 回来时补显示「等待后台」——SSE 不重连也能看到在跑什么。
      background_tasks: getActiveStreamBackgroundTasks(id),
      // 2026-11-23 用户 #8：generating = 模型在生成（输入只能排队/steer）；
      // background-wait = 只等后台任务（可经 /chat/inject 继续说话）。
      phase: getActiveStreamPhase(id),
    })
  })

  // ── Slash commands advertised by the CLI for this session ─────────
  // Populated from `system:init` on every turn. Empty means "not seen yet in
  // this server process" — the composer then falls back to its known list.
  app.get('/sessions/:id/slash-commands', (c) => {
    const id = c.req.param('id')
    const session = sessionDao.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    return c.json({ commands: getSlashCommands(id) })
  })

  // ── Subagents spawned by this session's main Agent ────────────────
  // 作业坞「子代理」的数据源。运行中 / 已完成都返回；steps 只在详情端点里给。
  app.get('/sessions/:id/subagents', (c) => {
    const id = c.req.param('id')
    const session = sessionDao.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    return c.json({ runs: getSubagentRuns().list(id) })
  })

  app.get('/sessions/:id/subagents/:agentId', (c) => {
    const id = c.req.param('id')
    const agentId = c.req.param('agentId')
    const session = sessionDao.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    const run = getSubagentRuns().find(id, agentId)
    if (!run) {
      return c.json(createAgentError('NOT_FOUND', `Subagent ${agentId} not found`), 404)
    }
    return c.json({ run })
  })

  // ── 手动结束多任务计划（输入框上方计划卡的 ✕）──────────────────────────
  // 2026-12-19 用户：已停止的计划不该一直赖在输入框上方等人说关键词。点 ✕ 与
  // 说「取消这个多任务」走同一个取消动作；服务端按转录兜底（账本丢了也能取）。
  // 落一条 cancel 行，并留 ackPending —— 下一轮聊天把「计划已取消」告诉模型。
  app.post('/sessions/:id/compact-plan/cancel', (c) => {
    const id = c.req.param('id')
    const session = sessionDao.findSessionById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    const plan = cancelOpenCompactPlan(id)
    if (!plan) return c.json({ cancelled: false, message: null })
    const meta = {
      displayType: 'compact_plan_cancel',
      plan: { runId: plan.runId, cancelled: true, done: plan.done, total: plan.steps.length },
      ackPending: true,
    }
    const message = insertPlanSystemRow(id, compactPlanCancelText(plan), meta)
    return c.json({ cancelled: true, message })
  })

  // ── MoA 后台运行：只停本次 MoA ─────────────────────────────────────
  // 2026-12-06：`moa_run` 变成异步工具后，整轮停止不再代表停专家 —— 运行卡 /
  // 右侧活动详情里的「停止」打这里。只 abort 该 run 的专家，已写产物保留。
  app.post('/sessions/:id/moa/:runId/cancel', (c) => {
    const id = c.req.param('id')
    const runId = c.req.param('runId')
    const session = sessionDao.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    const found = moaRuns.abort(id, runId)
    return c.json({ success: found, runId, status: found ? 'aborting' : 'not_found' }, found ? 200 : 404)
  })

  // ── Background jobs（2026-11-24 用户 #1 · 活动日志）─────────────────
  // 运行中电平 + 已结束留档（background_runs）。右栏「活动」与「更多 →
  // 活动日志」共用这一个数据源。
  app.get('/sessions/:id/background-runs', (c) => {
    const id = c.req.param('id')
    const session = sessionDao.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    return c.json({ runs: getBackgroundRuns().list(id) })
  })

  // 输出尾：运行中走 SDK `get_task_output`（≤8 KiB，实时）；回合结束 / 进程
  // 重启后回退读 CLI 留下的 output_file 末尾。两路都没有 → 409。
  app.get('/sessions/:id/background/:taskId/output', async (c) => {
    const id = c.req.param('id')
    const taskId = c.req.param('taskId')
    const session = sessionDao.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    const live = getActiveStreamControl(id)
    if (live) {
      try {
        const out = await live.control.getTaskOutput(taskId)
        return c.json({
          ...out,
          output: sanitizeLogText(out.output ?? ''),
          source: 'live' as const,
        })
      } catch {
        // 任务已结束 / 该 SDK 不支持 —— 落到下面的文件兜底。
      }
    }
    const row = getBackgroundRuns().find(id, taskId)
    if (row?.output_file) {
      const tail = readFileTail(row.output_file, 8 * 1024)
      if (tail) return c.json({ ...tail, source: 'file' as const })
    }
    return c.json(
      createAgentError('UNAVAILABLE', '该作业的输出已不可读（进程已退出或文件被清理）'),
      409,
    )
  })

  // 单独停一个后台作业（不打断当前模型轮）。SDK 会补一条 status='stopped'
  // 的 task_notification，provider 转成 background_task_ended 后由记录服务收口。
  app.post('/sessions/:id/background/:taskId/stop', async (c) => {
    const id = c.req.param('id')
    const taskId = c.req.param('taskId')
    const session = sessionDao.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    const tracked = getActiveStreamBackgroundTasks(id).some((task) => task.id === taskId)
      || getBackgroundRuns().find(id, taskId)?.status === 'running'
    if (!tracked) {
      return c.json(createAgentError('NOT_FOUND', `Background task ${taskId} not found`), 404)
    }
    const live = getActiveStreamControl(id)
    if (!live) {
      return c.json(
        createAgentError('UNAVAILABLE', '该会话没有活动中的查询，作业已不在运行'),
        409,
      )
    }
    try {
      await live.control.stopTask(taskId)
      return c.json({ success: true })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json(createAgentError('INTERNAL_ERROR', msg), 500)
    }
  })

  // ── Chat SSE streaming ─────────────────────────────────────────────
  app.post('/sessions/:id/chat', async (c) => {
    const org = c.req.header('X-Octopus-Org') || (c.get('org') as string) || ''

    const id = c.req.param('id')

    let body: {
      message?: string; system_prompt?: string; model?: string; effort?: string; maxContext?: string
      /** 2026-12-03 用户：本轮的引擎选择。与会话当前 provider 不同 → 先做交接摘要再切，
       *  本轮由新引擎接续（原型 cockpit-v22-switch 的「发送后才检测并压缩」）。 */
      provider?: string
      subagents?: Array<{ id: string; label?: string }>
      /** Server-originated activity wake (ChatEventBridge). */
      wake?: boolean
      activity?: Record<string, unknown>
      /** 2026-10-28 task-thread: the bridge already appended the deterministic
       *  event card, so the wake turn must not persist a second copy. */
      ephemeral?: boolean
      /** 事项投递（2026-11-24 用户）：via='items' 时 itemIds = 舱内事项 id。
       *  服务端把来源写进 user message metadata（via / items），并把事项标成
       *  delivered —— 单写一次，客户端只负责展示与关项。 */
      meta?: { via?: 'items'; itemIds?: string[] }
    }
    try {
      body = await c.req.json()
    } catch {
      return c.json(createAgentError('INVALID_PARAM', 'Invalid JSON body'), 400)
    }

    if (!body.message) {
      return c.json(createAgentError('INVALID_PARAM', 'message is required'), 400)
    }

    // 事项投递（2026-11-24 用户）：只在用户真发消息时生效；wake / ephemeral 不带。
    const itemIds = Array.isArray(body.meta?.itemIds)
      ? body.meta!.itemIds.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 50)
      : []
    const viaItems = !body.wake && !body.ephemeral && body.meta?.via === 'items' && itemIds.length > 0

    const effort = parseComposerEffort(body.effort)
    const requestedContext = parseComposerContext(body.maxContext)

    // Verify session exists
    const session = sessionDao.findSessionById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    // Model aliases resolve per engine. When the request carries no model
    // (wake / old client), fall back to models.yaml `default_model` → Agent
    // config model → models.yaml default tier (see composer-options).
    // `let` because an in-flight provider switch (below) re-resolves.
    const requestedModel = typeof body.model === 'string' && body.model.trim()
      ? body.model.trim()
      : undefined
    let model = resolveChatModel(
      requestedModel,
      requestedContext,
      org,
      session.provider === 'pi' ? 'pi' : 'claude',
    )
    if (requestedContext) lastSessionContext.set(id, requestedContext)
    const maxContext = requestedContext ?? lastSessionContext.get(id)

    // 自动压缩点：字段出现 = 用户本轮的选择（null = 跟随默认）；字段缺省 =
    // 内部唤醒轮，沿用上一次。Claude 走绝对 token（env），Pi 走窗口百分比。
    const hasAutoCompactField = Object.prototype.hasOwnProperty.call(body, 'autoCompact')
    const requestedAutoCompact = parseAutoCompactWindow((body as { autoCompact?: unknown }).autoCompact)
    if (hasAutoCompactField) {
      if (requestedAutoCompact === undefined) lastSessionAutoCompact.delete(id)
      else lastSessionAutoCompact.set(id, requestedAutoCompact)
    }
    const autoCompact = hasAutoCompactField
      ? requestedAutoCompact
      : lastSessionAutoCompact.get(id)
    const autoCompactPercent = parseAutoCompactPercent(
      (body as { autoCompactPercent?: unknown }).autoCompactPercent,
    )

    // C11 重做：舱里发消息 = 人来了 —— 打盹中的舱静默叫醒 + 重置空闲计时。
    // 只认真实用户消息；服务端 wake turn / 事件卡不算人。失败不影响本轮对话。
    if (!body.ephemeral && !body.wake && session.cabin_id) {
      try {
        getCabinToolsProvider()?.service.activity(session.cabin_id)
      } catch { /* 活性信号尽力而为 */ }
    }

    // 同一会话只容一条生成流（2026-11-10 用户事故，克隆路由早有这道闸）：
    // 上一轮还在跑时再 POST，第二条查询会拿同一个 provider_session_id 并发
    // resume —— SDK 给出的第一条 result 常常是上一轮累计结果的回放（没有
    // message_start、没有正文），宿主把它当成本轮终点，用户看到「消息发出去
    // 了，却没有任何回复」，还得再问一遍。闸放在读入用户消息之前：被弹回的
    // 消息不落转录，客户端按 STREAM_IN_PROGRESS 转成尾随（或排队补发）。
    if (isStreamActive(id)) {
      return c.json(
        createAgentError('STREAM_IN_PROGRESS', '该会话上一轮回复仍在生成中，请稍候或先停止', {
          // 后台等待阶段本身允许继续说话 —— 走 /chat/inject 注入同一个
          // provider 查询；生成中只能等。客户端据此选路径（2026-11-23 #8）。
          phase: getActiveStreamPhase(id),
        }),
        409,
      )
    }

    // 事项投递的服务端兜底（2026-11-26 用户）：正文才是需求。客户端现在会
    // 带正文，但旧客户端 / 缓存过期 / 编辑竞态都可能只发标题 —— 按 cabin_items
    // 真源校一遍，缺的正文补在消息末尾，再落库并交给模型。事项表不可用时
    // 退回客户端原文（不能因为小待办把整轮对话打挂）。
    let itemDelivery: ReturnType<typeof expandItemDelivery> | null = null
    if (viaItems && session.cabin_id) {
      try {
        itemDelivery = expandItemDelivery(
          body.message!,
          new CabinItemService(sessionDao.getDb()).getMany(session.cabin_id, itemIds),
        )
      } catch { /* 事项表不可用不影响对话本身 */ }
    }
    const userContent = itemDelivery?.content ?? body.message!

    // ── /moa（对话 MoA）───────────────────────────────────────────────
    // 所有会话共用这条路由（自由对话 / 作战舱 / 任务线程 / 克隆），所以命令
    // 识别、pending 状态、octopus-moa 工具注册天然一致。真正拉起专家的是
    // moa_run 工具（server → providers），不是 provider 的本地命令。
    const moaCmd = !body.wake && !body.ephemeral ? parseMoaCommand(userContent) : null
    // 命令正文不进模型：首次 /moa 只把 topic 送进 provider；续轮是用户原话。
    const providerContent = moaCmd?.topic ? moaCmd.topic : userContent

    // Store user message. Ephemeral wakes (task-thread event cards) reach the
    // model but are NOT persisted — the bridge already wrote the card.
    const userMsgId = crypto.randomUUID()
    const now = new Date().toISOString()
    if (!body.ephemeral) {
      // metadata：wake 事件卡带 displayType/activity；事项投递带来源（via + items），
      // 其余普通消息不写 metadata —— 转录行据此渲染「☑ 事项」来源签。
      // checkpoint=true 的用户消息可作 /rewind 目标：它的 id 同时被盖成 SDK uuid。
      const checkpoint = !body.wake
      const userMeta = body.wake
        ? { displayType: 'event', activity: body.activity ?? null }
        : viaItems
          ? { via: 'items', items: itemIds, checkpoint }
          : { checkpoint }
      sessionDao.insertMessage({
        id: userMsgId, session_id: id, role: 'user',
        content: userContent, created_at: now,
        metadata: JSON.stringify(userMeta),
      })
      sessionDao.updateLastMessageAt(id, now)
      // 投递 = 事项 todo → delivered（幂等）。落点写回事项，便于排障 / 回执对账。
      if (viaItems && session.cabin_id) {
        try {
          new CabinItemService(sessionDao.getDb()).deliver(session.cabin_id, itemIds, {
            sessionId: id, messageId: userMsgId,
          })
        } catch { /* 事项表不可用不影响对话本身 */ }
      }
      // 双会话同步（v22 #9，2026-11-23 用户）：在作者线程里说话 = 这条提问
      // 已经答了 —— 决策代述（「用户回答了以下问题」）和编队 chat 里的直接
      // 回复走同一个销账入口，只是回执文案不同。服务端 wake 不是人，跳过。
      if (!body.wake) {
        try {
          getChatEventBridge().markAuthorAskAnswered(
            id,
            body.message.includes('用户回答了以下问题') ? undefined : { via: 'direct' },
          )
        } catch { /* bridge off */ }
      }
      // 会话自动标题（2026-11-30 用户）：第一轮人类消息一落库就起标题 —— 不再
      // 等本轮 assistant 完整跑完（长任务期间窗头只能显示占位/截断串）。唤醒 /
      // 事件卡不是人起的话题，跳过。
      if (!body.wake) {
        autoGenerateTitle(id, org, providerContent, sessionDao)
      }
    }

    // ── 引擎交接（2026-12-03 用户）────────────────────────────────────
    // 客户端在发送前把选中的 provider 带上来；与本会话当前引擎不同 = 本轮先
    // 交接再切。摘要由**旧引擎**生成（旧引擎跑不动正说明该切），失败降级为
    // 确定性抽取，切换照常完成。provider 两家转录不通用，updateProvider 同时
    // 清掉 provider_session_id，新引擎从冷转录起步、靠摘要接续。
    // `/clear` 语义 A 保留聊天记录但丢弃 provider 上下文：摘要窗口从最后一条
    // /clear 之后算；窗口为空（刚清完就切）→ 跳过交接卡，只落切引擎分隔线。
    // 只认真实用户消息的发送；wake / 事件卡不是人选的引擎。
    // 真正的摘要与切换放在 SSE 流内做（2026-12-05 用户）：摘要要跑几秒，先在
    // 转录里画「⇄ 交接 · 整理上下文中」，正文边压边流，完成后收成同一行统计卡。
    const requestedProvider = body.provider === 'pi' ? 'pi' : body.provider === 'claude' ? 'claude' : null
    const currentProvider = session.provider === 'pi' ? 'pi' : 'claude'
    const switchingProvider = !!requestedProvider && requestedProvider !== currentProvider && !body.wake && !body.ephemeral
    const handoffMessageCount = switchingProvider
      ? countHandoffMessages(sessionDao, id, body.ephemeral ? undefined : userMsgId)
      : 0

    // ── Safety: detect dangerous commands in user message (B5 fix) ────
    try {
      const interceptor = getSafetyInterceptor()
      if (interceptor.isDangerousCommand(userContent)) {
        const reason = interceptor.getDangerReason(userContent)
        safetyDAO.insertSafetyEvent({
          type: 'dangerous_command',
          operation: userContent.slice(0, 200),
          decision: 'intercept',
          actor: 'user',
          context: JSON.stringify({ reason, session_id: id }),
          timestamp: now,
        })
      }
    } catch {
      // Safety check failure is non-fatal — proceed with chat
    }

    // v58: the session's cwd (selected workspace/directory) is the agent's
    // working directory; legacy sessions fall back to the agent home.
    const sessionCwd = session.cwd
      ? path.resolve(session.cwd.replace(/^~/, os.homedir()))
      : getAgentDir()

    // 2026-10-28 task-thread: a MAIN session bound to a task gets a per-turn
    // profile (identity / cwd / guard / plugins / context). Legacy clone
    // sessions and free chat sessions resolve to null and are untouched.
    const thread = taskThread?.resolveForSession({
      id,
      clone_name: session.clone_name ?? null,
    }) ?? null
    const effectiveCwd = thread?.cwd ?? sessionCwd
    // The SDK keys its transcript by cwd. Identity switches move the thread
    // task home → execution workspace; carry the provider transcript across so
    // the one-chat promise survives the switch. Best-effort + idempotent.
    if (thread && session.provider_session_id && path.resolve(sessionCwd) !== path.resolve(effectiveCwd)) {
      migrateProviderTranscript(sessionCwd, effectiveCwd, session.provider_session_id)
    }

    // 计划已停止后：转录里已经没有能再续跑它的路径（轮末循环 halted 即 break），
    // 用户再发一句真实指令（去做别的活 / 或显式说取消）就统一自动收掉，不只认
    // 关键词。账本丢了（重启/热重载）时从转录重建，不再出现「说取消也没反应」。
    const planCancelRun: CompactPlanSummary | null = !body.wake && !body.ephemeral && !thread
      ? cancelOpenCompactPlan(id)
      : null
    // 卡片 ✕ 取消留下的「待告知模型」标记：取走并在本轮提醒里带上（只一次）。
    const planCancelAck = !body.wake && !body.ephemeral ? takePendingPlanCancelAck(id) : null

    // ── /moa pending 状态 ─────────────────────────────────────────────
    // 首次 /moa：解析发起空间 + 判断是否已经由用户点名模型（系统级确认闸门）。
    // 续轮（pending 存在且本轮不是命令）：记一次用户回合后的回答。
    let moaModelConfig: ModelAliasConfig | null = null
    let moaConfig: MoaConfig | null = null
    let activeMoa: PendingMoa | null = null
    let moaActive = false
    // 续轮只认真实用户消息：服务端唤醒 / 事件卡不是人对模型选择的回答，
    // 不能推进确认闸门，也不该再多挂一轮 MoA 工具。
    // 例外：作战舱里的决策回答走 wake+ephemeral（消息已由 cabin-decision-service
    // 落库，这一轮只是让作者会话立刻看见）。`[决策 · ` 开头的唤醒轮是用户对
    // AskUserQuestion 的真实作答 —— 不算它，/moa 问完模型选择就丢掉 moa 工具，
    // 模型只能拿 Task 冒充专家（2026-12-17 实机 D4 接口治理）。
    const isUserDecisionWake = body.wake === true && body.ephemeral === true && /^\s*\[决策 · /.test(userContent)
    const existingMoa = !moaCmd && ((!body.wake && !body.ephemeral) || isUserDecisionWake)
      ? moaState.get(id)
      : null
    if (moaCmd?.topic || existingMoa) {
      moaModelConfig = loadModelAliasConfig()
      moaConfig = moaModelConfig.moa
    }
    if (moaCmd?.topic && moaModelConfig && moaConfig) {
      const space = resolveMoaSpaceDir({ db: sessionDao.getDb(), session, thread })
      const candidates = resolveMoaCandidates(moaConfig, moaModelConfig).available
      const explicit = detectExplicitModels(moaCmd.topic, candidates)
      // 用户显式 --models（≥2）或在需求里点名 ≥2 个候选模型 → 不需要再问。
      const modelsConfirmed = (moaCmd.models?.length ?? 0) >= 2 || explicit.length >= 2
      activeMoa = moaState.begin({
        sessionId: id,
        topic: moaCmd.topic,
        runId: newMoaRunId(),
        space,
        models: moaCmd.models,
        count: moaCmd.count,
        modelsConfirmed,
        userTurns: 0,
      })
      moaActive = true
    } else if (existingMoa) {
      // 用户答了模型选择（或继续说需求）：闸门放行一轮。
      moaState.noteUserTurn(id)
      activeMoa = moaState.get(id)
      moaActive = !!activeMoa
    }

    // Assemble system prompt. The prompt is part of the provider's cached
    // prefix, so a resumed session freezes it on first use: re-reading persona
    // / memory / skills every turn would invalidate the whole transcript cache.
    // Task-thread identity is a ROLE CARD (below), never a rebuilt prompt.
    const assembler = new SystemPromptAssembler(org)
    const cacheCtx = new SessionCacheContextDAO(sessionDao.getDb())
    // 2026-10-28 task-thread: keep the session role aligned with the task state.
    // The full task-author / task-doer personas are delivered ONCE per identity
    // transition as a role card (cache discipline), never re-injected per turn.
    // A user-picked third clone is respected until the next task transition.
    if (thread) {
      const workflowDev = thread.task.kind === 'workflow-dev'
      const cloneDev = thread.task.kind === 'clone-dev'
      const desired = thread.identity === 'base'
        ? null
        : workflowDev
          ? 'workflow-author'
          : cloneDev
            ? 'clone-author'
            : thread.identity === 'author'
              ? 'task-author'
              : 'task-doer'
      const currentRole = cacheCtx.getRoleState(id)
      const taskRoles = new Set(['task-author', 'task-doer', 'workflow-author', 'clone-author'])
      if (
        (currentRole.activeExpert == null || taskRoles.has(currentRole.activeExpert)) &&
        currentRole.activeExpert !== desired
      ) {
        cacheCtx.setActiveExpert(id, desired, 'clone')
      }
    }
    const sessionProvider = session.provider === 'pi' ? 'pi' as const : 'claude' as const
    const systemPrompt = body.system_prompt ?? cacheCtx.getOrCreatePromptSnapshot(
      id,
      () => assembler.assemble({
        clone_name: session.clone_name ?? undefined,
        provider: sessionProvider,
      }),
    ).systemPrompt

    // Identity switch (role card) and @ delegation (one-turn subagent consult)
    // both ride the user message. system prompt / tools / agents stay stable.
    const roleState = cacheCtx.getRoleState(id)
    const roleCard = pendingRoleCard(roleState)
    const self = session.clone_name ?? null
    const consults = [
      ...parseCloneMentions(userContent),
      ...(body.subagents ?? []).map((ref) => ({ name: ref.id, displayName: ref.label ?? ref.id })),
    ].filter((c, i, all) => c.name !== self && all.findIndex((x) => x.name === c.name) === i)
    const roster = resolveSessionExpertRoster(cacheCtx, {
      sessionId: id,
      requested: consults.map((c) => c.name),
    })
    const agents = resolveCloneSubagents(roster)
    const mentionReminder = consults.length > 0
      ? `用户本轮委派了以下分身：${consults.map((c) => c.displayName).join('、')}。请调用对应的 subagent 获取其专业意见，再整合成最终回答；不要简单拼接。`
      : undefined
    // Task state is injected per turn (never into the frozen system prompt).
    // The task playbook (identity/discipline/tools/guides) is hash-gated: it is
    // re-sent only when it changed or when the provider transcript was rewritten
    // (compaction) / dropped (`/clear`). The status head rides every turn.
    const playbookReminder = thread
      ? buildTaskPlaybookReminder(thread, cacheCtx.getPlaybookHash(id))
      : null
    // Cabin P3（C2）：舱主会话每回合注入派生舱摘要（attention/迭代/作业），
    // 关系单写者=任务行，摘要只读不持久。
    const cabinProvider = getCabinToolsProvider()
    const cabinReminder = !thread && session.cabin_id && cabinProvider
      ? buildCabinSummaryReminder(cabinProvider.service, session.cabin_id, cabinProvider.decisions)
      : null
    // 事项投递（2026-11-24 用户）：告诉模型这是舱内小待办，按条目汇报；
    // 关项默认由人在回执卡确认；用户在本轮明确说「关掉 / 完成」时，模型可用
    // cabin_update_item 直接改（2026-11-26 用户：不能再让模型去猜 HTTP 接口）。
    const itemReminder = viaItems
      ? `本轮消息是从舱内「事项」窗投递的 ${itemIds.length} 条小待办（原文逐条附在本轮消息里）。`
        + `请逐条处理，并在最后按条目汇报（做了什么 / 证据）；正文若被截断，可用 cabin_list_items / cabin_get_item 读取完整原文。`
        + `回写事项用 cabin_update_item：用户本轮明确说「关掉 / 完成 / 搁置」才改状态，只是投递给你处理、用户还没表态时不要自行关项，汇报完由人在回执卡上确认；`
        + `正文回写（贴「待确认方案：」「已做：」）也用它，mode=append 按行去重，只写库、不唤醒会话。`
      : null
    const planCancelReminder = planCancelRun
      ? `用户这条消息在取消之前的多任务计划（已停在 ${planCancelRun.done}/${planCancelRun.steps.length} 步）。计划卡已移除，未完成步骤不要再续跑；请回话确认停在哪一步、已经落地的证据保留。`
      : planCancelAck
        ? `之前的多任务计划已取消（停在 ${planCancelAck.done}/${planCancelAck.total} 步，计划卡已移除）。未完成步骤不要再续跑；用户本轮若交代了新工作，直接按新工作处理。`
        : null
    // design 38：Pi 的自定义工具没有 server instructions，这条约定随消息常驻，
    // 保证两个 provider 都能识别「多步骤 + 每完成一步压缩一次」。
    const planModeReminder = !thread
      ? '计划模式（仅当指令同时包含「多步骤/任务」与「每完成一步压缩一次」时）：先调用 compact_plan 举出步骤清单，再一步一步做；每完成一步汇报证据并调用 compact_checkpoint 收轮，系统会压缩上下文并自动续跑下一步。普通「compact 一下」不进计划模式。'
      : null
    const moaReminder = moaActive && activeMoa && moaConfig
      ? buildMoaReminder(activeMoa, moaConfig, !!moaCmd?.topic)
      : null
    const turnReminder = [roleCard, mentionReminder, playbookReminder?.text, cabinReminder, itemReminder, planModeReminder, planCancelReminder, moaReminder].filter(Boolean).join('\n\n')
    // Workflow control tools (list/run/status/cancel/approve/retry) are
    // registered as an in-process MCP server bound to this chat's workspace.
    // A task thread also gets the read/action tools (spec + confirm cards).
    const mcpWorkspaceId = thread?.task.workspaceId ?? session.workspace_id
    const toolServers: Record<string, unknown> = {}
    if (mcpWorkspaceId) {
      toolServers['octopus-workflow'] = createWorkflowToolServer(mcpWorkspaceId, { sessionId: id, org }, {
        taskId: thread?.task.id,
        kind: thread?.task.kind === 'workflow-dev' ? 'workflow-dev' : undefined,
        db: sessionDao.getDb(),
      })
    }
    if (thread) {
      toolServers['octopus-task'] = createTaskToolServer({
        db: sessionDao.getDb(),
        sessionId: id,
        profile: thread,
        identity: thread.identity,
      })
    }
    // Memory tools are for the free main chat only. Task threads are identity-
    // driven and their write surface is owned by the path guard — a doer turn
    // must not write task-local detail into the main agent's memory. The tool
    // list stays constant for free chats; only remember's consent verdict
    // changes per turn (cached prompt prefix stays intact).
    if (!thread) {
      toolServers['octopus-memory'] = createMemoryToolServer(
        { sessionId: id, org },
        { longTermConsent: resolveLongTermConsent(userContent) },
      )
      // 知识库写侧（2026-12-08 · IT4）：记一条 wiki 不该需要第二个身份。
      // 之前 clone chat 没有写工具（curation 只接在 /api/agent/*），"记进 wiki"
      // 只能派 archive 子代理去读手册 + curl API —— 两次 HTTP 调用的事变得又慢又贵。
      // 挂上后：落 raw（同步）+ 编译入队（异步）+ 回执卡，全程在本会话完成。
      // 任务线程不挂：task thread 的写面归 path guard，不往知识库伸手。
      toolServers['octopus-wiki'] = createWikiCurationToolServer(id)
    }
    // Cabin P3（C3）：舱主会话挂调度工具集（只调度不执行）。
    // design 25 §4.2：委派 doer 只挂「交结论」这一个工具，不能派任务 / 建任务。
    // 2026-11-27 用户：会话只有一本账（cabin_delegations）——
    //   · 舱主会话 → 汐音调度工具集；
    //   · 汐音委派的 doer（origin=xiyin）→ 只挂「交结论」；
    //   · 人自开的会话（origin=user）→ 普通聊天，不挂舱工具（不能变成第二个调度者）。
    // 这个 id 还要驱动委派状态机（回合开始=作战中，回合结束=待命/等你答），
    // 必须让下面的 streamSSE 闭包也看得到。
    let doerDelegationId: string | null = null
    let doerDelegationOrigin: "xiyin" | "user" | null = null
    if (!thread && session.cabin_id && cabinProvider) {
      try {
        const row = sessionDao.getDb().prepare(
          "SELECT id, origin FROM cabin_delegations WHERE doer_session_id = ? LIMIT 1",
        ).get(id) as { id?: string; origin?: string } | undefined
        doerDelegationId = row?.id ?? null
        doerDelegationOrigin = row ? (row.origin === "user" ? "user" : "xiyin") : null
      } catch { /* old DB without cabin_delegations — feature off */ }
      if (doerDelegationId) {
        if (doerDelegationOrigin !== "user") {
          toolServers['octopus-cabin-doer'] = createCabinDelegationToolServer(doerDelegationId)
        }
      } else {
        let isCabinMain = false
        try {
          const cabinRow = sessionDao.getDb().prepare(
            "SELECT main_session_id FROM cabins WHERE id = ?",
          ).get(session.cabin_id) as { main_session_id?: string | null } | undefined
          isCabinMain = cabinRow?.main_session_id === id
        } catch { /* cabins 表缺失 —— 不挂调度工具 */ }
        if (isCabinMain) {
          // 当前 chat 这一轮的模型上下文：调用时传给汐音新建的 task / 委派 /
          // 会话 / wake，不落库。用户本轮切了引擎时以目标引擎为准。
          const turnProvider = requestedProvider && !body.wake && !body.ephemeral
            ? requestedProvider
            : currentProvider
          const turnModel = requestedModel
            ?? resolveChatModel(undefined, requestedContext, org, turnProvider)
          const turnModelContext: TurnModelContext = {
            provider: turnProvider,
            ...(turnModel ? { model: turnModel } : {}),
            ...(effort ? { effort } : {}),
            ...(requestedContext ? { maxContext: requestedContext } : {}),
          }
          toolServers['octopus-cabin'] = createCabinToolServer(session.cabin_id, turnModelContext)
        }
      }
    }
    const mcpServers = Object.keys(toolServers).length > 0 ? toolServers : undefined

    // ── Trigger self-check on first message (E2E-055) ──────────────
    runSelfCheck()

    // Stream SSE response
    return streamSSE(c, async (stream) => {
      let aborted = false
      // Compaction rewrites the provider transcript and /clear drops it: both
      // invalidate one-shot context (role card, task playbook). Reset delivery
      // state when the turn settles so the next turn re-sends it.
      let contextInvalidated = false
      // 停止按钮要真的掐掉 provider 查询：只置布尔位得等下一个 chunk 才生效，
      // 模型长时间思考 / 工具调用期间按停止会一直挂着（2026-10-29 用户：
      // 中断后会话像没了一样）。AbortSignal 直接让 SDK 迭代结束，路由随即
      // finalize 出「本轮被截断」行。
      const abortController = new AbortController()
      const abortStream = () => { aborted = true; abortController.abort() }
      const streamId = registerActiveStream(id, abortStream)
      // P0-3: terminal-frame guarantee + keep-alive. Every write below goes
      // through this wrapper; the turn's last frame is emitted exactly once by
      // `turn.terminate(...)`. A heartbeat every 15s lets the browser tell a
      // long model think apart from a dead socket.
      const turn = createTurnStream(stream)
      turn.startHeartbeat(heartbeatMs ?? DEFAULT_HEARTBEAT_MS)
      const turnStream = turn.stream
      // Wake turns have no client-owned SSE; tell the open chat to tail the
      // server-side partial (same stream-resume path as reopening a dialog).
      const notifyWake = (phase: 'started' | 'done') => {
        if (!body.wake || !session.workspace_id || !sse) return
        sse.emit(session.workspace_id, {
          event: 'session_updated',
          data: { sessionId: id, wake: true, phase },
        })
      }
      notifyWake('started')

      // Execution identity: land one marked commit per dirty repo after the
      // turn (announced before the terminal `done` frame — same frame name as
      // the doer chat). Defined here so it closes over the SSE stream.
      const onTurnComplete = thread?.autoCommit && thread.task.wsPath
        ? async () => {
            const commits = await commitWorkspaceEdits({
              wsPath: thread.task.wsPath!,
              taskId: thread.task.id,
              sessionId: id,
              content: userContent,
              marker: quickEditMarkerFor(thread.takeover),
            })
            for (const cm of commits) {
              await turnStream.writeSSE({
                event: 'quick_edit_commit',
                data: JSON.stringify({ sessionId: id, taskId: thread.task.id, ...cm }),
              })
            }
          }
        : undefined

      // design 38：计划 / 检查点 / 续跑 / 取消都是转录里的普通行，落库后
      // 刷新可回看；运行期同时推 `plan_message` 让输入框上方的计划卡即时刷新。
      const planRunId = crypto.randomUUID()
      const insertPlanRow = (
        role: 'user' | 'system',
        content: string,
        meta: Record<string, unknown>,
      ): Record<string, unknown> => {
        const rid = crypto.randomUUID()
        const at = new Date().toISOString()
        sessionDao.insertMessage({
          id: rid, session_id: id, role, content, created_at: at,
          metadata: JSON.stringify(meta),
        })
        sessionDao.updateLastMessageAt(id, at)
        return {
          id: rid, session_id: id, role, content, created_at: at,
          is_summary: false, is_compressed: false, is_edited: false,
          ...meta,
        }
      }
      const emitPlanRow = async (row: Record<string, unknown>) => {
        await turnStream.writeSSE({ event: 'plan_message', data: JSON.stringify(row) })
      }
      // 计划工具只挂自由主对话 / 舱主会话（任务线程的写面归任务自己的闸）。
      const compactPlanToolServer = !thread && !body.wake && !body.ephemeral
        ? createCompactPlanToolServer({
            sessionId: id,
            runId: planRunId,
            hooks: {
              onPlan: async (run) => {
                await emitPlanRow(insertPlanRow(
                  'system',
                  `✦ 步骤计划 · ${run.steps.length} 步 · 每步收轮后 ⛁ 压缩一次`,
                  { displayType: 'compact_plan', plan: { runId: run.runId, steps: run.steps } },
                ))
              },
              onCheckpoint: async (run, cp) => {
                await emitPlanRow(insertPlanRow(
                  'system',
                  `◆ 检查点 · ${cp.step} · 剩余 ${cp.remaining} 步`,
                  {
                    displayType: 'compact_checkpoint',
                    checkpoint: { step: cp.step, remaining: cp.remaining, done: cp.done, note: cp.note ?? null },
                    plan: { runId: run.runId },
                  },
                ))
              },
            },
          })
        : null
      // 对话 MoA：所有会话都挂（自由对话 / 作战舱 / 任务线程 / 克隆）。
      // 工具只回摘要 + 产物绝对路径；完成时服务端再落一条确定性系统行，
      // 保证路径一定出现在转录里（不依赖模型是否听话）。
      // 本轮 assistant 行 id（由 tryClaudeSDK 创建/轮转时回传）：异步 MoA 的账本行
      // 要精确归属到触发轮，而不是靠时间窗猜。工具 server 在这里创建，拿不到
      // tryClaudeSDK 内部的局部变量，所以用这个 holder 接一下。
      let moaTurnMessageId: string | null = null
      const moaToolServer = moaActive && activeMoa && moaConfig && moaModelConfig
        ? createMoaToolServer({
            sessionId: id,
            org,
            state: moaState,
            config: moaConfig,
            configFull: moaModelConfig,
            space: activeMoa.space,
            tokenUsageDao,
            // 专家事件 → subagent_runs：右栏「活动」/ 详情窗直接复用子代理那套。
            onExpertEvent: (event, runId) => {
              try {
                getSubagentRuns().applyMoaEvent(id, runId, event)
              } catch (err) {
                console.warn(
                  '[agent-chat] moa expert record failed (non-fatal):',
                  err instanceof Error ? err.message : String(err),
                )
              }
            },
            // 异步 run 收口时 assistant row id 仍指向触发轮：账本行精确归属。
            getMessageId: () => moaTurnMessageId,
            onComplete: async (result) => {
              const row = insertPlanRow('system', formatMoaRow(result), {
                displayType: 'moa_run',
                moa: result,
              })
              // 主轮可能还在流式（正常收口）也可能早结束了（后台 run）：写流失败
              // 不影响落库；随后用 workspace SSE 让打开的对话重拉转录。
              try { await emitPlanRow(row) } catch { /* stream closed */ }
              if (session.workspace_id && sse) {
                sse.emit(session.workspace_id, {
                  event: 'session_updated',
                  data: { sessionId: id, wake: false, phase: 'moa_done' },
                })
              }
            },
            // 用户按停止 / 本轮已收尾 → 都不代表专家要停；只有卡片上的停止才 abort。
            onFinished: async (result, error) => {
              if (!result) {
                // runMoa 本身抛错（注册表 / 磁盘等）：至少留一行确定性回执。
                if (error) {
                  try {
                    await emitPlanRow(insertPlanRow(
                      'system',
                      `✸ MoA 执行失败 · ${error}`,
                      { displayType: 'moa_failed' },
                    ))
                  } catch { /* stream closed */ }
                  if (session.workspace_id && sse) {
                    sse.emit(session.workspace_id, {
                      event: 'session_updated',
                      data: { sessionId: id, wake: false, phase: 'moa_done' },
                    })
                  }
                }
                return
              }
              await wakeMoaSession({
                sessionId: id,
                org,
                message: buildMoaWakeMessage(result, activeMoa!.topic),
              })
            },
          })
        : null
      const turnMcpServers = {
        ...(mcpServers ?? {}),
        ...(compactPlanToolServer ? { 'octopus-compact-plan': compactPlanToolServer } : {}),
        ...(moaToolServer ? { 'octopus-moa': moaToolServer } : {}),
      }

      // 取消回执（用户按下停止后说的那句「取消这个多任务」）：先落一行系统回执，
      // 让计划卡立刻从输入框上方消失；模型本轮只负责确认，不会再续跑。
      if (planCancelRun) {
        try {
          await emitPlanRow(insertPlanRow(
            'system',
            compactPlanCancelText(planCancelRun),
            {
              displayType: 'compact_plan_cancel',
              plan: {
                runId: planCancelRun.runId, cancelled: true,
                done: planCancelRun.done, total: planCancelRun.steps.length,
              },
            },
          ))
        } catch { /* 展示行落库失败不挡本轮 */ }
      }

      try {
        // /moa cancel 与 /moa 空正文都在服务端收口，不进入 provider。
        if (moaCmd?.cancel) {
          moaState.cancel(id)
          try {
            await emitPlanRow(insertPlanRow('system', '✸ 已取消 MoA。', { displayType: 'moa_cancel' }))
          } catch { /* 展示行落库失败不挡收轮 */ }
          await turn.terminate('done', { session_id: id })
          return
        }
        if (moaCmd && !moaCmd.topic) {
          try {
            await emitPlanRow(insertPlanRow('system', MOA_USAGE_TEXT, { displayType: 'moa_usage' }))
          } catch { /* 展示行落库失败不挡收轮 */ }
          await turn.terminate('done', { session_id: id })
          return
        }

        // ── 引擎交接（2026-12-05 用户：过程要看得见）────────────────────
        // 摘要跑在旧引擎上，可能要几秒。先把「整理中」推给客户端，正文边压边流
        // （120ms 节流，不逐 token 刷 SSE）；压完落交接卡 + 分隔线，再把同一份
        // 摘要推成已完成行 —— 客户端在同一位置把运行行收成统计行。
        let handoffPreamble = ''
        if (switchingProvider) {
          const toProvider = requestedProvider!
          const fromProvider = currentProvider
          const live = handoffMessageCount > 0
          if (live) {
            await turnStream.writeSSE({
              event: 'handoff_start',
              data: JSON.stringify({ from: fromProvider, to: toProvider }),
            })
          }
          let lastProgressAt = 0
          let lastProgressChars = 0
          const handoffStartedAt = Date.now()
          const summary = await summarizeForHandoff({
            dao: sessionDao,
            sessionId: id,
            fromProvider,
            // 本轮这条用户消息新引擎直接看得到，不进摘要。
            excludeMessageId: body.ephemeral ? undefined : userMsgId,
            cwd: session.cwd,
            // 旧引擎自己发这次摘要调用：得告诉它用哪个模型，否则账本只记
            // "unknown"（价格表匹配不到，卡片就显示不出钱）。
            model: tokenUsageDao?.lastChatModel(id) ?? null,
            onProgress: live
              ? (text: string) => {
                  const nowMs = Date.now()
                  if (nowMs - lastProgressAt < 120 && text.length - lastProgressChars < 60) return
                  lastProgressAt = nowMs
                  lastProgressChars = text.length
                  void turnStream.writeSSE({
                    event: 'handoff_progress',
                    data: JSON.stringify({ from: fromProvider, to: toProvider, text }),
                  })
                }
              : undefined,
          })
          // 交接摘要是一次**真实 LLM 调用**（旧引擎把整段历史读一遍压成摘要）。
          // 之前只把 SDK 的 total_cost_usd 塞进卡片展示，llm_calls 里没有这一行 ——
          // 账单上凭空少一次调用（2026-12-04 用户查账对不上）。这里补两件事：
          //   1. 入账（source_path='handoff'，归「系统」桶，同 session_compress）
          //   2. 展示价改账本口径：SDK 报的是 Anthropic 官方价，跟平台价表
          //      （billing_price_config）差一个数量级 —— 33.3K tok 的交接
          //      SDK ￥0.43 vs 账本 ￥0.025。界面只认账本，SDK 价退化成诊断字段。
          if (summary.usage && summary.model) {
            if (tokenUsageDao) {
              try {
                recordLlmCall({
                  id: crypto.randomUUID(),
                  sourcePath: 'handoff',
                  nodeExecutionId: null,
                  executionId: null,
                  turnIndex: 0,
                  callIndex: 0,
                  model: summary.model,
                  usage: summary.usage,
                  timestamp: handoffStartedAt,
                  durationMs: summary.durationMs,
                  org,
                  sessionId: id,
                }, tokenUsageDao)
              } catch { /* 记账失败不挡切换 */ }
            }
            try {
              summary.costUsd = new BillingDAO(sessionDao.getDb())
                .previewCost(summary.model, handoffStartedAt, summary.usage)
                .cost_usd
            } catch { /* 未配价 / 报价失败 → 卡片不显示钱（不猜价，C2） */ }
          }

          sessionDao.updateProvider(id, toProvider)
          session.provider = toProvider
          session.provider_session_id = null
          model = resolveChatModel(
            requestedModel,
            requestedContext,
            org,
            toProvider === 'pi' ? 'pi' : 'claude',
          )
          // 新引擎的转录是空的：角色卡 / task playbook 必须下一轮重发。
          // 提示词快照也一并丢弃 —— 旧引擎的 prompt（工具口径按 provider 分支）
          // 不能带进新引擎，且此时缓存本来就是冷的。
          try {
            const handoffCache = new SessionCacheContextDAO(sessionDao.getDb())
            handoffCache.resetRoleDelivery(id)
            handoffCache.resetPlaybook(id)
            handoffCache.invalidatePromptSnapshot(id)
          } catch { /* 投递账本重置失败不挡本轮 */ }
          // /clear 之后无可交接内容（刚清过上下文就切引擎，或全新会话）：
          // 只落「切引擎」分隔线，不跑无意义的摘要卡 / 前言。
          const hasHandoff = summary.summary.trim().length > 0
          let handoffEvent: Record<string, unknown> | null = null
          if (hasHandoff) {
            handoffPreamble = buildHandoffPreamble(summary, providerLabel(fromProvider))
            handoffEvent = {
              from: fromProvider,
              to: toProvider,
              fallback: summary.fallback,
              summary: summary.summary,
              model: summary.model,
              tokens: summary.usage,
              costUsd: summary.costUsd,
              durationMs: summary.durationMs,
              messageCount: summary.messageCount,
            }
          }
          // 转录落交接卡（有摘要时，可回看）+ 切引擎分隔线。历史行全部保留。
          const handoffAt = new Date().toISOString()
          try {
            if (hasHandoff && handoffEvent) {
              sessionDao.insertMessage({
                id: crypto.randomUUID(), session_id: id, role: 'system',
                content: summary.summary, created_at: handoffAt,
                metadata: JSON.stringify({ displayType: 'handoff', handoff: handoffEvent }),
              })
            }
            sessionDao.insertMessage({
              id: crypto.randomUUID(), session_id: id, role: 'system',
              content: `—— 引擎已切至 ${providerLabel(toProvider)} ——`, created_at: handoffAt,
              metadata: JSON.stringify({ displayType: 'engine_switch', from: fromProvider, to: toProvider }),
            })
          } catch { /* 展示行落库失败不挡本轮 */ }
          // 收成最终统计行：客户端把同一位置的运行行换成 EngineHandoffCard。
          if (handoffEvent && live) {
            await turnStream.writeSSE({
              event: 'handoff_done',
              data: JSON.stringify(handoffEvent),
            })
          }
        }
        // Native SDK resume: the transcript (and its cache prefix) continues
        // across turns. A pointer whose transcript is gone is treated as cold and
        // cleared, so a restored DB never bricks the conversation.
        const resumeSessionId = resumeIdForProvider(session.provider, effectiveCwd, session.provider_session_id)
        if (session.provider_session_id && !resumeSessionId) {
          sessionDao.clearProviderSession(id)
          // The provider transcript is gone → the active role card must be replayed,
          // and so must the task playbook (the summary carrier no longer exists).
          // The prompt snapshot goes too: rebuilding is free on a cold transcript.
          cacheCtx.resetRoleDelivery(id)
          cacheCtx.resetPlaybook(id)
          cacheCtx.invalidatePromptSnapshot(id)
        }
        // 引擎刚切换：新引擎的第一次输入必须带上交接摘要（只进 providerMessage，
        // 不落用户消息 —— 转录里那条用户消息仍是人写的原话）。
        // Pi 的 /clear、/compact 由 provider 自己执行，命令正文不能加任何包装。
        const providerMessage = buildProviderMessage(providerContent, {
          provider: session.provider,
          handoffPreamble,
          reminder: turnReminder,
        })
        // 2026-11-25 用户：委派 doer 的回合开始 → 作战中（人刚答完，doer 接着干）；
        // 2026-11-27 用户：人自开会话从「待命」起下一轮同口径。
        if (doerDelegationId) {
          try { cabinProvider?.delegations?.markRunning(doerDelegationId) } catch { /* best effort */ }
        }
        // Step 1: Auto-compress long sessions
        await autoCompressSession(id, org, turnStream)

        if (aborted) {
          await turn.terminate('done', { session_id: id, aborted: true })
          return
        }

        // Step 2: Try Claude SDK integration (orchestration now handled by Main Agent route)
        // Per-turn debug snapshot (dock 「调试」). Created only after the
        // compression gate, so a turn that never reaches the provider leaves no
        // misleading "running" row. Server-originated wake turns are skipped:
        // they have no user prompt to inspect and would collide with a user
        // turn's transcript number. Best-effort by construction.
        const turnDebugDao = new SessionTurnDebugDAO(sessionDao.getDb())
        const turnDebug = body.ephemeral
          ? undefined
          : new TurnDebugRecorder({
              dao: turnDebugDao,
              sessionId: id,
              // Transcript turn number; `max` keeps the debug sequence monotonic
              // even if messages were compressed/deleted between turns.
              turnIndex: Math.max(sessionDao.countUserTurns(id), turnDebugDao.nextTurnIndex(id)),
              userMessageId: userMsgId,
              identity: turnDebugIdentity(session, roleState),
              roleCard,
              roleRevision: roleState.revision,
              model: model ?? null,
              effort: effort ?? null,
              cwd: effectiveCwd,
              providerMessage,
              systemPrompt,
              systemPromptHash: hashPrompt(systemPrompt),
              sdkOptions: {
                provider: sessionProvider,
                systemPrompt: { type: 'preset', preset: 'claude_code', appendChars: systemPrompt.length },
                model: model ?? null,
                effort: effort ?? null,
                resume: resumeSessionId ?? null,
                cwd: effectiveCwd,
                agents: Object.keys(agents ?? {}),
                mcpServers: Object.keys(turnMcpServers ?? {}),
                plugins: thread?.plugins ?? [],
                interruptible: true,
                settingSources: ['project', 'user'],
                allowDangerouslySkipPermissions: true,
                transientReminder: !!turnReminder,
              },
            })
        const onTurnResult = roleCard || playbookReminder?.full
          ? () => {
              if (roleCard) {
                cacheCtx.markRoleDelivered(id, roleState.revision)
                appendRoleSwitchEvent(sessionDao.getDb(), id, roleSwitchEventPayload(roleState, roleCard))
              }
              // Only a full send puts the playbook into the transcript.
              if (playbookReminder?.full) {
                cacheCtx.savePlaybookHash(id, playbookReminder.playbookHash)
              }
            }
          : undefined
        let llmResult = await tryClaudeSDK(userContent, systemPrompt, turnStream, id, org, sessionDao, undefined, undefined, model, effort, {
          streamId,
          resumeSessionId,
          // checkpoint：本轮用户消息 id 作为 SDK user uuid，transcript 里可按它 fork。
          messageUuid: !body.wake && !body.ephemeral ? userMsgId : undefined,
          providerMessage,
          agents,
          cwd: effectiveCwd,
          mcpServers: turnMcpServers,
          plugins: thread?.plugins,
          onBeforeToolCall: thread?.guard,
          onTurnComplete,
          turnDebug,
          isAborted: () => aborted,
          abortSignal: abortController.signal,
          env: contextWindowEnv(maxContext, autoCompact),
          ...(autoCompactPercent != null ? { autoCompactPercent } : {}),
          onContextInvalidated: () => { contextInvalidated = true },
          onAssistantMessageId: (mid: string) => { moaTurnMessageId = mid },
          onCompacted: (post) => compactPlanRegistry.noteCompacted(id, post),
          onResult: onTurnResult,
        })

        // ── design 38 · 轮末「压缩 → 续跑」循环 ──────────────────────────
        // 检查点存在且 remaining>0：注入 /compact（provider 本地命令）→ 代发
        // 「继续下一步」user 轮 → 再跑一步。停止钮 / 连续失败 / 上限都会把计划
        // 停在原地（已停止态）；此后用户点卡片 ✕ 或发下一句新指令即自动取消。
        if (!thread && !body.wake && !body.ephemeral && !planCancelRun) {
          const currentResume = () => {
            const row = sessionDao.findSessionById(id)
            return row
              ? resumeIdForProvider(row.provider === 'pi' ? 'pi' : 'claude', effectiveCwd, row.provider_session_id)
              : undefined
          }
          const haltPlan = async (reason?: string) => {
            const halted = compactPlanRegistry.halt(id)
            if (!halted || halted.cancelled) return
            try {
              await emitPlanRow(insertPlanRow(
                'system',
                compactPlanHaltText(halted, reason),
                { displayType: 'compact_plan_halt', plan: { runId: halted.runId, halted: true } },
              ))
            } catch { /* 展示行失败不挡收轮 */ }
          }
          let turns = 0
          let compactFailures = 0
          while (!aborted && !llmResult.failed) {
            const run = compactPlanRegistry.get(id)
            // finished = 已发过收口回执；不再重发（否则每轮对话末尾都会多一张计划卡）。
            if (!run || run.cancelled || run.halted || run.finished) break
            // 最后一步的检查点会把 running 置 false —— 必须先判「是否已走完」，
            // 否则收口回执永远发不出来。
            if (doneSteps(run) >= run.steps.length) {
              compactPlanRegistry.finish(id)
              // 2026-12-05 用户：计划开始时转录里不展示计划卡（进度只在输入框上方）；
              // 全部收口后，在最后一条内容之后补一条完整计划卡作为收口回执。
              try {
                await emitPlanRow(insertPlanRow(
                  'system',
                  `✦ 步骤计划 · ${run.steps.length} 步 · 每步收轮后 ⛁ 压缩一次`,
                  { displayType: 'compact_plan_done', plan: { runId: run.runId, steps: run.steps } },
                ))
              } catch { /* 收口回执失败不挡收轮 */ }
              break
            }
            if (!run.running) break
            if (turns >= DEFAULT_COMPACT_MAX_TURNS) {
              await haltPlan('超过自动续跑上限')
              break
            }
            turns++
            // 1) 轮末确定性压缩（最小增量守卫；失败最多容忍一次）
            if (compactPlanRegistry.shouldCompact(id)) {
              const compactOutcome = await tryClaudeSDK('/compact', systemPrompt, turnStream, id, org, sessionDao, undefined, undefined, model, effort, {
                streamId,
                resumeSessionId: currentResume(),
                // 本地命令正文不能加任何包装（provider 靠它识别 /compact）。
                providerMessage: '/compact',
                agents,
                cwd: effectiveCwd,
                mcpServers: turnMcpServers,
                isAborted: () => aborted,
                abortSignal: abortController.signal,
                env: contextWindowEnv(maxContext, autoCompact),
                onContextInvalidated: () => { contextInvalidated = true },
                onAssistantMessageId: (mid: string) => { moaTurnMessageId = mid },
                onCompacted: (post) => compactPlanRegistry.noteCompacted(id, post),
              })
              if (compactOutcome.aborted) { llmResult = compactOutcome; break }
              if (compactOutcome.failed) {
                compactFailures++
                if (compactFailures >= 2) {
                  await haltPlan('连续压缩失败，停下等人')
                  break
                }
              }
            }
            // 2) 代发续跑轮（用户可见，带 via='auto-continue' 标记）
            const live = compactPlanRegistry.get(id)
            if (!live || live.cancelled) break
            const prompt = compactContinuePrompt(live)
            if (!prompt) break
            const continueRowId = crypto.randomUUID()
            const at = new Date().toISOString()
            const continueMeta = { via: 'auto-continue', planId: live.runId, step: doneSteps(live) + 1, checkpoint: false }
            sessionDao.insertMessage({
              id: continueRowId, session_id: id, role: 'user',
              content: prompt, created_at: at, metadata: JSON.stringify(continueMeta),
            })
            sessionDao.updateLastMessageAt(id, at)
            await emitPlanRow({
              id: continueRowId, session_id: id, role: 'user', content: prompt, created_at: at,
              is_summary: false, is_compressed: false, is_edited: false,
              ...continueMeta,
            })
            llmResult = await tryClaudeSDK(
              prompt, systemPrompt, turnStream, id, org, sessionDao, undefined, undefined, model, effort,
              {
                streamId,
                resumeSessionId: currentResume(),
                messageUuid: continueRowId,
                providerMessage: buildProviderMessage(prompt, {
                  provider: session.provider,
                  reminder: turnReminder,
                }),
                agents,
                cwd: effectiveCwd,
                mcpServers: turnMcpServers,
                plugins: thread?.plugins,
                onTurnComplete,
                isAborted: () => aborted,
                abortSignal: abortController.signal,
                env: contextWindowEnv(maxContext, autoCompact),
                onContextInvalidated: () => { contextInvalidated = true },
                onAssistantMessageId: (mid: string) => { moaTurnMessageId = mid },
                onCompacted: (post) => compactPlanRegistry.noteCompacted(id, post),
              },
            )
          }
          // 失败 / 停止 / 上限收尾：计划只要没走完且没被取消，就留在输入框上方
          // 标「已停止」，绝不由界面自己关掉。
          const leftover = compactPlanRegistry.get(id)
          if (leftover && !leftover.cancelled && leftover.running) {
            await haltPlan(aborted ? undefined : llmResult.error?.message)
          }
        }

        // Step 3: exactly one terminal frame, always. The old canned
        // `sendFallbackResponse` made every SDK failure look like an assistant
        // reply ("收到消息…") and could append a second bubble after a partial.
        // A failure is now reported as a failure (and persisted by
        // tryClaudeSDK); a stop closes with `done{aborted}` so any other tab
        // tailing this stream settles too.
        if (llmResult.aborted) {
          await turn.terminate('done', { session_id: id, aborted: true })
        } else if (llmResult.failed) {
          await turn.terminate('error', {
            session_id: id,
            code: llmResult.error?.code ?? 'PROVIDER_ERROR',
            message: llmResult.error?.message ?? '本轮运行失败',
          })
        } else {
          await turn.terminate('done', llmResult.done ?? { session_id: id })
        }
        // 新建开发任务：首轮结束后让 AI 总结任务标题（名字仍等于这条消息的
        // 确定性截串才替换）。放在主调用之后跑 —— 起名请求若与主流并发，会
        // 和共享 LLMCallTracker 的 message_delta 抢同一批 active call。
        if (llmResult.generated && !aborted && thread && !body.wake) {
          taskThread?.maybeAdoptSmartTaskName(id, userContent)
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error('[agent-chat] turn failed before settlement:', msg)
        await turn.terminate('error', { session_id: id, code: 'STREAM_ERROR', message: msg })
      } finally {
        // Compaction / `/clear` landed during the turn: the provider transcript
        // no longer carries the one-shot context. Reset AFTER the turn's
        // markRoleDelivered ran, so the next turn re-sends the role card and the
        // full task playbook exactly once.
        if (contextInvalidated) {
          try {
            cacheCtx.resetRoleDelivery(id)
            cacheCtx.resetPlaybook(id)
            // Compaction / `/clear` rewrote or dropped the provider transcript:
            // the cache is cold, so rebuild the prompt from current memory.
            cacheCtx.invalidatePromptSnapshot(id)
          } catch {
            // delivery bookkeeping — never mask the turn outcome
          }
        }
        setActiveStreamBackgroundTasks(id, null)
        unregisterActiveStream(id, streamId)
        // 2026-11-25 用户：doer 这一轮结束了还没交结论（cabin_delegation_done 会把
        // 状态置 done）→ 回到「等你答」。否则 state 永远停在 running，编队一直显示
        // 作战中、秒表空转 —— 会话明明已经回复了人，却看起来还在干。
        // 2026-11-27 用户：人自开的会话同理回「待命」（markIdle）—— 没人等它答话。
        if (doerDelegationId) {
          try {
            if (doerDelegationOrigin === "user") cabinProvider?.delegations?.markIdle(doerDelegationId)
            else cabinProvider?.delegations?.markWaitingInput(doerDelegationId)
          } catch { /* best effort */ }
        } else if (!thread && session.cabin_id) {
          // 2026-11-27 用户：人自开会话的委派行可能在本轮开始后才登记（先建会话、
          // 发首条消息，再登记）—— 收轮时补查一次，别让它停在「作战中」。
          try {
            const row = sessionDao.getDb().prepare(
              "SELECT id, origin FROM cabin_delegations WHERE doer_session_id = ? LIMIT 1",
            ).get(id) as { id?: string; origin?: string } | undefined
            if (row?.id) {
              if (row.origin === "user") cabinProvider?.delegations?.markIdle(row.id)
              else cabinProvider?.delegations?.markWaitingInput(row.id)
            }
          } catch { /* best effort */ }
        }
        // 回合收尾：不让 background_runs 留下永久 running 的行。
        try { getBackgroundRuns().closeRunning(id) } catch { /* 观测面失败不影响收轮 */ }
        notifyWake('done')
        // Closes after the terminal frame has been flushed (terminate awaits
        // the serialized write chain).
        turn.close()
      }
    })
  })

  // ── 追加输入（后台等待期）────────────────────────────────────────────
  // 2026-11-23 用户 #8：`run_in_background` 的服务还在跑时，模型空闲等唤醒，
  // 这段时间用户继续说话不该被「会话忙」挡住。普通 /chat 会开第二条 SDK 查询
  // （与后台唤醒并发 resume 同一会话 → 只拿到回放空回复，2026-11-10 事故），
  // 所以这里把消息注进**同一条** provider 查询的输入流 —— SDK 0.3.318 真机
  // 实测：注入轮与后台唤醒轮共用同一个 query，互不吞并。
  // 只在 background-wait 阶段接受；生成中 / 没有后台等待一律 409。
  app.post('/sessions/:id/chat/inject', async (c) => {
    const org = c.req.header('X-Octopus-Org') || (c.get('org') as string) || ''
    const id = c.req.param('id')

    let body: { message?: string; meta?: { via?: 'items'; itemIds?: string[] } }
    try {
      body = await c.req.json()
    } catch {
      return c.json(createAgentError('INVALID_PARAM', 'Invalid JSON body'), 400)
    }
    const message = body.message?.trim()
    if (!message) return c.json(createAgentError('INVALID_PARAM', 'message is required'), 400)

    // 事项投递（2026-12-04 舱事项 IT-2）：后台等待期把事项投给会话，以前一律被
    // 挡在队列里等「本轮收口」—— 而 pi 有常驻后台任务时那一轮根本不收口，
    // 事项就一直吊着。注入通道能送达，但这条路径带不上 metadata，事项状态
    // 永远停在 todo。这里补齐：正文按 todo 事项兜底、落库带 via/items，
    // 并把事项标成 delivered（与普通 /chat 完全同口径）。
    const itemIds = Array.isArray(body.meta?.itemIds)
      ? body.meta!.itemIds.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 50)
      : []
    const viaItems = body.meta?.via === 'items' && itemIds.length > 0

    const session = sessionDao.findSessionById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }

    // 正文兜底：客户端只带了标题时按 cabin_items 真源补齐（旧客户端 / 编辑
    // 竞态），否则模型只看到一句话的标题，事项正文全丢。
    let content = message
    if (viaItems && session.cabin_id) {
      try {
        content = expandItemDelivery(
          message,
          new CabinItemService(sessionDao.getDb()).getMany(session.cabin_id, itemIds),
        ).content
      } catch { /* 事项表不可用不影响对话本身 */ }
    }

    const target = findBackgroundWaitStream(id)
    if (!target) {
      return c.json(
        createAgentError('STREAM_IN_PROGRESS', '该会话当前不在「等后台」阶段，请走普通发送', {
          phase: getActiveStreamPhase(id),
        }),
        409,
      )
    }
    // 先注入再落库：通道已关（回合正好收尾）时，这条消息不该进转录。
    // id 同时作为 SDK uuid 注入，注入消息也能成为 /rewind 目标。
    const injectedId = crypto.randomUUID()
    if (!target.inject(content, injectedId)) {
      return c.json(createAgentError('STREAM_IN_PROGRESS', '上一轮正在收尾，请稍后重试'), 409)
    }

    // 2026-12-04 用户实机（舱事项 IT-1，pi）：注入的是一条**本地命令**
    // （/compact、/clear）时，provider 会在同一条流里同步把它跑完（压缩大历史
    // 可能要一两分钟）。这期间相位必须离开 background-wait —— 否则
    // findBackgroundWaitStream 依旧放行，后续每条消息都「注入成功 + 落库」，
    // 而 provider 内部会因为「Cannot submit a prompt while compaction is in
    // progress」全部丢掉：消息躺在转录里永远得不到回复，用户只能重发一遍。
    // 切成 generating 后，后到的注入会被拒成 409 → 客户端转排队（不落库），
    // 命令跑完由 consume 循环的 local_command_output 分支切回来并推 turn_phase。
    // 不区分 provider：claude 的 /compact 同样会占住输入通道。
    // 记下原相位，回执到达时按它恢复（用 backgroundTasks 推断不可靠）。
    if (/^\/(compact|clear)\b/.test(message)) {
      markLocalCommandResumePhase(id, target.streamId, 'background-wait')
      setActiveStreamPhase(id, target.streamId, 'generating')
    }

    const now = new Date().toISOString()
    sessionDao.insertMessage({
      id: injectedId, session_id: id, role: 'user',
      content, created_at: now,
      metadata: JSON.stringify(viaItems ? { via: 'items', items: itemIds, checkpoint: true } : { checkpoint: true }),
    })
    sessionDao.updateLastMessageAt(id, now)
    // 投递 = 事项 todo → delivered（幂等）。落点写回事项，便于排障 / 回执对账。
    if (viaItems && session.cabin_id) {
      try {
        new CabinItemService(sessionDao.getDb()).deliver(session.cabin_id, itemIds, {
          sessionId: id, messageId: injectedId,
        })
      } catch { /* 事项表不可用不影响对话本身 */ }
    }
    if (session.cabin_id) {
      try {
        getCabinToolsProvider()?.service.activity(session.cabin_id)
      } catch { /* 活性信号尽力而为 */ }
    }
    // 与普通发送同一个销账入口（在作者线程里说话 = 提问已答）。
    try {
      getChatEventBridge().markAuthorAskAnswered(id, { via: 'direct' })
    } catch { /* bridge off */ }

    return c.json({ injected: true, session_id: id }, 202)
  })

  // ── /rewind 回溯（2026-12-02 用户）────────────────────────────────────
  // 只倒上下文：历史 / 账本原样保留，provider 指针换到 fork 出来的短转录。
  // 目标 user 消息的本地 id 就是它在 SDK transcript 里的 uuid（checkpoint）。
  app.post('/sessions/:id/rewind', async (c) => {
    const id = c.req.param('id')
    let body: { messageId?: string }
    try {
      body = await c.req.json()
    } catch {
      return c.json(createAgentError('INVALID_PARAM', 'Invalid JSON body'), 400)
    }
    const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : ''
    if (!messageId) return c.json(createAgentError('INVALID_PARAM', 'messageId is required'), 400)

    const session = sessionDao.findSessionById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    if (isStreamActive(id)) {
      return c.json(
        createAgentError('STREAM_IN_PROGRESS', '本轮回复仍在生成中，结束后再回溯', {
          phase: getActiveStreamPhase(id),
        }),
        409,
      )
    }

    // cwd 解析与发送路径一致（任务线程会切目录，转录也要先搬过去）。
    const sessionCwd = session.cwd
      ? path.resolve(session.cwd.replace(/^~/, os.homedir()))
      : getAgentDir()
    const thread = taskThread?.resolveForSession({
      id,
      clone_name: session.clone_name ?? null,
    }) ?? null
    const effectiveCwd = thread?.cwd ?? sessionCwd
    if (thread && session.provider_session_id && path.resolve(sessionCwd) !== path.resolve(effectiveCwd)) {
      migrateProviderTranscript(sessionCwd, effectiveCwd, session.provider_session_id)
    }

    try {
      const rewindProvider = getProvider(session.provider === 'pi' ? 'pi' : 'claude')
      const result = await new RewindService({ sessionDao, provider: rewindProvider })
        .performRewind({ sessionId: id, targetMessageId: messageId, cwd: effectiveCwd })
      // fork 出来的转录切掉了目标之后的回合：角色卡 / playbook 可能不在其中，
      // 让下一轮重发一次（一次性投递账本，重复一次无害，缺失会丢身份约束）。
      try {
        const cacheCtx = new SessionCacheContextDAO(sessionDao.getDb())
        cacheCtx.resetRoleDelivery(id)
        cacheCtx.resetPlaybook(id)
        // The forked transcript is a different prefix — refresh the prompt too.
        cacheCtx.invalidatePromptSnapshot(id)
      } catch { /* 投递账本重置失败不影响回溯本身 */ }
      return c.json({ success: true, session_id: id, ...result })
    } catch (err) {
      return respondRewindError(c, err)
    }
  })

  // 撤销只允许最近一次回溯，且其后没有任何消息（rowid 判定，避免同毫秒误判）。
  app.post('/sessions/:id/rewind/:markerId/undo', async (c) => {
    const id = c.req.param('id')
    const markerId = c.req.param('markerId')
    const session = sessionDao.findSessionById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    if (isStreamActive(id)) {
      return c.json(createAgentError('STREAM_IN_PROGRESS', '本轮回复仍在生成中，结束后再撤销'), 409)
    }
    try {
      new RewindService({ sessionDao, provider: getProvider(session.provider === 'pi' ? 'pi' : 'claude') })
        .undoRewind({ sessionId: id, markerId })
      return c.json({ success: true, session_id: id })
    } catch (err) {
      return respondRewindError(c, err)
    }
  })

  function respondRewindError(c: any, err: unknown) {
    if (err instanceof RewindError) {
      const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'INVALID_PARAM' ? 400 : 409
      return c.json(createAgentError(err.code, err.message), status)
    }
    const msg = err instanceof Error ? err.message : String(err)
    return c.json(createAgentError('INTERNAL_ERROR', msg), 500)
  }

  // ── Stop generation ──────────────────────────────────────────────────
  app.post('/sessions/:id/stop', async (c) => {
    try {
      const org = c.req.header('X-Octopus-Org') || (c.get('org') as string) || ''
      const id = c.req.param('id')
      const result = await getAgentService().stopChat(org, id)
      return c.json({ success: true, ...result })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json(createAgentError('INTERNAL_ERROR', msg), 500)
    }
  })

  // ── Private helpers ──────────────────────────────────────────────────

  function runSelfCheck(): void {
    const selfCheckMarker = path.join(getAgentDir(), '.self-check-last')
    const shouldSelfCheck = !fs.existsSync(selfCheckMarker) ||
      (Date.now() - fs.statSync(selfCheckMarker).mtimeMs) > 7 * 24 * 60 * 60 * 1000
    if (!shouldSelfCheck) return
    try {
      const dailyDir = getDailyMemoryDir()
      const experiencesDir = getExperiencesDir()
      if (fs.existsSync(dailyDir)) {
        const files = fs.readdirSync(dailyDir).filter(f => f.endsWith('.md')).sort().reverse().slice(0, 7)
        const allContent = files.map(f => { try { return fs.readFileSync(path.join(dailyDir, f), 'utf-8') } catch { return '' } }).join('\n')
        const words = allContent.toLowerCase().match(/\b[a-z一-鿿]{2,}\b/g) ?? []
        const freq = new Map<string, number>()
        for (const w of words) freq.set(w, (freq.get(w) ?? 0) + 1)
        const patterns = [...freq.entries()].filter(([, c]) => c >= 3).map(([w]) => w).slice(0, 10)
        if (patterns.length > 0) {
          if (!fs.existsSync(experiencesDir)) fs.mkdirSync(experiencesDir, { recursive: true })
          const now = new Date().toISOString()
          fs.writeFileSync(
            path.join(experiencesDir, `self-check-${now.replace(/[:.]/g, '-')}.md`),
            `# 自检经验 ${now}\n\n## 重复模式\n${patterns.map(p => `- ${p}`).join('\n')}\n`, 'utf-8',
          )
        }
      }
      fs.writeFileSync(selfCheckMarker, new Date().toISOString(), 'utf-8')
    } catch { /* non-fatal */ }
  }

  async function autoCompressSession(id: string, org: string, stream: any): Promise<void> {
    try {
      const compressService = getSessionCompressService(org)
      if (compressService.needsCompression(id)) {
        await compressService.compressSession(id)
        await stream.writeSSE({
          event: 'status',
          data: JSON.stringify({ status: 'compressed', message: '会话上下文已压缩' }),
        })
      }
    } catch { /* non-fatal */ }
  }

  async function tryClaudeSDK(
    message: string, systemPrompt: string, stream: any, sessionId: string,
    org: string, sessionDao: AgentSessionDAO, orchestrationResult: string | undefined,
    orchestrationFullResult: any, model?: string, effort?: EffortLevel,
    extra?: {
      /** The owning active-stream id (phase / injection registry key). */
      streamId?: string
      resumeSessionId?: string
      /** 本轮用户消息 id —— 盖成 SDK user uuid，供 /rewind 定位转录切点。 */
      messageUuid?: string
      /** Message actually sent to the provider (raw + role card/@ reminder). */
      providerMessage?: string
      /** Stable SDK agents map (full expert roster) — never changes per turn. */
      agents?: Record<string, OctopusAgentDef>
      /** Session cwd (workspace/selected directory); defaults to agent home. */
      cwd?: string
      /** In-process MCP servers (workflow control tools). */
      mcpServers?: Record<string, unknown>
      /** Stable skill-discovery set for a task thread (agent + author + home). */
      plugins?: Array<{ type: 'local'; path: string }>
      /** Per-turn write guard (author fence / doer batch fence / read-only). */
      onBeforeToolCall?: (toolName: string, input: unknown) => Promise<{ allow: boolean; reason?: string } | undefined>
      /** After the turn: land [quick-edit] commits for a task thread. */
      onTurnComplete?: () => Promise<void> | void
      /** Called once when the turn produces a result (mark role card delivered). */
      onResult?: () => void
      /** 本轮 assistant 行 id 创建 / 轮转时回传（异步 MoA 账本精确归属）。 */
      onAssistantMessageId?: (id: string) => void
      /** Provider transcript was rewritten (compaction) or dropped (`/clear`).
       *  The route resets one-shot delivery state when the turn settles, so the
       *  NEXT turn re-sends the role card and the full task playbook. */
      onContextInvalidated?: () => void
      /** design 38：本轮真的发生了一次压缩（计划卡计次 / token 基线）。 */
      onCompacted?: (postTokens?: number) => void
      /** Dock 「调试」 recorder — observes the provider stream + finalizes the row. */
      turnDebug?: TurnDebugRecorder
      /** Stop-button probe: the owning stream's abort flag (checked每 chunk). */
      isAborted?: () => boolean
      /** Hard-abort the provider query (stop button) — ends the SDK iterator now. */
      abortSignal?: AbortSignal
      /** 追加进 SDK 子进程的 env（Composer 的上下文档钉成有效窗口）。 */
      env?: Record<string, string>
      /** Pi：自动压缩点（窗口百分比）；provider 换算成 reserveTokens 覆盖默认。 */
      autoCompactPercent?: number
    },
  ): Promise<TryClaudeSDKOutcome> {
    const resumeSessionId = extra?.resumeSessionId
    const providerMessage = extra?.providerMessage ?? message
    const turnDebug = extra?.turnDebug
    let resultNotified = false
    let generated = false
    /** 首轮 result 之后又来了一条 assistant message = 后台任务唤醒的续轮。 */
    let continuationMarked = false
    /** 当前 assistant message 是否已经流过正文（result 只在没流过时补内容）。 */
    let streamedSinceMessageStart = false
    /** First provider/stream failure. Set once — later chunks are ignored. */
    let failure: TurnErrorInfo | undefined
    // 用户已按停止：停止后只继续消费账本所需的 result/error（见 consume）。
    let stopped = false
    let fullContent = ''
    let fullThinking = ''
    const currentToolCalls: Array<{ id: string; name: string; input?: unknown; result?: unknown; status?: string }> = []
    /** AskUserQuestion 的 questions（2026-11-16，design 23 §2）：interactionSession
     *  deny 后本轮就此收尾，把问题正文随 assistant 行一并落库 —— 舱的 attention
     *  推导（cabin-service.gatherAsks）只认 metadata.displayType，缺了它作者提问
     *  就永远进不了「需要你」。落的是 provider 的原始 wrapper
     *  `{ questions: [...] }`（与 tool input / SSE 逐字一致）。 */
    let askQuestions: unknown = null
    // 流式时间线（与客户端 StreamTimelineItem 同形）：thinking/text 段 + 工具 id，
    // 按到达顺序。写进 partial 的 metadata，切走再切回的会话据此原样重建实时块
    // （2026-10-29 用户：切回来只见一条「已完成」外观的消息 +「Agent 思考中」）。
    type TurnTimelineEntry =
      | { kind: 'thinking'; text: string }
      | { kind: 'text'; text: string }
      | { kind: 'tool'; id: string }
    const turnTimeline: TurnTimelineEntry[] = []
    const pushTimeline = (entry: TurnTimelineEntry) => {
      if (entry.kind === 'tool') { turnTimeline.push(entry); return }
      const last = turnTimeline[turnTimeline.length - 1]
      if (last && last.kind === entry.kind) last.text += entry.text
      else turnTimeline.push({ kind: entry.kind, text: entry.text })
    }
    const timelineMetadata = () =>
      turnTimeline.length > 0 ? JSON.stringify({ timeline: turnTimeline }) : null
    // "关闭不丢失"：流式期间增量写同一条 assistant partial（metadata.streaming），
    // 刷新/重开时前端用 running + messages 轮询续看；轮次结束再原地 finalize。
    // 2026-11-23 #8：后台等待期用户追加消息（/chat/inject）会开启新一轮 ——
    // 下一轮 message_start 时把上一行收口、换一个新 id，转录顺序才是
    // 「助手(前半) → 用户(追加) → 助手(回答)」，而不是回答并进前半行。
    let assistantMsgId = crypto.randomUUID()
    extra?.onAssistantMessageId?.(assistantMsgId)
    let partialRowId: string | null = null
    let rotateBeforeNextMessage = false
    /** 尾缘补刷定时器：模型停在半句转入后台等待 / 长工具时不再来 chunk，
     *  只在下个 chunk 检查节流会让 DB 里的 partial 永远缺最后一截正文
     *  （2026-12-14 用户：切回 / 刷新会话看到「…尤其看值」就断在半句）。 */
    let partialFlushTimer: ReturnType<typeof setTimeout> | undefined
    /** 本行已收口 —— 迟到的补刷不得把它改写回 streaming。 */
    let partialSettled = false
    const clearPartialFlushTimer = () => {
      if (partialFlushTimer) { clearTimeout(partialFlushTimer); partialFlushTimer = undefined }
    }
    // Wrapper for the messages.tool_calls column. Write null when there is
    // nothing to keep — JSON.stringify of all-undefined fields persists "{}",
    // a truthy non-iterable that readers can hand to the transcript UI (which
    // iterates it) and blank the whole app.
    const serializeTurnExtras = (thinking: string, tools: unknown[]): string | null =>
      thinking || tools.length > 0
        ? JSON.stringify({
            thinking: thinking || undefined,
            tool_calls: tools.length > 0 ? tools : undefined,
          })
        : null
    // 中途失败 / 没有正文 / 用户按停止时把 partial 收尾，避免永久 streaming。
    // interrupted=true 是「停止按钮」的语义：行必须落成「本轮被截断」，否则
    // 用户中断后重开只看到一条普通消息，好像那一轮没发生过（2026-10-29 用户）。
    // 首次 flush 之前就被停掉时行还没插过 —— 这里补插，内容一点不丢。
    // error 存在时同样必须留痕（即使没有正文）：刷新后仍能看到「本轮运行失败」。
    const finalizePartial = (interrupted: boolean, error?: TurnErrorInfo) => {
      partialSettled = true
      clearPartialFlushTimer()
      const hasPayload = !!partialRowId || !!fullContent || !!fullThinking || currentToolCalls.length > 0 || !!error
      // 非中断路径（错误收尾）没内容就没有可收的；中断路径必须留痕 —— 模型还没
      // 吐第一个字就被停时，这一行空的「本轮被截断」就是用户要的中断状态。
      if (!hasPayload && !interrupted) return
      try {
        const assistantNow = new Date().toISOString()
        const toolCallsJson = serializeTurnExtras(
          fullThinking,
          currentToolCalls.map((tc) => {
            const terminal = tc.status === 'success' || tc.status === 'result' || tc.status === 'fail'
            return terminal ? tc : { ...tc, status: 'fail' }
          }),
        )
        const meta: {
          timeline?: TurnTimelineEntry[]
          interrupted?: boolean
          error?: TurnErrorInfo
          displayType?: 'ask_user_question'
          questions?: unknown
        } = {}
        if (turnTimeline.length > 0) meta.timeline = turnTimeline
        if (interrupted) meta.interrupted = true
        if (error) meta.error = error
        // 与 clone / main-agent / InteractionService 同构：问题卡重开可恢复，
        // 舱 attention 也能从 metadata 直接推导出「待回答」。
        if (askQuestions) {
          meta.displayType = 'ask_user_question'
          meta.questions = askQuestions
        }
        const metadata = Object.keys(meta).length > 0 ? JSON.stringify(meta) : null
        if (partialRowId) {
          sessionDao.updateMessage(assistantMsgId, {
            content: fullContent, tool_calls: toolCallsJson, metadata,
          })
        } else {
          sessionDao.insertMessage({
            id: assistantMsgId, session_id: sessionId, role: 'assistant',
            content: fullContent, tool_calls: toolCallsJson, metadata,
            created_at: assistantNow,
          })
          partialRowId = assistantMsgId
        }
        sessionDao.updateLastMessageAt(sessionId, assistantNow)
      } catch (err: unknown) {
        console.error(
          '[agent-chat] partial finalize failed (non-fatal):',
          err instanceof Error ? err.message : String(err),
        )
      }
    }
    /** 追加输入开启的新一轮：上一行收口、换新 id / 清空本轮缓冲。
     *  用户消息行已由 /chat/inject 先落库，新行的 created_at 必然晚于它 ——
     *  转录顺序「助手(前半) → 用户(追加) → 助手(回答)」才对（2026-11-23 #8）。 */
    const rotateAssistantRow = () => {
      if (partialRowId || fullContent || fullThinking || currentToolCalls.length > 0 || turnTimeline.length > 0) {
        finalizePartial(false)
      }
      clearPartialFlushTimer()
      assistantMsgId = crypto.randomUUID()
      extra?.onAssistantMessageId?.(assistantMsgId)
      partialRowId = null
      // 新行未收口：尾缘补刷重新生效。
      partialSettled = false
      fullContent = ''
      fullThinking = ''
      currentToolCalls.length = 0
      turnTimeline.length = 0
      askQuestions = null
      streamedSinceMessageStart = false
    }
    const RESUME_FAILED = Symbol('resume-failed')
    const isResumeFailure = isResumeFailureMessage

    try {
      // Provider is chosen per session at birth ('claude' default / 'pi').
      // Legacy rows without the column read back as undefined → 'claude'.
      const providerName = sessionDao.findById(sessionId)?.provider === 'pi' ? 'pi' : 'claude'
      const provider = getProvider(providerName)
      const cwd = extra?.cwd ?? getAgentDir()
      const turnStartedAtMs = Date.now()

      let lastFlushAt = 0
      const partialFlushMs = 500
      const partialToolCalls = () => serializeTurnExtras(fullThinking, currentToolCalls)
      const flushPartialNow = () => {
        try {
          if (!fullContent && !fullThinking && currentToolCalls.length === 0) return
          lastFlushAt = Date.now()
          const toolCallsJson = partialToolCalls()
          const metadata = JSON.stringify({
            streaming: true,
            ...(turnTimeline.length > 0 ? { timeline: turnTimeline } : {}),
            ...(askQuestions ? { displayType: 'ask_user_question', questions: askQuestions } : {}),
          })
          if (!partialRowId) {
            sessionDao.insertMessage({
              id: assistantMsgId, session_id: sessionId, role: 'assistant',
              content: fullContent, tool_calls: toolCallsJson, metadata,
              created_at: new Date().toISOString(),
            })
            partialRowId = assistantMsgId
          } else {
            sessionDao.updateMessage(assistantMsgId, { content: fullContent, tool_calls: toolCallsJson, metadata })
          }
        } catch (err: unknown) {
          console.error(
            '[agent-chat] partial flush failed (non-fatal):',
            err instanceof Error ? err.message : String(err),
          )
        }
      }
      const maybeFlushPartial = () => {
        if (partialSettled) return
        const wait = partialFlushMs - (Date.now() - lastFlushAt)
        if (wait > 0) {
          if (partialFlushTimer) return
          partialFlushTimer = setTimeout(() => {
            partialFlushTimer = undefined
            if (!partialSettled && !stopped) flushPartialNow()
          }, wait)
          ;(partialFlushTimer as unknown as { unref?: () => void }).unref?.()
          return
        }
        flushPartialNow()
      }

      // 中断收尾（2026-10-31）：停止后不再推流、不再追加正文（partial 冻结在
      // 停止点），但必须继续消费 provider 的收尾 result —— 流式输入 +
      // `Query.interrupt()` 下，被中断轮仍会产出一条 error result，里面带着
      // 已完成模型调用的真实 usage；break 掉消费循环会让它永远到不了账本。
      /**
       * 自动压缩回执（2026-12-11 用户）：Claude 原生 / Pi 钩子到点后，在转录里
       * 落一条与「⇄ 上下文交接」同款的单行 meta 行 —— token 变化 + 我方价表
       * 现算的 ￥。费用**不读** provider 的 cost 字段（pi 注册表 / models.yaml
       * 常为 0）：一律用 llm_calls 同源的 billing_price_config 现算。
       */
      type CompactUsage = {
        inputTokens: number
        outputTokens: number
        cacheReadTokens: number
        cacheCreationTokens: number
      }
      const emitAutoCompactReceipt = async (
        tokenChange: { before?: number; after?: number; dropped?: number; durationMs?: number },
        usage: CompactUsage | undefined,
        compactModel: string | undefined,
        point: number | null,
      ) => {
        let costUsd: number | null = null
        if (usage && tokenUsageDao) {
          try {
            costUsd = new BillingDAO(sessionDao.getDb())
              .previewCost(compactModel ?? null, Date.now(), usage)
              .cost_usd
          } catch { /* 未配价 / 报价失败 → 显示「未定价」，不猜价 */ }
        }
        const meta = {
          provider: providerName,
          before: tokenChange.before ?? 0,
          after: tokenChange.after ?? 0,
          ...(tokenChange.dropped != null ? { dropped: tokenChange.dropped } : {}),
          ...(tokenChange.durationMs != null ? { durationMs: tokenChange.durationMs } : {}),
          model: compactModel ?? null,
          usage: usage ?? null,
          costUsd,
          point,
          mode: providerName === 'pi' ? 'hook' : 'native',
        }
        try {
          sessionDao.insertMessage({
            id: crypto.randomUUID(), session_id: sessionId, role: 'system',
            content: '', created_at: new Date().toISOString(),
            metadata: JSON.stringify({ displayType: 'auto_compact', autoCompact: meta }),
          })
        } catch { /* 回执落库失败不挡本轮 */ }
        try {
          await stream.writeSSE({ event: 'auto_compact', data: JSON.stringify(meta) })
        } catch { /* SSE 已关（客户端走了）→ 刷新后仍能从库里看到 */ }
      }
      /** Claude 的 compact_boundary 不带用量：推迟到 result 的 modelUsages 再结算。 */
      let pendingAutoCompact: { before?: number; after?: number; dropped?: number; durationMs?: number } | null = null

      const consume = async (resume: string | undefined) => {
        setActiveStreamPhase(sessionId, extra?.streamId, 'generating')
        for await (const chunk of provider.sendQuery(providerMessage, cwd, resume, {
          systemPrompt: { type: 'preset', preset: 'claude_code', append: systemPrompt },
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(extra?.messageUuid ? { messageUuid: extra.messageUuid } : {}),
          ...(extra?.env ? { env: extra.env } : {}),
          ...(extra?.autoCompactPercent != null
            ? { autoCompactPercent: extra.autoCompactPercent }
            : {}),
          ...(extra?.agents ? { agents: extra.agents } : {}),
          // 分身是动态的（用户可随时新建），所以 Task 工具不写死名单：
          // 不在本轮 roster 里的名字由 server 现场去文件系统解析。
          resolveAgent: resolveAnySubagent,
          ...(extra?.mcpServers ? { mcpServers: extra.mcpServers } : {}),
          ...(extra?.plugins ? { plugins: extra.plugins } : {}),
          ...(extra?.onBeforeToolCall ? { onBeforeToolCall: extra.onBeforeToolCall } : {}),
          // 流式输入模式：停止按钮用 interrupt() 而非硬杀，换取带用量的 result。
          interruptible: true,
          // 2026-11-04：`run_in_background` 的 Bash 在首轮 result 后仍在跑；
          // 不继续消费的话 query 会被关掉，后台任务完成后的唤醒永远到不了
          // （用户表现为「Agent 说稍后汇报，然后会话死掉」）。
          awaitBackgroundTasks: true,
          // 2026-11-23 用户 #8：后台等待期的追加输入通道。注入成功 = 用户已经在
          // 这条线程里说话了 → 下一轮 message_start 换新的 assistant 行。
          onInputChannel: (push) => {
            if (!extra?.streamId) return
            attachActiveStreamInput(sessionId, extra.streamId, (text, uuid) => {
              if (!push(text, uuid)) return false
              // 注入前把当前这一行立刻落库：行还没到 500ms 的增量 flush 时，
              // 等到下一轮 message_start 才落会让它的 created_at 晚于用户消息
              // —— 重载后转录顺序变成「用户(追加) → 助手(前半)」。这里落库时
              // 仍在 /chat/inject 写用户行之前，顺序才是对的。
              if (partialRowId || fullContent || fullThinking || currentToolCalls.length > 0) {
                finalizePartial(false)
              }
              rotateBeforeNextMessage = true
              return true
            })
          },
          // 后台作业运行时控制（2026-11-24 用户 #1）：输出尾 / 单作业停止。
          // 续轮会重建 query，后注册覆盖先注册（以最新一条为准）。
          onBackgroundControl: (control) => {
            if (!extra?.streamId) return
            attachActiveStreamControl(sessionId, extra.streamId, control)
          },
          // AskUserQuestion 交互接管（2026-11-02）：与 clone-runtime 同构。
          // 10-28 任务线程把 task-author 搬进主对话后这里漏了开关 —— SDK 在
          // headless 下直接「执行」AskUserQuestion 并回空 answers，模型把
          // 「用户没回答」当默认继续跑完。deny 后模型收轮，等用户答完以下一条
          // user 消息 resume 续流。
          interactionSession: true,
          ...(extra?.abortSignal ? { abortSignal: extra.abortSignal } : {}),
        })) {
          // 停止按钮（本路由闭包的 aborted）优先；`stream._aborted` 是旧判据，
          // 但 hono 的 node 适配器不会去置它 —— 只看它等于「按了停止服务端还在
          // 继续烧 token，直到自己跑完」，partial 也就一直来不及收尾。
          if (!stopped && (extra?.isAborted?.() || (stream as any)._aborted)) stopped = true
          // 停止后只关心 result / error（账本数据源），其余 chunk 一律丢弃。
          if (stopped && chunk.type !== 'result' && chunk.type !== 'error') continue
          turnDebug?.observe(chunk)
          switch (chunk.type) {
            case 'message_start': {
              const injected = rotateBeforeNextMessage
              rotateBeforeNextMessage = false
              setActiveStreamPhase(sessionId, extra?.streamId, 'generating')
              // 后台等待期的追加输入开启了新一轮（2026-11-23 #8）：上一行收口、
              // 换新行，且不补空行 —— 那会把两条不同轮次的话粘成一句。
              if (injected) {
                rotateAssistantRow()
                // 新行的第一段不补空行；但这一轮之后再来的后台唤醒续轮仍要
                // 与它分开 —— 把「已续轮」标记复位，下一段自己补。
                continuationMarked = false
              } else if (generated && !continuationMarked) {
                // 后台任务唤醒的续轮（2026-11-04）：首轮已经出过正文时，两段之间
                // 补一个空行，避免「服务启动中服务就绪…」粘成一句。
                continuationMarked = true
                const separator = fullContent ? '\n\n' : ''
                fullContent += separator
                await stream.writeSSE({ event: 'assistant_continue', data: JSON.stringify({ separator }) })
              }
              await stream.writeSSE({ event: 'turn_phase', data: JSON.stringify({ phase: 'generating' }) })
              streamedSinceMessageStart = false
              break
            }
            case 'text_delta':
              streamedSinceMessageStart = true
              fullContent += chunk.content
              pushTimeline({ kind: 'text', text: chunk.content })
              await stream.writeSSE({ event: 'text_delta', data: JSON.stringify({ delta: chunk.content, content: fullContent }) })
              break
            case 'thinking_start':
              await stream.writeSSE({ event: 'thinking_start', data: '{}' })
              break
            case 'thinking':
              fullThinking += chunk.content
              pushTimeline({ kind: 'thinking', text: chunk.content })
              await stream.writeSSE({ event: 'thinking', data: JSON.stringify({ delta: chunk.content }) })
              break
            case 'thinking_done':
              await stream.writeSSE({ event: 'thinking_done', data: '{}' })
              break
            case 'context_usage':
              // composer ctx 角标（与 clone chat 同事件）：主对话此前丢了这个 chunk，
              // 导致 ctx 永远停在占位。
              // Persist alongside the SSE forward: the browser-side cache dies with
              // the profile, so the session row is the only source a cold load
              // (refresh / server restart / another browser) can paint from.
              try { sessionDao.updateContextUsage(sessionId, JSON.stringify(chunk.data)) } catch { /* telemetry — never break the turn */ }
              // design 38 · 最小增量守卫：记下计划运行期的实时 token 水位。
              try { compactPlanRegistry.noteContext(sessionId, Number(chunk.data?.totalTokens)) } catch { /* plan bookkeeping */ }
              await stream.writeSSE({ event: 'context_usage', data: JSON.stringify(chunk.data) })
              break
            case 'compaction':
              // 压缩把 provider 转录换成了摘要：角色卡 / 任务 playbook 下一轮要重发。
              // 重置推迟到轮次收尾（streamSSE finally）——manual /compact 就是本轮，
              // 先重置会被本轮 result 的 markRoleDelivered 覆盖。
              extra?.onContextInvalidated?.()
              // design 38：计划账本记一次压缩，并把基线换成压缩后的 token 水位。
              try { extra?.onCompacted?.((chunk as { postTokens?: number }).postTokens) } catch { /* plan bookkeeping */ }
              // 自动压缩（auto 触发）→ 单独一条可见回执。Pi 的 compaction 事件
              // 自带本次摘要调用的 usage，当刻就能按我方价表结算；Claude 的
              // compact_boundary 不带用量，推迟到 result 的 modelUsages（见下）。
              if ((chunk as { trigger?: string }).trigger === 'auto') {
                const c = chunk as {
                  preTokens?: number
                  postTokens?: number
                  droppedTokens?: number
                  durationMs?: number
                  point?: number
                  usage?: {
                    inputTokens: number
                    outputTokens: number
                    cacheReadTokens: number
                    cacheCreationTokens: number
                  }
                }
                const change = {
                  before: c.preTokens,
                  after: c.postTokens,
                  dropped: c.droppedTokens,
                  durationMs: c.durationMs,
                }
                if (providerName === 'pi' && c.usage) {
                  await emitAutoCompactReceipt(change, c.usage, model, c.point ?? null)
                } else {
                  pendingAutoCompact = change
                }
              }
              break
            case 'tool_call_start':
              currentToolCalls.push({ id: chunk.toolCallId, name: chunk.toolName, status: 'start' })
              pushTimeline({ kind: 'tool', id: chunk.toolCallId })
              await stream.writeSSE({ event: 'tool_call', data: JSON.stringify({ type: 'start', tool_call_id: chunk.toolCallId, tool_name: chunk.toolName }) })
              break
            case 'tool_call': {
              const tc = currentToolCalls.find(t => t.id === chunk.toolCallId)
              if (tc) tc.input = chunk.toolInput
              await stream.writeSSE({ event: 'tool_call', data: JSON.stringify({ type: 'input', tool_call_id: chunk.toolCallId, tool_name: chunk.toolName, input: chunk.toolInput }) })
              break
            }
            case 'ask_user_question':
              // interactionSession deny 后的显式问题标记（2026-11-02）：
              // 与 clone / main-agent 路由同构，前端据此补全 AskUserQuestion
              // toolCall，回合结束后渲染可回答的问题卡。
              askQuestions = chunk.questions
              await stream.writeSSE({ event: 'ask_user_question', data: JSON.stringify({ tool_call_id: chunk.toolCallId, questions: chunk.questions }) })
              // 2026-11-16 延迟修复：提问瞬间就把镜像卡投到舱主会话（最小信封），
              // 不等人把整轮输出完再落卡。askMessageId 用稳定的 assistantMsgId；
              // 回合收尾再用同一个 id 补齐「决策 / 建议 / 选项影响」（幂等）。
              try {
                const early = parseDecisionEnvelope(fullContent, askQuestions)
                getChatEventBridge().requestAuthorAskCard({
                  authorSessionId: sessionId,
                  askMessageId: assistantMsgId,
                  questions: askQuestions,
                  ...(early.decision ? { decision: early.decision } : {}),
                  ...(early.recommendation ? { recommendation: early.recommendation } : {}),
                  ...(early.options.length ? { options: early.options } : {}),
                })
              } catch { /* bridge not attached (unit tests) — attention still works */ }
              break
            case 'tool_result': {
              const tc = currentToolCalls.find(t => t.id === chunk.toolCallId)
              if (tc) { tc.result = chunk.content; tc.status = chunk.isError ? 'fail' : 'result' }
              await stream.writeSSE({ event: 'tool_call', data: JSON.stringify({ type: 'result', tool_call_id: chunk.toolCallId, content: chunk.content, is_error: chunk.isError }) })
              break
            }
            case 'status': {
              // 压缩阶段要看得见（2026-12-01 用户：后台等待期发 /compact，
              // 压缩跑了几十秒对话里没有任何反馈）。完成回执走
              // local_command_output；这里只给「进行中」的状态行。
              // pi 的 agent 级重试（502 / 限流 / 超时）同理：统一走 status-sse
              // 格式化（带原因 + 结构化 retry），三条 SSE 入口同一口径。
              await stream.writeSSE({ event: 'status', data: JSON.stringify(formatStatusForSSE(chunk)) })
              break
            }
            case 'background_tasks':
              // 后台任务电平：注册表供 header / running 探测，SSE 供对话内
              // 的「后台运行中：…」工作行。空数组 = 后台已清空、CLI 即将唤醒。
              setActiveStreamBackgroundTasks(sessionId, chunk.tasks)
              // 活动日志留档：电平内任务 → running 行；已出电平的 running 行收口。
              try {
                getBackgroundRuns().syncLevel(sessionId, getActiveStreamBackgroundTasks(sessionId))
              } catch (err: unknown) {
                console.warn(
                  '[agent-chat] background run sync failed (non-fatal):',
                  err instanceof Error ? err.message : String(err),
                )
              }
              await stream.writeSSE({ event: 'background_tasks', data: JSON.stringify({ tasks: chunk.tasks }) })
              break
            case 'background_task_ended':
              // 单个后台作业结束：最终状态 / 摘要 / output_file 落档。
              try {
                getBackgroundRuns().markEnded(sessionId, chunk.task)
              } catch (err: unknown) {
                console.warn(
                  '[agent-chat] background run end failed (non-fatal):',
                  err instanceof Error ? err.message : String(err),
                )
              }
              break
            case 'slash_commands': {
              // CLI-advertised command set for this session (skills/plugins
              // included). Cache it for reloads and paint the composer menu.
              // Server-implemented commands (/moa) are merged in so they survive
              // the first system:init and stay in the menu.
              const merged = mergeServerSlashCommands(chunk.commands)
              rememberSlashCommands(sessionId, merged)
              await stream.writeSSE({ event: 'slash_commands', data: JSON.stringify({ sessionId, commands: merged }) })
              break
            }
            case 'local_command_output':
              // Some CLI versions surface local-command text here instead of an
              // assistant message. Either way it is the turn's reply.
              // 后台等待期注入命令（/compact 的回执）可能先于下一轮
              // message_start 到达（2026-12-01 用户）。注入时注入前的那一行
              // 已经收口，这里先换一个新行：回执才会落在用户消息之后，
              // 而不是并进注入前那条回复。rotateBeforeNextMessage 保持 true，
              // 下一轮 message_start 再把回执行收口、换下一行。
              // （rotate 会把 streamedSinceMessageStart 复位，所以置 true 在其后。）
              if (rotateBeforeNextMessage) rotateAssistantRow()
              streamedSinceMessageStart = true
              fullContent += chunk.content
              pushTimeline({ kind: 'text', text: chunk.content })
              await stream.writeSSE({ event: 'text_delta', data: JSON.stringify({ delta: chunk.content, content: fullContent }) })
              // 2026-12-04 用户实机（舱事项 IT-1）：本地命令（/compact）跑完了。
              // inject 端点开跑时把相位压到了 generating（拒绝后续注入），
              // 这里按当时记下的值恢复 —— 否则客户端永远认为「模型在生成」，
              // 排队消息补不进来。
              const resumePhase = takeLocalCommandResumePhase(sessionId, extra?.streamId)
              if (resumePhase && getActiveStreamPhase(sessionId) !== resumePhase) {
                setActiveStreamPhase(sessionId, extra?.streamId, resumePhase)
                await stream.writeSSE({ event: 'turn_phase', data: JSON.stringify({ phase: resumePhase }) })
              }
              break
            case 'conversation_reset':
              // `/clear` semantics A: forget the provider transcript only. The
              // chat transcript and DB rows stay untouched; the next result
              // carries the fresh SDK session id and re-points the session.
              sessionDao.clearProviderSession(sessionId)
              // The transcript is gone → role card + task playbook are pending
              // again. Same end-of-turn reset as compaction.
              extra?.onContextInvalidated?.()
              break
            case 'subagent':
              // 作业坞「子代理」：记录主 Agent 派生的每个子代理（指令 prompt /
              // 操作日志 / 最终汇报）。单代理 token 由读侧从 transcript 回填。
              // 记账失败不能影响本轮 —— 作业坞是观测面，不是收轮条件。
              try {
                getSubagentRuns().applyEvent(sessionId, chunk.event, { cwd })
              } catch (err: unknown) {
                console.warn(
                  '[agent-chat] subagent record failed (non-fatal):',
                  err instanceof Error ? err.message : String(err),
                )
              }
              break
            case 'result':
              generated = true
              // Locally-executed slash commands (/context, /compact, …) answer
              // through result.content only — no stream deltas exist. Without
              // this fallback the reply is dropped and the turn never finishes.
              // 后台唤醒的续轮同理：这一段没流过正文时补上（含空行分隔）。
              if (!stopped && chunk.content && !streamedSinceMessageStart) {
                const separator = fullContent ? '\n\n' : ''
                const appended = separator + chunk.content
                fullContent += appended
                pushTimeline({ kind: 'text', text: appended })
                await stream.writeSSE({ event: 'text_delta', data: JSON.stringify({ delta: appended, content: fullContent }) })
              }
              // Native resume: persist the SDK session id so the next turn (and
              // its prompt cache prefix) continues instead of starting cold.
              if (chunk.sessionId) sessionDao.updateProviderSession(sessionId, chunk.sessionId)
              // tok 角标数据源：会话 llm_calls 账本。此前主对话不落账，
              // /api/sessions/:id/llm-calls 恒空 → chip 永远 tok --。
              // Claude SDK 的 modelUsage 是跨 turn 的会话累计 —— helper 按持久化
              // 基线差分成增量（2026-11-09：逐轮相加曾把 11M 的会话记成 87M）。
              // 2026-11-19：带上 messageId —— 逐轮统计优先按消息精确归属。委托任务
              // 线程的 user 行全是「汐音 · 代用户转达」事件卡，没有真人消息边界，
              // 仅靠时间窗会把整条线程的账本行全部漏掉（真机：tok/¥ 整轮为空）。
              if (tokenUsageDao) {
                recordProviderResultUsage({
                  sourcePath: 'global_chat',
                  nodeExecutionId: null,
                  executionId: null,
                  sessionId,
                  messageId: assistantMsgId,
                  org,
                  startedAtMs: turnStartedAtMs,
                  modelUsages: chunk.modelUsages,
                  usage: chunk.usage,
                  cumulative: chunk.modelUsagesCumulative,
                  providerSessionId: chunk.sessionId ?? null,
                }, tokenUsageDao)
              }
              // Claude 原生自动压缩的回执结算：账本行刚落完，按本轮窗口捞出真·摘要
              // 模型（haiku）的调用，费用直接取 llm_calls_costed 的派生 cost_usd
              // —— 与我方账单同一个口径，不读 provider 的 cost 字段。
              if (pendingAutoCompact) {
                const change = pendingAutoCompact
                pendingAutoCompact = null
                let usage: CompactUsage | undefined
                let compactModel: string | undefined
                try {
                  const rows = tokenUsageDao
                    ? tokenUsageDao.findLlmCallsBySessionWindow(sessionId, turnStartedAtMs, Date.now() + 1)
                    : []
                  const haiku = rows.filter((r) => /haiku/i.test(r.model ?? ''))
                  // 认不出 haiku（网关改名等）就退回本轮全部账本行（doc §3.3b 口径）。
                  const picked = haiku.length > 0 ? haiku : rows
                  if (picked.length > 0) {
                    usage = picked.reduce<CompactUsage>((acc, r) => ({
                      inputTokens: acc.inputTokens + (r.input_tokens ?? 0),
                      outputTokens: acc.outputTokens + (r.output_tokens ?? 0),
                      cacheReadTokens: acc.cacheReadTokens + (r.cache_read_tokens ?? 0),
                      cacheCreationTokens: acc.cacheCreationTokens + (r.cache_creation_tokens ?? 0),
                    }), { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 })
                    compactModel = picked[0].model ?? undefined
                  }
                } catch { /* 读账失败 → 退回 result.usage */ }
                if (!usage && chunk.usage) {
                  usage = chunk.usage as CompactUsage
                  compactModel = chunk.model
                }
                await emitAutoCompactReceipt(
                  change,
                  usage,
                  compactModel,
                  typeof autoCompact === 'number' ? autoCompact : null,
                )
              }
              if (!resultNotified) {
                resultNotified = true
                extra?.onResult?.()
              }
              // 首轮 result 后仍有后台任务 = 模型空闲、只等唤醒（2026-11-23 #8）：
              // 注册表相位切到 background-wait，客户端据此不锁输入。
              const waitingBackground = !stopped && getActiveStreamBackgroundTasks(sessionId).length > 0
              if (waitingBackground) {
                setActiveStreamPhase(sessionId, extra?.streamId, 'background-wait')
                await stream.writeSSE({ event: 'turn_phase', data: JSON.stringify({ phase: 'background-wait' }) })
              }
              break
            case 'error':
              // 中断 / 限额轮同样可能带真实用量：SDK 的 error_during_execution
              // （aborted_streaming / aborted_tools）与 error_max_* result 都带
              // usage / modelUsage，是中断后唯一能拿回的账。零值不造数由
              // recordProviderResultUsage 自己过滤。
              if (tokenUsageDao && (chunk.usage || chunk.modelUsages)) {
                recordProviderResultUsage({
                  sourcePath: 'global_chat',
                  nodeExecutionId: null,
                  executionId: null,
                  sessionId,
                  messageId: assistantMsgId,
                  org,
                  startedAtMs: turnStartedAtMs,
                  modelUsages: chunk.modelUsages,
                  usage: chunk.usage,
                  cumulative: chunk.modelUsagesCumulative,
                  providerSessionId: chunk.sessionId ?? null,
                  stopReason: ledgerStopReason(chunk.sdkTerminalReason),
                }, tokenUsageDao)
              }
              // A stale resume id must not kill the turn — retry once without
              // resume before surfacing the error (clone chat has the same
              // degradation; see CloneRuntime.chat).
              if (resume && !generated && !fullContent && isResumeFailure(chunk.message)) {
                throw RESUME_FAILED
              }
              // Terminal frames are emitted by the route exactly once, after
              // the turn settles. Record the failure and stop consuming — the
              // route persists the error row and sends `error` as the last
              // frame (P0-3). A second terminal write here used to race it.
              if (!stopped) {
                failure = {
                  code: chunk.code || 'PROVIDER_ERROR',
                  message: chunk.message || '未知错误',
                  retryable: isRetryableErrorCode(chunk.code),
                }
              }
              break
          }
          if (failure) break
          if (!stopped) maybeFlushPartial()
        }
      }

      try {
        await consume(resumeSessionId)
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err)
        const noOutput = !generated && !fullContent && !fullThinking && currentToolCalls.length === 0
        if (resumeSessionId && noOutput && (err === RESUME_FAILED || isResumeFailure(errMsg))) {
          console.warn('[agent-chat] resume failed, retrying without resume:', errMsg)
          sessionDao.clearProviderSession(sessionId)
          // Transcript gone → next turn is cold; rebuild the prompt from files.
          try {
            new SessionCacheContextDAO(sessionDao.getDb()).invalidatePromptSnapshot(sessionId)
          } catch { /* delivery bookkeeping */ }
          await consume(undefined)
        } else {
          throw err
        }
      }

      // Task-thread execution turns: commit whatever the turn actually changed.
      // Runs BEFORE the terminal `done` frame (the client treats `done` as the
      // end of the stream, so trailing frames would be dropped) and even after
      // a model error — the files on disk are the truth.
      try {
        await extra?.onTurnComplete?.()
      } catch (err: unknown) {
        console.warn(
          '[agent-chat] onTurnComplete failed (non-fatal):',
          err instanceof Error ? err.message : String(err),
        )
      }

      // 用户按停止 ≠ 失败：输出留成一条「本轮被截断」的实录行（interrupted），
      // 会话本身照常可续聊。路由发送 done{aborted} 让其它正在 tail 的窗口也收口。
      const aborted = stopped || (extra?.isAborted?.() ?? false)

      if (aborted) {
        finalizePartial(true)
        turnDebug?.finish({ status: 'interrupted', assistantMessageId: partialRowId })
        return { generated, aborted: true }
      }

      // Provider/stream failure (error chunk, idle timeout, …): persist the
      // error on the turn's row so a reload still shows what happened, and let
      // the route emit the single `error` terminal frame (P0-3).
      if (failure) {
        finalizePartial(false, failure)
        turnDebug?.finish({
          status: 'error',
          assistantMessageId: partialRowId ?? assistantMsgId,
          error: failure.message,
        })
        return { generated, failed: true, error: failure }
      }

      if (generated && fullContent) {
        // 终稿写入：先封掉尾缘补刷，否则迟到的 partial 回写会把 streaming 标志带回来。
        partialSettled = true
        clearPartialFlushTimer()
        const assistantNow = new Date().toISOString()
        const toolCallsJson = serializeTurnExtras(fullThinking, currentToolCalls)
        if (partialRowId) {
          sessionDao.updateMessage(assistantMsgId, {
            content: fullContent, tool_calls: toolCallsJson, metadata: timelineMetadata(),
          })
        } else {
          sessionDao.insertMessage({
            id: assistantMsgId, session_id: sessionId, role: 'assistant',
            content: fullContent, tool_calls: toolCallsJson, metadata: timelineMetadata(),
            created_at: assistantNow,
          })
        }
        sessionDao.updateLastMessageAt(sessionId, assistantNow)

        // design 41（2026-12-09 用户定稿）：线程回复不再回传舱主会话。
        // 原「requestThreadReplyMirror」是把任务/委派线程的回复再写一份进汐音 chat
        // —— 同一事实读两遍、且是「无来由回答」的源头之一。现在只留在它自己的会话里，
        // 人在 inbox 点开那条会话就能看到。

        turnDebug?.finish({ status: 'ok', assistantMessageId: assistantMsgId })
        recordDebugLog(assistantMsgId, sessionId, assistantNow, fullContent.length, 'chat', orchestrationResult, orchestrationFullResult, org)

        return {
          generated,
          done: {
            session_id: sessionId, message_id: assistantMsgId,
            orchestration: orchestrationResult,
            session_title: sessionDao.findById(sessionId)?.title,
          },
        }
      }

      if (generated) {
        // Generated but nothing displayable (/clear, an empty /compact, a turn
        // that only produced thinking). The route still closes with `done`.
        // 完全空的一轮（无正文 / 思考 / 工具调用）通常是 provider 流对端提前断开
        // —— 2026-11-03 后台任务通知的空 result 事故就是这样静默停住。留一条
        // 告警便于下次定位；不改变行为（本地命令仍可走这条路径）。
        if (!fullContent && !fullThinking && currentToolCalls.length === 0 && !stopped) {
          console.warn(
            `[agent-chat] empty turn settled with no output (session ${sessionId}) — provider stream may have detached early`,
          )
        }
        if (partialRowId) finalizePartial(false)
        // design 23 §2：舱任务的作者提问同时投一张卡到舱主会话 —— 用户不切
        // 对话就能就地回答（答案由 web 卡片转回本线程）。零 LLM，幂等。
        if (askQuestions && partialRowId) {
          try {
            // design 24 §3 / 25 §5：信封由「作者正文约定 + 服务端结构化搬运」构成，
            // 不改 AskUserQuestion 的工具 schema。缺少「决策 / 建议」行时按缺失降级。
            const envelope = parseDecisionEnvelope(fullContent, askQuestions)
            getChatEventBridge().requestAuthorAskCard({
              authorSessionId: sessionId,
              askMessageId: assistantMsgId,
              questions: askQuestions,
              ...(envelope.decision ? { decision: envelope.decision } : {}),
              ...(envelope.recommendation ? { recommendation: envelope.recommendation } : {}),
              ...(envelope.options.length ? { options: envelope.options } : {}),
            })
          } catch { /* bridge not attached (unit tests) — attention still works */ }
        }
        turnDebug?.finish({ status: 'ok', assistantMessageId: partialRowId })
        return {
          generated,
          done: {
            session_id: sessionId,
            orchestration: orchestrationResult,
            session_title: sessionDao.findById(sessionId)?.title,
          },
        }
      }

      // Provider yielded nothing at all (no result, no text, no error). Treat
      // it as a retryable EMPTY_RESPONSE failure — never a silent success and
      // never a canned fallback reply (P0-3).
      const emptyError: TurnErrorInfo = {
        code: 'EMPTY_RESPONSE',
        message: '模型没有返回任何内容',
        retryable: true,
      }
      finalizePartial(false, emptyError)
      turnDebug?.finish({
        status: 'error',
        assistantMessageId: partialRowId ?? assistantMsgId,
        error: emptyError.message,
      })
      return { generated: false, failed: true, error: emptyError }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err)
      // 用户按停止触发的 abort 不是故障：不打红日志，只按「中断」收尾。
      const wasAborted = stopped || (extra?.isAborted?.() ?? false)
      if (wasAborted) {
        finalizePartial(true)
        turnDebug?.finish({ status: 'interrupted', assistantMessageId: partialRowId })
        return { generated, aborted: true }
      }
      console.error(`[agent] Claude SDK call failed: ${errMsg}`, err instanceof Error ? err.stack : '')
      const code = typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : 'PROVIDER_ERROR'
      const errorInfo: TurnErrorInfo = {
        code,
        message: errMsg || '未知错误',
        retryable: isRetryableErrorCode(code),
      }
      finalizePartial(false, errorInfo)
      turnDebug?.finish({
        status: 'error',
        assistantMessageId: partialRowId ?? assistantMsgId,
        error: errMsg,
      })
      return { generated, failed: true, error: errorInfo }
    }
  }

  /** 标题定稿：人自开的会话把编队行拉回同源（origin=user 才覆盖 —— 汐音委派
   *  的标题是任务名），并通知打开的聊天窗刷新会话列表（只刷标题，不重拉转录）。 */
  function publishSessionTitle(sessionId: string, title: string): void {
    try {
      const row = sessionDao.findById(sessionId)
      if (!row) return
      sessionDao.getDb().prepare(
        "UPDATE cabin_delegations SET title = ?, updated_at = ? WHERE doer_session_id = ? AND origin = 'user'",
      ).run(title, new Date().toISOString(), sessionId)
      if (sse && row.workspace_id) {
        sse.emit(row.workspace_id, {
          event: 'session_updated',
          data: { sessionId, wake: false, phase: 'title' },
        })
      }
    } catch { /* non-fatal */ }
  }

  function autoGenerateTitle(sessionId: string, org: string, message: string, dao: AgentSessionDAO): void {
    try {
      const sessionRow = dao.findById(sessionId)
      if (!sessionRow || sessionRow.title !== '新会话') return
      const rawMsg = message.replace(/\n/g, ' ').trim()
      const autoTitle = deriveSessionTitle(message)
      dao.updateSession(sessionId, { title: autoTitle || '新会话' })
      publishSessionTitle(sessionId, autoTitle || '新会话')

      // Fire-and-forget LLM title refinement
      setImmediate(async () => {
        try {
          const provider = getProvider('claude')
          const cwd = getAgentDir()
          let titleContent = ''
          for await (const chunk of provider.sendQuery(
            `Generate a concise session title (max 20 chars, Chinese preferred) from: "${rawMsg.slice(0, 200)}". Reply with ONLY the title.`,
            cwd, undefined, { model: 'haiku' },
          )) {
            if (chunk.type === 'text_delta') titleContent += chunk.content
          }
          if (titleContent) {
            const llmTitle = titleContent.trim().replace(/[.。,，!！?？""]/g, '').slice(0, 30)
            if (llmTitle && llmTitle !== autoTitle) {
              // 防覆盖（2026-11-30 用户）：精炼回来时只有标题仍是上一步的派生值
              // 才落地 —— 这期间人手动改了名，本次更新匹配不到行，直接丢弃。
              const res = dao.updateSessionTitleIfCurrent(sessionId, llmTitle, autoTitle)
              if (res.changes > 0) publishSessionTitle(sessionId, llmTitle)
            }
          }
        } catch { /* non-fatal */ }
      })
    } catch { /* non-fatal */ }
  }

  function recordDebugLog(
    chatId: string, sessionId: string, timestamp: string, contentLength: number,
    source: string, orchestration: string | undefined, orchestrationFullResult: any,
    org: string,
  ): void {
    try {
      // Check debug.enabled config — skip if disabled
      const { getConfigManager } = require('../../services/agent/config-manager')
      const config = getConfigManager().getConfig(org)
      if (!config.debug?.enabled) return

      const debugDir = getDebugTracesDir()
      if (!fs.existsSync(debugDir)) fs.mkdirSync(debugDir, { recursive: true })
      const debugEntry = {
        chat_id: chatId, session_id: sessionId, timestamp,
        level: 'info', source,
        message: `Chat completed: ${contentLength} chars`,
        orchestration: orchestration ?? null,
        workflow: orchestrationFullResult?.workflow?.workflow_name ?? null,
        intent: orchestrationFullResult?.intent?.intent ?? null,
      }
      const traceFile = path.join(debugDir, `${new Date().toISOString().split('T')[0]}.jsonl`)
      fs.appendFileSync(traceFile, JSON.stringify(debugEntry) + '\n', 'utf-8')
    } catch { /* non-fatal */ }
  }

  return app
}
