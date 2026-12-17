// packages/server/src/services/cabin/cabin-delegation-service.ts
//
// design 25 §4.2：轻量委派 —— 「替我跑一件事，回来告诉我」。
//
// 明确边界：不做多 phase、不做 spec 票、不做 worktree 隔离、不接验收。
// 归档有自己的闸（archived_at，由汐音管理），不是任务的归档编排。
// 一份 brief + 一个 doer 会话 + 一句话结论。
//
// 与 cabin_jobs 的关系：账本不合并，视图统一（读侧归一化）。
// 委派句柄用 `D1`，任务用 `#1` —— 扫一眼就能区分「立项的」与「跑一趟的」。

import { randomUUID } from "crypto"
import type { CabinDAO } from "../../db/dao/cabin-dao"
import type { CabinDelegationDAO } from "../../db/dao/cabin-delegation-dao"
import type { CabinDelegationRow, CabinDelegationState, CabinDelegationOrigin } from "../../db/types"
import type { CabinService } from "./cabin-service"
import type { CabinCommService } from "./cabin-comm-service"
import { getSessionService } from "../agent/session-service"
import { isStreamActive } from "../agent/agent-service"
import { SessionCacheContextDAO } from "../../db/dao/session-cache-context-dao"
import { listConsultableClones, resolveCloneHomeDir, resolveCloneRolePack } from "../agent/clone-resolver"
import { briefLines, normalizeBrief, type CabinBriefInput, type NormalizedBrief } from "./cabin-brief"
import type { TurnModelContext } from "../agent/turn-model"

const now = () => new Date().toISOString()

export class CabinDelegationNotFoundError extends Error {
  constructor(id: string) { super(`cabin delegation not found: ${id}`); this.name = "CabinDelegationNotFoundError" }
}

export interface CabinDelegationDeps {
  cabin: CabinDAO
  delegations: CabinDelegationDAO
  service: CabinService
  comm: CabinCommService
  /** 主会话消息落库后的即时通知（SSE session_updated），否则回执要等轮询。 */
  onAppend?: (sessionId: string, workspaceId: string | null) => void
}

export interface DelegateInput {
  title: string
  /** 用户原话（逐字，永不覆盖 —— I4）。 */
  intent: string
  brief?: CabinBriefInput | null
  autonomy?: "approve" | "checkpoint" | "hands-off"
  /** 只登记不唤醒（测试 / 导入路径）。 */
  noWake?: boolean
  /** 缺省 xiyin；用户自开会话走 registerUserSession。 */
  origin?: CabinDelegationOrigin
  /** 当前 chat 本轮模型上下文（调用时传入，不落库）。 */
  modelContext?: TurnModelContext
}

export interface OpenSessionInput {
  /** 编队行标题；缺省取首条消息前 30 字，再缺省「会话」。 */
  title?: string | null
  /** 当前身份（分身 slug）；缺省 = 基础身份（主 Agent）。 */
  clone?: string | null
  /** 可选首条消息：给了就唤醒这一轮。 */
  firstMessage?: string | null
  /** 当前 chat 本轮模型上下文（调用时传入，不落库）。 */
  modelContext?: TurnModelContext
}

export class CabinDelegationService {
  constructor(private readonly deps: CabinDelegationDeps) {}

  /** 委派收尾（done/failed/cancelled）：决策服务据此把该委派名下未决卡收口
   *  （v22 #9 —— 之前 expireForSubject 没有任何调用方）。 */
  private subjectEndHook: ((cabinId: string, subjectId: string) => void) | null = null

  setSubjectEndHook(hook: ((cabinId: string, subjectId: string) => void) | null): void {
    this.subjectEndHook = hook
  }

  private mustCabin(cabinId: string) {
    const row = this.deps.cabin.findById(cabinId)
    if (!row) throw new Error(`cabin not found: ${cabinId}`)
    return row
  }

  list(cabinId: string): CabinDelegationRow[] {
    const rows = this.deps.delegations.listByCabin(cabinId)
    // 人自开会话（2026-11-27 用户）：标题跟会话自动起名走；占位「新会话」不覆盖
    // 登记时的标题。只影响读侧展示，不改账本。
    if (!rows.some((row) => row.origin === "user" && row.doer_session_id)) return rows
    try {
      const stmt = this.deps.cabin.getDb().prepare("SELECT title FROM sessions WHERE id = ?")
      return rows.map((row) => {
        if (row.origin !== "user" || !row.doer_session_id) return row
        const session = stmt.get(row.doer_session_id) as { title?: string | null } | undefined
        const title = session?.title && session.title !== "新会话" ? session.title : null
        return title && title !== row.title ? { ...row, title } : row
      })
    } catch {
      return rows
    }
  }

  get(id: string): CabinDelegationRow | undefined {
    return this.deps.delegations.getById(id)
  }

  findByDoerSession(sessionId: string): CabinDelegationRow | undefined {
    return this.deps.delegations.findByDoerSession(sessionId)
  }

  /** 创建并派发。会话是它的证据面（点开看过程），不是任务线程。 */
  delegate(cabinId: string, input: DelegateInput): CabinDelegationRow {
    const cabin = this.mustCabin(cabinId)
    const brief = normalizeBrief(input.brief ?? null)
    const autonomy = input.autonomy ?? brief?.autonomy ?? "checkpoint"
    const title = input.title.trim() || input.intent.trim().slice(0, 40)
    const intent = input.intent.trim()
    if (!intent) throw new Error("intent 不能为空（用户原话是权威）")

    const session = getSessionService().createSession({
      cwd: cabin.path,
      cabin_id: cabinId,
      ...(input.modelContext?.provider ? { provider: input.modelContext.provider } : {}),
    })
    const ts = now()
    const row: CabinDelegationRow = {
      id: randomUUID(),
      cabin_id: cabinId,
      title,
      intent_text: intent,
      brief: brief ? JSON.stringify(brief) : null,
      autonomy,
      state: "running",
      origin: input.origin ?? "xiyin",
      doer_session_id: session.id,
      result_summary: null,
      created_at: ts,
      updated_at: ts,
      ended_at: null,
      archived_at: null,
    }
    this.deps.delegations.insert(row)
    try {
      this.deps.cabin.getDb().prepare(
        "UPDATE sessions SET cabin_id = ?, title = ?, updated_at = ? WHERE id = ?",
      ).run(cabinId, `D · ${title}`, ts, session.id)
    } catch { /* session columns best effort */ }

    this.appendAudit(cabinId, row, "delegate", { title, autonomy })
    try { this.deps.service.notifyViewChanged(cabinId) } catch { /* view hook optional */ }
    if (!input.noWake) {
      void this.deps.comm.wakeSessionPublic(
        session.id,
        cabin.org ?? "",
        this.wakeMessage(row, brief, intent),
        input.modelContext,
      )
    }
    return row
  }

  /**
   * 用户自开会话（2026-11-27 用户）：人在编队里点「新会话」建好 AgentSession
   * 之后登记进来 —— 与汐音委派同一张表、同一套状态机，只差 origin 和几条分支：
   *   · 没有任务书（brief=null）、不唤醒（第一条消息是人自己发的）；
   *   · 回合结束落「待命」（done），不产「委派在问你」待办、不发完成回执；
   *   · 汐音可以把活发进这条会话（cabin_send_to_session）。
   * 同一会话幂等：重复登记返回原行。
   */
  registerUserSession(cabinId: string, input: {
    sessionId: string
    title?: string | null
    intent?: string | null
  }): CabinDelegationRow {
    this.mustCabin(cabinId)
    const existing = this.deps.delegations.findByDoerSession(input.sessionId)
    if (existing) {
      if (existing.cabin_id !== cabinId) throw new Error("会话已登记在另一个舱")
      return existing
    }
    // 标题：会话若已被 chat 路由自动起过标题（≠ 占位「新会话」），以它为准；
    // 否则先用客户端给的派生抬头（编队行立刻可读），定稿后由 chat 路由同步。
    let sessionTitle = ""
    try {
      const row = this.deps.cabin.getDb()
        .prepare("SELECT title FROM sessions WHERE id = ?")
        .get(input.sessionId) as { title?: string | null } | undefined
      sessionTitle = (row?.title ?? "").trim()
    } catch { /* best effort */ }
    const title = sessionTitle && sessionTitle !== "新会话"
      ? sessionTitle
      : ((input.title ?? "").trim() || "会话")
    const ts = now()
    const row: CabinDelegationRow = {
      id: randomUUID(),
      cabin_id: cabinId,
      title,
      intent_text: (input.intent ?? "").trim() || title,
      brief: null,
      autonomy: "checkpoint",
      // 首轮可能已经开始（客户端先建会话、发第一条消息，再登记）：
      // 在跑 = 作战中，已经收轮 = 待命；不猜成永久 running。
      state: isStreamActive(input.sessionId) ? "running" : "done",
      origin: "user",
      doer_session_id: input.sessionId,
      result_summary: null,
      created_at: ts,
      updated_at: ts,
      ended_at: null,
      archived_at: null,
    }
    this.deps.delegations.insert(row)
    try {
      // 只认归属舱 —— 会话标题归 chat 路由自动起（autoGenerateTitle 以
      // 「新会话」为触发条件）。这里照客户端占位串写 sessions.title 会提前
      // 顶掉那个条件，自动标题永远不跑（2026-11-30 用户：新会话只剩截断串）。
      this.deps.cabin.getDb().prepare(
        `UPDATE sessions SET cabin_id = ?, updated_at = ? WHERE id = ?`,
      ).run(cabinId, ts, input.sessionId)
    } catch { /* session columns best effort */ }
    this.appendAudit(cabinId, row, "register", { origin: "user" })
    try { this.deps.service.notifyViewChanged(cabinId) } catch { /* view hook optional */ }
    return row
  }

  /**
   * 汐音开一条普通会话（2026-12-14 用户）：等价于人在编队里点「新会话」再选分身 ——
   * 走同一本账（origin=user），不建任务、不挂 doer 工具；分身身份写成会话角色卡。
   */
  openSession(cabinId: string, input: OpenSessionInput): { row: CabinDelegationRow; sessionId: string } {
    const cabin = this.mustCabin(cabinId)
    const clone = (input.clone ?? "").trim() || null
    if (clone && !resolveCloneRolePack(clone)) {
      const known = listConsultableClones().map((c) => c.name)
      throw new Error(`未知分身：${clone}${known.length ? `（可用：${known.join(" / ")}）` : ""}`)
    }
    const session = getSessionService().createSession({
      // 与前端「新会话选分身」同源：没手动挑目录时落在分身自己的工作区。
      cwd: (clone ? resolveCloneHomeDir(clone) : null) ?? cabin.path,
      cabin_id: cabinId,
      ...(input.modelContext?.provider ? { provider: input.modelContext.provider } : {}),
    })
    if (clone) {
      new SessionCacheContextDAO(this.deps.cabin.getDb()).setActiveExpert(session.id, clone, "clone")
    }
    const firstMessage = (input.firstMessage ?? "").trim() || null
    const row = this.registerUserSession(cabinId, {
      sessionId: session.id,
      title: (input.title ?? "").trim() || firstMessage?.slice(0, 30) || null,
      intent: firstMessage,
    })
    if (firstMessage) {
      void this.deps.comm.wakeSessionPublic(
        session.id,
        cabin.org ?? "",
        `[汐音 · 新会话] ${firstMessage}\n\n这是用户让汐音新开的一条会话；按上面的内容开始，做完在会话里给结论。`,
        input.modelContext,
      )
    }
    return { row, sessionId: session.id }
  }

  private wakeMessage(row: CabinDelegationRow, brief: NormalizedBrief | null, intent: string): string {
    return [
      `[汐音 · 代用户转达] 轻量委派「${row.title}」`,
      `授权：autonomy=${row.autonomy} · 这是一次委派，不是一个立项任务 —— 没有 phase / worktree / 验收流程。`,
      "",
      ...(brief ? ["## 意图（汐音编译，可执行）", briefLines(brief), ""] : []),
      "## 用户原文（逐字，权威）",
      intent,
      "",
      "冲突时以「用户原文」为准；brief 与原文有出入，先问，不要自行取舍。",
      "完成后调用 cabin_delegation_done 交一句话结论（含产物路径 / 链接）。不要建任务、不要开工作树。",
    ].join("\n")
  }

  private appendAudit(
    cabinId: string,
    row: CabinDelegationRow,
    stage: string,
    extra: Record<string, unknown> = {},
  ): void {
    try {
      this.deps.service.appendEvent(row.id, cabinId, "dispatch", "orchestrator", {
        delegation: true,
        delegationId: row.id,
        stage,
        title: row.title,
        autonomy: row.autonomy,
        ...extra,
      })
    } catch { /* 审计尽力而为 */ }
  }

  // ── 状态迁移 ─────────────────────────────────────────────────────

  setState(id: string, state: CabinDelegationState, extra: { result_summary?: string | null; ended_at?: string | null } = {}): CabinDelegationRow | undefined {
    const row = this.deps.delegations.getById(id)
    if (!row) return undefined
    this.deps.delegations.updateState(id, state, extra)
    try { this.deps.service.notifyViewChanged(row.cabin_id) } catch { /* view hook optional */ }
    const ended = state === "done" || state === "failed" || state === "cancelled"
    return {
      ...row, state, updated_at: now(),
      ...(extra.result_summary !== undefined ? { result_summary: extra.result_summary } : {}),
      ...(ended ? { ended_at: extra.ended_at ?? now() } : {}),
    }
  }

  markWaitingInput(id: string): void {
    const row = this.deps.delegations.getById(id)
    if (!row || row.archived_at) return
    // 用户自开会话回合结束落「待命」（markIdle），不是「等你答」。
    if (row.origin === "user") return
    if (row.state === "done" || row.state === "failed" || row.state === "cancelled") return
    this.deps.delegations.updateState(id, "waiting_input")
    try { this.deps.service.notifyViewChanged(row.cabin_id) } catch { /* view hook optional */ }
  }

  markRunning(id: string): void {
    const row = this.deps.delegations.getById(id)
    if (!row || row.archived_at) return
    // 汐音委派从「等你答」续跑；用户自开会话从「待命」开始下一轮。
    const canResume = row.state === "waiting_input"
      || (row.origin === "user" && row.state === "done")
    if (!canResume) return
    this.deps.delegations.updateState(id, "running")
    try { this.deps.service.notifyViewChanged(row.cabin_id) } catch { /* view hook optional */ }
  }

  /** 用户自开会话的回合收尾：回到「待命」（done）。没人等它答话，不产待办。 */
  markIdle(id: string): void {
    const row = this.deps.delegations.getById(id)
    if (!row || row.archived_at || row.origin !== "user") return
    if (row.state !== "running") return
    this.deps.delegations.updateState(id, "done")
    try { this.deps.service.notifyViewChanged(row.cabin_id) } catch { /* view hook optional */ }
  }

  /**
   * 归档（2026-11-25 用户）：会话也有归档闸，由汐音管理。
   *
   * 归档 ≠ 结束：`state=done` 只代表交完结论（编队写「待命」——人还能继续跟它
   * 互动）；归档是显式动作，写 `archived_at` 后编队才写「已归档」并沉到归档组。
   * 反思 + wiki 沉淀不属于这里的状态机：汐音可以在调用前自己做（可做可不做）。
   *
   * · 还在跑 / 排队的会话不能归档 —— 先等结论或取消；
   * · waiting_input 归档时顺手收口成 done（没交结论也关闸）；
   * · failed / cancelled 保留原终态，只补 archived_at；
   * · 已归档再调是幂等的。
   */
  archive(id: string, opts: { summary?: string } = {}): CabinDelegationRow | undefined {
    const row = this.deps.delegations.getById(id)
    if (!row) return undefined
    if (row.archived_at) return row
    if (row.state === "running" || row.state === "queued") {
      throw new Error("会话还在跑：先等它交结论或取消后再归档")
    }
    const ts = now()
    const nextState: CabinDelegationState = row.state === "waiting_input" ? "done" : row.state
    this.deps.delegations.updateState(id, nextState, {
      ...(opts.summary ? { result_summary: opts.summary } : {}),
      ...(row.ended_at ? {} : { ended_at: ts }),
      archived_at: ts,
    })
    this.appendAudit(row.cabin_id, row, "archive", {
      state: nextState,
      ...(opts.summary ? { summary: opts.summary } : {}),
    })
    try { this.subjectEndHook?.(row.cabin_id, row.id) } catch { /* 收口失败不影响归档 */ }
    try { this.deps.service.notifyViewChanged(row.cabin_id) } catch { /* view hook optional */ }
    return {
      ...row,
      state: nextState,
      updated_at: ts,
      ended_at: row.ended_at ?? ts,
      archived_at: ts,
      ...(opts.summary ? { result_summary: opts.summary } : {}),
    }
  }

  /**
   * 开机对账（2026-11-25 用户）：进程刚起来时没有任何活跃流，残留 running 的委派
   * 一定是上次死在一轮中间的 —— 落到「等你答」。否则编队一直显示作战中、秒表空转
   * （doer 明明已经回复了人）。返回修好的条数。
   */
  reconcileRunning(): number {
    let repaired = 0
    for (const cabin of this.deps.cabin.list()) {
      for (const delegation of this.list(cabin.id)) {
        if (delegation.state !== "running") continue
        // 用户自开会话没有「等人答」—— 残留 running 回到「待命」。
        if (delegation.origin === "user") this.markIdle(delegation.id)
        else this.markWaitingInput(delegation.id)
        repaired += 1
      }
    }
    return repaired
  }

  finish(id: string, summary: string, ok = true): CabinDelegationRow | undefined {
    const row = this.deps.delegations.getById(id)
    if (!row) return undefined
    // 已归档是终态：迟到的 cabin_delegation_done 不再把状态拉回「待命」。
    if (row.archived_at) return row
    const next = this.setState(id, ok ? "done" : "failed", { result_summary: summary, ended_at: now() })
    this.appendAudit(row.cabin_id, row, ok ? "done" : "failed", { summary })
    try { this.subjectEndHook?.(row.cabin_id, row.id) } catch { /* 收口失败不影响完成态 */ }
    // design 41：跑完只在 doer 自己的会话留一条结论卡（零 LLM、不唤醒）。
    this.announceToDoer(row, summary, ok)
    // design 41（2026-12-09 用户定稿）：**不再唤醒舱主会话做审阅**。
    // 完成回执直接落 doer 会话（上面），人在 inbox 里点开该会话自己看。
    return next
  }

  /** 委派收尾 → doer 会话一条结论卡（零 LLM）。
   *
   *  design 41：原先写舱主会话（汐音 chat）并在那里唤醒审阅 —— 造成
   *  「汐音 chat 里出现不是你打的字」+ 多开一轮 LLM。现在只回它自己的会话。 */
  private announceToDoer(row: CabinDelegationRow, summary: string, ok: boolean): void {
    const cabin = this.deps.cabin.findById(row.cabin_id)
    const sessionId = row.doer_session_id
    if (!sessionId) return
    const ts = now()
    const handle = this.handleOf(row.cabin_id, row.id)
    try {
      this.deps.cabin.getDb().prepare(
        "INSERT INTO messages (id, session_id, role, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(
        randomUUID(), sessionId, "user",
        `${ok ? "✓" : "✕"} ${handle} ${row.title} · ${summary}`,
        JSON.stringify({
          displayType: "event",
          activity: {
            kind: "cabin.delegation_done",
            severity: ok ? "info" : "warn",
            title: ok ? "委派完成" : "委派失败",
            workspaceId: cabin?.workspace_id ?? null,
            taskId: null,
            status: ok ? "done" : "failed",
            payload: {
              delegationDone: {
                delegationId: row.id,
                handle,
                title: row.title,
                summary,
                ok,
                sessionId: row.doer_session_id,
                at: ts,
              },
            },
          },
        }),
        ts,
      )
      this.deps.cabin.getDb().prepare(
        "UPDATE sessions SET last_message_at = ?, updated_at = ? WHERE id = ?",
      ).run(ts, ts, sessionId)
      // 回执已落库：立即通知打开着的主对话刷新，不等下一次轮询。
      this.deps.onAppend?.(sessionId, cabin?.workspace_id ?? null)
    } catch { /* best effort */ }
  }

  /** D1 段位（与 `#1` 区分）：按创建顺序派生，不落库。 */
  private handleOf(cabinId: string, delegationId: string): string {
    const rows = this.deps.delegations.listByCabin(cabinId)
    const index = rows.findIndex((r) => r.id === delegationId)
    return index >= 0 ? `D${index + 1}` : "D?"
  }

  cancel(id: string): CabinDelegationRow | undefined {
    const row = this.deps.delegations.getById(id)
    if (!row) return undefined
    if (row.archived_at) return row
    const next = this.setState(id, "cancelled", { ended_at: now() })
    if (row) {
      try { this.subjectEndHook?.(row.cabin_id, row.id) } catch { /* 收口失败不影响取消态 */ }
    }
    return next
  }
}
