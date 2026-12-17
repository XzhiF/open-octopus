// packages/server/src/routes/clone/index.ts
//
// Unified clone routes — filesystem-backed clone management + DB-backed sessions.
// Mounts on /api/clones.
//
// Clone management (filesystem):
//   GET    /api/clones              — list all clones (built-in + user)
//   POST   /api/clones              — create user clone
//   GET    /api/clones/:name        — get clone details
//   DELETE /api/clones/:name        — delete user clone
//   GET    /api/clones/:name/files/:path — read clone file
//   PUT    /api/clones/:name/files/:path — write clone file
//
// Session management (DB-backed, unchanged):
//   POST   /api/clones/:name/sessions          — create session
//   GET    /api/clones/:name/sessions          — list sessions
//   GET    /api/clones/:name/sessions/:id      — get session + messages
//   POST   /api/clones/:name/sessions/:id/chat — SSE chat
//   POST   /api/clones/:name/sessions/:id/stop — stop generation
//
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { CloneDef } from '@octopus/shared'
import { contextWindowEnv, parseAutoCompactWindow, parseComposerContext, parseComposerEffort, resolveChatModel } from '../agent/composer-options'
import type { AgentSessionDAO, TaskDAO } from '../../db/dao'
import { CloneRuntime } from '../../services/agent/clone-runtime'
import { isBuiltinClone } from '../../services/agent/builtin-clones'
import { WorkspaceGit } from '../../services/workspace-git'
import type { ProjectRef } from '../../services/tasks/task-home-service'
import {
  listAllClones,
  resolveCloneInfo,
  createUserClone,
  deleteUserClone,
  updateCloneSettings,
  isValidCloneName,
} from '../../services/agent/clone-resolver'
import {
  registerActiveStream,
  unregisterActiveStream,
  isStreamActive,
} from '../../services/agent/agent-service'
import { getBuiltInCloneDir, getCloneDir, getAgentDir } from '../../services/agent/paths'
import { getCloneDevService } from '../../services/tasks/clone-dev-service'
import { getProvider } from '@octopus/providers'
import { getMemoryService } from '../../services/agent/memory-service'
import { deriveSessionTitle } from '../../services/agent/session-title'
import { finalizePartialMeta } from './stream-partials'
import { formatStatusForSSE } from '../agent/status-sse'
import { getSpecNotice, clearSpecNotice } from '../../services/tasks/spec-notice-store'
import { TaskAuthorSessionAugmenter } from '../../services/tasks/task-author-session-augmenter'
import { TaskHomeService } from '../../services/tasks/task-home-service'
// repo-sync (2026-09-08, 特性A chat 门): 类型注入 — gate 在缺省时整体跳过
// （既有 clone 测试零改动）。
import type { RepoSyncService } from '../../services/tasks/repo-sync-service'
import { getResourceRegistry } from '../../services/resource-registry'
import { recordProviderResultUsage, ledgerStopReason } from '../../services/llm-call-ledger'
import type { TokenUsageDAO } from '../../db/dao/token-usage-dao'
import type { ResourceRef } from '@octopus/shared'
import { SessionCacheContextDAO } from '../../db/dao/session-cache-context-dao'
import { resolveSessionExpertRoster } from '../../services/agent/session-expert-roster'
import { parseCloneMentions, resolveCloneSubagents } from '../../services/agent/clone-resolver'
import { pendingRoleCard } from '../../services/agent/role-card'
import { appendRoleSwitchEvent, roleSwitchEventPayload } from '../../services/agent/role-switch-event'
import { isCloneRoleTarget, roleResponse } from '../../services/agent/role-response'
import { usableResumeId } from '../../services/agent/resume'
import { parseContextUsage } from '../../services/agent/session-service'
import { estimateContextUsageFromLedger } from '../../services/agent/context-usage'

// ── Route deps ─────────────────────────────────────────────────────

export interface CloneSessionRouteDeps {
  sessionDAO: AgentSessionDAO
  /**
   * TaskDAO for the task-author autosave seam (04, v2-D6). Optional for
   * backwards-compat with tests that only exercise clone-file/session
   * routes — the seam skips (no-op) when absent. When present, fires at
   * turn-end for cloneName === 'task-author' sessions.
   */
  taskDAO?: TaskDAO
  /** Throttle for persisting the in-progress assistant partial during a
   *  chat turn (see "关闭不丢失" stream-resume). Default 1000ms; tests
   *  inject 0 to flush every chunk. */
  partialFlushMs?: number
  /** repo-sync (2026-09-08): task-author chat 新鲜度门 —— 每轮开工前等待该任务
   *  项目的镜像同步完成（有界，超时放行），并把新鲜度标注写进 context.md。
   *  Optional: absent ⇒ the gate is skipped entirely (v3/legacy untouched). */
  repoSyncService?: RepoSyncService
  /** billing-coverage-2 票02: 分身聊天入账 —— result chunk 经共用落账 helper
   *  (services/llm-call-ledger) 写 llm_calls（source_path='clone_chat'）。
   *  Optional: absent ⇒ skip（纯旁路，记账失败/缺席绝不影响聊天主流水）。 */
  tokenUsageDao?: TokenUsageDAO
}

// ── File route constants removed — file ops now in clone-files.ts ──

// ── Helpers ────────────────────────────────────────────────────────

/** Resolve project names to ProjectRef[] with filesystem paths. Uses
 *  WorkspaceGit to look up each name in the org's repo registry (DB). Unresolvable
 *  names get { name, path: undefined } so they still appear in context.md. */
function resolveProjectRefs(org: string, names: string[]): ProjectRef[] {
  if (!org || names.length === 0) return []
  const git = new WorkspaceGit()
  return names.map((name) => {
    try {
      const resolved = git.resolveRepoPath(org, name)
      return { name, path: resolved }
    } catch {
      return { name }
    }
  })
}

function resolveCloneDefFromFs(name: string): CloneDef | null {
  const info = resolveCloneInfo(name)
  if (!info) return null

  const cloneDir = info.type === 'built-in' ? getBuiltInCloneDir(name) : getCloneDir(name)
  let persona = info.persona
  const personaPath = path.join(cloneDir, 'persona.md')
  if (fs.existsSync(personaPath)) {
    try { persona = fs.readFileSync(personaPath, 'utf-8') } catch { /* use info.persona */ }
  }

  return {
    name: info.name,
    displayName: info.display_name,
    type: info.type,
    persona,
    skills: info.skills,
    memoryScope: info.memory_scope,
    config: {},
  }
}

// ── Route factory ──────────────────────────────────────────────────

export function createCloneSessionRoutes(deps: CloneSessionRouteDeps): Hono {
  const { sessionDAO, taskDAO, repoSyncService, tokenUsageDao } = deps
  const partialFlushMs = deps.partialFlushMs ?? 1000
  const app = new Hono()

  // ══════════════════════════════════════════════════════════════════
  // Clone Management (filesystem-backed)
  // ══════════════════════════════════════════════════════════════════

  // ── List all clones ──────────────────────────────────────────────
  app.get('/', (c) => {
    const clones = listAllClones()
    return c.json({ clones, total: clones.length })
  })

  // ── Create user clone ────────────────────────────────────────────
  app.post('/', async (c) => {
    try {
      const body = await c.req.json<{
        name: string
        display_name: string
        memory_scope?: 'shared' | 'isolated'
      }>()

      if (!body.name) {
        return c.json({ error: { code: 'INVALID_PARAM', message: 'name is required' } }, 400)
      }
      if (!body.display_name) {
        return c.json({ error: { code: 'INVALID_PARAM', message: 'display_name is required' } }, 400)
      }

      const result = createUserClone({
        name: body.name,
        display_name: body.display_name,
        persona: `# 分身: ${body.display_name}\n\n（请在 Chat 中描述你希望这个分身具备的特质）\n`,
        skills: [],
        memory_scope: body.memory_scope ?? 'isolated',
      })

      if (!result.ok) {
        const status = result.error.includes('already exists') ? 409 : 400
        return c.json({ error: { code: 'CLONE_ERROR', message: result.error } }, status)
      }

      return c.json({ clone: result.clone }, 201)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: { code: 'INTERNAL_ERROR', message: msg } }, 500)
    }
  })

  // ── Uninstall user clone (removes dir + kit; built-ins are refused) ──
  app.post('/:name/uninstall', (c) => {
    const name = c.req.param('name')
    const svc = getCloneDevService()
    if (svc) {
      try {
        return c.json(svc.uninstall(name))
      } catch (err: unknown) {
        const status = (err as { status?: number }).status ?? 500
        return c.json({ error: { code: 'UNINSTALL_ERROR', message: err instanceof Error ? err.message : String(err) } }, status as 400)
      }
    }
    const result = deleteUserClone(name)
    if (!result.ok) {
      return c.json({ error: { code: 'UNINSTALL_ERROR', message: result.error } }, (result.status ?? 500) as 400)
    }
    return c.json({ ok: true })
  })

  // ── Get clone details ────────────────────────────────────────────
  app.get('/:name', (c) => {
    const name = c.req.param('name')
    const info = resolveCloneInfo(name)
    if (!info) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Clone "${name}" not found` } }, 404)
    }
    return c.json({ clone: info })
  })

  // ── Update clone settings (identity / memory scope / skills) ─────
  app.patch('/:name', async (c) => {
    const name = c.req.param('name')
    if (!isValidCloneName(name) && !isBuiltinClone(name)) {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Invalid clone name' } }, 400)
    }
    let body: { display_name?: unknown; memory_scope?: unknown; skills?: unknown }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Request body must be JSON' } }, 400)
    }
    if (body.memory_scope !== undefined && body.memory_scope !== 'shared' && body.memory_scope !== 'isolated') {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'memory_scope must be "shared" or "isolated"' } }, 400)
    }
    if (body.display_name !== undefined && typeof body.display_name !== 'string') {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'display_name must be a string' } }, 400)
    }
    if (body.skills !== undefined && !Array.isArray(body.skills)) {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'skills must be an array of strings' } }, 400)
    }
    if (body.display_name === undefined && body.memory_scope === undefined && body.skills === undefined) {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'No updatable fields in request body' } }, 400)
    }
    const result = updateCloneSettings(name, {
      display_name: typeof body.display_name === 'string' ? body.display_name : undefined,
      memory_scope: body.memory_scope === 'shared' || body.memory_scope === 'isolated'
        ? body.memory_scope
        : undefined,
      skills: Array.isArray(body.skills) ? (body.skills as string[]) : undefined,
    })
    if (!result.ok) {
      return c.json({ error: { code: 'CLONE_ERROR', message: result.error } }, result.status ?? 400)
    }
    return c.json({ clone: result.clone })
  })

  // ── Delete user clone ────────────────────────────────────────────
  app.delete('/:name', (c) => {
    const name = c.req.param('name')
    if (!isValidCloneName(name) && !isBuiltinClone(name)) {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Invalid clone name' } }, 400)
    }

    const result = deleteUserClone(name)
    if (!result.ok) {
      return c.json({ error: { code: 'CLONE_ERROR', message: result.error } }, result.status ?? 400)
    }
    return c.json({ ok: true })
  })

  // File routes (GET/PUT/POST/DELETE /:name/files/:path) moved to clone-files.ts
  // which supports __inherited__/ virtual paths for shared skills and memory.

  // ══════════════════════════════════════════════════════════════════
  // Session Management (DB-backed, unchanged)
  // ══════════════════════════════════════════════════════════════════

  // ── Create clone session ─────────────────────────────────────────
  app.post('/:name/sessions', async (c) => {
    const org = c.req.header('X-Octopus-Org') || (c.get('org') as string) || 'default'
    const cloneName = c.req.param('name')

    // Verify clone exists
    const cloneDef = resolveCloneDefFromFs(cloneName)
    if (!cloneDef) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Clone "${cloneName}" not found` } }, 404)
    }

    let body: { title?: string; scope_id?: string } = {}
    try {
      body = await c.req.json()
    } catch {
      // Optional body
    }

    const now = new Date().toISOString()
    const sessionId = crypto.randomUUID()
    const title = body.title ?? `${cloneName} 会话`

    sessionDAO.insertSession({
      id: sessionId,
      title,
      clone_name: cloneName,
      session_type: 'clone_direct',
      scope_id: body.scope_id ?? null,
      created_at: now,
      updated_at: now,
    })

    // The clone roster seeds on the first chat turn (see chat route above).

    const session = sessionDAO.findById(sessionId)
    return c.json({
      ...session,
      clone_name: cloneName,
      scope_id: body.scope_id ?? null,
      provider_session_id: null,
    }, 201)
  })

  // ── List clone sessions ──────────────────────────────────────────
  // Task-owned sessions (tasks.source_chat_session_id) are EXCLUDED: a task
  // draft's chat belongs to the task modal (which fetches the session by id),
  // not the clone chatbot. Without this filter, opening e.g. task-author
  // auto-loads the newest unrelated task's conversation (CloneDetailView
  // selects items[0]) — users mistook it for "the current draft's chat".
  app.get('/:name/sessions', (c) => {
    const org = c.req.header('X-Octopus-Org') || (c.get('org') as string) || 'default'
    const cloneName = c.req.param('name')
    const limit = parseInt(c.req.query('limit') ?? '20', 10)
    const cursor = c.req.query('cursor')

    const result = sessionDAO.findByClone(cloneName, { limit, cursor })
    let items = result.items
    if (taskDAO && items.length > 0) {
      const linked = new Set(
        taskDAO.getLinksBySourceChatSessions(items.map((s) => s.id)).map((l) => l.session_id),
      )
      if (linked.size > 0) items = items.filter((s) => !linked.has(s.id))
    }
    return c.json({
      // Lists stay lean: the persisted ctx payload is only served by the
      // session-detail endpoint, which is where the composer reads it from.
      sessions: items.map(({ context_usage: _contextUsage, ...rest }) => rest),
      has_more: result.has_more,
      next_cursor: result.next_cursor,
    })
  })

  // ── Get session with messages ────────────────────────────────────
  app.get('/:name/sessions/:id', (c) => {
    const cloneName = c.req.param('name')
    const sessionId = c.req.param('id')
    const limit = parseInt(c.req.query('limit') ?? '50', 10)
    const before = c.req.query('before')

    const session = sessionDAO.findById(sessionId)
    if (!session || session.is_deleted || session.clone_name !== cloneName) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Session ${sessionId} not found` } }, 404)
    }

    const messagesResult = sessionDAO.findMessagesBySession(sessionId, { limit, cursor: before })
    return c.json({
      session: {
        ...session,
        clone_name: session.clone_name,
        // Raw row carries the JSON string — hand the parsed payload to the
        // composer so a cold load can paint the ctx chip. No provider report
        // yet (turn predates the column) → ledger estimate, never stored back.
        context_usage: parseContextUsage(session.context_usage)
          ?? estimateContextUsageFromLedger(sessionDAO.getDb(), sessionId),
      },
      messages: messagesResult.items,
      has_more: messagesResult.has_more,
      next_cursor: messagesResult.next_cursor,
    })
  })

  // ── Session running state ────────────────────────────────────────
  // "关闭不丢失" stream-resume: client reconnect probe. `running` reads the
  // in-memory activeStreams registry (the turn's handler keeps generating
  // even when the SSE consumer is gone — closing a dialog ≠ stopping).
  // `partial` reports whether a streaming assistant row exists in the DB —
  // it lets the frontend finalize leftover partials after a server restart
  // (running=false but the row was never finalized).
  app.get('/:name/sessions/:id/running', (c) => {
    const cloneName = c.req.param('name')
    const sessionId = c.req.param('id')
    const session = sessionDAO.findById(sessionId)
    if (!session || session.is_deleted || session.clone_name !== cloneName) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Session ${sessionId} not found` } }, 404)
    }
    return c.json({
      running: isStreamActive(sessionId),
      partial: sessionDAO.hasStreamingMessage(sessionId),
    })
  })

  // ── Chat SSE streaming ──────────────────────────────────────────
  app.post('/:name/sessions/:id/chat', async (c) => {
    const cloneName = c.req.param('name')
    const sessionId = c.req.param('id')
    const org = c.req.header('X-Octopus-Org') || (c.get('org') as string) || 'default'

    let body: {
      message?: string
      model?: string
      effort?: string
      maxContext?: string
      subagents?: Array<{ id: string; label?: string }>
    }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Invalid JSON body' } }, 400)
    }

    if (!body.message) {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'message is required' } }, 400)
    }

    const effort = parseComposerEffort(body.effort)
    const maxContext = parseComposerContext(body.maxContext)
    const autoCompact = parseAutoCompactWindow((body as { autoCompact?: unknown }).autoCompact)
    // Resolve clone definition first so its configured model can act as the
    // per-clone fallback (body model → clone config model → global default chain).
    const cloneDef = resolveCloneDefFromFs(cloneName)
    if (!cloneDef) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Clone "${cloneName}" not found` } }, 404)
    }
    const model = resolveChatModel(body.model ?? cloneDef.config.model, maxContext, org)

    // Verify session exists and belongs to clone
    const session = sessionDAO.findById(sessionId)
    if (!session || session.is_deleted || session.clone_name !== cloneName) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Session ${sessionId} not found` } }, 404)
    }

    // Stable consultable roster (cache discipline). Chat sessions register the
    // whole clone roster once, so consulting a different clone changes only the
    // user message — the SDK `agents` metadata (part of the cached prefix)
    // stays byte-identical across turns.
    const cacheCtx = new SessionCacheContextDAO(sessionDAO.getDb())
    const consults = [
      ...parseCloneMentions(body.message),
      ...(body.subagents ?? []).map((ref) => ({ name: ref.id, displayName: ref.label ?? ref.id })),
    ].filter((c, i, all) => c.name !== cloneName && all.findIndex((x) => x.name === c.name) === i)
    const expertRoster = resolveSessionExpertRoster(cacheCtx, {
      sessionId,
      requested: consults.map((c) => c.name),
    })
    const subagents = resolveCloneSubagents(expertRoster)

    // Identity switch + @ delegation ride the user message; system prompt stays
    // frozen (see role-card.ts / prompt-reminder.ts).
    const roleState = cacheCtx.getRoleState(sessionId)
    const roleCard = pendingRoleCard(roleState)
    const mentionReminder = consults.length > 0
      ? `用户本轮委派了以下分身：${consults.map((c) => c.displayName).join('、')}。请调用对应的 subagent 获取其专业意见，再整合成最终回答；不要简单拼接。`
      : undefined
    const turnReminder = [roleCard, mentionReminder].filter(Boolean).join('\n\n') || undefined

    // "关闭不丢失" stream-resume — concurrency guard. A previous turn may
    // still be generating (e.g. the user closed the dialog and resent after
    // the reopen looked stuck). A second concurrent runtime.chat would
    // resume the SAME provider_session_id and race. Reject the send BEFORE
    // the user message is stored, so a bounced message can't split the
    // transcript. The frontend turns this 409 into resume-polling.
    if (isStreamActive(sessionId)) {
      return c.json({
        error: {
          code: 'STREAM_IN_PROGRESS',
          message: '该会话上一轮回复仍在生成中，请稍候或先停止',
        },
      }, 409)
    }

    // Store user message
    const userMsgId = crypto.randomUUID()
    const now = new Date().toISOString()
    sessionDAO.insertCloneMessage({
      id: userMsgId, session_id: sessionId, role: 'user',
      type: 'text', content: body.message, metadata: null, created_at: now,
    })
    sessionDAO.updateLastMessageAt(sessionId, now)

    // Instantiate CloneRuntime
    const runtime = new CloneRuntime(cloneDef, org)
    // task-author: cwd = task home (so skill-relative paths land in the task
    // dir, not the clone's own dir). Resolved after noticeTaskId + homeService
    // below; falls back to the clone's own dir when no task home exists.
    const defaultCwd = runtime.getDefaultCwd()
    const storedProviderSessionId = session.provider_session_id ?? null

    // 05 — reverse context msg (SPIKE S1, v2-D7). If the user saved a draft
    // (PUT /api/tasks) since the last turn, TasksService.updateTask set a
    // transient, in-memory notice keyed by task_id. Resolve the task bound
    // to this session (same lookup the autosave seam uses) and read the
    // pending notice. Passed to CloneRuntime.chat below as `specUpdateNotice`
    // → sendWithProvider attaches it to the USER MESSAGE as a trailing
    // <system-reminder> (cache discipline: the system prompt stays frozen).
    // Cleared AFTER the stream (below) so a mid-stream error / abort
    // re-delivers next turn (at-least-once; the notice is an idempotent nudge,
    // not a state change).
    // Gated by task-author + taskDAO: only task-author sessions carry spec
    // notices, and taskDAO is optional (wired only with the autosave seam).
    // This is a DIFFERENT location from 04's turn-end autosave block
    // (below, ~:416-428) — the send path reads before runtime.chat; the
    // autosave seam writes at turn-end. No overlap.
    const noticeTaskId =
      cloneName === 'task-author' && taskDAO
        ? taskDAO.getBySourceChatSession(sessionId)?.id ?? null
        : null
    const specUpdateNotice = noticeTaskId
      ? getSpecNotice(noticeTaskId)
      : undefined

    // 07 — authoring_resources prompt-inject (SG6, v2-D8/D13, SPIKE S2
    // Mechanism B). The task-author clone chat route resolves
    // `tasks.authoring_resources[]` (draft-scope, set by the agent via the
    // `update_task_spec_field` tool field='authoring_resources' — 03 built
    // that endpoint) per turn, resolves each skill's SKILL.md content via
    // TaskAuthorSessionAugmenter (ResourceManager → readFile →
    // enhancePromptWithSkills — SG11 resurrects the dead code), and passes
    // the content string to runtime.chat as `authoringResourcesContent`.
    // sendWithProvider attaches it to the user message alongside
    // specUpdateNotice (trailing <system-reminder>) — never to the system
    // prompt, whose prefix must stay cached. Only skill-type refs are injected
    // (agent/command/rule are workspace-scope → workflow.requires via SG7).
    // Gated by task-author + taskDAO (same gate as specUpdateNotice); absent
    // taskDAO (older test paths) → no injection (unchanged behavior).
    let authoringResourcesContent: string | undefined
    if (noticeTaskId && taskDAO) {
      try {
        const taskRow = taskDAO.getById(noticeTaskId)
        const authoringResources: ResourceRef[] = taskRow?.authoring_resources
          ? JSON.parse(taskRow.authoring_resources) as ResourceRef[]
          : []
        if (authoringResources.length > 0) {
          const augmenter = new TaskAuthorSessionAugmenter(getResourceRegistry().get())
          authoringResourcesContent = augmenter.resolveAuthoringResourcesContent(authoringResources) || undefined
        }
      } catch (err: unknown) {
        // Non-fatal — chat reply unaffected; the agent just doesn't see
        // authoring_resources content this turn (malformed JSON, missing
        // resource, etc.). Mirrors the swallow+log pattern in spec-notice.
        console.error(
          '[clone-route] authoring_resources resolution failed (non-fatal):',
          err instanceof Error ? err.message : String(err),
        )
      }
    }

    // 03 (task-authoring-v3, AC6): resolve the per-task home path for the
    // task-author session so CloneRuntime.getPlugins can append it as a third
    // plugin directory (the SDK scans `{taskHomePath}/skills/` for the
    // materialized Skill-group links — ADR-0010). Gated by the same
    // `noticeTaskId` (task-author + taskDAO) already resolved above, AND a
    // filesystem existence check: only pass the path when the home actually
    // exists on disk (created by POST /api/tasks → TaskHomeService.createHome
    // — ticket 04 / 02). A non-existent home → undefined → getPlugins stays
    // at 2 plugins (no cwd-root scan, no bogus third plugin). The path is
    // derived purely from the id (no DB field — ADR-0011), so this is a
    // stat, not a query.
    let taskHomePath: string | undefined
    let taskArtifactsDir: string | undefined
    if (noticeTaskId) {
      const homeService = new TaskHomeService()
      const home = homeService.homePath(noticeTaskId)
      if (fs.existsSync(home)) {
        taskHomePath = home
        taskArtifactsDir = homeService.artifactsDir(noticeTaskId)
        // Backfill .claude/rules/task-context.md for existing task homes
        // (created before the rules feature). Idempotent — one stat per turn,
        // write only happens once. New tasks already have it from createHome.
        homeService.ensureRulesFile(noticeTaskId)
      }
    }

    // task-author cwd override: when the task home exists, use it as cwd so
    // skill-relative paths (e.g. writing-plans → docs/superpowers/plans/...)
    // resolve inside the task dir rather than the clone's own dir.
    const cwd = taskHomePath || defaultCwd
    // Resume only when the SDK transcript still exists; a restored DB with a
    // dangling pointer would otherwise fail every turn (CloneRuntime retries
    // without resume, but we also clear the dead pointer here).
    const providerSessionId = usableResumeId(cwd, storedProviderSessionId) ?? null
    if (storedProviderSessionId && !providerSessionId) {
      sessionDAO.clearProviderSession(sessionId)
      cacheCtx.resetRoleDelivery(sessionId)
      // Transcript gone → next turn is cold; rebuild the frozen clone profile.
      cacheCtx.invalidatePromptSnapshot(sessionId)
    }
    // Frozen clone profile: persona + memory snapshot, captured on first use.
    // Transient notices/resources no longer live here (they ride the user
    // message), so resumed turns keep an identical cached prefix. It rebuilds
    // only at cache-cold boundaries (compaction / `/clear` / dead transcript).
    const stableSystemPrompt = cacheCtx.getOrCreatePromptSnapshot(
      sessionId,
      () => (typeof runtime.assembleContext === 'function' ? runtime.assembleContext() : ''),
    ).systemPrompt

    // 05 → context.md (v3 task-authoring, cache-friendly redesign):
    // Dynamic workspace state (org, projects, skill groups) lives in
    // `{taskHome}/context.md` instead of the system prompt. The system prompt
    // stays STATIC for prompt cache stability. The agent reads context.md on
    // demand, triggered by @@context_updated notice (set by tasks-service
    // when the user changes "codebase"). The rules file (.claude/rules/)
    // references context.md with a static instruction.
    //
    // Per turn: ensure context.md is up-to-date with the latest DB values.
    // This is an idempotent write (overwrites with current state); cheap
    // since it only happens when taskHomePath exists (task-author sessions).
    if (noticeTaskId && taskHomePath && taskDAO) {
      try {
        const ctxRow = taskDAO.getById(noticeTaskId)
        const ctxSpec = ctxRow?.task_spec
          ? JSON.parse(ctxRow.task_spec) as { skill_groups?: string[]; format?: string }
          : null
        const groups = ctxSpec && Array.isArray(ctxSpec.skill_groups) ? ctxSpec.skill_groups : []
        const projectNames: string[] = ctxRow?.project_ids
          ? JSON.parse(ctxRow.project_ids) as string[]
          : []
        // Use the task's own repo group (from DB) for path resolution — NOT the
        // request header.
        const taskOrg = ctxRow?.repo_group ?? org

        // ── repo-sync chat 门 (2026-09-08, 特性A) ──────────────────────
        // v4 且有项目：① 无快照（含 server 重启后状态机清空）→ 后台补触发同步；
        // ② 有界等待在途同步（45s，超时放行不抛 —— 慢 fetch 不卡死对话）；
        // ③ 新鲜度标注随本轮 context.md 落盘 —— agent 的「已 pull 到最新
        // main/master 才开始分析」由此成立（读 context.md 项目行）。
        let syncNotes: Record<string, string> | undefined
        if (repoSyncService && ctxSpec?.format === "v4" && projectNames.length > 0) {
          if (!repoSyncService.hasSnapshot(noticeTaskId)) {
            repoSyncService.syncProjectsForTask(noticeTaskId, taskOrg, projectNames)
          }
          await repoSyncService.waitUntilIdle(noticeTaskId, 45_000)
          syncNotes = repoSyncService.freshnessNotes(noticeTaskId, projectNames)
        }

        // Resolve project names → filesystem paths so the agent knows where
        // each codebase lives on disk (not just the name).
        const projectRefs: ProjectRef[] = resolveProjectRefs(taskOrg, projectNames)
        const homeService = new TaskHomeService()
        homeService.writeContextFile(noticeTaskId, taskOrg, projectRefs, groups, syncNotes)
      } catch (err: unknown) {
        // Non-fatal — the stale context.md stays; agent misses the update.
        console.error(
          '[clone-route] writeContextFile failed (non-fatal):',
          err instanceof Error ? err.message : String(err),
        )
      }
    }

    return streamSSE(c, async (stream) => {
      let aborted = false
      // 显式停止才中断（客户端断开 ≠ 停止，见下方循环注释）。中断必须走
      // AbortSignal → provider 的 Query.interrupt()，被中断轮才会产出带真实
      // 用量的 result；只置布尔位会让 provider 生成器被 break 直接关闭。
      const abortController = new AbortController()
      const abortStream = () => { aborted = true; abortController.abort() }
      const streamId = registerActiveStream(sessionId, abortStream)

      // "关闭不丢失" stream-resume — the assistant row id is generated up
      // front so the in-stream partial writes and the turn-end finalization
      // target the SAME row (and the done event's message_id matches what a
      // resuming client already fetched via polling — no duplicate bubble).
      const assistantMsgId = crypto.randomUUID()
      let partialRowId: string | null = null
      let lastFlushAt = 0
      /** 尾缘补刷：模型停在半句（后台等待 / 长工具）时不再来 chunk，
       *  只在下个 chunk 检查节流会让 DB 里的 partial 永远缺最后一截正文。 */
      let partialFlushTimer: ReturnType<typeof setTimeout> | undefined
      /** 本行已收口 —— 迟到的补刷不得把它改写回 streaming。 */
      let partialSettled = false
      const clearPartialFlushTimer = () => {
        if (partialFlushTimer) { clearTimeout(partialFlushTimer); partialFlushTimer = undefined }
      }

      try {
        let fullContent = ''
        let fullThinking = ''
        let resultSessionId: string | null = null
        // Compaction rewrote the provider transcript → the delivered role card
        // may be summarized away; re-send it once on the next turn.
        let contextInvalidated = false
        const turnStartMs = Date.now()
        const toolCalls: Array<{
          id: string; name: string; input?: unknown; result?: unknown; isError?: boolean; status?: string
        }> = []
        // Arrival-ordered process timeline (2026-08-19): thinking segments /
        // text fragments / tool calls interleaved as they happened. Persisted
        // in the message metadata JSON so the UI's collapsible meta can render
        // chronologically on history reload (mirrors the client-side
        // useAgentChat streamTimeline for the live turn).
        const timeline: Array<{ kind: 'thinking' | 'text' | 'tool'; text?: string; id?: string }> = []
        const memoryToolCalls: Array<{ id: string; name: string; input?: Record<string, unknown> }> = []
        const MEMORY_TOOL_NAMES = ['record_daily']

        // "关闭不丢失" stream-resume — incremental partial persistence.
        // Lazily inserts the assistant row on the first content (throttled
        // rewrites of the SAME row after that), flagged `streaming: true` in
        // metadata. A reopened dialog (or a fresh page) polls the session
        // messages and sees the reply growing in near-real-time even though
        // nobody is holding the SSE connection. Tool-call statuses are kept
        // as-is here (a live 'start' should keep spinning in the UI); the
        // fail-normalization happens at finalization. Non-fatal: a DB hiccup
        // must never kill the turn.
        const flushPartialNow = () => {
          try {
            if (!fullContent && !fullThinking && toolCalls.length === 0) return
            lastFlushAt = Date.now()
            const metadata = JSON.stringify({
              thinking: fullThinking || undefined,
              tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
              timeline: timeline.length > 0 ? timeline : undefined,
              streaming: true,
            })
            if (!partialRowId) {
              sessionDAO.insertCloneMessage({
                id: assistantMsgId, session_id: sessionId, role: 'assistant',
                type: 'text', content: fullContent, metadata,
                created_at: new Date().toISOString(),
              })
              partialRowId = assistantMsgId
            } else {
              sessionDAO.updateMessage(assistantMsgId, { content: fullContent, metadata })
            }
          } catch (err: unknown) {
            console.error(
              '[clone-route] partial flush failed (non-fatal):',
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
              if (!partialSettled && !aborted) flushPartialNow()
            }, wait)
            ;(partialFlushTimer as unknown as { unref?: () => void }).unref?.()
            return
          }
          flushPartialNow()
        }

        for await (const chunk of runtime.chat(body.message!, sessionId, providerSessionId, cwd, specUpdateNotice, authoringResourcesContent, abortController.signal, taskHomePath, model, subagents, effort, stableSystemPrompt, turnReminder, (maxContext || autoCompact != null) ? contextWindowEnv(maxContext, autoCompact) : undefined)) {
          // ONLY the explicit stop endpoint may interrupt the turn.
          // Deliberately NOT checking stream.aborted here: hono's node
          // server sets it when the CLIENT disconnects (closing the dialog),
          // and by design that must not kill generation — the turn runs to
          // completion and persists (disconnect ≠ stop). Do not "fix" this.
          // 停止后只继续消费 result/error（账本数据源），其余 chunk 丢弃。
          if (aborted && chunk.type !== 'result' && chunk.type !== 'error') continue

          switch (chunk.type) {
            case 'text_delta': {
              fullContent += chunk.content
              const lastTl = timeline[timeline.length - 1]
              if (lastTl && lastTl.kind === 'text') lastTl.text = (lastTl.text ?? '') + chunk.content
              else timeline.push({ kind: 'text', text: chunk.content })
              await stream.writeSSE({ event: 'text_delta', data: JSON.stringify({ delta: chunk.content, content: fullContent }) })
              break
            }
            case 'thinking_start':
              await stream.writeSSE({ event: 'thinking_start', data: '{}' })
              break
            case 'thinking': {
              fullThinking += chunk.content
              const lastTh = timeline[timeline.length - 1]
              if (lastTh && lastTh.kind === 'thinking') lastTh.text = (lastTh.text ?? '') + chunk.content
              else timeline.push({ kind: 'thinking', text: chunk.content })
              await stream.writeSSE({ event: 'thinking', data: JSON.stringify({ delta: chunk.content }) })
              break
            }
            case 'thinking_done':
              await stream.writeSSE({ event: 'thinking_done', data: '{}' })
              break
            case 'context_usage':
              // Persist + forward: the browser-side cache dies with the profile,
              // so the session row is the only source a cold load can paint from.
              try { sessionDAO.updateContextUsage(sessionId, JSON.stringify(chunk.data)) } catch { /* telemetry — never break the turn */ }
              await stream.writeSSE({ event: 'context_usage', data: JSON.stringify(chunk.data) })
              break
            case 'compaction':
              // 转录被压缩成摘要：角色卡下一轮需要重发（重置放在轮次收尾，
              // 避免本轮 result 的 markRoleDelivered 覆盖）。
              contextInvalidated = true
              break
            case 'tool_call_start':
              toolCalls.push({ id: chunk.toolCallId, name: chunk.toolName, status: 'start' })
              timeline.push({ kind: 'tool', id: chunk.toolCallId })
              await stream.writeSSE({ event: 'tool_call', data: JSON.stringify({ type: 'start', tool_call_id: chunk.toolCallId, tool_name: chunk.toolName }) })
              break
            case 'tool_call': {
              const tc = toolCalls.find(t => t.id === chunk.toolCallId)
              if (tc) {
                tc.input = chunk.toolInput
                // Track memory tool calls (record_daily)
                if (MEMORY_TOOL_NAMES.includes(tc.name)) {
                  memoryToolCalls.push({ id: tc.id, name: tc.name, input: chunk.toolInput as Record<string, unknown> })
                }
              }
              await stream.writeSSE({ event: 'tool_call', data: JSON.stringify({ type: 'input', tool_call_id: chunk.toolCallId, tool_name: chunk.toolName, input: chunk.toolInput }) })
              break
            }
            case 'ask_user_question':
              // 显式问题标记（PreToolUse hook 捕获，interactionSession deny 后
              // 模型不再收到答案）。前端以此兜底补全 AskUserQuestion toolCall 的
              // input（content_block 事件顺序异常时）并保证会话行可恢复渲染。
              await stream.writeSSE({ event: 'ask_user_question', data: JSON.stringify({ tool_call_id: chunk.toolCallId, questions: chunk.questions }) })
              break
            case 'tool_result': {
              const tc = toolCalls.find(t => t.id === chunk.toolCallId)
              if (tc) { tc.result = chunk.content; tc.isError = chunk.isError; tc.status = chunk.isError ? 'fail' : 'result' }
              await stream.writeSSE({ event: 'tool_call', data: JSON.stringify({ type: 'result', tool_call_id: chunk.toolCallId, content: chunk.content, is_error: chunk.isError }) })
              break
            }
            case 'status':
              await stream.writeSSE({ event: 'status', data: JSON.stringify(formatStatusForSSE(chunk)) })
              break
            case 'result': {
              resultSessionId = chunk.sessionId ?? null
              // billing-coverage-2 票02 (US1/KD22)：分身聊天入账 —— 唯一用量来源 =
              // provider result chunk，经共用落账 helper 写 llm_calls（source_path=
              // 'clone_chat'。NEW-r2：只落事实行，钱查询时派生）。
              // 纯旁路 + 无真值不记，收敛在票01 helper（recordProviderResultUsage）。
              if (tokenUsageDao) {
                recordProviderResultUsage({
                  sourcePath: 'clone_chat',
                  nodeExecutionId: null,
                  executionId: null,
                  sessionId,
                  messageId: assistantMsgId,
                  org,
                  nodeId: cloneName,
                  startedAtMs: turnStartMs,
                  modelUsages: chunk.modelUsages,
                  usage: chunk.usage,
                  cumulative: chunk.modelUsagesCumulative,
                  providerSessionId: chunk.sessionId ?? null,
                  fallbackModel: model ?? cloneDef.config?.model ?? null,
                }, tokenUsageDao)
              }
              break
            }
            case 'error':
              // 中断 / 限额轮的 result 用 error chunk 送达，同样可能带真实用量
              // （error_during_execution / error_max_*）—— 一并入账，零值不造数。
              if (tokenUsageDao && (chunk.usage || chunk.modelUsages)) {
                recordProviderResultUsage({
                  sourcePath: 'clone_chat',
                  nodeExecutionId: null,
                  executionId: null,
                  sessionId,
                  messageId: assistantMsgId,
                  org,
                  nodeId: cloneName,
                  startedAtMs: turnStartMs,
                  modelUsages: chunk.modelUsages,
                  usage: chunk.usage,
                  cumulative: chunk.modelUsagesCumulative,
                  providerSessionId: chunk.sessionId ?? null,
                  fallbackModel: model ?? cloneDef.config?.model ?? null,
                  stopReason: ledgerStopReason(chunk.sdkTerminalReason),
                }, tokenUsageDao)
              }
              // 用户已停止：客户端断开，别再写尾帧。
              if (!aborted) {
                await stream.writeSSE({ event: 'error', data: JSON.stringify({ code: chunk.code, message: chunk.message }) })
              }
              break
          }
          if (!aborted) maybeFlushPartial()
        }

        // 05 — the provider has now received the system-prompt append
        // (assembled + sent during the stream above), so the one-shot notice
        // is delivered. Clear it so the NEXT turn doesn't re-deliver. Gated
        // on !aborted: an aborted stream may not have fully delivered, so
        // leave the notice pending for the next turn (at-least-once). A
        // thrown stream skips this line entirely (outer catch) — also
        // leaves the notice pending for retry. Idempotent + non-fatal.
        if (noticeTaskId && specUpdateNotice && !aborted) {
          clearSpecNotice(noticeTaskId)
        }

        // Execute memory tool calls (record_daily) with clone context
        if (memoryToolCalls.length > 0 && !aborted) {
          for (const tc of memoryToolCalls) {
            const content = String(tc.input?.content ?? '')
            if (!content) continue
            try {
              const memoryService = getMemoryService()
              // Determine clone directory from clone name + type
              const cloneDir = cloneDef.type === 'built-in'
                ? getBuiltInCloneDir(cloneName)
                : getCloneDir(cloneName)
              const result = memoryService.recordDaily(org, content, sessionId, cloneDir)
              await stream.writeSSE({
                event: 'tool_call',
                data: JSON.stringify({
                  type: 'result', tool_call_id: tc.id, tool_name: tc.name,
                  content: JSON.stringify(result), is_error: false,
                }),
              })
            } catch (e) {
              await stream.writeSSE({
                event: 'tool_call',
                data: JSON.stringify({
                  type: 'result', tool_call_id: tc.id, tool_name: tc.name,
                  content: `Memory tool error: ${e instanceof Error ? e.message : String(e)}`, is_error: true,
                }),
              })
            }
          }
        }

        // Store assistant message + update provider session
        // Persist if there's ANY content — text, tool calls, or thinking.
        // Previously only text-gated (`if (fullContent)`), so messages with
        // only tool calls / thinking (e.g. user aborts before first text
        // delta) were silently lost on restart.
        const hasAnyContent = fullContent || toolCalls.length > 0 || fullThinking
        if (hasAnyContent) {
          // 终稿写入：先封掉尾缘补刷，迟到的 partial 回写会把 streaming 带回来。
          partialSettled = true
          clearPartialFlushTimer()
          const assistantNow = new Date().toISOString()

          const metadata = JSON.stringify({
            thinking: fullThinking || undefined,
            tool_calls: toolCalls.length > 0
              // Mark non-terminal tool calls as 'fail' so they don't keep
              // spinning when loaded from DB after restart. Also set ended_at
              // so the elapsed timer stops counting.
              ? toolCalls.map((tc) => {
                  const terminal = tc.status === 'success' || tc.status === 'result' || tc.status === 'fail'
                  return terminal ? tc : { ...tc, status: 'fail', ended_at: Date.now() }
                })
              : undefined,
            timeline: timeline.length > 0 ? timeline : undefined,
            interrupted: aborted || undefined,
            // Absence of `streaming` = finalized row (the partial flush loop
            // always writes it; this turn-end rewrite drops it).
          })

          if (partialRowId) {
            // "关闭不丢失": finalize the row the partial-flush loop already
            // wrote — same id, so resume-polling clients merge it in place.
            sessionDAO.updateMessage(assistantMsgId, { content: fullContent, metadata })
          } else {
            sessionDAO.insertCloneMessage({
              id: assistantMsgId, session_id: sessionId, role: 'assistant',
              type: 'text', content: fullContent, metadata, created_at: assistantNow,
            })
          }
          sessionDAO.updateLastMessageAt(sessionId, assistantNow)

          // Update provider_session_id for future resume
          if (resultSessionId) {
            sessionDAO.updateProviderSession(sessionId, resultSessionId)
          }
          // The role card (if any) is now in the provider transcript; do not
          // replay it next turn (that would only add tokens, not help).
          if (roleCard) {
            cacheCtx.markRoleDelivered(sessionId, roleState.revision)
            appendRoleSwitchEvent(sessionDAO.getDb(), sessionId, roleSwitchEventPayload(roleState, roleCard))
          }
          // Compaction rewrote the transcript: the card may no longer be in it,
          // so the next turn re-sends the current role card once. The prompt
          // snapshot is rebuilt too (cache is already cold).
          if (contextInvalidated) {
            cacheCtx.resetRoleDelivery(sessionId)
            cacheCtx.invalidatePromptSnapshot(sessionId)
          }

          // Auto-generate title on first message (title still placeholder).
          // Runs even when a task is bound to the session: the session title
          // feeds the sidebar AND the autosave seam's autoTitle. A bound task
          // with a USER-SET name is safe — the autosave seam only adopts the
          // session title while the task name is still the default
          // (DEFAULT_TASK_NAME), never overwriting a user rename (bugfix
          // 2026-08-21 + refinement). A header rename syncs the session title
          // to the new name, so the placeholder check below skips re-deriving.
          if (session.title === `${cloneName} 会话` || session.title === '新会话') {
            const autoTitle = deriveSessionTitle(body.message!)
            sessionDAO.updateSession(sessionId, { title: autoTitle })

            // Same fire-and-forget LLM refinement as the main agent session.
            // When this is a task-author session, also refresh the bound
            // task's name while it still holds the derived title (never a
            // user rename).
            setImmediate(async () => {
              if (process.env.VITEST) return
              try {
                const provider = getProvider('claude')
                const cwd = getAgentDir()
                let titleContent = ''
                const prompt = `Generate a concise session title (max 20 chars, Chinese preferred) from: "${body.message!.replace(/\n/g, ' ').slice(0, 200)}". Reply with ONLY the title.`
                for await (const chunk of provider.sendQuery(
                  prompt,
                  cwd,
                  undefined,
                  { model: 'haiku' },
                )) {
                  if (chunk.type === 'text_delta') titleContent += chunk.content
                }
                const llmTitle = titleContent.trim().replace(/[.。,，!！?？""]/g, '').slice(0, 30)
                if (!llmTitle || llmTitle === autoTitle) return
                // 防覆盖（2026-11-30 用户）：只有标题仍是自动派生值才落地；
                // 期间人已手动改名 → 条件不匹配，丢弃这次精炼。
                sessionDAO.updateSessionTitleIfCurrent(sessionId, llmTitle, autoTitle)
              } catch {
                /* non-fatal — the deterministic derived title stands */
              }
            })
          }

          // 04 — task-author autosave seam removed (2026-10-28 task-thread:
          // tasks are created explicitly from the main chat, never inferred
          // from a clone session's first turn).

          await stream.writeSSE({
            event: 'done',
            data: JSON.stringify({
              session_id: sessionId,
              message_id: assistantMsgId,
              session_title: sessionDAO.findById(sessionId)?.title,
              model: model ?? cloneDef.config.model ?? undefined,
            }),
          })
        }
      } catch (err: unknown) {
        partialSettled = true
        clearPartialFlushTimer()
        const msg = err instanceof Error ? err.message : String(err)
        // "关闭不丢失": the turn died mid-stream — finalize any partial row
        // so it doesn't linger with streaming:true (a resuming client polls
        // until running=false; a leftover row would look stuck forever).
        if (partialRowId) {
          try {
            const row = sessionDAO.findMessageById(assistantMsgId)
            const meta = row?.metadata ? finalizePartialMeta(row.metadata) : null
            if (meta) sessionDAO.updateMessage(assistantMsgId, { metadata: meta })
          } catch { /* non-fatal — startup sweep is the backstop */ }
        }
        await stream.writeSSE({ event: 'error', data: JSON.stringify({ code: 'STREAM_ERROR', message: msg }) })
      } finally {
        clearPartialFlushTimer()
        unregisterActiveStream(sessionId, streamId)
      }
    })
  })

  // ── Session role (expert identity) ───────────────────────────────
  // Identity is persisted per session; the role card is appended to the next
  // user message by the chat route (system prompt/tools stay frozen).
  app.get('/:name/sessions/:id/role', (c) => {
    const cloneName = c.req.param('name')
    const sessionId = c.req.param('id')
    const session = sessionDAO.findById(sessionId)
    if (!session || session.is_deleted || session.clone_name !== cloneName) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Session ${sessionId} not found` } }, 404)
    }
    const state = new SessionCacheContextDAO(sessionDAO.getDb()).getRoleState(sessionId)
    return c.json(roleResponse(sessionId, state))
  })

  app.put('/:name/sessions/:id/role', async (c) => {
    const cloneName = c.req.param('name')
    const sessionId = c.req.param('id')
    const session = sessionDAO.findById(sessionId)
    if (!session || session.is_deleted || session.clone_name !== cloneName) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Session ${sessionId} not found` } }, 404)
    }
    let body: { expert?: unknown } = {}
    try {
      body = await c.req.json<{ expert?: unknown }>()
    } catch {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Invalid JSON body' } }, 400)
    }
    const expert = body.expert == null ? null : String(body.expert)
    if (expert && !isCloneRoleTarget(expert)) {
      return c.json({ error: { code: 'INVALID_PARAM', message: `Unknown clone: ${expert}` } }, 400)
    }
    const state = new SessionCacheContextDAO(sessionDAO.getDb()).setActiveExpert(sessionId, expert, 'clone')
    return c.json(roleResponse(sessionId, state))
  })

  // ── Stop generation ──────────────────────────────────────────────
  app.post('/:name/sessions/:id/stop', async (c) => {
    const sessionId = c.req.param('id')

    try {
      const { getAgentService } = await import('../../services/agent/agent-service')
      const org = c.req.header('X-Octopus-Org') || (c.get('org') as string) || 'default'
      const result = await getAgentService().stopChat(org, sessionId)
      return c.json({ success: true, ...result })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: { code: 'INTERNAL_ERROR', message: msg } }, 500)
    }
  })

  return app
}
