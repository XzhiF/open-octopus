import { Hono } from "hono"
import { cors } from "hono/cors"
import { logger } from "hono/logger"
import { bodyLimit } from "hono/body-limit"
import http from "http"
import fs from "fs"
import os from "os"
import path from "path"
import { createYjsWebSocketServer, setYjsWorkspaceDAO } from "./routes/yjs-ws"
import { createWebStaticHandler } from "./web/static"
import { initDb, getDb, getDbPath } from "./db/connection"
import { applySchema } from "./db/schema"
import {
  WorkspaceDAO, ExecutionDAO, TokenUsageDAO, ScheduleConfigDAO,
  ScheduleRunDAO, ChatDAO, OrgDAO, AgentSessionDAO, EvolutionDAO,
  CloneDAO, SafetyDAO,
  KnowledgeEffectivenessDAO, ArchiveDAO,
  TaskDAO, WikiArticleDAO, TodayDAO, CabinDAO, AcceptanceDAO,
  SessionCacheContextDAO,
} from "./db/dao"
import { ArchiveDraftDAO } from "./db/dao/archive-draft-dao"
import { InteractionMessageDAO } from "./db/dao/interaction-message-dao"
import { ExecutionLinkDAO } from "./db/dao/execution-link-dao"
import { IncidentStore } from "./services/supervision/incident-store"
import { AgentVersionDAO } from "./db/dao/agent-version-dao"
import { HarnessDAO } from "./db/dao/harness-dao"
import { createIngestRoutes } from "./routes/ingest"
import { createKnowledgeReadRoutes } from "./routes/knowledge-read"
import { RawIngestService } from "./services/knowledge/raw"
import { createWikiCompileRoutes } from "./routes/wiki-compile"
import { createWikiPackRoutes } from "./routes/wiki-pack"
import { MaterialPackOpsService } from "./services/knowledge/pack-ops"
import type { KcMaterialPackCardData } from "@octopus/shared"
// P3 票03：判例自动提取+入档（case-archive 第八类 opKind + 判例卡 + 退役路由）
import { CaseExtractService } from "./services/knowledge/case-extract-service"
import { createProductionCaseExtractor } from "./services/knowledge/case-extract-llm"
import { createWikiCaseRoutes } from "./routes/wiki-case"
import type { KcCaseCardData } from "@octopus/shared"
import { SkillDraftService } from "./services/knowledge/skill-draft-service"
import { SkillGrantService } from "./services/knowledge/skill-grant-service"
import { createProductionSkillProposer, createProductionSkillReviser } from "./services/knowledge/skill-draft-llm"
import { createSkillDraftRoutes, skillDraftView, skillDraftDetailView } from "./routes/wiki-draft"
import type { KcSkillDraftCardData } from "@octopus/shared"
import { createWikiRevertRoutes } from "./routes/wiki-revert"
import { RevertTaskService } from "./services/knowledge/wiki/revert"
import { createWikiRetireRoutes } from "./routes/wiki-retire"
import { createWikiRestoreRoutes } from "./routes/wiki-restore"
import { PageRetireTaskService } from "./services/knowledge/wiki/page-retire"
// P4 票09：恢复通道（退役机械的镜像）+ 窄口自动退役（红线2 唯一自动写路径）
import { PageRestoreTaskService } from "./services/knowledge/wiki/page-restore"
import { AutoRetireService, AUTO_RETIRE_WINDOW_DAYS, type AutoRetireNotice } from "./services/knowledge/wiki/auto-retire"
import type { KcAutoRetireCardData, KcCardEvent } from "@octopus/shared"
import { createCompileQueueRoutes } from "./routes/wiki-queue"
import { CompileQueue } from "./services/knowledge/wiki/compile-queue"
import { WikiLock } from "./services/knowledge/wiki/wiki-lock"
import { resolveGlobalWikiRoot, resolveGlobalKnowledgeRoot } from "./services/knowledge/global-paths"
import { CuratorCompileService } from "./services/knowledge/wiki/curator"
import { CuratorTaskService } from "./services/knowledge/wiki/curator-task"
import { SessionCurationService } from "./services/knowledge/session-curation"
import { createProductionCuratorLLM } from "./services/knowledge/wiki/curator-llm"
import { WikiPatrolService } from "./services/knowledge/patrol"
import { EffectivenessLedgerService } from "./services/knowledge/effectiveness-ledger"
import { EffectivenessSyncService } from "./services/knowledge/effectiveness-sync"
import { avgMeasuredConfidence } from "./services/knowledge/effectiveness-confidence"
import { createProductionKnowledgeLLM } from "./services/knowledge/llm"
import { knowledgePatrolHandlerFor, createKnowledgeSessionReporter, appendKnowledgeSessionCards, appendCardsToSession, findingCardData } from "./services/knowledge/patrol-job"
import { FindingOpsService } from "./services/knowledge/findings"
import { BackfillService } from "./services/knowledge/backfill"
import { createFindingsRoutes, findingView } from "./routes/findings"
import { createEffectivenessRoutes } from "./routes/effectiveness"
import { ArchiveIngestService, archiveCompileTaskId } from "./services/tasks/archive-ingest-service"
import { packDirRel, readPackManifest, PACK_ITEM_PROMPT_CAP_BYTES } from "./services/knowledge/material-pack"
import {
  readArchiveWikiResult,
  toArchiveWikiFailure,
  toArchiveWikiResult,
  writeArchiveWikiResult,
  type ArchiveWikiResult,
  type CuratorCompileResultLike,
} from "./services/tasks/archive-wiki-result"
import { upsertArchiveCaseResult } from "./services/tasks/archive-case-result"
import { createProductionArchiveSummarizer } from "./services/tasks/archive-ingest-llm"
import { createWikiRoutes } from "./routes/wiki"
import { createArchiveRoutes } from "./routes/archive"
import { createResourceRoutes } from "./routes/resource"
import { getResourceRegistry } from "./services/resource-registry"
import { createProductionRuleFormJudge } from "./services/knowledge/wiki/rule-form-judge"
import { ObservabilityService } from "./services/observability"
import { PrivacyFilter } from "./services/privacy-filter"
import { createWorkspaceRoutes } from "./routes/workspace"
import { createWorkflowRoutes } from "./routes/workflow"
import executionRoutes, { setExecutionDependencies } from "./routes/execution"
import harnessRoutes, { setHarnessDependencies } from "./routes/harness"
import { createDashboardRoutes } from "./routes/dashboard"
import { createTodayRoutes } from "./routes/today"
import { createActivityRoutes } from "./routes/activity"
import { chatRoutes } from "./routes/chat"
import { createFileRoutes } from "./routes/file-routes"
import { createOrgRoutes } from "./routes/org"
import { createBuiltInWorkflowRoutes } from "./routes/builtin-workflow"
import { createAnalyticsLogRoutes, createAnalyticsRoutes, setSessionLedgerSummaryProvider } from "./routes/analytics"
import { eventRoutes } from "./routes/events"
import scheduleRoutes, { setScheduleService } from "./routes/schedule"
import { createSchedulerRoutes } from "./routes/scheduler"
import { createTasksRoutes, createSessionUsageRoutes } from "./routes/tasks"
import { createCabinRoutes } from "./routes/cabins"
import { createYjsRoomRoutes } from "./routes/yjs-room"
import { treeRoomStats } from "./routes/yjs-ws"
import { createTreeRoutes } from "./routes/tree-routes"
import { createTerminalRoutes, createTerminalWebSocketServer } from "./routes/terminal"
import { getTerminalManager } from "./services/terminal"
import { createTreeScopeResolver, setTreeScopeResolver } from "./services/tree-scope"
import { setTreeRoomStatsProvider } from "./services/yjs"
import { resolveCabinRepo } from "./services/cabin/cabin-repos"
import { createChatMediaRoutes } from "./routes/chat-media"
import { createTaskWorkflowDevRoutes } from "./routes/task-workflow-dev"
import { initWorkflowDevService } from "./services/tasks/workflow-dev-service"
import { createTaskCloneDevRoutes } from "./routes/task-clone-dev"
import { initCloneDevService } from "./services/tasks/clone-dev-service"
import { TASK_STATUS_EVENT } from "@octopus/shared"
import { RoundEvidenceService } from "./services/tasks/round-evidence-service"
import {
  AcceptancePlanService,
  setAcceptancePlanReadyProvider,
} from "./services/tasks/acceptance-plan-service"
import { setAcceptanceToolsProvider, setArchiveToolsProvider, setTaskLaunchToolsProvider, setWikiFindingToolsProvider } from "./services/chat/task-tools"
import { TestInstanceRegistry } from "./services/tasks/test-instance-registry"
import { createWorkflowPresetsRoutes } from "./routes/workflow-presets"
import { createSkillGroupsRoutes } from "./routes/skill-groups"
import { createAgentRoutes } from "./routes/agent"
import { createCloneSessionRoutes } from "./routes/clone"
import { finalizeOrphanStreamPartials } from "./routes/clone/stream-partials"
import { createCloneFilesRoutes } from "./routes/agent/clone-files"
import { createVersionRoutes, createMainAgentVersionRoutes } from "./routes/agent/version-routes"
import cronRoutes from "./routes/cron"
import { createInteractionRoutes } from "./routes/interaction"
import { createWorkflowOpsRoutes } from "./routes/workflow-ops"
import { InteractionService } from "./services/interaction"
import { SSEService } from "./services/sse"
import { RepoSyncService } from "./services/tasks/repo-sync-service"
import { syncOrgsFromFilesystem } from "./services/org"
import { ExecutionService } from "./services/execution"
import { errorHandler } from "./middleware/error"
import {
  PEER_HEADER,
  collectSelfAddresses,
  createDeviceAuthMiddleware,
  isAllowedUpgrade,
  peerFromConnection,
} from "./middleware/device-auth"
import { getDeviceAuthService } from "./services/device-auth"
import { createDeviceRoutes } from "./routes/devices"
import { agentAuthMiddleware, setAgentAuthOrgDAO } from "./routes/agent/middleware"
import { installGlobalErrorHandlers, logInfo, getLogFilePath } from "./file-logger"
import { registerProvider, ClaudeSDKProvider, PiAgentProvider } from "@octopus/providers"
import { isPortInUse, findPidOnPort, killPid, waitForPort } from "./port-utils"
import { globalErrorTracker, setupDataRetention } from "./services/error-tracker"
import { initExecutionServiceRegistry, getExecutionService } from "./services/execution-service-registry"
import { initChatEventBridge, getChatEventBridge } from "./services/activity/chat-event-bridge"
import { WorkspaceScheduleService } from "./services/schedule"
import { SchedulerService } from "./services/scheduler/scheduler-service"
import { SchedulerEngine } from "./services/scheduler/scheduler-engine"
import { TasksService, type TaskArchiveFinding } from "./services/tasks/tasks-service"
import { CabinService } from "./services/cabin/cabin-service"
import { CabinInitService } from "./services/cabin/cabin-init-service"
import { CabinCommService } from "./services/cabin/cabin-comm-service"
import { CabinDecisionService } from "./services/cabin/cabin-decision-service"
import { CabinDelegationService } from "./services/cabin/cabin-delegation-service"
import { CabinItemService } from "./services/cabin/cabin-item-service"
import { CabinDelegationDAO } from "./db/dao/cabin-delegation-dao"
import { setCabinToolsProvider } from "./services/chat/cabin-tools"
import { setWikiToolsProvider } from "./services/chat/wiki-tools"
import { TaskHomeService, setTaskHomeResolver } from "./services/tasks/task-home-service"
import { PluginMaterializer } from "./services/tasks/plugin-materializer"
import { WorkflowPresetsService } from "./services/workflow-presets-service"
import { BuiltInWorkflowService } from "./services/builtin-workflow"
import { WorkflowExecutor } from "./services/scheduler/executors/workflow-executor"
import { AgentExecutor } from "./services/scheduler/executors/agent-executor"
import { CodeJobExecutor } from "./services/scheduler/executors/code-job-executor"
import { registerAndSeedBuiltinCodeJobs } from "./services/scheduler/builtin-jobs"
import { taskLifecycleHandlerFor } from "./services/tasks/task-lifecycle-service"
import { DashboardService } from "./services/scheduler/dashboard-service"
import { ExportService } from "./services/scheduler/export-service"
import { WorkspaceService } from "./services/workspace"
import { ChatService } from "./services/chat"
import { setTaskToolsServiceProvider } from "./services/chat/task-tools"
import { LeaderboardService } from "./services/leaderboard"
import { initSessionService, getSessionService } from "./services/agent/session-service"
import { initMemoryService } from "./services/agent/memory-service"
import { initEvolutionService } from "./services/agent/evolution-service"
import { initRecoveryService } from "./services/agent/recovery-service"
import { initSessionCompressService } from "./services/agent/session-compress-service"
import { initAgentService, getAgentService, listActiveStreams } from "./services/agent/agent-service"
import { initAgentVersionService, publishVersionedBuiltinClones, getAgentVersionService } from "./services/agent/agent-version-service"
import { getFlag } from "./config/feature-flags"
import { ActuatorService } from "./services/actuator/actuator-service"
import { SecretMasker } from "./services/actuator/secret-masker"
import { EventLoopMonitor } from "./services/actuator/event-loop-monitor"
import { createActuatorRoutes } from "./routes/actuator"
import { createSystemRoutes } from "./routes/system"
import { createSetupRoutes } from "./routes/setup"
import { createReposRoutes } from "./routes/repos"
import { getRecoveryService } from "./services/agent/recovery-service"
import { initArchiveService } from "./services/archive/archive-service"

// Install global error handlers early — catches uncaughtException / unhandledRejection
if (!process.env.VITEST) {
  installGlobalErrorHandlers()
}

// ── Host Isolation: inject OCTOPUS_HOST_PID + OCTOPUS_HOST_PORTS ─────
// These must be on process.env so that Claude SDK tool calls (Bash, etc.)
// inherit them. buildHostEnv() in @octopus/engine handles direct bash/python
// spawns, but agent nodes run via the provider SDK which reads process.env.
if (!process.env.OCTOPUS_HOST_PID) {
  process.env.OCTOPUS_HOST_PID = String(process.pid)
}
if (!process.env.OCTOPUS_HOST_PORTS) {
  const _serverPort = parseInt(process.env.PORT ?? "3001", 10)
  process.env.OCTOPUS_HOST_PORTS = `${_serverPort},${_serverPort - 1}`
}

// ── DAO Factory: Create all 11 DAOs from DB connection ─────────────────────
interface AllDAOs {
  workspace: WorkspaceDAO
  execution: ExecutionDAO
  tokenUsage: TokenUsageDAO
  scheduleConfig: ScheduleConfigDAO
  scheduleRun: ScheduleRunDAO
  chat: ChatDAO
  org: OrgDAO
  agentSession: AgentSessionDAO
  evolution: EvolutionDAO
  clone: CloneDAO
  safety: SafetyDAO
  knowledgeEffectiveness: KnowledgeEffectivenessDAO
  wikiArticle: WikiArticleDAO
  archive: ArchiveDAO
  archiveDraft: ArchiveDraftDAO
  interactionMessage: InteractionMessageDAO
  agentVersion: AgentVersionDAO
  harness: HarnessDAO
  // 03: first-class tasks table DAO (v2-D1).
  task: TaskDAO
  /** 「今日」页只读聚合（当天窗口，无写入）。 */
  today: TodayDAO
  /** Cabin：目录级长期座舱（四表 + 链接列回填）。 */
  cabin: CabinDAO
}

function createAllDAOs(db: ReturnType<typeof initDb>): AllDAOs {
  return {
    workspace: new WorkspaceDAO(db),
    execution: new ExecutionDAO(db),
    tokenUsage: new TokenUsageDAO(db),
    scheduleConfig: new ScheduleConfigDAO(db),
    scheduleRun: new ScheduleRunDAO(db),
    chat: new ChatDAO(db),
    org: new OrgDAO(db),
    agentSession: new AgentSessionDAO(db),
    evolution: new EvolutionDAO(db),
    clone: new CloneDAO(db),
    safety: new SafetyDAO(db),
    knowledgeEffectiveness: new KnowledgeEffectivenessDAO(db),
    wikiArticle: new WikiArticleDAO(db),
    archive: new ArchiveDAO(db),
    archiveDraft: new ArchiveDraftDAO(db),
    interactionMessage: new InteractionMessageDAO(db),
    agentVersion: new AgentVersionDAO(db),
    harness: new HarnessDAO(db),
    task: new TaskDAO(db),
    today: new TodayDAO(db),
    cabin: new CabinDAO(db),
  }
}

const db = process.env.VITEST ? null : initDb()
let daos: AllDAOs | null = null
if (db) {
  applySchema(db)

  // One-workspace model: a task's planning home is `<workspace>/.task`.
  // Resolve it from the task's bound workspace so every TaskHomeService call
  // (clone cwd, artifacts, gates, archiving) sees the same single space.
  setTaskHomeResolver((taskId) => {
    const row = db
      .prepare(
        `SELECT w.path AS path FROM tasks t
         JOIN workspaces w ON w.id = t.workspace_id
         WHERE t.id = ?`,
      )
      .get(taskId) as { path?: string } | undefined
    return row?.path ? path.join(row.path, ".task") : null
  })

  // Create all DAO instances at startup — fail-fast if DAO initialization fails
  try {
    daos = createAllDAOs(db)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[server] FATAL: Failed to initialize DAOs: ${msg}`)
    process.exit(1)
  }

  ExecutionService.recoverInterruptedExecutions(db)
  // 2026-11-29: seed the orgs table from legacy orgs/<org>/config.yaml once
  // (rows are DB-authoritative afterwards; existing rows are never overwritten).
  syncOrgsFromFilesystem(daos.org)
  const cleanupRetention = setupDataRetention(db)
  // Store cleanup for graceful shutdown
  ;(global as any).__octopus_cleanupRetention = cleanupRetention

  // Auto-init agent directories (global, shared across all orgs)
  try {
    const { getInitService } = require('./services/agent/init-service')
    const initService = getInitService()
    initService.initAgent()
    // 旧 config.yaml 若缺 model（或仍是旧版 opus[1m]），启动初始化时补一个可用默认值。
    const { getConfigManager } = require('./services/agent/config-manager')
    getConfigManager().ensureModel('default')
    // Reports keep their markdown files on disk; the DB holds the index.
    const { syncReportsFromFiles } = require('./services/reports/report-registry')
    syncReportsFromFiles()
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[server] Agent auto-init failed: ${msg}`)
  }
}
const sse = new SSEService()
let observability: ObservabilityService | undefined
// repo-sync (2026-09-08, 特性A): 项目镜像同步状态机 —— createTask 触发同步、
// task-author chat 新鲜度门、trigger 预建前等待都吃这一个实例（进程内，无 DB）。
const repoSyncService = new RepoSyncService({ sse })

// ── Services (created once at startup with pre-built DAOs) ──────────
let workspaceService: WorkspaceService | undefined
let chatService: ChatService | undefined
let leaderboardService: LeaderboardService | undefined

if (!process.env.VITEST && daos) {
  // Create services with DAOs
  workspaceService = new WorkspaceService(daos.workspace)
  chatService = new ChatService(daos.chat, sse)
  leaderboardService = new LeaderboardService(daos.tokenUsage)

  observability = new ObservabilityService(daos.execution, daos.tokenUsage, new PrivacyFilter())
  setExecutionDependencies(sse, observability, daos.execution, daos.tokenUsage)
  setHarnessDependencies(daos.harness)
  initExecutionServiceRegistry(getDb(), sse, observability, {
    executionDAO: daos.execution,
    workspaceDAO: daos.workspace,
  })
  // Activity bus + chat wake: one global SSE fan-in for workflow/task events.
  initChatEventBridge(sse, getDb())
  registerProvider('claude', () => new ClaudeSDKProvider())

  // Pi Provider registration — always available (lazy-loaded, SDK imported on first query)
  registerProvider('pi', () => new PiAgentProvider())

  // Initialize agent service singletons
  initSessionService(daos.agentSession)
  initMemoryService(daos.agentSession)
  initEvolutionService(daos.evolution)
  initRecoveryService(daos.agentSession, daos.execution)
  initSessionCompressService(daos.agentSession, daos.tokenUsage)
  initAgentService(daos.agentSession, daos.safety)

  // v58: bind legacy main sessions to their main-agent workspace so the cwd
  // chip and resident explorer have a workspace from boot (new sessions bind
  // themselves on first prompt).
  try {
    const db = getDb()
    const main = workspaceService!.ensureMainWorkspace()
    db.prepare(
      `UPDATE sessions SET workspace_id = ?, cwd = COALESCE(cwd, ?)
       WHERE workspace_id IS NULL AND clone_name IS NULL`,
    ).run(main.id, main.path)
  } catch (err: unknown) {
    console.warn('[server] main workspace backfill failed:', err instanceof Error ? err.message : String(err))
  }

  // "关闭不丢失" stream-resume: sweep orphan streaming partials left by a
  // crash/restart mid-turn (finalize them as interrupted). Runs before any
  // route can register a stream, so every streaming row found is an orphan.
  try { finalizeOrphanStreamPartials(daos.agentSession) } catch (err) {
    console.error('[startup] orphan stream-partial sweep failed (non-fatal):', err)
  }

  // 启动回收（2026-11-05）：create 与 start 之间进程退出会留下一条永远 pending 的
  // 非任务执行行（验收规划这类 auto-launch）—— 没有 launcher 会再认领它，于是它
  // 永远留在作业坞「运行」与活动面板的全局队列里。只启动时扫一次，纯 SQL UPDATE。
  // 宽限 15 分钟：手工「先建行、再点启动」的执行（workflow-detail-panel）在重启后
  // 仍可补点启动；task_id 非空的 pending 是任务合法排队态，DAO 谓词已排除。
  try {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString()
    const retired = daos.execution.retireOrphanedPendingExecutions(
      cutoff,
      "启动回收：执行行创建后未启动（进程在 create→start 之间退出）",
    )
    if (retired > 0) console.log(`[startup] retired ${retired} orphaned pending execution(s)`)
  } catch (err: unknown) {
    console.error('[startup] orphan pending execution sweep failed (non-fatal):', err instanceof Error ? err.message : String(err))
  }

  // Initialize agent version service
  initAgentVersionService(daos.agentVersion)

  // Auto-init built-in clones (filesystem + DB registration)
  try {
    const { getCloneInitService } = require('./services/agent/clone-init-service')
    const cloneInitService = getCloneInitService()
    const defaultOrg = daos.org.findAll()[0]?.name ?? 'default'
    const initResult = cloneInitService.initBuiltInClones(defaultOrg, daos.clone)
    if (initResult.dirsCreated.length > 0 || initResult.dbRegistered.length > 0) {
      console.log(`[server] Built-in clones initialized: ${initResult.dbRegistered.length} registered, ${initResult.dirsCreated.length} dirs created`)
    }
    // 2026-11-19 用户 #6/#8：内置分身的人格模板升级后，已存在的会话手里还是
    // 旧角色卡（角色卡只在 revision 变化时下发）。对本次被刷新的模板清掉投递
    // 标记 —— 下一轮重新下发；revision 不变，不是换身份。手改过 persona.md
    // 的安装不会出现在 filesRefreshed 里，保持原样。
    const refreshedPersonas = ((initResult.filesRefreshed ?? []) as string[])
      .map((key: string) => /^built-in\/([^/]+)\/persona\.md$/.exec(key)?.[1])
      .filter((name): name is string => !!name)
    if (refreshedPersonas.length > 0) {
      const cacheCtx = new SessionCacheContextDAO(getDb())
      for (const name of refreshedPersonas) {
        const sessions = cacheCtx.resetRoleDeliveryForExpert(name)
        console.log(`[startup] persona refreshed: 「${name}」role card will be re-sent to ${sessions} session(s)`)
      }
    }
    // LLM-WIKI 票 09: built-in clones marked config.versioned (workflow-operator)
    // get their initial agent_versions publish right after the dual-track landing,
    // so the existing octopus_agent snapshot resolution (VersionResolver over
    // listAllPublished, set above) can resolve 'latest' / pinned identities.
    // Idempotent + non-fatal (see publishVersionedBuiltinClones).
    const seeded = publishVersionedBuiltinClones(daos.agentVersion)
    if (seeded.length > 0) {
      console.log(`[server] versioned built-in clones published: ${seeded.join(', ')} at ${'1.0.0'}`)
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[server] Built-in clone init failed: ${msg}`)
  }

  // Initialize archive service singleton
  initArchiveService(daos.archive, daos.execution, db)

  // ── Legacy cleanup: retire system:daily-archive ─────────────────────
  // Daily-memory maintenance (archive + refine) is gone — memory is bounded at
  // write time instead. Soft-delete the job seeded by older builds; idempotent
  // and log-only (findByName already excludes soft-deleted rows).
  try {
    const legacyJob = daos.scheduleConfig.findByName('system:daily-archive')
    if (legacyJob) {
      daos.scheduleConfig.softDelete(legacyJob.id)
      console.log('[server] Scheduler cleanup: retired system:daily-archive task')
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[server] system:daily-archive cleanup failed: ${msg}`)
  }

  // Set DAOs for middleware and yjs-ws
  setAgentAuthOrgDAO(daos.org)
  setYjsWorkspaceDAO(daos.workspace)
}

const app = new Hono()

// CORS: allow localhost, env-configured origins, and any local network IP.
const LOCAL_IPS = new Set(
  Object.values(os.networkInterfaces())
    .flat()
    .filter((i): i is os.NetworkInterfaceInfo => i != null)
    .map((i) => i.address)
)

function isTrustedOrigin(origin: string | undefined): boolean {
  if (!origin) return true
  try {
    const { hostname } = new URL(origin)
    if (hostname === "localhost" || hostname === "127.0.0.1" || LOCAL_IPS.has(hostname)) return true
    if (process.env.OCTOPUS_FRONTEND_URL && origin === process.env.OCTOPUS_FRONTEND_URL) return true
  } catch { /* ignore */ }
  return false
}

app.use("*", cors({
  origin: (origin) => isTrustedOrigin(origin) ? (origin ?? "*") : undefined,
  credentials: true,
  allowHeaders: ["Content-Type", "Authorization", "If-Match"],
  allowMethods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
}))
app.use("*", logger())
app.use("*", bodyLimit({ maxSize: 1024 * 1024 })) // 1MB body size limit

// Security headers
app.use("*", async (c, next) => {
  await next()
  c.res.headers.set("X-Content-Type-Options", "nosniff")
  c.res.headers.set("X-Frame-Options", "DENY")
  c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin")
})

// ── M3 · 设备令牌闸（2026-11-27）────────────────────────────────
// 本机直连（回环、未经反向代理）放行，桌面端零回归；经 tailscale serve 或
// 任何转发头进来的请求必须带 Bearer。peer 由下方 http 桥注入，客户端不可伪造。
app.use("*", createDeviceAuthMiddleware((token) => getDeviceAuthService().authenticate(token)))

// ── Route Registration ─────────────────────────────────────────
// Routes are always registered. In test mode (VITEST), daos is null
// but getDb() works at request time (tests init DB in beforeAll).
// We use Proxy DAOs that lazily create the real DAO on first method call.
function lazyDAO<T>(Ctor: new (db: any) => T): T {
  let real: T | null = null
  const resolve = () => (real ??= new Ctor(getDb()))
  return new Proxy({} as any, {
    get(_, prop) {
      if (typeof prop === 'symbol') return undefined
      // getDb() is the DB accessor itself: don't force DAO construction while
      // route factories run at import time (tests init the DB in beforeAll).
      if (prop === 'getDb') return () => getDb()
      return (...args: unknown[]) => {
        const instance = resolve() as any
        const val = instance[prop]
        return typeof val === 'function' ? val.apply(instance, args) : val
      }
    },
  }) as T
}

const d = daos ?? {
  workspace: lazyDAO(WorkspaceDAO),
  execution: lazyDAO(ExecutionDAO),
  tokenUsage: lazyDAO(TokenUsageDAO),
  scheduleConfig: lazyDAO(ScheduleConfigDAO),
  scheduleRun: lazyDAO(ScheduleRunDAO),
  chat: lazyDAO(ChatDAO),
  org: lazyDAO(OrgDAO),
  agentSession: lazyDAO(AgentSessionDAO),
  evolution: lazyDAO(EvolutionDAO),
  clone: lazyDAO(CloneDAO),
  safety: lazyDAO(SafetyDAO),
  knowledgeEffectiveness: lazyDAO(KnowledgeEffectivenessDAO),
  wikiArticle: lazyDAO(WikiArticleDAO),
  archive: lazyDAO(ArchiveDAO),
  archiveDraft: lazyDAO(ArchiveDraftDAO),
  interactionMessage: lazyDAO(InteractionMessageDAO),
  agentVersion: lazyDAO(AgentVersionDAO),
  harness: lazyDAO(HarnessDAO),
  // 03 (v2-D1): tasks table DAO. Added to the lazy fallback so `d.task` works
  // in test mode (VITEST) where `daos` is null and the lazy proxy branch is used.
  // 04's task-author autosave seam + TasksService both consume it.
  task: lazyDAO(TaskDAO),
  today: lazyDAO(TodayDAO),
}

const wsSvc = workspaceService ?? new WorkspaceService(d.workspace)
const chatSvc = chatService ?? new ChatService(d.chat, sse)
const lbSvc = leaderboardService ?? new LeaderboardService(d.tokenUsage)
const schedSvc = new SchedulerService(d.scheduleConfig, d.scheduleRun, sse)
const interactionSvc = new InteractionService(d.interactionMessage, d.tokenUsage, d.execution, sse, async (workspaceId, execId, nodeId, summary, varsUpdate, providerSessionId) => {
  const entry = getExecutionService(workspaceId)
  if (entry) {
    // Save provider session ID to execution's global_session_id for context continuity
    if (providerSessionId) {
      d.execution.updateExecution(execId, { global_session_id: providerSessionId } as any)
    }
    await entry.service.completeInteraction(execId, nodeId, summary, varsUpdate)
  }
})

// In test mode, also initialize agent singletons with lazy proxy DAOs
if (!daos) {
  try {
    initSessionService(d.agentSession)
    initMemoryService(d.agentSession)
    initEvolutionService(d.evolution)
    initRecoveryService(d.agentSession, d.execution)
    initSessionCompressService(d.agentSession, d.tokenUsage)
    initAgentService(d.agentSession, d.safety)
    try { initAgentVersionService(d.agentVersion) } catch { /* ignore */ }
    setAgentAuthOrgDAO(d.org)
    setYjsWorkspaceDAO(d.workspace)
    try { initArchiveService(d.archive, d.execution, getDb()) } catch { /* db not ready yet */ }
    try { setHarnessDependencies(d.harness) } catch { /* db not ready yet */ }
  } catch { /* ignore */ }
}

app.route("/api/orgs", createOrgRoutes(d.org))
app.route("/api/workspaces", createWorkspaceRoutes(wsSvc, d.org, d.workspace, d.execution))
app.route("/api/workspaces/:id/workflows", createWorkflowOpsRoutes(d.workspace, d.execution))
app.route("/api/workspaces/:id/workflows", createWorkflowRoutes(d.workspace, () => resourceRegistry.get()))
app.route("/api/workspaces/:id/executions", executionRoutes)
app.route("/api/workspaces/:id/harness", harnessRoutes)
app.route("/api/workspaces/:id/analytics", createAnalyticsLogRoutes(d.workspace))
app.route("/api/dashboard", createDashboardRoutes(wsSvc, lbSvc, d.execution, d.tokenUsage, d.archive))
// 「今日」页：当天整体工作状态（消耗 / 统计 / 精选时间线 / 精选变动），只读。
app.route("/api/dashboard", createTodayRoutes({
  todayDAO: d.today,
  tokenUsageDAO: d.tokenUsage,
  runningSessionCount: () => listActiveStreams().length,
}))
app.route("/api/activity", createActivityRoutes())
// 2026-12-08：工作空间聊天只剩读面（doer 会话历史），见 routes/chat.ts 头注。
app.route("/api/workspaces/:id/chat", chatRoutes(chatSvc))
app.route("/api/workspaces/:id/interactions", createInteractionRoutes(interactionSvc, d.workspace, d.execution))
app.route("/api/workspaces/:id/files", createFileRoutes(d.workspace))
app.route("/api/workspaces/:id/events", eventRoutes(sse))
app.route("/api/workspaces/:id/schedules", scheduleRoutes)
app.route("/api/schedules/cron", cronRoutes)
app.route("/api", createAnalyticsRoutes(d.execution, d.tokenUsage, d.workspace, globalErrorTracker))

// 票10 投喂泛化: 知识策展执行面（ingest_to_wiki 工具）。闭包惰性解析
// sessionCurationService（声明在下方 wiki 装配段——票14 惰性纪律同轨：
// 请求时才求值，不受挂载先于构造的 TDZ 影响）。
//
// 2026-12-08（IT4）：提成变量，让 main-agent 路由与**普通对话**（wiki-tools.ts）
// 共用同一个实现——两份必然漂移。
const wikiToolsSurface = {
  curate: (input: Parameters<typeof sessionCurationService.curate>[0]) =>
    sessionCurationService.curate(input),
  // 2026-11-03 只读知识库：冲突裁决回主对话 —— 与 finding 卡三钮同一 FindingOpsService。
  listFindings: () => getFindingOps().list("open").map((row) => {
    const view = findingView(row) as Record<string, unknown>
    const detail = (view.detail ?? {}) as Record<string, unknown>
    return {
      id: String(view.id),
      kind: String(view.kind),
      title: String(view.title),
      status: String(view.status),
      pages: Array.isArray(view.pages) ? view.pages.map(String) : [],
      ...(typeof detail.old_claim === "string" ? { oldClaim: detail.old_claim } : {}),
      ...(typeof detail.new_claim === "string" ? { newClaim: detail.new_claim } : {}),
    }
  }),
  resolveFinding: (findingId: string, action: "adopt" | "ignore") => {
    const ops = getFindingOps()
    if (action === "adopt") {
      const rec = ops.adopt(findingId)
      return { findingId, status: rec.status, taskId: rec.id }
    }
    return { findingId, status: ops.ignore(findingId).status }
  },
}

app.route("/api/agent", createAgentRoutes({
  workspaceDAO: d.workspace,
  sessionDAO: d.agentSession,
  evolutionDAO: d.evolution,
  safetyDAO: d.safety,
  scheduleConfigDAO: d.scheduleConfig,
  executionDAO: d.execution,
  cloneDAO: d.clone,
  schedulerService: schedSvc,
  // billing-coverage-2 票03: Main Agent 统一入口/委托链入账。
  tokenUsageDao: d.tokenUsage,
  sse,
  // 票10 投喂泛化: 知识策展执行面（ingest_to_wiki 工具）。闭包惰性解析
  // sessionCurationService（声明在下方 wiki 装配段——票14 惰性纪律同轨：
  // 请求时才求值，不受挂载先于构造的 TDZ 影响）。
  curation: wikiToolsSurface,
}))

// 2026-12-08（IT4）：同一套策展执行面也挂到**普通对话**（clone chat / 舱主会话 / 分身会话）。
// 之前它只接在 /api/agent/*，于是 clone chat 里想记一条 wiki 只能派子代理去读手册、
// curl API——两次 HTTP 调用的事变成起一个新 session。工具侧见 services/chat/wiki-tools.ts。
setWikiToolsProvider(() => wikiToolsSurface)

// Clone session routes — direct entry for Web UI pages
app.route("/api/clones", createCloneSessionRoutes({
  sessionDAO: d.agentSession,
  // 04: task-author autosave seam (v2-D6) — fires at turn-end for
  // cloneName === 'task-author'. Optional dep; no-op when absent.
  taskDAO: d.task,
  // repo-sync chat 门 (2026-09-08): v4 task-author 每轮开工前等待项目镜像同步。
  repoSyncService,
  // billing-coverage-2 票02: 分身聊天入账 —— result chunk 经共用落账 helper 写 llm_calls。
  tokenUsageDao: d.tokenUsage,
}))

// Clone file tree and operations API
app.route("/api", createCloneFilesRoutes())

// Agent version management API
app.route("/api/clones", createVersionRoutes())
app.route("/api/agents/main", createMainAgentVersionRoutes())

app.route("/api/workflows/built-in", createBuiltInWorkflowRoutes(() => resourceRegistry.get()))

// Knowledge system routes — org is resolved per-request from the query
// string (`?org=<name>`), so the server no longer pins a default org.
// 知识中心票09（spec「审批废除与写入闸门」）：审批链 server 侧全删——'wiki-split'/
// 'wiki-edit'/词条形态 'rule' 的策展分发与 WikiCurateService/WikiSplitService 执行器、
// auto_approve 概念全部物理删除（「人批入库」轨废除）。票08 清理账（spec 故事28）：
// skill 草案改走卡片通道后 pending_review 零消费者，表本体经蓝绿退役脚本物理 drop
// （retire-pending-review.ts，导出归档先于删除）；/api/review 结案流转路由随之删除。
// 对话驱动编译轨（票12，走 compile-queue 唯一写闸）与此无关、互不侵犯。
// L6 生产编译时判定（spec §增长约束 L6：warn + 给改写稿，非阻塞）：
// knowledge/llm 的 callHaiku 适配器——离线/禁用 ⇒ 零 issues（rule-form-judge.ts 双保险）。
const ruleFormJudge = createProductionRuleFormJudge()

// 知识中心票02/05：投喂通道（URL 抓取/粘贴/本地文件 → raw 落盘即冻结）。
// 落 raw 本身不入队（spec §全局写串行语义）；`?compile=true` 显式开启票05 编译投递，
// 投喂成功后返回 compileTask 回执（异步任务：queued→compiling→committed/failed）。
// 知识中心票05：策展编译管线 CuratorCompileService.compileRaw = 单次编译原子入口
// （SCHEMA 必读→raw 全文→LLM 抽取→多页编译单 commit→矛盾 finding 只产不裁）。
// 知识中心票06：全局写串行两级机制落位——进程内 FIFO 编译队列（唯一写闸整包）
// + wiki 根锁文件（跨进程保底，PID+心跳）。一切 wiki 写操作统一
// `wikiWriteQueue.enqueue(opKind, fn)`（kind 单源 compile-queue.WRITE_OP_KINDS：
// 投喂/归档/对话修订/lint 自纠/finding 修复/revert/重蒸馏；票07/10/12/13 经此入队，
// P3 加 case-archive/page-retire，P4 票07 加 effectiveness-sync、票09 加 auto-retire/page-restore；
// 旁路写 wiki = 违规）。队列深度进健康条（queueDepth，票11 冻结形状只换值）。
const wikiWriteQueue = new CompileQueue({
  lock: new WikiLock({ wikiRoot: () => resolveGlobalWikiRoot() }),
})
// 归档素材包编译的统一执行体（初次投喂 compilePack 与 POST /pack/:id/recompile 同源）：
// 编译结果 / 失败面落 {task home}/archive/wiki-result.json，归档窗口据此展示
// 「wiki 落了什么」；队列是进程内的，回执才是跨重启的真相面。写回执失败只 stderr，
// 绝不改写编译结果本身。
const archiveTaskHomes = new TaskHomeService()
/**
 * 归档编译出的冲突回流任务主对话（2026-11-03 只读知识库改版）：
 * 知识库窗口不再列 findings；新矛盾以 finding 卡追加到发起任务的主 Chat，
 * 人在同一条对话里采纳/忽略/讨论。只播新插入的（created_at === updated_at），
 * 重编译刷新证据不重复打扰；无会话/无新 finding 静默。
 */
const postArchiveFindingsToTaskChat = (taskId: string, findingIds: string[]): void => {
  if (findingIds.length === 0) return
  try {
    const sessionId = d.task.getById(taskId)?.source_chat_session_id ?? null
    if (!sessionId) return
    const ops = getFindingOps()
    const rows = findingIds
      .map((id) => ops.get(id))
      .filter((row): row is NonNullable<typeof row> => !!row && row.status === "open" && row.created_at === row.updated_at)
    if (rows.length === 0) return
    appendCardsToSession(
      getDb(),
      sessionId,
      `🗃️ 知识沉淀阶段：归档主体已完成（任务 done）；本次编译发现 ${rows.length} 处断言矛盾需要你裁决（回「采纳修订 / 忽略 / 讨论」，我执行前会确认；只影响知识库，不改变任务 done）：`,
      rows.map((row) => ({
        id: row.id,
        kind: "finding" as const,
        ts: new Date().toISOString(),
        data: findingCardData(row),
      })),
    )
  } catch (err) {
    process.stderr.write(`[archive-compile] finding cards post failed for ${taskId}: ${err instanceof Error ? err.message : String(err)}\n`)
  }
}
const runArchiveCompile = async (taskId: string, opts?: { focus?: string }): Promise<CuratorCompileResultLike> => {
  const startedAt = new Date().toISOString()
  const persist = (result: ArchiveWikiResult): void => {
    try {
      writeArchiveWikiResult(archiveTaskHomes.homePath(taskId), result)
    } catch (err) {
      process.stderr.write(`[archive-compile] wiki-result write failed for ${taskId}: ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }
  try {
    const curator = new CuratorCompileService({ db: getDb(), llm: createProductionCuratorLLM() })
    const result = await curator.compilePack(taskId, opts ?? {})
    persist(toArchiveWikiResult(result, startedAt, new Date().toISOString()))
    postArchiveFindingsToTaskChat(taskId, result.findingIds)
    return result
  } catch (err) {
    persist(toArchiveWikiFailure(err, startedAt, new Date().toISOString()))
    throw err
  }
}
const curatorTasks = new CuratorTaskService({
  queue: wikiWriteQueue,
  run: async (rawPath) => {
    const curator = new CuratorCompileService({ db: getDb(), llm: createProductionCuratorLLM() })
    return curator.compileRaw(curator.resolveRawPointer(rawPath))
  },
})
const ingestCompileTrigger = (rawPath: string): { taskId: string; status: string } => {
  const task = curatorTasks.submit(rawPath)
  return { taskId: task.id, status: task.status }
}
// 知识中心票13：语义巡检（五查 findings）+ 裁决即编译（finding-fix 经全局队列）+ 回填。
// patrol 单例供 ①即时触发（POST /api/knowledge/patrol）②夜巡作业 handler ③路由列表同源。
// db 依赖面**惰性构造**（票14 代修 revertTasks 同轨教训：顶层 new …({db: getDb()}) 在
// initDb() 前 import 即崩 import 级测试）。
let knowledgePatrolInstance: WikiPatrolService | undefined
// P4 票08：D2 合并稿 seam（判据零 LLM——seam 只装饰附稿；离线闸/缺席=空稿诚实形态，
// effectiveness-link 同轨直注制式）。
const getKnowledgePatrol = () => (knowledgePatrolInstance ??= new WikiPatrolService({
  db: getDb(),
  llm: createProductionKnowledgeLLM({ channel: "duplicate-merge", modelEnv: "OCTOPUS_DUPLICATE_MERGE_MODEL" }),
}))
let findingOpsInstance: FindingOpsService | undefined
const getFindingOps = () => (findingOpsInstance ??= new FindingOpsService({
  db: getDb(),
  queue: wikiWriteQueue,
  llm: createProductionCuratorLLM(),
  // Lane A 回执：裁决即编译完成后 finding 卡终态 + diff 卡跟随，沉淀进知识中心会话
  reportReceipt: (events, finding) => {
    appendKnowledgeSessionCards(getDb(), `✅ finding 裁决回执（采纳修订已编译）：${finding.title} → resolved`, events)
  },
}))
const knowledgeBackfill = new BackfillService({ trigger: ingestCompileTrigger })
// 票10：与 ingest 路由共享同一抓取实例（冻结契约单源，SessionCurationService 穿打同路）
const knowledgeRawIngest = new RawIngestService()
app.route("/api/knowledge", createIngestRoutes(knowledgeRawIngest, ingestCompileTrigger))
// 票10 投喂泛化：会话策展接线板——curate = 既有 RawIngestService（票02 契约）+
// curatorTasks.submit(带会话上下文)（ingest-compile 全局串行队列，零新 kind 零平行）+
// Lane A 卡片经 appendCardsToSession 回流发起会话；编译终态钩子（attachSettledListener）
// 只对带 sessionId 的任务重发终态 diff 卡——知识中心既有 Lane B 形态零回归。
const sessionCurationService = new SessionCurationService({
  raw: knowledgeRawIngest,
  trigger: (rawPath, ctx) => {
    const t = curatorTasks.submit(rawPath, ctx)
    return { taskId: t.id, status: t.status }
  },
  // db 面请求时才取（票14 惰性纪律）；无会话/已删 ⇒ 原语诚实降级
  announce: (sessionId, header, events) => appendCardsToSession(getDb(), sessionId, header, events),
  positionOf: taskId => wikiWriteQueue.get(taskId)?.position ?? null,
  // 编译产生的未决矛盾回流发起会话（2026-11-03）：只列仍 open 的 finding，
  // 人在这条对话里采纳/忽略；知识库窗口只读。
  findingsFor: (findingIds) => {
    const ops = getFindingOps()
    const ts = new Date().toISOString()
    return findingIds
      .map((id) => ops.get(id))
      .filter((row): row is NonNullable<typeof row> => !!row && row.status === "open")
      .map((row) => ({ id: row.id, kind: "finding" as const, ts, data: findingCardData(row) }))
  },
})
curatorTasks.attachSettledListener(rec => sessionCurationService.onCompileSettled(rec))
// 知识中心票05：编译任务 API（POST /compile 显式触发 + GET /compile/task/:id 状态可查）。
app.route("/api/knowledge/wiki", createWikiCompileRoutes(curatorTasks))
// P3 票02：素材包路由——GET /pack/:taskId（manifest 件清单视图 + 旧单文件 legacy 兼容读）；
// POST /pack/:taskId/recompile（剔除某件/焦点指令 → 全局串行队列 archive-compile 重编译，
// 禁直写 wiki 红线2；剔除=人裁素材源不是审批红线3）。db 面惰性（curator 在队列内构造）。
const packOps = new MaterialPackOpsService({
  root: resolveGlobalKnowledgeRoot(),
  queue: wikiWriteQueue,
  compilePack: (taskId, opts) => runArchiveCompile(taskId, opts),
})
app.route("/api/knowledge/wiki", createWikiPackRoutes(packOps))
// P3 票03：判例自动提取+入档。CaseExtractService（惰性 db 构造，getFindingOps 同轨）：
// 归档链第⑤步读素材包（exec-jsonl-excerpt/phase-rejections）产五段草案 →
// **case-archive 第八类 opKind 入全局串行队列**（红线2 判例唯一写通道）→ 编译进
// cases/ 后判例卡经 Lane A 沉淀知识中心会话（先存后知，红线3 无审批态）。
// POST /case/retire：退役钮执行面（superseded 仍经同一 case-archive 队列通道）。
let caseExtractInstance: CaseExtractService | undefined
const getCaseExtract = () => (caseExtractInstance ??= new CaseExtractService({
  db: getDb(),
  queue: wikiWriteQueue,
  extract: createProductionCaseExtractor(),
  announceCase: (event) => {
    const d = event.data as KcCaseCardData
    appendKnowledgeSessionCards(
      getDb(),
      `⚖️ 判例${d.action === "retired" ? "退役" : d.action === "merged" ? "并档" : "自动入档"}：${d.symptom}（occurrences=${d.occurrences} · ${d.path} · 事后纠通道=对话退役/改写）`,
      [event],
    )
  },
  // 归档窗口「知识落点」要展示判例新建/并档/失败 —— 结果只有队列执行体里才知道，
  // 落任务 home 的 archive/case-result.json（写失败只 stderr，不毁入档）。
  recordCaseResult: (taskId, result) => upsertArchiveCaseResult(archiveTaskHomes.homePath(taskId), result),
}))
app.route("/api/knowledge/wiki", createWikiCaseRoutes({
  retireCase: (caseId) => getCaseExtract().retireCase(caseId),
}))
// P3 票04：skill 草案管线。SkillDraftService（惰性 root 轨，同 getCaseExtract）：
// 归档链第⑤步之后跑 a+c 两路（跨 task 工具序列相似 + 策展提议 LLM），夜巡产出后跑
// b 路（流程型蒸馏判例→草案）——草案落知识根 drafts/skills/ 区（纯 fs，零入队——
// 红线2 的 wiki 串行队列不适用此区）。草案卡经 Lane A 沉淀知识中心会话。
// **红线4 零自动授予**：本服务无任何分身目录/agent_versions/upgrade 原语引用，
// granted 态只读拒写；授予/撤销机械链=票05 的边界。
// GET/POST /drafts* = 草案 CRUD（列出/读取/对话改写触发/退役→revoked）。
let skillDraftInstance: SkillDraftService | undefined
const getSkillDrafts = () => (skillDraftInstance ??= new SkillDraftService({
  propose: createProductionSkillProposer(),
  revise: createProductionSkillReviser(),
  announceDraft: (event) => {
    const d = event.data as KcSkillDraftCardData
    appendKnowledgeSessionCards(
      getDb(),
      `🧪 skill 草案${d.action === "created" ? "产出" : d.action === "revised" ? "已改写" : "已退役"}：${d.draftName}（${d.description} · ${d.skillPath} · 预览可对话改写；授予=票05 人裁，草案不会自动生效）`,
      [event],
    )
  },
}))
// P3 票05：授予/撤销机械链服务。**不经 wiki 写队列**（非 wiki 写——边界断言见
// skill-grant-service.test）；生效=分身技能目录 + 官方 upgrade 原语 + agent_versions
// 发版，零 prompt 注入（红线4/ADR-0006）。manager 与 versionService 全惰性注入
// （启动序：resourceRegistry :735+、initAgentVersionService 先于请求面）。
let skillGrantInstance: SkillGrantService | undefined
const getSkillGrants = () => (skillGrantInstance ??= new SkillGrantService({
  manager: () => getResourceRegistry().get(),
  versionService: () => getAgentVersionService(),
  announce: (event) => {
    const d = event.data as KcSkillDraftCardData
    const r = d.receipt
    appendKnowledgeSessionCards(
      getDb(),
      d.action === "granted"
        ? `🎯 skill 授予回执：${d.draftName} → ${r?.target === "*" ? "所有分身（共享层）" : r?.target ?? "—"}`
          + `（版本 ${r?.version ?? "—"}${r?.published ? " 发布" : ""} · 预置源 ${r?.presetSync.ok ? "已同步" : `同步异常：${r?.presetSync.detail ?? "?"}`}${r?.idempotent ? " · 幂等重放" : ""}）`
        : `↩️ skill 撤销回执：${d.draftName} ⇐ ${r?.target === "*" ? "所有分身（共享层）" : r?.target ?? "—"}`
          + `（回退 ${r?.rolledBackTo ?? "无前一版"} · 预置源 ${r?.presetSync.ok ? "已逆同步" : `逆同步异常：${r?.presetSync.detail ?? "?"}`}）`,
      [event],
    )
  },
}))
// 挂 /api/knowledge（drafts 非 wiki 域，路由词面与 wiki-case/wiki-pack 区分）。
app.route("/api/knowledge", createSkillDraftRoutes({
  list: () => getSkillDrafts().listDrafts().map(skillDraftView),
  read: name => {
    const rec = getSkillDrafts().readDraft(name)
    return rec ? skillDraftDetailView(rec) : undefined
  },
  revise: (name, instruction) => getSkillDrafts().reviseDraft(name, instruction),
  retire: name => getSkillDrafts().retireDraft(name),
  grant: (name, cloneName) => getSkillGrants().grant(name, cloneName),
  revoke: (name, cloneName) => getSkillGrants().revoke(name, cloneName),
}))
// 知识中心票12：回滚 API（POST /revert → 全局队列 opKind="revert" → 票02 状态重建：
// 页回退到 T^ 态 + INDEX/LOG/FTS 重同步 + LOG deep-revert 行，单 commit；GET /revert/task/:id 状态可查）。
// 票14 merger 代修（票12 集成红）：原顶层 new RevertTaskService({ db: getDb() … })
// 在 initDb() 前 import 即抛 "Database not initialized"（崩 7 个 import 级测试）；
// 改惰性构造——首次 revert 请求才 new，与下方迁移器工厂（(apply)=>new …）同轨。
let revertTasksInstance: RevertTaskService | undefined
const getRevertTasks = () => (revertTasksInstance ??= new RevertTaskService({ db: getDb(), queue: wikiWriteQueue }))
app.route("/api/knowledge/wiki", createWikiRevertRoutes({
  revert: (commit) => getRevertTasks().revert(commit),
  get: (id) => getRevertTasks().get(id),
}))
// 票08 清理账（spec 故事32）：页退役路由（经票06 全局队列 opKind="page-retire" 串行执行
// 页迁 _retired/ + superseded + INDEX/LOG/DB/FTS 四路摘除 + 单 commit）。惰性单例（同
// revert：顶层 new 会在 initDb() 前抛 "Database not initialized"）。
let retireTasksInstance: PageRetireTaskService | undefined
const getRetireTasks = () => (retireTasksInstance ??= new PageRetireTaskService({ db: getDb(), queue: wikiWriteQueue }))
app.route("/api/knowledge/wiki", createWikiRetireRoutes({
  retire: (input) => getRetireTasks().retire(input),
  get: (id) => getRetireTasks().get(id),
}))
// P4 票09（spec 故事17·AC4）：页恢复路由——「对话退役一页」通道的同款镜像接线
// （POST /restore {anchor|path|pageId} → 202；队列 opKind="page-restore" 串行执行：
// _retired/ 原号原行回迁 + 入链 diff 反放 + LOG restore 行 + DB/FTS 复登 + 单 commit）。
// 窄口自动退役的后悔药出口；惰性单例（顶层 new 会在 initDb() 前崩——票14 教训同律）。
let restoreTasksInstance: PageRestoreTaskService | undefined
const getRestoreTasks = () => (restoreTasksInstance ??= new PageRestoreTaskService({ db: getDb(), queue: wikiWriteQueue }))
app.route("/api/knowledge/wiki", createWikiRestoreRoutes({
  restore: (input) => getRestoreTasks().restore(input),
  get: (id) => getRestoreTasks().get(id),
}))
// 知识中心票06：队列可观测 API（GET /queue 深度+每任务位次 #N、GET /queue/task/:id）——
// UI 票12「排队中 #N → 编译中 → 已提交」卡片消费面；只读。
app.route("/api/knowledge/wiki", createCompileQueueRoutes(wikiWriteQueue))
// 知识中心票11：/knowledge 读面最小补口——raw 列表/单文件（穿越拒绝）、LOG 时间线、
// 健康条聚合（页数按类/raw 源数/本周 ingest/队列深度=票06 实值/findings=票13 实值/
// 最近编译/git HEAD，无「待审核」字段；只换值不换形）。
app.route("/api/knowledge", createKnowledgeReadRoutes({ articles: d.wikiArticle }, {
  getQueueDepth: () => wikiWriteQueue.depth(),
  getOpenFindings: () => getFindingOps().countOpen(),
  // 票07：全库平均 confidence（已测行口径单源 avgMeasuredConfidence；全未测诚实 null）
  getAvgConfidence: () => avgMeasuredConfidence(d.knowledgeEffectiveness.listAll()),
  // 票08：health score 0-100（公式单源 health-score.ts；空库/零页 ⇒ null 诚实不可评）
  getHealthScore: () => getKnowledgePatrol().healthScore(),
}))
// 知识中心票13：findings 列表/裁决 API（adopt/ignore/fix-task）+ 即时体检（POST /patrol）
// + 回填（POST /backfill）。[讨论]=纯对话零端点。
app.route("/api/knowledge", createFindingsRoutes({
  ops: {
    list: status => getFindingOps().list(status),
    get: id => getFindingOps().get(id),
    ignore: id => getFindingOps().ignore(id),
    adopt: id => getFindingOps().adopt(id),
    getTask: id => getFindingOps().getTask(id),
  },
  patrolNow: async () => {
    // P4 票08：patrol() 起 D2 合并稿 seam 后为异步（夜巡作业与手动「体检一下」同入口共享）。
    const report = await getKnowledgePatrol().patrol()
    // P3 票04：即时体检同样触发 b 路草案扫描（与夜巡作业同钩子语义）。
    getSkillDrafts().detectProceduralCases()
    return report
  },
  backfill: input => knowledgeBackfill.backfill(input),
}))

// P4 票06：effectiveness 记账解析器（spec 故事 1/6/7——服务端离线增量解析执行
// JSONL/var_pool → knowledge_effectiveness；agent 运行时零感知，engine/prompt/VarPool
// 执行链路零改动=本票 diff 面负断言）。db 面惰性（getFindingOps 同轨）。关联判定
// LLM seam=createProductionKnowledgeLLM（llm.ts 离线闸语义原样：禁用/无 provider ⇒
// 恒空串 ⇒ skipped:empty 诚实缺席，引用账不受损）；写面只有 DB 记账（零 wiki 写、
// 零入队——confidence 刷页通道 effectiveness-sync opKind 属票07，本票不建）。
let effectivenessLedgerInstance: EffectivenessLedgerService | undefined
const getEffectivenessLedger = () => (effectivenessLedgerInstance ??= new EffectivenessLedgerService({
  db: getDb(),
  llm: createProductionKnowledgeLLM({ channel: "effectiveness-link", modelEnv: "OCTOPUS_EFFECTIVENESS_MODEL" }),
}))
// P4 票07：confidence 快照刷页执行体（DB 行级滚动 + v3 页 front-matter 批量收口经
// 全局串行队列 kind effectiveness-sync）。手动端点与夜巡 syncConfidence 腿同入口
// （parse 双触发制式对称）。git 缺省走 WikiCompileService 自有 spawnGit（curator 标记）。
let effectivenessSyncInstance: EffectivenessSyncService | undefined
const getEffectivenessSync = () => (effectivenessSyncInstance ??= new EffectivenessSyncService({
  db: getDb(),
  queue: wikiWriteQueue,
}))
// 手动触发端点（POST /api/knowledge/effectiveness/parse「解析至最新」+ POST /sync
// 「刷 confidence 快照」）；夜巡自动面走下方 builtin-knowledge-patrol 作业的
// parseLedger/syncConfidence 双腿——同一服务入口（双触发制式）。
app.route("/api/knowledge/effectiveness", createEffectivenessRoutes({
  parse: () => getEffectivenessLedger().parse(),
  sync: () => getEffectivenessSync().sync(),
}))

// P4 票09：衰减自动退役窄口（spec 故事16/AC1-AC3/AC6——红线2 全库唯一自动退役执行面）。
// 判据（AND）：锚点 90 天零引用（吃票06 账两账=锚点键+页级 Read 键）∧ 零活页入链
// （票04 命中面）∧ 非人工文件；命中调票04 统一机械（opKind=auto-retire, source=auto）。
// 触发面=夜巡 autoRetire 腿（挂 parseLedger 之后吃当夜账，见下方 scheduler 装配）；
// 通知卡=先斩后奏但可逆（Lane A 进知识中心对话流，锚点/页/判据/恢复口令；零审批钮）。
// 其余退役类目（低置信/域失衡/volatile 到期/矛盾裁决）一律仍走 finding 人裁——本装配
// 不扩第二个自动口。惰性单例（getRetireTasks 同轨——initDb() 前 new 即崩，票14 教训）。
const postAutoRetireNotices = (notices: AutoRetireNotice[]): void => {
  const date = new Date().toISOString().slice(0, 10)
  const events: KcCardEvent[] = notices.map((n) => ({
    id: `are-${n.taskId}`,
    kind: "auto-retire",
    ts: new Date().toISOString(),
    data: {
      status: n.status === "failed" ? "failed" : "committed",
      pagePath: n.pagePath,
      ...(n.retiredPath ? { to: n.retiredPath } : {}),
      ...(n.retireCommit ? { commit: n.retireCommit } : {}),
      anchors: n.anchors,
      lastCited: n.lastCited,
      daysSilent: n.daysSilent,
      restoreHints: n.restoreHints,
    } satisfies KcAutoRetireCardData,
  }))
  appendKnowledgeSessionCards(
    getDb(),
    `🍂 夜巡窄口自动退役 ${date} · ${notices.length} 页（${AUTO_RETIRE_WINDOW_DAYS} 天零引用 ∧ 零活页入链——可恢复：对话说「恢复 oct-XXX」原号原行回迁）：`,
    events,
  )
}
let autoRetireInstance: AutoRetireService | undefined
const getAutoRetire = () => (autoRetireInstance ??= new AutoRetireService({
  db: getDb(),
  retireTasks: getRetireTasks(),
  notify: postAutoRetireNotices,
}))

// Archive routes — 工作区归档（Archive V2）+ 执行结果摘要（票08：审批轨 /:id/propose
// 随 pending_review 物理 drop 一并删除，本路由不再依赖 PendingReviewDAO）。
const stateDir = path.join(process.env.HOME ?? "~", ".octopus", "state")
app.route("/api/archive", createArchiveRoutes(stateDir, d.archive, d.archiveDraft))

// LLM-WIKI 票01: wiki 只读 API（tree/article；search 属票03）。写路径唯一入口 = WikiCompileService。
// 知识中心票03：org 参数容错保留，DB 语义钉 'global'；fs 读搬家窗口兼容（见 routes/wiki.ts）。
// P4 票07：article 带 effectiveness 实时段（账目 DAO 注入=页元数据 DB 真源面）。
app.route("/api/knowledge/wiki", createWikiRoutes(d.wikiArticle, { effectiveness: d.knowledgeEffectiveness }))

// Resource management — unified resource lifecycle (install/uninstall/verify/audit)
const resourceRegistry = getResourceRegistry()
app.route("/api/resources", createResourceRoutes(() => resourceRegistry.get()))

// Set scheduler on agent service
try { getAgentService().setSchedulerService(schedSvc) } catch {}

// ── Actuator: operational diagnostics endpoints ──────────────────
let actuatorService: ActuatorService | null = null
/** Set after every service route is mounted; desktop sidecar polls this. */
let routesReady = false
try {
  const serverStartedAt = new Date(Date.now() - process.uptime() * 1000)
  const serverBranch = process.env.OCTOPUS_BRANCH ?? null
  const serverPort = parseInt(process.env.PORT ?? "3001", 10)
  const serverMode = serverBranch ? "isolated" : "default"
  const secretMasker = new SecretMasker()
  const eventLoopMonitor = new EventLoopMonitor()
  if (!process.env.VITEST) eventLoopMonitor.enable()
  const schedulerEngineInstance = ((global as any).__octopus_scheduler as import('./services/scheduler/scheduler-engine').SchedulerEngine | undefined) ?? null

  actuatorService = new ActuatorService({
    db: getDb(),
    executionDAO: d.execution,
    workspaceDAO: d.workspace,
    tokenUsageDAO: d.tokenUsage,
    scheduleConfigDAO: d.scheduleConfig,
    scheduleRunDAO: d.scheduleRun,
    schedulerService: schedSvc,
    schedulerEngine: schedulerEngineInstance,
    observability: observability ?? new ObservabilityService(d.execution, d.tokenUsage, new PrivacyFilter()),
    secretMasker,
    errorTracker: globalErrorTracker,
    eventLoopMonitor,
    getRecoveryService: (org: string) => getRecoveryService(org) as any,
    getSubsystemProbes: () => {
      const probes: Record<string, boolean> = {
        workflow_engine: false, workspace_service: false,
        scheduler_service: false, notify_subsystem: false, claude_provider: false,
      }
      try { probes.workflow_engine = typeof require('@octopus/engine').WorkflowEngine === 'function' } catch {}
      try { probes.workspace_service = d.workspace.countAll() >= 0 } catch {}
      try { probes.scheduler_service = typeof schedSvc.listJobs === 'function' } catch {}
      try { probes.notify_subsystem = typeof require('./services/notification').getNotificationService().sendNotification === 'function' } catch {}
      try { probes.claude_provider = typeof require('@octopus/providers').getProvider('claude')?.sendQuery === 'function' } catch {}
      return probes
    },
    getSafeMode: () => {
      try { return require('./services/agent/config-manager').getConfigManager().getConfig('default').safe_mode?.enabled ?? false } catch { return false }
    },
    getRecoveryNeeded: () => {
      try { return getRecoveryService('default').needsRecovery() } catch { return false }
    },
    startedAt: serverStartedAt,
    port: serverPort,
    mode: serverMode,
    branch: serverBranch,
  })
  app.route("/api/actuator", createActuatorRoutes(actuatorService))
} catch (err) {
  // DB not yet available (test mode) — actuator routes won't be mounted
  if (!process.env.VITEST) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[server] Actuator setup failed: ${msg}`)
  }
}

// ── System management: model config + connectivity test ─────────────
app.route("/api/system", createSystemRoutes())

// ── Desktop first-run setup wizard (detection + state) ──────────────
app.route("/api/setup", createSetupRoutes())

// ── M3 · 设备令牌 / 配对（2026-11-27）─────────────────────────────────
// /api/pair/code、/api/devices* 只允许回环（路由自己把关）；
// /api/pair/redeem 在鉴权闸外，一次性 6 位码换长期令牌。
app.route("/api", createDeviceRoutes(getDeviceAuthService))

// ── Desktop sidecar readiness (routes mounted after listen) ──────────
app.get("/api/actuator/ready", (c) =>
  routesReady ? c.json({ status: "UP" }) : c.json({ status: "STARTING" }, 503),
)

// ── Repos management: read manifest data for org ─────────────────────
app.route("/api/repos", createReposRoutes())

app.onError(errorHandler)

export default app

const shouldServe = !process.env.VITEST && !process.env.NODE_TEST
if (shouldServe) {
  // Lazy workspace initialization: workspaces are initialized on-demand when
  // the user opens them via WebSocket (yjs-ws.ts initWorkspaceRoom).
  // This avoids opening ~1000 FDs per workspace at startup.
  const activeWorkspaceIds = daos!.workspace.findActiveIds()
  console.log(`[yjs] ${activeWorkspaceIds.length} active workspaces (lazy init on first access)`)

  const portArg = process.argv.find(a => a.startsWith("--port="))
  const port = parseInt(portArg?.split("=")[1] ?? process.env.PORT ?? "3001", 10)
  const host = process.env.OCTOPUS_HOST ?? "0.0.0.0"

  const webStatic = createWebStaticHandler(process.env.OCTOPUS_WEB_DIR)

  // 本机网卡地址会随 VPN / Wi-Fi 变；10s 刷一次就够，不必每条请求都枚举。
  let selfAddrs = collectSelfAddresses()
  let selfAddrsAt = Date.now()
  const selfAddresses = (): ReadonlySet<string> => {
    if (Date.now() - selfAddrsAt > 10_000) {
      selfAddrs = collectSelfAddresses()
      selfAddrsAt = Date.now()
    }
    return selfAddrs
  }

  const server = http.createServer(async (req, res) => {
    if (webStatic?.(req, res)) return

    const host = req.headers.host ?? "localhost"
    const proto = req.headers["x-forwarded-proto"] ?? "http"
    const url = `${proto}://${host}${req.url}`

    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk))
    }
    const body = Buffer.concat(chunks)

    const requestHeaders = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined) requestHeaders.set(k, Array.isArray(v) ? v.join(", ") : v)
    }
    // 鉴权闸只信这个头：按 socket 地址 + 代理信号（XFF / 转发头 / ts.net Host）
    // 判定，并覆盖客户端自带的同名值。客户端伪造它没有任何收益。
    requestHeaders.set(PEER_HEADER, peerFromConnection(req.socket.remoteAddress, req.headers, selfAddresses()))

    const request = new Request(url, {
      method: req.method,
      headers: requestHeaders,
      body: body.length > 0 ? body : undefined,
    })

    const response = await app.fetch(request)
    const headers: Record<string, string> = {}
    response.headers.forEach((v, k) => { headers[k] = v })
    res.writeHead(response.status, headers)
    if (response.body) {
      const reader = response.body.getReader()
      const stream = () => {
        reader.read().then(({ done, value }) => {
          if (done) { res.end(); return }
          res.write(value)
          stream()
        })
      }
      stream()
    } else {
      res.end()
    }
  })
  createYjsWebSocketServer(server, (req) =>
    isAllowedUpgrade(
      req.socket.remoteAddress,
      req.headers,
      req.url,
      (token) => getDeviceAuthService().authenticate(token),
      selfAddresses(),
    ),
  )
  // 终端 WS（node-pty）：同一套升级鉴权；路由层再叠 Origin 白名单。
  createTerminalWebSocketServer(server, (req) =>
    isAllowedUpgrade(
      req.socket.remoteAddress,
      req.headers,
      req.url,
      (token) => getDeviceAuthService().authenticate(token),
      selfAddresses(),
    ),
  )

  const forceRestart = process.argv.includes("--force")

  async function startServer() {
    const portBusy = await isPortInUse(port)

    if (portBusy) {
      const pids = findPidOnPort(port)
      const pidLabel = pids.length > 0 ? ` (PID: ${pids.join(", ")})` : ""

      if (forceRestart && pids.length > 0) {
        console.log(`[server] Port ${port} occupied${pidLabel}, --force specified — killing stale process...`)
        for (const pid of pids) {
          killPid(pid)
        }
        const freed = await waitForPort(port)
        if (!freed) {
          console.error(`[server] Port ${port} still occupied after 5s. Manual cleanup needed.`)
          process.exit(1)
        }
        console.log(`[server] Port ${port} freed, starting server...`)
      } else {
        console.error(`\n[server] Port ${port} is already in use${pidLabel}.`)
        console.error(`  Possible causes:`)
        console.error(`    - Another Octopus server is running`)
        console.error(`    - A previous server didn't shut down cleanly (stale process)`)
        console.error(`\n  To fix:`)
        console.error(`    node dist/index.js --force    # Kill stale process and start`)
        if (pids.length > 0 && process.platform === "win32") {
          console.error(`    taskkill /PID ${pids[0]} /F   # Kill manually`)
        } else if (pids.length > 0) {
          console.error(`    kill ${pids[0]}               # Kill manually`)
        }
        console.error(`\n  Tip: always use Ctrl+C to stop the server cleanly.\n`)
        process.exit(1)
      }
    }

    // keep-alive 竞态加固（2026-09-09「Failed to fetch」修复）：Node 默认
    // keepAliveTimeout=5s 短于浏览器（Chrome ~60s）的空闲连接保留窗 —— 服务端先
    // FIN 关掉池内连接、浏览器恰把新请求派到这条连接时拿到 RST，fetch 直接
    // reject "Failed to fetch"（SpecPanel 的 batch-tree 风暴最先中招）。令
    // 服务端空闲窗大于浏览器侧（70s），永不出现「先关的一方」竞态。
    // headersTimeout 必须 > keepAliveTimeout（Node 校验）。
    server.keepAliveTimeout = 70_000
    server.headersTimeout = 75_000

    server.listen(port, host, () => {
      const localIP = (() => {
        for (const ifaces of Object.values(os.networkInterfaces())) {
          for (const iface of ifaces || []) {
            if (iface.family === "IPv4" && !iface.internal) return iface.address
          }
        }
        return "localhost"
      })()
      const lan = host === "0.0.0.0" ? ` (LAN: http://${localIP}:${port})` : ""
      console.log(`Octopus Server running on http://${host}:${port}${lan} (PID: ${process.pid})`)
      console.log(`WebSocket ready on ws://${host}:${port}`)
      console.log(`Log file: ${getLogFilePath()}`)
      logInfo(`Server started`, {
        pid: process.pid,
        port,
        node: process.version,
        branch: process.env.OCTOPUS_BRANCH ?? "main",
        dbPath: getDbPath(),
      })

      // Read host PIDs file written by dev.mjs (contains server + web + dev.mjs parent PIDs)
      try {
        const pidFile = path.join(os.homedir(), ".octopus", "host-pids.json")
        if (fs.existsSync(pidFile)) {
          const data = JSON.parse(fs.readFileSync(pidFile, "utf-8"))
          if (Array.isArray(data.pids) && data.pids.length > 0) {
            process.env.OCTOPUS_HOST_PIDS = data.pids.join(",")
            console.log(`[server] Host PIDs: ${data.pids.join(", ")} (from ${pidFile})`)
          }
        }
      } catch {
        // PID file not available (e.g. prod mode, direct start) — fall back to own PID only
      }

      // 测试实例 startup sweep（2026-09-24 实例注册协议）：清点重启前遗留的
      // 存活测试实例（~/.octopus/instances/）。只标记不自动杀 —— up 本就是
      // detached 设计，"用户故意留着继续验"与"残留待收尸"无法安全区分；
      // 任务验收面板（GET /api/tasks/:id/instances）提供一键回收。
      try {
        const instanceRegistry = new TestInstanceRegistry()
        let liveInstances = 0
        for (const t of instanceRegistry.listTaskIds()) {
          liveInstances += instanceRegistry.listEntries(t).filter((e) => e.status === "alive").length
        }
        if (liveInstances > 0) {
          console.log(`[server] Startup sweep: ${liveInstances} 个存活测试实例（可能来自重启前）— 任务验收面板可回收`)
        }
      } catch (err: unknown) {
        console.warn("[server] instance startup sweep failed:", err instanceof Error ? err.message : err)
      }

      // Consume deferred agent hooks now that providers are fully initialized
      ExecutionService.consumePendingHooks(db).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`[server] Failed to consume pending hooks: ${msg}`)
      })

      // ★ Auto-resume any pending_resume executions (crash recovery)
      ExecutionService.resumePendingExecutions(db).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`[server] Failed to resume pending executions: ${msg}`)
      })

      // ★ Initialize Scheduler Service (always available, not gated by feature flag)
      // Pattern A (Singleton): Services created once with pre-built DAOs
      // 票03 (ADR-0021): the TaskScheduleStatusListener and its three injection points
      // are gone. Its whole job was mirroring a schedule row's status onto the parent
      // task's status — a translation that existed only because a task HAD a schedule
      // row. Task status is now written by the task-lifecycle job that owns the runs;
      // a job's status stays a job's business.
      const schedulerService = new SchedulerService(
        daos!.scheduleConfig, daos!.scheduleRun, sse,
      )
      const dashboardService = new DashboardService(daos!.scheduleConfig, daos!.scheduleRun)
      const exportService = new ExportService(daos!.scheduleConfig)
      app.route('/api/scheduler', createSchedulerRoutes(schedulerService, dashboardService, exportService, daos!.agentSession))
      ;(global as any).__octopus_scheduler_service = schedulerService

      // ★ Initialize Tasks Service (always available, not gated by feature flag)
      // 03: first-class tasks domain — /api/tasks CRUD + spec-field + ready
      // (dispatch seam) + abort + /events SSE.
      // 04: TaskHomeService + PluginMaterializer injected so a v3 task creation
      // (task_type set) materializes the per-task plugin dir (ADR-0010). The
      // materializer wraps the global ResourceManager singleton (registry is the
      // source of truth for skill groups, D3). /api/skill-groups is the
      // template-page data source (registry skill aggregation + default marker).
      const taskHomeService = new TaskHomeService()
      const pluginMaterializer = new PluginMaterializer(resourceRegistry.get())
      // task-workflow-handoff (ADR-0013): BuiltInWorkflowService for the
      // workflow_ref resolver (bind/ready/view). Wraps the global registry so
      // the resolution set = installed built-ins ∪ task-home workflows/.
      const builtInWorkflowService = new BuiltInWorkflowService(resourceRegistry.get())
      const tasksService = new TasksService(
        db, sse, daos!.agentSession, taskHomeService, pluginMaterializer, builtInWorkflowService,
        // repo-sync + trigger-prebuild (2026-09-08): 尾参装配 —— 镜像同步状态机
        // 与 workspace 单例（触发执行当场建 workspace+worktree 用）。
        repoSyncService, workspaceService,
      )
      // 2026-10-28 task-thread: the chat route's `update_task_spec_field` tool
      // needs the REAL TasksService (validation + version + SSE + home backfill).
      // The route is mounted before this async block, hence the late binding.
      setTaskToolsServiceProvider(() => tasksService)
      // 2026-11-03 消耗口径（全局）：composer 的「本会话 token 账」= 这个 chat
      // 关联的全部工作流执行（任务轮 + 辅助执行 + 主对话直接跑的工作流），
      // 不再只是聊天行。路由先于 TasksService 装配，故晚绑定。
      setSessionLedgerSummaryProvider((sessionId) => tasksService.sessionUsage(sessionId).summary)
      // 2026-11-03; 2026-11-17 去人工门：规格与 phase 绑定齐后，主 Chat 可自行
      // 启动 / 入列 / 触发（与看板点卡同一组合），不再要求用户另行表态。
      setTaskLaunchToolsProvider(() => ({
        readyTask: (id, opts) => tasksService.readyTask(id, opts),
        triggerTask: (id) => tasksService.triggerTaskWithPrebuild(id),
      }))
      // workflow-dev task kind (2026-11-06): file / validate / simulate / release
      // service shared by REST routes and the chat tools. It emits the same
      // taskpool status event the v4 acceptance park uses, so the existing
      // archive-consent card + wake fire unchanged.
      initWorkflowDevService({
        db,
        taskDAO: daos!.task,
        taskHomeService,
        workspaceService,
        emitTaskStatus: (taskId, status) =>
          sse.emit("taskpool", { event: TASK_STATUS_EVENT, data: { task_id: taskId, status } }),
      })
      // clone-dev task kind (2026-11-25): 分身开发/维护。同构的轻量任务流，
      // 三条硬验证全绿才允许完成；合入时装 kit 到用户分身目录。
      initCloneDevService({
        db,
        taskDAO: daos!.task,
        taskHomeService,
        emitTaskStatus: (taskId, status) =>
          sse.emit("taskpool", { event: TASK_STATUS_EVENT, data: { task_id: taskId, status } }),
      })
      // 2026-11-03 只读知识库：wiki 冲突裁决回主 Chat —— 人明确说「采纳/忽略」后，
      // 归档对话里的 Agent 经 resolve_wiki_finding 直连同一 FindingOpsService。
      setWikiFindingToolsProvider(() => ({
        adopt: (id) => getFindingOps().adopt(id),
        ignore: (id) => getFindingOps().ignore(id),
      }))
      // 知识中心票10 建链，P3 票02 升级素材包链：task 进入 archiving 态即组包
      // （raw/archives/task-{id}/ 六件+manifest，件级冻结契约同票02）→ 总结读包 →
      // 编译读包（manifest 先行按需下钻）经票06 全局串行队列（kind=archive-compile，
      // 状态可查 GET /api/knowledge/wiki/queue/task/arc-{id}）。素材包卡经 Lane A
      // 沉淀进知识中心会话（appendKnowledgeSessionCards 先例；无会话诚实降级）。
      // P3 票03 第⑤步：素材包冻结+入队后判例提取（读包内 exec-jsonl-excerpt/
      // phase-rejections 产五段草案，case-archive 队列入档，判例卡先存后知）。
      // 失败不阻塞 done：投喂链与 K11 归档编排正交（beginArchiving fire-and-forget）。
      const archiveIngest = new ArchiveIngestService({
        db,
        taskHomeService,
        rawIngest: new RawIngestService(),
        queue: wikiWriteQueue,
        compilePack: (taskId, opts) => runArchiveCompile(taskId, opts),
        summarize: createProductionArchiveSummarizer(),
        extractCases: (taskId) => getCaseExtract().extractAndEnqueue(taskId),
        // P3 票04：第⑤步之后跑 a+c 两路草案检测（纯 fs 落 drafts 区，零入队；失败吞）。
        detectSkillDrafts: (taskId) => getSkillDrafts().detectForTask(taskId),
        announcePack: (event) => {
          const d = event.data as KcMaterialPackCardData
          appendKnowledgeSessionCards(
            getDb(),
            `📦 归档素材包 task-${d.taskId}（${d.items.length} 件已冻结入 raw，含 hash 可对质；编译已入串行队列，可逐件剔除重编译）：`,
            [event],
          )
        },
      })
      tasksService.setArchiveIngestHook((taskId) => {
        void archiveIngest.ingestTask(taskId)
      })
      // 2026-10-31 AI-native 归档：归档总框 / 归档台读「知识包件数 + 编译状态」。
      // 只读快照，不触发任何写入；未投喂（无 manifest 且未入队）→ null。
      tasksService.setArchiveKnowledgeHook((taskId) => {
        const manifest = readPackManifest(resolveGlobalKnowledgeRoot(), taskId)
        // 初次编译 id=arc-{taskId}，重编译 id=arc-{taskId}-rcN —— 取该包最近一次入队，
        // 重编译期间窗口才能看到「排队中 / 编译中」。
        const queuePrefix = archiveCompileTaskId(taskId)
        const queueView = wikiWriteQueue
          .list()
          .filter((v) => v.id === queuePrefix || v.id.startsWith(`${queuePrefix}-rc`))
          .at(-1)
        // 编译回执里的 finding_ids 是本次任务的真相面；只列仍 open 的，
        // 归档 Agent 在对话里逐条问（知识库窗口已不承载 finding）。
        const receipt = readArchiveWikiResult(archiveTaskHomes.homePath(taskId))
        const openFindings = receipt?.finding_ids?.length
          ? receipt.finding_ids
              .map((id) => getFindingOps().get(id))
              .filter((row): row is NonNullable<typeof row> => !!row && row.status === "open")
              .map((row) => findingView(row) as unknown as TaskArchiveFinding)
          : []
        if (!manifest && !queueView && openFindings.length === 0) return null
        return {
          pack_items: manifest ? manifest.items.filter((item) => !item.excluded).length : 0,
          items: manifest
            ? manifest.items.map((item) => ({
                kind: item.kind,
                name: item.name,
                bytes: item.bytes,
                excluded: item.excluded === true,
                path: item.path,
              }))
            : [],
          pack_path: manifest ? packDirRel(taskId) : null,
          pack_created_at: manifest?.createdAt ?? null,
          pack_item_cap: PACK_ITEM_PROMPT_CAP_BYTES,
          compile_state: queueView?.state ?? null,
          compile_position: queueView?.position ?? null,
          compile_queued_at: queueView?.queuedAt ?? null,
          compile_started_at: queueView?.startedAt ?? null,
          compile_finished_at: queueView?.finishedAt ?? null,
          compile_error: queueView?.error ?? null,
          // 活列表：已裁决的 finding 立即消失（归档窗口据此显示「已全部裁决」）。
          findings: openFindings,
        }
      })
      // 验货台 (acceptance v2)：实物 round-diff + 当场复检 — 4th optional arg
      // (tests that build the route factory without it get 501 on those 5 endpoints).
      const roundEvidence = new RoundEvidenceService(db, sse, tasksService, workspaceService!, taskHomeService)
      // 验收方案预生成（2026-10-30 AI-native 验收）：轮终态后由独立规划 Agent
      // 产出 acceptance-plan-rN.json；getPlaybook 优先读它，主 Chat 据此逐项引导。
      const acceptancePlan = new AcceptancePlanService(
        sse, tasksService, workspaceService!, taskHomeService, roundEvidence, daos!.execution,
      )
      roundEvidence.setAcceptancePlanService(acceptancePlan)
      tasksService.taskLifecycle.setAcceptancePlanHook((taskId) => {
        void acceptancePlan.ensureForAwaiting(taskId)
      })
      setAcceptancePlanReadyProvider((taskId) => acceptancePlan.isReady(taskId))
      setAcceptanceToolsProvider(() => ({
        getPlanDetail: (taskId) => acceptancePlan.getPlanDetail(taskId),
        recordCheck: (taskId, input) => roundEvidence.recordCheck(taskId, input),
        // 最终放行/退回：用户明确表态后由主 Chat 收口；人点验收台同为兜底。
        finalizeAcceptance: (taskId, input) => roundEvidence.decideAcceptance(taskId, input),
        runProbe: async (taskId, itemId) => {
          const detail = acceptancePlan.getPlanDetail(taskId)
          const plan = detail.plan
          const check = plan?.checks.find((it) => it.id === itemId)
          const kase = plan?.cases.find((it) => it.id === itemId)
          if (!check && !kase) throw new Error(`未知验收项: ${itemId}`)
          const cmd = check?.recheck?.trim()
            || kase?.steps.find((s) => s.command?.trim())?.command?.trim()
          if (!cmd) throw new Error("该项没有可自动执行的重跑命令 —— 请按场景步骤人工操作（机器证据不需要逐条重跑）")
          return roundEvidence.runProbe(taskId, cmd, 300)
        },
        startPreview: (taskId) => roundEvidence.startPreview(taskId),
        stopPreview: (taskId) => roundEvidence.stopPreview(taskId),
        getPostRoundDelta: (taskId) => roundEvidence.getPostRoundDelta(taskId),
      }))
      // 2026-10-31 AI-native 归档：主 Chat 的口头决定（落/跳过/重试）直接执行。
      // ingest 通道与 POST /:id/reflection/decision 同一条（raw 冻结 + 编译入队）。
      const reflectionIngest = async ({ title, text, origin }: { title: string; text: string; origin: string }) => {
        const res = knowledgeRawIngest.ingestText({ text, title, origin })
        const compile = ingestCompileTrigger(res.raw.path)
        return { raw_path: res.raw.path, compile_task_id: compile.taskId }
      }
      setArchiveToolsProvider(() => ({
        readArchive: (taskId) => tasksService.readArchive(taskId),
        startArchive: (taskId) => tasksService.startArchive(taskId),
        decideReflection: (taskId, input) => tasksService.decideReflection(taskId, input, reflectionIngest),
        retryArchive: (taskId) => tasksService.retryArchive(taskId),
        resolveArchiveDelta: (taskId, action) => tasksService.resolveArchiveDelta(taskId, action),
        recordAmendment: (taskId, input) =>
          tasksService.appendArchiveAmendment(taskId, input, reflectionIngest),
        // 2026-10-31 跟进任务：复制 spec/产物 + 新主会话 + 绑定；旧任务保持 done 不可变。
        openFollowupTask: (taskId) => {
          const src = tasksService.getTask(taskId)
          const created = tasksService.duplicateTask(taskId, { ready: false })
          const session = getSessionService().createSession({
            cwd: null,
            workspace_id: null,
          })
          try {
            d.agentSession.updateSession(session.id, {
              title: `${created.task.name} · 跟进`,
              scope_id: created.task.id,
            })
          } catch {
            /* title/scope 只是显示与索引优化，失败不阻断 */
          }
          d.task.bindSourceChatSession(created.task.id, session.id)
          return {
            task_id: created.task.id,
            session_id: session.id,
            name: created.task.name || src.name,
          }
        },
        // 2026-10-31 归档后清理：白名单之外的 ignored 路径由 Agent 兜底逐条删。
        cleanArchiveLeftovers: (taskId, project, paths) =>
          tasksService.cleanArchiveLeftovers(taskId, project, paths),
      }))
      // 2026-10-28 task-thread: the task-doer dual chat was retired. Takeover
      // reuses the task's main thread (source_chat_session_id).
      app.route('/api/tasks', createTasksRoutes(tasksService, sse, roundEvidence, reflectionIngest))
      app.route('/api/tasks', createTaskWorkflowDevRoutes())
      app.route('/api/tasks', createTaskCloneDevRoutes())
      // 2026-10-31 消耗窗通用化：/api/sessions/:id/usage（会话聊天行 + 本会话发起的全部工作流）。
      app.route('/api/sessions', createSessionUsageRoutes(tasksService))
      // task-workflow-presets (T3): preset catalog API
      const workflowPresetsService = new WorkflowPresetsService()
      app.route('/api/workflow-presets', createWorkflowPresetsRoutes(() => workflowPresetsService))
      app.route('/api/skill-groups', createSkillGroupsRoutes(resourceRegistry.get()))
      ;(global as any).__octopus_tasks_service = tasksService

      // Cabin P1：目录绑定的长期座舱 —— 组合现有 workspace/session/task 基建。
      // AcceptanceDAO 不入 AllDAOs（同 TasksService 先例，就地构造）。
      const cabinService = new CabinService(daos!.cabin)
      // 目录统一（2026-12-03）：classic 与全舱目录窗按「根路径」共享同一个 Y.Doc。
      // 装配后 `workspace:<id>` / `cabin:<id>` / `cabin:<id>:repo:<name>` 都解析到同一个 rootKey。
      setTreeScopeResolver(createTreeScopeResolver({
        workspaceDAO: daos!.workspace,
        cabin: {
          get: (id) => cabinService.get(id),
          list: () => cabinService.list(),
          listRepos: (id) => cabinService.listRepos(id),
        },
        resolveRepoMainPath: (cabinPath, entry) => resolveCabinRepo(cabinPath, entry).mainPath,
        // 作业详情「文件」页签也走同一套 Yjs 目录（scope `task:<id>`）。
        resolveTaskHome: (taskId) => tasksService.homeDir(taskId),
      }))
      app.route('/api/yjs', createYjsRoomRoutes())
      app.route('/api/tree', createTreeRoutes())
      app.route('/api/terminal', createTerminalRoutes())
      // 诊断：/api/actuator/system 里的 tree 段（rooms / connections / watchers）。
      // 三个数应该同向变化 —— watchers 远多于 rooms、或 rooms 只增不减 = 泄漏。
      setTreeRoomStatsProvider(treeRoomStats)
      const cabinInitService = new CabinInitService({ cabin: daos!.cabin, sse })
      // design 25 §4.2：独立委派实体（无 phase / worktree / 验收 / 归档）。
      const cabinDelegationDAO = new CabinDelegationDAO(db)
      // 状态变更即时广播：自动打盹 / 活动唤醒都不能等前端 30s 轮询才换态。
      cabinService.setStatusHook((cabinId, status) => {
        sse.emit(`cabin:${cabinId}`, { event: "cabin_status", data: { cabin_id: cabinId, status } })
      })
      // 派生视图（attention / 编队 / 待你数）变脏：新提问、决策、委派状态都走
      // 这条即时广播，前端 useCabin 收到后重拉一次，不再等 30s 轮询。
      cabinService.setViewHook((cabinId) => {
        sse.emit(`cabin:${cabinId}`, { event: "cabin_view", data: { cabin_id: cabinId } })
      })
      cabinService.bindInfra({
        workspaceService: workspaceService!,
        workspaceDAO: daos!.workspace,
        agentSessionDAO: daos!.agentSession,
        taskDAO: daos!.task,
        executionDAO: daos!.execution,
        acceptanceDAO: new AcceptanceDAO(db),
        tasksService,
        repoSync: repoSyncService,
        initService: cabinInitService,
        roundEvidence,
        incidentStore: new IncidentStore(db),
        findingOps: getFindingOps(),
        tokenUsageDAO: daos!.tokenUsage,
        execLinks: new ExecutionLinkDAO(db),
        cabinDelegationDAO,
      })
      // Cabin P3（C6/C9）：通信语义层 + G2 入站审计 hook + 舱主会话工具集。
      const cabinComm = new CabinCommService({
        cabin: daos!.cabin,
        taskDAO: daos!.task,
        agentSessionDAO: daos!.agentSession,
        tasksService,
        // 派发 / doer 信号都是「舱里有人干活」：同样重置打盹计时，睡着则叫醒。
        onActivity: (cabinId) => cabinService.activity(cabinId),
      })
      getChatEventBridge().setCabinSignalHook((taskId, status, summary) => {
        cabinComm.recordTaskSignal(taskId, status, summary)
      })
      // design 25：决策票据 / 账本 / 转达 + 独立委派。
      const cabinDelegationService = new CabinDelegationService({
        cabin: daos!.cabin,
        delegations: cabinDelegationDAO,
        service: cabinService,
        comm: cabinComm,
        onAppend: (sessionId, workspaceId) => {
          if (!workspaceId) return
          sse.emit(workspaceId, {
            event: "session_updated",
            data: { sessionId, wake: false, phase: "event" },
          })
        },
      })
      const cabinDecisionService = new CabinDecisionService({
        cabin: daos!.cabin,
        service: cabinService,
        onAppend: (sessionId, workspaceId) => {
          if (!workspaceId) return
          sse.emit(workspaceId, {
            event: "session_updated",
            data: { sessionId, wake: false, phase: "event" },
          })
        },
        // 委派的提问被转达后回到 running（否则编队里会一直挂着「在问你」）。
        onDelegationRelayed: (delegationId) => cabinDelegationService.markRunning(delegationId),
      })
      // v22 #9：任务 / 委派收尾时把该主体名下未决卡收口（unanswered 镜像卡也置灰）。
      cabinComm.setSubjectEndHook((cabinId, subjectId) => cabinDecisionService.expireForSubject(cabinId, subjectId))
      cabinDelegationService.setSubjectEndHook((cabinId, subjectId) => cabinDecisionService.expireForSubject(cabinId, subjectId))
      getChatEventBridge().setDelegationStateHook((delegationId, state) => {
        if (state === "waiting_input") cabinDelegationService.markWaitingInput(delegationId)
        else cabinDelegationService.markRunning(delegationId)
      })
      // Cabin P5（G3）：软封存触发舱级知识沉淀 —— 逐任务复用 ArchiveIngest（冻结素材包
      // → summary → archive-compile → 判例/技能草案）。fire-and-forget，不阻塞封存。
      cabinService.setArchiveHook(async (cabinId) => {
        for (const t of daos!.task.findByCabinId(cabinId)) {
          await archiveIngest.ingestTask(t.id)
        }
      })
      // 事项读侧（2026-11-26 用户）：汐音可回读投递正文，不靠人复制粘贴。
      const cabinItemService = new CabinItemService(cabinService.getDb())
      setCabinToolsProvider(() => ({
        service: cabinService,
        comm: cabinComm,
        decisions: cabinDecisionService,
        delegations: cabinDelegationService,
        items: cabinItemService,
      }))
      // 2026-11-25 用户：重启即无活跃流 —— 残留 running 的委派一律落到「等你答」。
      // 进程上次死在一轮中间时（doer 已回复、状态没来得及收口），编队会一直显示
      // 作战中、秒表空转；开机对账一次，不靠人手动去点。定时迁移仍在 /chat 的
      // 回合开始 / 收尾两处（chat-routes），这里只兜历史残留。
      try {
        const repaired = cabinDelegationService.reconcileRunning()
        if (repaired > 0) console.log(`[cabin] reconciled ${repaired} orphaned running delegation(s) → waiting_input`)
      } catch (err) {
        console.warn("[cabin] delegation running-state reconciliation skipped:", err)
      }
      app.route('/api/cabins', createCabinRoutes(
        cabinService, cabinInitService, sse, cabinComm,
        cabinDecisionService, cabinDelegationService,
      ))
      // 对话图片缩略图（2026-11-26 用户）：<img src> 带不了 Bearer，独立挂在
      // 鉴权闸外，与舱 doc-raw 同一口径（只读 / 白名单 / 现读）。
      app.route('/api/chat-media', createChatMediaRoutes(daos!.agentSession))

      // ★ Initialize Scheduler Engine with executors
      if (getFlag('scheduler')) {
        const scheduleService = new WorkspaceScheduleService(
          sse, daos!.scheduleConfig, daos!.scheduleRun, daos!.execution,
        )
        setScheduleService(scheduleService)

        // Create executor registry for engine — executors share pre-built DAOs
        const executors = new Map<string, import('./services/scheduler/executors/executor-interface').Executor>()
        executors.set('workflow', new WorkflowExecutor(
          sse, daos!.scheduleConfig, daos!.scheduleRun, daos!.execution, workspaceService!,
        ))
        executors.set('agent', new AgentExecutor(
          daos!.scheduleRun, daos!.execution, undefined,
        ))
        // ADR-0021: third job type — a registered TypeScript handler, for the system's
        // own periodic duties. Seeded rows must exist before start(), so the first tick
        // never resolves a built-in job to a missing handler.
        executors.set('job', new CodeJobExecutor(daos!.scheduleRun))
        // The composition root is the ONLY place the two domains meet: it hands the
        // built-in job's handler (task domain) to the scheduler's registry, so the
        // scheduler fires task lifecycle code without ever importing the task domain.
        const seeded = registerAndSeedBuiltinCodeJobs(
          daos!.scheduleConfig,
          '',
          taskLifecycleHandlerFor(tasksService.taskLifecycle),
          // 票13：知识夜巡（五查 findings 报对话）——与 task-lifecycle 同款组合根注入，
          // scheduler 不 import 知识域
          knowledgePatrolHandlerFor(getKnowledgePatrol(), {
            report: createKnowledgeSessionReporter(getDb()),
            // P3 票04 b 路触发腿：夜巡产出后扫「流程型蒸馏判例」出草案（同步 fs 面，
            // 零 LLM 零入队；失败经 afterPatrol 闸显形 outcome 不炸作业）。
            afterPatrol: () => { getSkillDrafts().detectProceduralCases() },
            // P4 票06 记账腿：巡检后增量解析执行产物落 effectiveness 账（spec 故事 6
            // 「夜巡可反复跑」——游标持久记至 execution，重跑零重复；失败显形不炸作业，
            // afterPatrol 同律）。
            parseLedger: async () => { await getEffectivenessLedger().parse() },
            // P4 票07 刷页腿：记账之后把 DB 滚动 confidence 批量同步 v3 页 front-matter
            // 快照（spec 故事 3——经全局队列 effectiveness-sync 单 commit 收口；顺序
            // 钉死在记账腿后：先记新账再刷快照，同轮夜巡内引用即见账目推进；
            // 失败显形不炸作业，parseLedger 同律）。
            syncConfidence: async () => { await getEffectivenessSync().sync() },
            // P4 票09 窄口腿（链序账→快照→窄口，吃当夜引用账——判据读的就是刚落的账）：
            // 90 天零引用 ∧ 零活页入链 ∧ 非人工文件 → auto-retire 经队列入 _retired/
            // + 通知卡进对话流（先斩后奏可逆；失败显形不炸作业，记账同律）。
            autoRetire: async () => { await getAutoRetire().run() },
          }),
          // C11：舱休眠自动阈值 sweep —— 舱域 handler，组合根注入（scheduler 不 import 舱域）。
          // 默认 30 分钟空闲阈值；舱 cockpit_prefs.dormantMinutes 可覆盖（0=关闭自动休眠）。
          async () => {
            const dormited = cabinService.sweepDormant(Date.now(), 30 * 60_000)
            return { summary: `cabin-dormant：${dormited.length} 舱自动休眠`, metrics: { dormited: dormited.length } }
          },
        )
        if (seeded.created.length || seeded.repaired.length) {
          console.log(
            `[scheduler] built-in jobs: ${seeded.created.length} created, ${seeded.repaired.length} repaired`,
          )
        }

        const schedulerEngine = new SchedulerEngine(
          daos!.scheduleConfig, daos!.scheduleRun, scheduleService, executors, sse,
        )
        scheduleService.setOnScheduleChange(() => schedulerEngine.reload())

        // Wire service → engine: reload on CRUD, dispatch on manual trigger.
        // Late-bound via setCallbacks so the service can be constructed before
        // the engine exists.
        schedulerService.setCallbacks({
          onScheduleChange: () => schedulerEngine.reload(),
          onTrigger: (scheduleId, executionId) => schedulerEngine.triggerManual(scheduleId, executionId),
        })

        schedulerEngine.start()
        // 票03: the task domain no longer needs the engine's wake() — triggering a task
        // arms and claims through the lifecycle job synchronously, so a user pressing
        // 触发 never waits on a cron minute. wake() stays for the scheduler's own rows.
        ;(global as any).__octopus_scheduler = schedulerEngine
        ;(global as any).__octopus_schedule_service = scheduleService
        const jobCount = schedulerEngine['cronJobs']?.size ?? 0
        // Three types now, and the parenthetical used to name two — which read as "the
        // built-in task-lifecycle row isn't one of these" to whoever debugs a boot.
        console.log(`[scheduler] Started with ${jobCount} active cron jobs (workflow / agent / job)`)
      } else {
        // Engine not running — manual triggers and cron won't execute.
        // Surface this clearly so users don't see perpetual 'triggered' rows.
        console.warn('[scheduler] scheduler feature flag OFF — jobs will not execute (CRUD API still available)')
      }

      routesReady = true
    })

    // Graceful shutdown on Ctrl+C / SIGTERM
    const shutdown = (signal: string) => {
      console.log(`\n[server] Received ${signal}, shutting down gracefully...`)
      logInfo(`Server shutting down`, { signal, pid: process.pid })
      observability?.shutdown()
      const scheduler = (global as any).__octopus_scheduler as SchedulerEngine | undefined
      scheduler?.stop()
      // 终端 PTY 会话：随进程退出全部结束（含 Windows 进程树）。
      try { getTerminalManager().disposeAll() } catch {}
      if ((global as any).__octopus_cleanupRetention) {
        ;(global as any).__octopus_cleanupRetention()
      }
      server.close(() => {
        console.log(`[server] HTTP server closed.`)
        try {
          const { closeDb } = require("./db/connection")
          closeDb()
          console.log(`[server] Database closed.`)
        } catch {}
        process.exit(0)
      })
      // SSE/WS clients keep server.close() pending; give normal requests a beat,
      // then tear down idle/held connections so DB close + process exit can run.
      setTimeout(() => {
        try { server.closeAllConnections() } catch {}
      }, 250).unref()
      // Force exit after 3s if graceful shutdown stalls
      setTimeout(() => {
        console.error(`[server] Graceful shutdown timed out, forcing exit.`)
        process.exit(1)
      }, 3000)
    }
    process.on("SIGINT", () => shutdown("SIGINT"))
    process.on("SIGTERM", () => shutdown("SIGTERM"))
  }

  startServer()
}