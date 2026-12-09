import { Hono } from 'hono'
import { getSessionService } from '../../services/agent/session-service'
import { listActiveStreams } from '../../services/agent/agent-service'
import { AgentSessionDAO } from '../../db/dao'
import { WorkspaceDAO } from '../../db/dao/workspace-dao'
import { WorkspaceService } from '../../services/workspace'
import { SessionCacheContextDAO } from '../../db/dao/session-cache-context-dao'
import { isCloneRoleTarget, roleResponse } from '../../services/agent/role-response'
import { resolveCloneHomeDir } from '../../services/agent/clone-resolver'
import { estimateContextUsageFromLedger } from '../../services/agent/context-usage'
import { createAgentError, mapErrorToStatus } from './middleware'
import type { SSEService } from '../../services/sse'

export function createSessionRoutes(sessionDAO: AgentSessionDAO, sse?: SSEService): Hono {
  const sessions = new Hono()

  /**
   * POST /sessions — Create a new session
   */
  sessions.post('/sessions', async (c) => {
    try {
      let body: { clone_name?: string; cwd?: string; workspace_id?: string; identity_clone?: string; provider?: string } = {}
      try {
        const raw = await c.req.json()
        body = raw ?? {}
      } catch {
        // Empty body is fine
      }

      // v58 lazy cwd/workspace binding: main sessions default to the persistent
      // main-agent workspace; an explicit workspace or directory wins.
      let cwd = body.cwd ?? null
      let workspaceId = body.workspace_id ?? null
      if (!body.clone_name) {
        const wsService = new WorkspaceService(new WorkspaceDAO(sessionDAO.getDb()))
        if (workspaceId) {
          const ws = wsService.getById(workspaceId)
          if (ws) cwd = ws.path.replace(/^~/, require('os').homedir())
          else workspaceId = null
        }
        if (!workspaceId && cwd) {
          const ws = wsService.attachDirectory({ path: cwd })
          workspaceId = ws.id
          cwd = ws.path.replace(/^~/, require('os').homedir())
        }
        // 新会话选了分身但没手动挑目录：落在该分身自己的工作区
        // （与 clone session 的 getDefaultCwd() 同源），不是 Main Agent 的目录。
        // ~/.octopus 在目录选择策略的黑名单里（不能注册成 workspace 行），
        // 所以这里只写 cwd —— chat 路由读 session.cwd 即可。分身未知 → 回落默认。
        if (!workspaceId && !cwd && body.identity_clone) {
          cwd = resolveCloneHomeDir(body.identity_clone)
        }
        if (!workspaceId && !cwd) {
          const ws = wsService.ensureMainWorkspace()
          workspaceId = ws.id
          cwd = ws.path.replace(/^~/, require('os').homedir())
        }
      }

      const session = getSessionService().createSession({
        clone_name: body.clone_name,
        cwd,
        workspace_id: workspaceId,
        // 'claude' (default) or 'pi' — which agent provider runs this session.
        provider: body.provider === 'pi' ? 'pi' : 'claude',
      })

      return c.json(session, 201)
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err))
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR'
      return c.json(createAgentError(code, error.message), mapErrorToStatus(code))
    }
  })

  /**
   * GET /sessions — List sessions
   */
  sessions.get('/sessions', (c) => {
    try {
      const limit = parseInt(c.req.query('limit') ?? '20', 10)
      const cursor = c.req.query('cursor')
      const clone = c.req.query('clone')
      const session_type = c.req.query('session_type')
      // design 41：默认只要未归档的；?archived=1 单独拿「已归档」列表。
      const archived = c.req.query('archived') === '1'

      const result = getSessionService().listSessions({
        limit: Math.min(limit, 100),
        cursor,
        clone,
        session_type,
        archived,
      })

      return c.json(result)
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err))
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR'
      return c.json(createAgentError(code, error.message), mapErrorToStatus(code))
    }
  })

  /**
   * GET /sessions/running — Sessions with an in-memory generation stream.
   * Literal route, must be registered before `GET /sessions/:id`.
   */
  sessions.get('/sessions/running', (c) => {
    try {
      const requested = parseInt(c.req.query('limit') ?? '100', 10)
      const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 200) : 100

      const items: Array<{
        id: string
        title: string
        clone_name: string | null
        session_type: string
        started_at: string
        stream_count: number
        /** 会话的归属舱（写一次不跨舱）。手机舱列表据此标「作战中」。 */
        cabin_id: string | null
        /** 正在等的后台任务（header chip 的「在跑什么」）。 */
        background_tasks: Array<{ id: string; description: string; taskType?: string }>
        /** 这一流当前阶段：generating / background-wait（编队秒表区分作者在跑 / 在等后台）。 */
        phase: 'generating' | 'background-wait'
      }> = []

      for (const active of listActiveStreams()) {
        const session = getSessionService().getSession(active.sessionId)
        if (!session) continue
        items.push({
          id: session.id,
          title: session.title,
          clone_name: session.clone_name ?? null,
          session_type: session.session_type,
          started_at: new Date(active.startedAt).toISOString(),
          stream_count: active.streamCount,
          cabin_id: session.cabin_id ?? null,
          background_tasks: active.backgroundTasks,
          phase: active.phase,
        })
        if (items.length >= limit) break
      }

      return c.json({ items })
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err))
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR'
      return c.json(createAgentError(code, error.message), mapErrorToStatus(code))
    }
  })

  /**
   * GET /sessions/:id/turns — 对话索引（≡ N 轮）的权威数据源。
   *
   * `total` 是全量 COUNT（与加载窗口无关），`no` 是稳定轮次编号，一页 50 条
   * 最新在前 —— 1 万轮的会话也只取这一页，不铺全量。谓词与前端
   * lib/agent/user-turns.ts 对应（见 DAO 的 USER_TURN_PREDICATE）。
   * 字面路由，注册在 `GET /sessions/:id` 之前不起冲突（路径段数不同）但放前面更稳。
   */
  sessions.get('/sessions/:id/turns', (c) => {
    try {
      const id = c.req.param('id')
      const session = getSessionService().getSession(id)
      if (!session) {
        return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
      }
      const requested = parseInt(c.req.query('limit') ?? '50', 10)
      const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 200) : 50
      const page = sessionDAO.listUserTurns(id, {
        limit,
        cursor: c.req.query('cursor') ?? null,
        cursorId: c.req.query('cursorId') ?? null,
      })
      return c.json(page)
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err))
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR'
      return c.json(createAgentError(code, error.message), mapErrorToStatus(code))
    }
  })

  /**
   * GET /sessions/:id — Get session details
   *
   * `?anchor=<messageId>&before=&after=` 是索引跳转用的窗口模式：只取该条前后
   * 各一段（默认 50/50），不顺着翻页去追一条很早的轮。响应带 `has_newer`，
   * 前端据此给「回最新」。
   */
  sessions.get('/sessions/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const session = getSessionService().getSession(id)
      if (!session) {
        return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
      }

      // Fetch paginated messages (PRD A2: cursor-paginated, 50 per page)
      const limit = Math.min(parseInt(c.req.query('limit') ?? '50', 10), 200)
      const cursor = c.req.query('cursor')
      const anchor = c.req.query('anchor')

      const toMessage = (r: {
        id: string; session_id: string; role: string; content: string;
        tool_calls: string | null; is_summary: number; is_compressed: number;
        created_at: string; metadata: string | null
      }) => {
        // Parse the tool_calls column — wrapper { thinking?, tool_calls? } for
        // turns with extras, legacy plain array otherwise. Anything that is not
        // an array is handed out as null: the transcript UI iterates this
        // field, and a stray object (older writers serialized an empty wrapper
        // as "{}") blanks the whole app on mount.
        let toolCalls: unknown[] | null = null
        let thinking: string | undefined
        if (r.tool_calls) {
          try {
            const parsed = JSON.parse(r.tool_calls) as unknown
            if (Array.isArray(parsed)) {
              toolCalls = parsed
            } else if (parsed && typeof parsed === 'object') {
              const wrapper = parsed as { thinking?: unknown; tool_calls?: unknown }
              thinking = typeof wrapper.thinking === 'string' ? wrapper.thinking : undefined
              toolCalls = Array.isArray(wrapper.tool_calls) ? wrapper.tool_calls : null
            }
          } catch {
            toolCalls = null
          }
        }

        return {
          id: r.id,
          session_id: r.session_id,
          role: r.role,
          content: r.content,
          tool_calls: toolCalls,
          thinking,
          is_summary: r.is_summary === 1,
          is_compressed: r.is_compressed === 1,
          created_at: r.created_at,
          metadata: r.metadata ?? null,
        }
      }

      // ≡ N 轮：权威总数（一次 COUNT）。任何加载窗口下都是同一个数。
      const turnCount = sessionDAO.countUserTurns(id)

      if (anchor) {
        const before = parseInt(c.req.query('before') ?? '50', 10)
        const after = parseInt(c.req.query('after') ?? '50', 10)
        const win = sessionDAO.findMessagesAround(
          id, anchor,
          Number.isFinite(before) ? before : 50,
          Number.isFinite(after) ? after : 50,
        )
        if (!win) {
          return c.json(createAgentError('NOT_FOUND', `Message ${anchor} not found in session ${id}`), 404)
        }
        const items = win.items.map(toMessage)
        return c.json({
          ...session,
          turn_count: turnCount,
          context_usage: session.context_usage
            ?? estimateContextUsageFromLedger(sessionDAO.getDb(), id),
          messages: {
            items,
            total: items.length,
            has_more: win.has_more,
            has_newer: win.has_newer,
            next_cursor: win.has_more ? items[0]?.created_at ?? null : null,
            anchor_id: anchor,
          },
        })
      }

      const msgRows = sessionDAO.findMessagesBySessionWithCursor(id, limit + 1, cursor)
      const hasMore = msgRows.length > limit
      const messages = (hasMore ? msgRows.slice(0, limit) : msgRows).reverse().map(toMessage)

      return c.json({
        ...session,
        // The provider's own report when this session has run a turn since the
        // column existed; otherwise a read-only estimate from the token ledger
        // so ANY browser paints a number instead of `ctx --%`. The estimate is
        // never written back — the next turn replaces it with exact numbers.
        context_usage: session.context_usage
          ?? estimateContextUsageFromLedger(sessionDAO.getDb(), id),
        // 权威轮数（≡ N 轮）。前端优先用它，界面数字不再随加载窗口漂浮。
        turn_count: turnCount,
        messages: {
          items: messages,
          total: messages.length,
          has_more: hasMore,
          has_newer: false,
          next_cursor: hasMore ? msgRows[limit - 1]?.created_at : null,
        },
      })
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err))
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR'
      return c.json(createAgentError(code, error.message), mapErrorToStatus(code))
    }
  })

  /**
   * PUT /sessions/:id — 手动改名（2026-11-30 用户）。
   *
   * 人给的标题是权威：空白折叠、最长 60 字，空标题不写（改名不是「清空名字」）。
   * 同步面：
   *   · `cabin_delegations.title` —— 只同步人自开会话（origin=user）；汐音委派的
   *     台账标题是任务名，改名只影响会话本身。
   *   · `session_updated`（phase=title）—— 打开的聊天窗按既有订阅刷新会话列表。
   * 自动标题的防覆盖在 chat 路由的 LLM 精炼处（条件更新），不在这里。
   */
  sessions.put('/sessions/:id', async (c) => {
    try {
      const id = c.req.param('id')
      let body: { title?: unknown } = {}
      try {
        body = await c.req.json()
      } catch {
        return c.json(createAgentError('INVALID_PARAM', 'Invalid JSON body'), 400)
      }
      const title = String(body.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
      if (!title) {
        return c.json(createAgentError('INVALID_PARAM', 'title is required'), 400)
      }

      const row = sessionDAO.findById(id)
      if (!row || row.is_deleted) {
        return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
      }

      sessionDAO.updateSessionTitle(id, title)

      // 人自开会话的编队行标题与会话同源（读侧也按会话覆盖，这里写实保证
      // 独立订阅方拿到的是新值）。委派（origin=xiyin）不动。
      try {
        sessionDAO.getDb().prepare(
          "UPDATE cabin_delegations SET title = ? WHERE doer_session_id = ? AND origin = 'user'",
        ).run(title, id)
      } catch { /* 台账同步尽力而为 */ }

      if (sse && row.workspace_id) {
        sse.emit(row.workspace_id, {
          event: 'session_updated',
          data: { sessionId: id, wake: false, phase: 'title' },
        })
      }

      return c.json({ ok: true, title })
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err))
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR'
      return c.json(createAgentError(code, error.message), mapErrorToStatus(code))
    }
  })

  /**
   * GET /sessions/:id/role — current expert identity for this session.
   * PUT /sessions/:id/role — switch identity (body { expert: string | null }).
   * Identity is persisted here; the actual role card is appended to the next
   * user message by the chat route (system prompt/tools stay frozen).
   */
  sessions.get('/sessions/:id/role', (c) => {
    const id = c.req.param('id')
    const session = sessionDAO.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    const state = new SessionCacheContextDAO(sessionDAO.getDb()).getRoleState(id)
    return c.json(roleResponse(id, state))
  })

  sessions.put('/sessions/:id/role', async (c) => {
    const id = c.req.param('id')
    const session = sessionDAO.findById(id)
    if (!session || session.is_deleted) {
      return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
    }
    let body: { expert?: unknown } = {}
    try {
      body = await c.req.json<{ expert?: unknown }>()
    } catch {
      return c.json(createAgentError('INVALID_PARAM', 'Invalid JSON body'), 400)
    }
    const expert = body.expert == null ? null : String(body.expert)
    if (expert && !isCloneRoleTarget(expert)) {
      return c.json(createAgentError('INVALID_PARAM', `Unknown clone: ${expert}`), 400)
    }
    const state = new SessionCacheContextDAO(sessionDAO.getDb()).setActiveExpert(id, expert, 'clone')
    return c.json(roleResponse(id, state))
  })

  /**
   * DELETE /sessions/:id — Delete session
   */
  sessions.delete('/sessions/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const deleted = getSessionService().deleteSession(id)
      if (!deleted) {
        return c.json(createAgentError('NOT_FOUND', `Session ${id} not found`), 404)
      }

      return c.json({ ok: true })
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err))
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR'
      return c.json(createAgentError(code, error.message), mapErrorToStatus(code))
    }
  })


  /**
   * POST /messages/:id/decision — 把人对一张决策卡的选择写回该卡的消息 metadata。
   *
   * 决策卡（启动方式待选择 / 任务动作请求 / 归档反思条目）本身是 append-only 的
   * 事件消息；在这里补一个 `activity.decision`（或按条目的 `activity.decisions[entryId]`），
   * 刷新 / 换设备后卡片仍是「已选 + 只读」，不会又变回可点。
   * body: { actionId: string, label?: string, entryId?: string }
   */
  sessions.post('/messages/:id/decision', async (c) => {
    const id = c.req.param('id')
    let body: { actionId?: unknown; label?: unknown; entryId?: unknown } = {}
    try {
      body = await c.req.json()
    } catch {
      return c.json(createAgentError('INVALID_PARAM', 'Invalid JSON body'), 400)
    }
    const actionId = typeof body.actionId === 'string' ? body.actionId.trim() : ''
    if (!actionId) {
      return c.json(createAgentError('INVALID_PARAM', 'actionId is required'), 400)
    }
    const row = sessionDAO.findMessageById(id)
    if (!row) {
      return c.json(createAgentError('NOT_FOUND', `Message ${id} not found`), 404)
    }
    let meta: Record<string, unknown> = {}
    try {
      const parsed = row.metadata ? JSON.parse(row.metadata) as unknown : null
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        meta = parsed as Record<string, unknown>
      }
    } catch {
      // 坏 metadata 不阻断写入 —— 决策优先于既有卡片载荷
    }
    const activity = (meta.activity && typeof meta.activity === 'object' && !Array.isArray(meta.activity))
      ? { ...(meta.activity as Record<string, unknown>) }
      : {}
    const decision = {
      id: actionId,
      label: typeof body.label === 'string' ? body.label : undefined,
      at: new Date().toISOString(),
    }
    const entryId = typeof body.entryId === 'string' && body.entryId ? body.entryId : null
    if (entryId) {
      const prev = (activity.decisions && typeof activity.decisions === 'object' && !Array.isArray(activity.decisions))
        ? (activity.decisions as Record<string, unknown>)
        : {}
      activity.decisions = { ...prev, [entryId]: decision }
    } else {
      activity.decision = decision
    }
    meta.activity = activity
    if (!meta.displayType) meta.displayType = 'event'
    sessionDAO.updateMessage(id, { metadata: JSON.stringify(meta) })
    return c.json({ ok: true, activity })
  })

  return sessions
}
