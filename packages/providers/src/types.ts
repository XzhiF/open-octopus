import type { LLMCallRecord } from './llm-call-tracker'
import type { EffortLevel } from '@octopus/shared'
// TokenUsage / ModelUsage / TokenUsageDelta 全站规范形状定义在 @octopus/shared（C1 口径统一）。
// provider 的职责：在 SDK seam 把 snake_case 原始事件转成规范形状，其余各层不再换形。
import type { TokenUsage, ModelUsage, TokenUsageDelta } from '@octopus/shared'

export interface SystemPromptPreset {
  type: 'preset'
  preset: 'claude_code'
  append?: string
}

export type SystemPromptInput = string | SystemPromptPreset

export interface OctopusAgentDef {
  description: string
  prompt: string
  tools?: string[]
  model?: string
  skills?: string[]
  maxTurns?: number
  background?: boolean
  effort?: EffortLevel
  /**
   * 子代理是否有写权（write / edit / bash）。
   *
   * 2026-12-08 P1：分身的 consult 工具集一直是只读的（Read/Grep/Glob），
   * 所以「共享主 cwd」今天是安全的；但 workspace / task-doer 这类岗位
   * 一旦被授予写工具，共享 cwd 就会污染主仓、并行时互相踩文件。
   * 显式声明 writable 的分身会被强制隔离到独立 git worktree 里跑，
   * 产出以 patch 形式回传，不自动合入。
   */
  writable?: boolean
}

export interface ProviderPolicy {
  allowedEngines?: string[]
  maxConcurrentSessions?: number
  budgetLimitUsd?: number
}

export interface SendQueryOptions {
  model?: string
  systemPrompt?: SystemPromptInput
  abortSignal?: AbortSignal
  /**
   * Deadline for the SDK to produce its first stream event. When it elapses the
   * query is aborted and an `IDLE_TIMEOUT` error chunk is yielded instead of
   * hanging the turn forever. Default 90s (see idle-watchdog.ts).
   */
  firstEventTimeoutMs?: number
  /**
   * Max silence between two SDK events once the stream is live. Default 300s.
   * Same recovery path as `firstEventTimeoutMs`.
   */
  streamIdleTimeoutMs?: number
  /**
   * Run the query in SDK **streaming input mode** so a stop can use
   * `Query.interrupt()` instead of a hard `abortController.abort()`.
   *
   * Why it matters (2026-10-31, verified against the real SDK): a hard abort
   * kills the CLI subprocess and the iterator throws — NO `result` message is
   * emitted, so the turn's token usage is unrecoverable. A clean interrupt
   * still yields the interrupted turn's `SDKResultMessage` (subtype
   * `error_during_execution`) whose `usage`/`modelUsage` carry the real totals
   * for every model call completed so far (the in-flight call itself is not
   * billable-measurable and reports zero).
   *
   * Off by default: non-chat callers (engine nodes, compression, scheduler)
   * keep the existing single-message behavior.
   */
  interruptible?: boolean
  /**
   * 首轮结束时若仍有后台任务（Bash `run_in_background` 等），不关闭 query，
   * 继续消费 —— SDK 会在后台任务结束时自动唤醒模型跑第二轮。只有长期在线的
   * chat 会话该打开；workflow / engine / clone 仍按首轮 result 收轮。
   */
  awaitBackgroundTasks?: boolean
  /** 等后台任务时的看门狗预算（默认 60min）；普通流的 300s 会误杀长构建。 */
  backgroundWaitTimeoutMs?: number
  /**
   * 前台工具执行时（Bash / git push / 构建）的默认静默预算，默认 15min。
   * 工具自报 timeout 时改用「timeout + 60s」；两者都不超过 1h。
   * 模型在工具执行期间本就没有事件，300s 会把它误判成死流（2026-12-14）。
   */
  toolWaitTimeoutMs?: number
  /**
   * 流式输入模式的「追加输入」通道（2026-11-23 用户 #8）：
   * 首条消息送出后输入流保持打开，宿主可再 push 用户消息 —— SDK 把每条当
   * 新的一轮处理，后台任务跑完的唤醒轮照常到达（真机 SDK 0.3.318 实测）。
   * 只在 `interruptible` 下有值；非流式调用回调一个恒 false 的 push。
   *
   * 返回 false = 通道已关闭（本轮正在收尾 / 已 abort），调用方应回退到
   * 普通的新回合路径。
   */
  onInputChannel?: (push: (text: string, uuid?: string) => boolean) => void
  /**
   * 本轮首条用户消息的 SDK uuid（回溯 checkpoints）。宿主直接把本地 messages.id
   * 传下来，transcript 里就能按它定位回溯点（forkSession upToMessageId）。
   */
  messageUuid?: string
  /**
   * 后台作业运行时控制（2026-11-24 用户 #1）：`get_task_output` / `stopTask`。
   * 查询建立时回调一次；宿主持有到本轮结束（续轮会重新回调，以最新一次为准）。
   */
  onBackgroundControl?: (control: BackgroundTaskControl) => void
  /** Free-form tag (usually the workflow node id) echoed into [exec-timing]
   *  logs when OCTOPUS_EXEC_TIMING=1. No behavioral effect. */
  timingTag?: string
  /** USD budget cap — SDK enforces it via `error_max_budget_usd` terminal result. */
  maxBudgetUsd?: number
  /** Hard cap on assistant API round-trips — SDK enforces it via `error_max_turns`. */
  maxTurns?: number
  env?: Record<string, string>
  /**
   * 自动压缩点（Composer，仅 Pi）：模型窗口百分比 20–80。provider 换算成
   * compaction.modelOverrides[provider/id].reserveTokens = 窗口 − 压缩点。
   * 缺省 = 不覆盖（用 pi 默认余量）。
   */
  autoCompactPercent?: number
  agent?: string
  skills?: string[]
  tools?: string[]
  agents?: Record<string, OctopusAgentDef>
  /**
   * 同会话同时跑的子代理上限（pi 侧 `Task` 工具的并发闸门）。默认 3。
   * 只读子代理很便宜，但每个都是一次真实 LLM 调用 —— 无限并发会打爆网关限流。
   */
  subagentConcurrency?: number
  /**
   * 任意子代理名的**运行时解析器**。
   *
   * 为什么需要它：`agents` map 只含「本会话 roster」（为了 KV cache 不被打碎，
   * roster 在第 0 轮就固定了）。但分身是**动态的** —— 用户随时可以新建一个，
   * 或者 `@新分身` 点名一个还没进 roster 的。如果把可用名单写死进工具的 enum，
   * 新建的分身就永远叫不动。所以 `Task` 接受任意名字，命中不在 map 里时
   * 由这个回调去文件系统现场解析。返回 null = 确实不存在。
   */
  resolveAgent?: (name: string) => OctopusAgentDef | null | Promise<OctopusAgentDef | null>
  /** In-process MCP servers (e.g. octopus workflow control tools). */
  mcpServers?: Record<string, unknown>
  plugins?: Array<{ type: 'local'; path: string }>
  disablePlugins?: string[]
  disallowedTools?: string[]
  effort?: EffortLevel
  /**
   * When true, AskUserQuestion tool calls are intercepted via canUseTool callback.
   * The deny message tells the model the question was forwarded to the web UI,
   * preventing the SDK's hardcoded "Error: Answer questions?" tool result.
   */
  interactionSession?: boolean

  /**
   * Optional callback invoked before each tool call executes.
   * Used by the Tool Interceptor (harness) to block dangerous bash commands.
   *
   * Return `{ allow: false, reason: string }` to block the tool call.
   * Return `{ allow: true }` or `undefined` to allow it.
   */
  onBeforeToolCall?: (toolName: string, input: unknown) => Promise<{ allow: boolean; reason?: string } | undefined>
  varsUpdate?: boolean
  customProviders?: Record<string, {
    base_url: string
    api?: string
    env_key?: string
    models: Array<{
      id: string
      name?: string
      context_window?: number
      max_tokens?: number
      reasoning?: boolean
      cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
    }>
  }>
}

/**
 * SDK hard-fuse terminal reasons, derived from the result subtype:
 * `error_max_turns` → 'max_turns', `error_max_budget_usd` → 'max_budget_usd'.
 * (The SDK's raw `terminal_reason` uses 'budget_exhausted' for the budget case —
 * we normalize to the feature vocabulary consumed by the engine runner.)
 */
export type GoalTerminalReason = 'max_turns' | 'max_budget_usd'

/**
 * Convergence evidence from the SDK's `/goal` Stop hook (SDKActiveGoalMessage,
 * a TOP-LEVEL StdoutMessage type). `condition` is null when the goal was
 * cleared (evaluator reported met); otherwise carries the condition text,
 * per-iteration count and the evaluator's last reason.
 */
export interface ActiveGoalChunk {
  type: 'active_goal'
  condition: string | null
  iterations: number
  last_reason?: string
  set_at?: number
}

/**
 * 会话里正在跑的后台任务（SDK `system:background_tasks_changed` / `task_started`）。
 * `description` 就是用户在「后台运行中」里该看到的「在跑什么」。
 */
export interface BackgroundTaskInfo {
  id: string
  description: string
  taskType?: string
  /** SDK run_id（同一 task 恢复后会换新 run）。历史行据此区分新一轮。 */
  runId?: string
}

/** `get_task_output` 的应答：命令写出的最后 ≤8 KiB（SDK 口径，含转义序列）。 */
export interface BackgroundTaskOutput {
  output: string
  total_bytes: number
  truncated: boolean
}

/**
 * 后台作业的运行时控制（2026-11-24 用户 #1 · 活动日志）。
 *
 * 只有正在消费同一条 SDK query 的宿主拿得到：输出尾读取走 `get_task_output`
 * 控制请求，单作业停止走 `stopTask`（不打断当前模型轮）。回合结束后对象失效。
 */
export interface BackgroundTaskControl {
  getTaskOutput(taskId: string): Promise<BackgroundTaskOutput>
  stopTask(taskId: string): Promise<void>
}

/** 后台作业结束（`task_notification` 边沿，非子代理任务）。 */
export interface BackgroundTaskEnded {
  id: string
  runId?: string
  status: 'completed' | 'failed' | 'stopped'
  /** 结束时 CLI 给的摘要（Bash 通常是最后几行 / 退出信息）。 */
  summary?: string
  /** CLI 侧输出文件路径；宿主可留档，但文件可能随会话清理消失。 */
  outputFile?: string
}

/**
 * 子代理（SDK Task/Agent 工具）的一条操作日志块 —— 与 chat 的
 * tool_call / tool_result 同形，宿主据此渲染「像 chat 一样」的嵌套时间线。
 */
export interface SubagentLogBlock {
  kind: 'text' | 'thinking' | 'tool_use' | 'tool_result'
  text?: string
  toolName?: string
  toolUseId?: string
  input?: unknown
  content?: string
  isError?: boolean
}

/**
 * 子代理生命周期事件（2026-11-04 作业坞）。
 *
 * 数据源（真机 SDK 0.3.235 验证）：
 * - `started`   ← `system:task_started`（`task_type: local_agent`），带主 Agent 的完整指令 prompt；
 * - `progress`  ← `system:task_progress`（当前工具 / 步数 / 时长）；
 * - `log`       ← `assistant`/`user` 消息（`parent_tool_use_id` 指向主 Agent 的 Agent 调用）；
 * - `completed` ← `system:task_updated` / `system:task_notification`，带最终汇报 summary。
 *
 * 注意：子代理消息没有 `stream_event` 增量流（真机验证），是整条消息到达。
 */
/**
 * 子代理 token 用量。—— 与 MoA 专家（`pi/moa/artifacts.ts` 的 `UsageSum`，
 * 现已 alias 到这里）同一个形状，因为两边写的是同一批 `subagent_runs` token 列。
 */
export interface SubagentUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface SubagentEvent {
  /** SDK task_id，同时也是 `agent-<agentId>.jsonl` 的 agentId。 */
  id: string
  /** 主 Agent 那次 Agent 调用的 tool_use id。 */
  parentToolUseId?: string
  agentType?: string
  description?: string
  /** 主 Agent 给子 Agent 的指令（task_started.prompt）。 */
  prompt?: string
  phase: 'started' | 'progress' | 'log' | 'completed'
  status?: 'running' | 'completed' | 'failed' | 'killed'
  lastToolName?: string
  /** 最终汇报（task_notification.summary）。 */
  summary?: string
  model?: string
  /** SDK 自己报的步数 / 时长。部分代理端点 total_tokens 恒 0，token 另从 transcript 汇总。 */
  toolUses?: number
  durationMs?: number
  blocks?: SubagentLogBlock[]
  /** 产物（绝对路径 + bytes）。目前只有 MoA 专家会带；原生子代理留空。 */
  artifacts?: Array<{ path: string; bytes?: number }>
  /** SDK 会话 id —— 宿主据此读取 `subagents/agent-<id>.jsonl` 补全 token。 */
  sdkSessionId?: string
  /** 子代理实际工作目录。写了 worktree 隔离时是隔离目录，否则等于父 cwd。 */
  cwd?: string
  /** 隔离模式下捕获到的改动摘要（`git diff --stat` 一行式）。 */
  diffStat?: string
  /** 隔离模式下完整 patch 的绝对路径（不自动合入，供人审查）。 */
  patchPath?: string
  /**
   * 子代理自身的 token 用量。2026-12-08 P2：以前这个字段不存在，pi 侧子代理
   * 的 token 完全不进账（`sdk_session_id` 为 null → `refreshUsage` 直接 return，
   * 作业坞那行永远 0）。现在在 `completed` 上直接带真实值。
   */
  usage?: SubagentUsage
}

// message_delta 的 per-turn 实测用量与 SSE delta 均使用 shared 的 TokenUsageDelta，
// providers 不再本地定义任何 token 形状（C1 · D3 不留 alias）。

export type MessageChunk =
  | { type: 'message_start'; messageId: string }
  | { type: 'message_delta'; stopReason: string; outputTokens?: number; usage?: TokenUsageDelta; messageId: string }
  | { type: 'message_stop'; messageId: string }
  | { type: 'text_delta'; content: string; messageId: string }
  | { type: 'text_done'; messageId: string }
  | { type: 'thinking_start'; messageId: string }
  | { type: 'thinking'; content: string; messageId: string }
  | { type: 'thinking_done'; messageId: string; thinkingDuration?: string }
  | { type: 'tool_call_start'; toolCallId: string; toolName: string; messageId: string }
  | { type: 'tool_call'; toolCallId: string; toolName: string; toolInput: unknown; messageId: string }
  | { type: 'tool_progress'; toolCallId: string; elapsedSeconds: number }
  | { type: 'tool_result'; toolCallId: string; toolName: string; content: string; isError?: boolean; toolDuration?: string }
  | { type: 'tool_summary'; summary: string; toolCallIds: string[] }
  | { type: 'ask_user_question'; toolCallId: string; questions: unknown }
  | { type: 'complete_interaction'; toolCallId: string; summary: string; vars_update?: Record<string, any> }
  | { type: 'local_command_output'; content: string }
  /** Slash commands the CLI advertises for this session (`system:init`). The
   *  headless command set depends on discovered skills/plugins, so it is only
   *  knowable at runtime — hosts should replace their cached list with this. */
  | { type: 'slash_commands'; commands: string[] }
  /** Full SDK `system:init` snapshot (what the CLI actually loaded). The host
   *  keeps it for the debug inspector: tools / MCP status / skills / plugins /
   *  permission mode are otherwise invisible after the turn. */
  | { type: 'system_init'; data: SystemInitData }
  /** `/clear`: the CLI reset its conversation. Only the provider transcript
   *  is gone — host-side history (DB/messages) is the host's own. */
  | { type: 'conversation_reset' }
  /** Context compaction (manual `/compact` or SDK auto-compaction): the
   *  provider transcript was REWRITTEN into a summary. One-shot context the
   *  host sent earlier (role card, task playbook) may be summarized away, so
   *  hosts re-deliver it on the next turn. */
  | { type: 'compaction'; trigger: 'manual' | 'auto'; preTokens?: number; postTokens?: number; droppedTokens?: number; durationMs?: number
      /** Composer 设的压缩点（token）；Pi 由 provider 按窗口百分比换算后带上。 */
      point?: number
      /** 本次摘要调用自身的用量（Pi 的 CompactionResult.usage）；宿主按价表现算回执费用。 */
      usage?: TokenUsage }
  | {
      type: 'status'
      status: 'compacting' | 'requesting' | null
      varsUpdate?: Record<string, unknown>
      /** Provider-level auto-retry (pi agent retry) in backoff: hosts render a
       *  "retrying N/M in Xs" line instead of a silent turn (2026-12-14). */
      retry?: { attempt: number; maxAttempts: number; delayMs: number; errorMessage?: string }
    }
  /** 后台任务集合变化（电平信号，REPLACE 语义）：空数组 = 已无后台任务。 */
  | { type: 'background_tasks'; tasks: BackgroundTaskInfo[] }
  /** 单个后台作业结束（`task_notification`）：最终状态 / 摘要 / 输出文件。 */
  | { type: 'background_task_ended'; task: BackgroundTaskEnded }
  /** 子代理生命周期 / 操作日志（作业坞「子代理」入口的数据源）。 */
  | { type: 'subagent'; event: SubagentEvent }
  | { type: 'context_usage'; data: ContextUsageData }
  | {
      type: 'result'
      content?: string
      sessionId?: string
      usage?: TokenUsage
      costUsd?: number
      numTurns?: number
      modelUsages?: ModelUsage[]
      /** true = `modelUsages` 是**跨 turn 的会话累计**（不是本轮增量）。
       *  Claude SDK 的 result.modelUsage 就是这个语义（「read the latest result
       *  rather than summing across results」）；落账方必须按持久化基线取增量，
       *  直接把每轮快照相加会把整段会话重复记 N 遍。Pi 等 provider 缺省 = 本轮。 */
      modelUsagesCumulative?: boolean
    }
  | {
      type: 'error'
      code: string
      message: string
      numTurns?: number
      costUsd?: number
      sessionId?: string
      /** Goal-fuse vocabulary consumed by the engine (max_turns / max_budget_usd). */
      terminalReason?: GoalTerminalReason
      /** Raw SDK `terminal_reason` (e.g. 'aborted_tools', 'completed') — used by
       *  the ledger to label interrupted calls. */
      sdkTerminalReason?: string
      /** Result-level totals. Non-success results still carry real usage when the
       *  turn is interrupted after completed model calls — never drop them. */
      usage?: TokenUsage
      modelUsages?: ModelUsage[]
      /** 同 result：true = `modelUsages` 为跨 turn 的会话累计（Claude SDK）。 */
      modelUsagesCumulative?: boolean
    }
  | ActiveGoalChunk

/** Context window usage breakdown — sourced from Claude Agent SDK's
 *  `Query.getContextUsage()`. Mirrors `SDKControlGetContextUsageResponse`.
 *  Emitted as a `context_usage` MessageChunk after `message_start`. */
export interface ContextUsageData {
  categories: { name: string; tokens: number; color: string; isDeferred?: boolean }[]
  totalTokens: number
  maxTokens: number
  rawMaxTokens: number
  percentage: number
  model: string
  memoryFiles?: { path: string; type: string; tokens: number }[]
  mcpTools?: { name: string; serverName: string; tokens: number; isLoaded?: boolean }[]
  systemPromptSections?: { name: string; tokens: number }[]
  systemTools?: { name: string; tokens: number }[]
  agents?: { agentType: string; source: string; tokens: number }[]
  slashCommands?: { totalCommands: number; includedCommands: number; tokens: number }
  /** true = at least part of this payload was reconstructed (e.g. Pi's
   *  chars/4 estimate) rather than reported exactly by the provider. UI renders
   *  it as `~N%` with an "estimated" note. */
  estimated?: boolean
}

/** Normalized SDK `system:init` payload. Field names mirror the SDK's snake_case
 *  event; unknown fields are intentionally not carried. */
export interface SystemInitData {
  claudeCodeVersion?: string
  model?: string
  cwd?: string
  permissionMode?: string
  outputStyle?: string
  apiKeySource?: string
  effort?: string | null
  tools: string[]
  mcpServers: { name: string; status: string }[]
  agents: string[]
  skills: string[]
  plugins: { name: string; path: string; version?: string }[]
  slashCommands: string[]
  capabilities?: string[]
  betas?: string[]
  /**
   * Pi only: the full system prompt the provider will send this turn
   * (Octopus identity + host append + pi's own <skills>/<cwd> sections).
   * Claude never reports its preset text. Used by the dock debug inspector —
   * hosts may ignore it.
   */
  systemPrompt?: string
}

export interface IAgentProvider {
  sendQuery(
    prompt: string,
    cwd: string,
    resumeSessionId?: string,
    options?: SendQueryOptions
  ): AsyncGenerator<MessageChunk>
  getType(): string
  /** 在 provider transcript 里把会话 fork 到某条消息（含）为止，返回新 session id。 */
  forkProviderSessionAt?(sessionId: string, cwd: string, upToMessageId: string): Promise<{ sessionId: string }>
  getLLMCalls?(): LLMCallRecord[]
  testConnectivity?(model?: string): Promise<{ success: boolean; latency?: number; error?: string }>
}