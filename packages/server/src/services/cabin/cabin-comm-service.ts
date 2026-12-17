// packages/server/src/services/cabin/cabin-comm-service.ts
//
// Cabin P3（C6/C9/D6）：orchestrator ↔ doer 通信语义层。传输层复用现有异构通道
// （task 主线程 / 内部 chat wake），语义层统一落 cabin_jobs + cabin_job_events：
//   outbound dispatch/note/resume → 建真实任务/留痕/触发 + 审计事件
//   inbound  report/attention/handback  → bridge G2 hook 落审计（wake 由 bridge 负责）
// 派生纪律 K3：不镜像任务状态，status 一律读底层实体。

import { randomUUID } from "crypto"
import type { CabinMandate } from "@octopus/shared"
import type { CabinDAO } from "../../db/dao/cabin-dao"
import type { TaskDAO, AgentSessionDAO } from "../../db/dao"
import type { CabinJobRow, CabinJobEventRow, CabinJobKind, CabinJobEventKind } from "../../db/types"
import type { TasksService } from "../tasks/tasks-service"
import { getSessionService } from "../agent/session-service"
import { readCabinConfig } from "./cabin-repos"
import { CabinNotFoundError } from "./cabin-service"
import { turnModelBody, type TurnModelContext } from "../agent/turn-model"
import {
  formatDispatchMessage, normalizeBrief,
  type CabinBriefInput, type NormalizedBrief,
} from "./cabin-brief"

const now = () => new Date().toISOString()

export interface CabinCommDeps {
  cabin: CabinDAO
  taskDAO: TaskDAO
  agentSessionDAO: AgentSessionDAO
  tasksService: TasksService
  /** C11：任意舱活动（派发 / doer 信号）bump last_active_at，供 dormant 阈值判定。 */
  onActivity?: (cabinId: string) => void
}

export class CabinJobNotFoundError extends Error {
  constructor(id: string) { super(`cabin job not found: ${id}`); this.name = "CabinJobNotFoundError" }
}

export class CabinCommService {
  constructor(private deps: CabinCommDeps) {}

  /** 工作实体结束（任务 done/failed/aborted）：决策服务据此把该主体名下
   *  未决卡收口（v22 #9 —— 之前 expireForSubject 没有任何调用方）。 */
  private subjectEndHook: ((cabinId: string, subjectId: string) => void) | null = null

  setSubjectEndHook(hook: ((cabinId: string, subjectId: string) => void) | null): void {
    this.subjectEndHook = hook
  }

  private mustCabin(id: string) {
    const row = this.deps.cabin.findById(id)
    if (!row) throw new CabinNotFoundError(id)
    return row
  }

  private mustJob(cabinId: string, jobId: string): CabinJobRow {
    const job = this.deps.cabin.findJob(jobId)
    if (!job || job.cabin_id !== cabinId) throw new CabinJobNotFoundError(jobId)
    return job
  }

  private appendEvent(jobId: string, cabinId: string, kind: CabinJobEventKind, actor: string, payload: unknown): CabinJobEventRow {
    const row: CabinJobEventRow = {
      id: randomUUID(), job_id: jobId, cabin_id: cabinId, kind, actor,
      payload: JSON.stringify(payload ?? {}), created_at: now(),
    }
    this.deps.cabin.appendEvent(row)
    return row
  }

  /** C2 派发：task → 真实 Octopus 任务 + 作者主线程 + 首回合 wake（复用现有
   *  authoring/launch/执行生命周期，舱不持有执行逻辑）。workflow/subagent →
   *  仅账本登记（ref 由调用方提供，传输层各自异构通道）。 */
  dispatch(cabinId: string, input: {
    kind: CabinJobKind
    title: string
    prompt?: string | null
    ref_id?: string | null
    session_id?: string | null
    mandate?: CabinMandate | null
    /** design 25 §6.1：汐音编译的意图。可选 —— 没有就退回「只有原文」。 */
    brief?: CabinBriefInput | NormalizedBrief | null
    /** 当前 chat 本轮使用的模型上下文（调用时传入，不落库）。 */
    modelContext?: TurnModelContext
  }): CabinJobRow {
    const cabin = this.mustCabin(cabinId)
    this.deps.onActivity?.(cabinId)
    let refId = input.ref_id ?? null
    let sessionId = input.session_id ?? null

    if (input.kind === "task" && !refId) {
      const repos = readCabinConfig(cabin.path).repos.map((r) => r.name).filter(Boolean)
      // 作者会话先建、任务带 source_chat_session_id 建（与「新建任务」同序）：
      // createTask 会把会话 scope/workspace/cwd 一并绑到任务自己的 workspace。
      //
      // 2026-11-16（design 23 §4）：**不再复用舱 workspace**。one-workspace model
      // 的 task home = `<workspace>/.task`，复用舱 ws 会让同舱所有任务共用一个
      // home（context.md / manifest.json / .scratch 互相覆盖）。让 createTask 建
      // 任务自己的 shell，worktree 也落在它自己的 projects/ 下。
      const session = getSessionService().createSession({
        cwd: cabin.path,
        cabin_id: cabinId,
        ...(input.modelContext?.provider ? { provider: input.modelContext.provider } : {}),
      })
      const task = this.deps.tasksService.createTask({
        name: input.title,
        repo_group: cabin.org ?? undefined,
        cabin_id: cabinId,
        task_spec: { format: "v4" },
        preset: { org: cabin.org ?? undefined, projects: repos },
        source_chat_session_id: session.id,
      })
      refId = task.id
      this.deps.agentSessionDAO.updateSession(session.id, {
        cabin_id: cabinId,
        title: `${input.title} · 任务主线程`,
        scope_id: task.id,
        ...(task.workspace_id ? { workspace_id: task.workspace_id } : {}),
      })
      sessionId = session.id
    }

    // 2026-11-27 用户：会话只有一本账 —— 用户自开会话是 cabin_delegations
    // （origin=user），不再登记成 cabin_jobs.kind=chat。

    const row: CabinJobRow = {
      id: randomUUID(), cabin_id: cabinId, kind: input.kind,
      ref_id: refId, session_id: sessionId,
      title: input.title,
      mandate: input.mandate ? JSON.stringify(input.mandate) : null,
      prompt: input.prompt ?? null,
      created_at: now(), ended_at: null,
    }
    this.deps.cabin.insertJob(row)
    this.appendEvent(row.id, cabinId, "dispatch", "orchestrator", {
      title: row.title, mandate: input.mandate ?? null, ref_id: refId,
    })

    if (input.kind === "task" && sessionId) {
      const strength = input.mandate?.strength ?? "explicit"
      // 2026-11-16（design 23 §1）：派发授权 ≠ 规格免确认。explicit 只解除
      // 「建任务 / 开工作树 / 花 token」，澄清与拆分确认仍归用户；clarify=auto
      // 才是用户原话「你看着办 / 直接做」的授权。
      const clarify = input.mandate?.clarify ?? "ask"
      const brief = normalizeBrief(input.brief ?? null)
      // design 25 §6.1：wake 消息两段式 —— 意图（汐音编译，可执行）+ 原文（逐字，权威）。
      // 原文永远不会被 brief 替换（I4）；brief 只是「更明确」，不是「更权威」。
      const message = formatDispatchMessage({
        title: input.title,
        mandateStrength: strength,
        clarify,
        brief,
        original: input.prompt?.trim() || input.title,
        rules: [
          strength === "explicit"
            ? "授权边界：舱调度者已代表用户授权建任务、开工作树、消耗 token；但不等于规格免确认 —— 影响验收物 / 范围 / 优先级 / 风险的歧义仍要问人。"
            : "授权为 inferred：规格完成后先出确认卡，等人放行再执行。",
          clarify === "ask"
            ? "先澄清：读 .cabin/requirements.md 与任务 home 的 context.md，用 AskUserQuestion 一次一问（建议 ≤5 轮），只问影响验收 / 范围 / 优先级的问题；多 phase 拆分卡必须由用户批准。需要人拍板的节点（拆分批准 / 每 phase 绑定确认）也用 AskUserQuestion 一次一问提出（摘要 + 选项）—— 它会被投到舱主会话，用户可能不切对话就答；完整卡仍写任务线程。澄清完写 phases + 各 phase spec/票 + runbook；" +
              (strength === "explicit"
                ? "拆分批准后按 explicit 授权直接 launch_task 开跑（不再等人工点卡）。"
                : "然后 propose_launch 出卡，等人放行。")
            : "clarify=auto：用户已说「看着办」——无实质歧义时可直接按 v4 完成规格" +
              (strength === "explicit" ? "并入列执行。" : "并出 propose_launch 卡。") +
              "有歧义仍先问人。",
          "执行隔离：worktree 从任务自己的 workspace 切出；回报/attention 会汇聚到舱主对话（单线程收件箱）。",
          "跨会话提问纪律：调用 AskUserQuestion 前，正文最后两行写「决策：<要定什么>」与「建议：<选项> · <理由>」；每个 option.description 写选它会发生什么。",
        ].join("\n"),
      })
      if (brief) {
        this.appendEvent(row.id, cabinId, "brief", "orchestrator", {
          brief, autonomy: brief.autonomy, goal: brief.goal,
        })
      }
      void this.wakeSessionPublic(sessionId, cabin.org ?? "", message, input.modelContext)
    }
    return row
  }

  /** 公开 wake 通道：决策 / 委派服务复用同一条内部 agent chat 通道。 */
  async wakeSessionPublic(
    sessionId: string,
    org: string,
    message: string,
    modelContext?: TurnModelContext,
  ): Promise<void> {
    return this.wakeSession(sessionId, org, message, modelContext)
  }

  /** 作业备注 / 范围变更：不授权 steer，只写审计时间线（作战详情「对接」可见）。
   *  默认只留痕；notify=true 才唤醒对应会话转达 —— 避免对空闲任务产生意外回合。 */
  note(cabinId: string, jobId: string, text: string, opts: {
    actor?: "orchestrator" | "human"
    notify?: boolean
    modelContext?: TurnModelContext
  } = {}): CabinJobEventRow {
    this.mustCabin(cabinId)
    const job = this.mustJob(cabinId, jobId)
    this.deps.onActivity?.(cabinId)
    const event = this.appendEvent(jobId, cabinId, "note", opts.actor ?? "orchestrator", { summary: text })
    if (opts.notify && job.kind !== "subagent" && job.session_id) {
      void this.wakeSession(
        job.session_id,
        this.mustCabin(cabinId).org ?? "",
        `[舱备注 · 不授权] ${text}`,
        opts.modelContext,
      )
    }
    return event
  }

  /** D6 resume：task 草稿 → 入列并触发 / ready → 触发 / 运行中暂停 → 恢复；
   *  其余只留痕 + wake。动作结果（action / from_status / to_status）写进 resume
   *  事件；失败也落痕并原样抛出 —— 不允许「事件说恢复了，任务其实没动」。 */
  async resume(cabinId: string, jobId: string, modelContext?: TurnModelContext): Promise<CabinJobEventRow> {
    this.mustCabin(cabinId)
    const job = this.mustJob(cabinId, jobId)
    let action = "notify"
    let fromStatus: string | null = null
    let toStatus: string | null = null

    if (job.kind === "task" && job.ref_id) {
      const task = this.deps.taskDAO.getById(job.ref_id)
      if (task) {
        fromStatus = task.status
        try {
          if (task.status === "draft") {
            // v4：raw draft 先过 ready gate（入列），再触发；缺项会抛 409。
            this.deps.tasksService.readyTask(task.id)
            await this.deps.tasksService.triggerTask(task.id)
            action = "enqueue+trigger"
          } else if (task.status === "ready") {
            await this.deps.tasksService.triggerTask(task.id)
            action = "trigger"
          } else if (task.status === "running" || task.status === "paused") {
            await this.deps.tasksService.resumeTask(task.id)
            action = "resume"
          } else {
            action = "noop"
          }
          toStatus = this.deps.taskDAO.getById(job.ref_id)?.status ?? null
        } catch (err) {
          this.appendEvent(jobId, cabinId, "resume", "orchestrator", {
            ref_id: job.ref_id, action: "error", from_status: fromStatus,
            error: err instanceof Error ? err.message : String(err),
            missing: (err as { missing?: unknown }).missing ?? null,
            detail: (err as { detail?: unknown }).detail ?? null,
          })
          throw err
        }
      }
    }

    const event = this.appendEvent(jobId, cabinId, "resume", "orchestrator", {
      ref_id: job.ref_id, action, from_status: fromStatus, to_status: toStatus,
    })
    if (action !== "noop" && job.kind !== "subagent" && job.session_id) {
      void this.wakeSession(
        job.session_id,
        this.mustCabin(cabinId).org ?? "",
        "[舱恢复] 阻塞解除后自主恢复推进；完成后回报舱主对话。",
        modelContext,
      )
    }
    return event
  }

  /** G2 inbound hook（bridge 调用）：doer 高信号 → 审计事件。job 缺失时自动
   *  登记（UI 直建任务带 cabin_id 但未经 dispatch 的路径）。wake/卡路由由
   *  bridge 的舱主会话覆写负责，这里只留痕。 */
  recordTaskSignal(taskId: string, status: string, summary: string): void {
    const task = this.deps.taskDAO.getById(taskId)
    if (!task?.cabin_id) return
    const kind: CabinJobEventKind | null =
      status === "awaiting_review" ? "attention"
        : status === "done" ? "report"
          : status === "failed" || status === "aborted" ? "handback"
            : null
    if (!kind) return
    const cabinId = task.cabin_id
    this.deps.onActivity?.(cabinId)
    let job = this.deps.cabin.findJobByRef(cabinId, taskId)
    if (!job) {
      job = {
        id: randomUUID(), cabin_id: cabinId, kind: "task", ref_id: taskId,
        session_id: task.source_chat_session_id ?? null,
        title: task.name, mandate: JSON.stringify({ strength: "inferred", scope: "task", basis: "auto-register" }),
        prompt: null, created_at: now(), ended_at: null,
      }
      this.deps.cabin.insertJob(job)
      this.appendEvent(job.id, cabinId, "dispatch", "system", { title: job.title, auto: true })
    }
    this.appendEvent(job.id, cabinId, kind, "doer", { status, summary })
    if (status === "done" || status === "failed" || status === "aborted") {
      this.deps.cabin.endJob(job.id, now())
      try { this.subjectEndHook?.(cabinId, taskId) } catch { /* 收口失败不影响状态 */ }
    }
  }

  /** 与 bridge.wake 同一内部通道（Bearer agent chat endpoint）。 */
  private async wakeSession(
    sessionId: string,
    org: string,
    message: string,
    modelContext?: TurnModelContext,
  ): Promise<void> {
    if (process.env.OCTOPUS_CHAT_AUTO_WAKE === "0") return
    const port = process.env.PORT ?? "3001"
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/agent/sessions/${sessionId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer agent", "X-Octopus-Org": org },
        body: JSON.stringify({ message, wake: true, ...turnModelBody(modelContext) }),
      })
      if (response.ok && response.body) {
        const reader = response.body.getReader()
        while (true) {
          const { done } = await reader.read()
          if (done) break
        }
      }
    } catch (err) {
      if (process.env.NODE_ENV !== "test") {
        console.warn(`[CabinComm] wake failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
}
