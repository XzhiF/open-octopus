/**
 * pi 侧的子代理入口 —— 与 Claude Agent SDK 同形的 **单个 `Task` 工具**。
 *
 * ## 形态（2026-12-08 P0）
 *
 * 旧形态：`options.agents` 里每个分身生成一个工具 `delegate_to_<name>`。
 *   10 个分身 = 10 个常驻工具（约 800 token/轮），而且工具名不在模型的先验里 ——
 *   真机统计下来生产子代理调用 **0 次**（只有测试用的假 agent 被叫过）。
 *
 * 现形态：1 个 `Task(description, prompt, subagent_type)`，分身是 enum 的一个取值。
 *   claude 侧本来就是 `Task` + subagent_type（`claude/provider.ts` 把 agents 直传 SDK），
 *   两个 provider 终于同形同参。
 *
 * ## 运行时（保留 2026-12-08 上午那次 P0 改造的全部成果）
 *
 *   - 通过 `createSubagentObserver` 把子会话事件映射成与 claude 同形的
 *     `SubagentEvent`，经 `emit` 推给 provider（→ `bridge.pushChunk`）；
 *   - 超时 / 中断都走 `session.abort()`，并且用 Promise.race 保证一定会 settle；
 *   - 失败路径也发 `completed(status=failed)`，作业坞能看到为什么挂；
 *   - 事件 id 用主 Agent 的 `toolCallId`（幂等），重放不会产生第二行。
 *
 * ## 写隔离（2026-12-08 P1）
 *
 * 声明了 `writable` 的子代理会跑在独立 git worktree 里（见 `subagent-worktree.ts`），
 * 产出以 patch 形式回传、不自动合入。只读子代理仍共享父 cwd —— 建 worktree 有成本，
 * 而只读工具改不了文件。
 *
 * ## 并发
 *
 * pi-agent-core 的 agent-loop 默认并行执行同一轮的多个 tool call
 * （`executeToolCallsParallel` → `Promise.all`），所以「一次派 3 个 Task」天然并行，
 * 不需要在工具层再拆 `tasks[]` 数组。这里只加一道**并发闸门**：
 * 同会话同时跑的子代理不超过 `maxConcurrency`（默认 3），多出来的排队。
 */

import type { OctopusAgentDef, SubagentEvent, SubagentUsage } from '../../types'
import type { SubagentEmit } from '../subagent-events'

export interface SubAgentRunOptions {
  /** 当前深度（不传则按 `chain.length` 推算）。 */
  depth?: number
  /** 祖先 agent 链（诊断用：`scout → planner → worker`）。 */
  chain?: string[]
  /** 嵌套上限，默认 1（子代理内部不能再派子代理）。 */
  maxDepth?: number
  /** 单次委派的最长墙钟时间，默认 10 分钟。 */
  timeoutMs?: number
  /**
   * 单次委派的步数上限（每轮模型调用算一步），默认 60。
   *
   * pi-agent-core 的 agent-loop 是 `while (true)`，SDK 侧没有上限。子代理
   * 「找不到文件→换路径重试」时能跑几百步不停（实测 400 步 / 4 分钟），
   * 所以这个闸必须在工具层加。
   */
  maxSteps?: number
  /** 子代理过程事件出口。不传 = 黑盒行为（只返回最终文本）。 */
  emit?: SubagentEmit
  /** 写型子代理的隔离策略。`auto`（默认）= writable 就隔离；`off` = 一律共享父 cwd。 */
  isolation?: 'auto' | 'off'
  /** 隔离失败时的处理。`fail`（默认）宁可报错也不静默降级；`shared` 退回父 cwd。 */
  onIsolationError?: 'fail' | 'shared'
  /**
   * 单次覆盖模型 —— 与 Claude `AgentInput.model` 同义。
   * 不传就用 agent def 的（再往下看 provider 默认）。典型用法：用便宜模型跑简单调研。
   */
  modelOverride?: string
  /**
   * 单次思考档位覆盖 —— 与 Claude `AgentInput.effort` 同义。
   * 经 `effortToThinkingLevel()`（单一映射源）折成 pi 的 thinkingLevel。
   */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  /**
   * 终局回调 —— 给调用方（`Task.execute` 的 `done`）拿真实状态用。
   * 不从返回文本猜：失败文本长得和正常输出一样像样，猜不准。
   */
  onSettled?: (outcome: { status: 'completed' | 'failed' | 'killed'; text: string }) => void
}

/**
 * 子代理句柄 —— provider 收下来后做「轮末 join + 结果注入」。
 *
 * **派子代理只有异步一种形态，没有「同步」开关。**
 *
 * 理由（2026-12-08 用户定调）：主代理派完子代理后手是空的，让它干等是纯浪费——
 * 它此时唯二有意义的事是「继续干别的」或「就此收尾」，两者都应该由它自己看情况决定，
 * 而不是被一个工具调用挡住。所以 `execute` 恒立即返回，一个 `run_in_background`
 * 开关也不暴露（模型不需要判断该传什么，少一个可错的地方）。
 *
 * 「看情况等」由轮末 join 天然兑现：主代理有事就去做，没事时轮末自然等到结果。
 */
export interface BackgroundSubagentHandle {
  id: string
  agentName: string
  description: string
  startedAt: number
  /** 完成时 resolve；永不 reject（失败也转成 status 返回，免得 join 一侧要 try）。 */
  done: Promise<{ status: 'completed' | 'failed' | 'killed'; output: string; usage?: SubagentUsage }>
  abort: () => void
  /**
   * 已结束标记（由 provider 在 done 落地时置上）。
   *
   * 为什么不直接删表项：join 需要把它取走来注入结果；删了就只能拿到
   * 「还在跑」的那几个，已完成的结果会丢。所以用标记而不是删除。
   */
  settled?: boolean
}

export interface SubAgentToolOptions extends SubAgentRunOptions {
  /** 同会话并发上限，默认 3。 */
  maxConcurrency?: number
  /** 父工作目录（工具被创建时的 cwd）。 */
  cwd: string
  /**
   * 任意子代理名的运行时解析器。命中不在 `agents` 里的名字时（用户新建的分身、
   * `@新分身` 点名的、以及任何未进 roster 的）由它现场去文件系统解析。
   */
  resolveAgent?: (name: string) => OctopusAgentDef | null | Promise<OctopusAgentDef | null>
  /**
   * 登记派出去的子代理。**必需** —— 子代理只有异步一种形态，没有被登记的
   * 任务就等于跑丢了（没人 join、没人注入结果），所以不提供「不传就退化为同步」的后路。
   */
  registerBackground: (handle: BackgroundSubagentHandle) => void
}

export interface SubAgentTool {
  name: string
  description: string
  promptSnippet: string
  parameters: Record<string, any>
  execute: (toolCallId: string, args: any, signal?: any, onUpdate?: any, ctx?: any) => Promise<any>
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000
const DEFAULT_MAX_CONCURRENCY = 3
/**
 * 子代理步数上限（每轮模型调用算一步）。
 *
 * pi-agent-core 的 agent-loop 是 `while (true)`，本身没有上限；正常调研任务
 * 10~30 步，跑满 60 步基本可以断定在循环重试。写型子代理改代码可能更长，
 * 需要时用 `opts.maxSteps` 单独放宽。
 */
const DEFAULT_MAX_STEPS = 60

/**
 * 内置通用子代理 —— 对应 Claude Agent SDK 里 `subagent_type` 留空时的
 * `general-purpose`。用户说「派个子代理去查 X」但没指定具体分身时落在这里，
 * 而不是因为名字对不上被拒绝。
 */
export const GENERAL_PURPOSE_AGENT = 'general-purpose'
const GENERAL_PURPOSE_DEF: OctopusAgentDef = {
  description: '通用子代理（未指定分身时使用）',
  prompt:
    '你是一个通用子代理。独立完成交给你的调研、检索或多步任务，做完给出自包含的结论。\n' +
    '你只能看到这条 prompt，看不到主对话的历史 —— 结论里不要出现「如上所述」「刚才那个」这类指代。\n' +
    '你的工具是只读的（read / grep / glob），需要写文件或执行命令时在结论里说明。',
  tools: ['Read', 'Grep', 'Glob'],
}

function textResult(text: string): any {
  return { content: [{ type: 'text' as const, text }] }
}

/** 极简并发闸门：超过上限就排队，保证同会话同时跑的子代理数量有界。 */
export function createSemaphore(limit: number) {
  let active = 0
  const waiters: Array<() => void> = []
  return {
    async acquire(): Promise<() => void> {
      if (active >= limit) {
        await new Promise<void>((resolve) => waiters.push(resolve))
      }
      active++
      let released = false
      return () => {
        if (released) return
        released = true
        active--
        const next = waiters.shift()
        if (next) next()
      }
    },
    get pending(): number {
      return waiters.length
    },
  }
}

/**
 * 跑一个子会话。`Task` 工具的执行内核（2026-12-08 起不再有 delegate_to_* 外壳）。
 */
export async function runSubAgent(
  toolCallId: string,
  agentName: string,
  def: OctopusAgentDef,
  task: string,
  parentCwd: string,
  opts: SubAgentRunOptions = {},
  signal?: any,
): Promise<any> {
  const maxDepth = opts.maxDepth ?? 1
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const depth = opts.depth ?? opts.chain?.length ?? 0

  if (depth >= maxDepth) {
    const chain = [...(opts.chain ?? []), agentName].join(' → ')
    return textResult(
      `Error: Sub-agent nesting depth exceeded (max=${maxDepth}). ` +
      `Cannot delegate from within a sub-agent (${chain}).`,
    )
  }
  if (signal?.aborted) {
    return textResult(`Error: Task(${agentName}) aborted before start.`)
  }

  const { createOctopusHooks } = await import('./octopus-hooks')
  const { buildSessionEnv } = await import('../security')
  const { createSession, promptSession, disposeSession, abortSession, subscribeEvents } = await import('../pi-sdk-adapter')
  const { resolveModel } = await import('../model-resolver')
  const filteredEnv = buildSessionEnv()

  // Claude SDK 的工具名是 PascalCase（Read/Grep），Pi 侧是小写（read/grep）。
  const piTools = def.tools?.map((t) => t.toLowerCase())

  // 事件 id：优先主 Agent 的 toolCallId（幂等），兜底生成一个。
  const eventId = toolCallId || `subagent-${agentName}-${Date.now()}`

  // ── 写隔离 ──────────────────────────────────────────────────────
  let workdir = parentCwd
  let worktree: Awaited<ReturnType<typeof import('../subagent-worktree').createSubagentWorktree>> | null = null
  const wantsIsolation = (opts.isolation ?? 'auto') === 'auto' && def.writable === true

  if (wantsIsolation) {
    const { createSubagentWorktree, WorktreeError } = await import('../subagent-worktree')
    try {
      worktree = await createSubagentWorktree(parentCwd, agentName, eventId)
      workdir = worktree.path
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = err instanceof WorktreeError ? err.code : 'worktree-add-failed'
      if ((opts.onIsolationError ?? 'fail') === 'fail') {
        opts.emit?.({
          id: eventId,
          parentToolUseId: eventId,
          agentType: agentName,
          description: def.description,
          prompt: task,
          phase: 'completed',
          status: 'failed',
          summary: `写型子代理需要独立 worktree，但隔离失败（${code}）：${message}`,
        })
        return textResult(
          `Error: Task(${agentName}) writes files, so it must run in an isolated git worktree, ` +
          `but isolation failed (${code}): ${message}\n` +
          `Nothing was executed. Clean the working tree / run inside a git repo and retry, ` +
          `or dispatch a read-only sub-agent instead.`,
        )
      }
      workdir = parentCwd
    }
  }

  let result: Awaited<ReturnType<typeof createSession>>
  try {
    result = await createSession({
      cwd: workdir,
      filteredEnv,
      extensions: [createOctopusHooks()],
      systemPrompt: def.prompt,
      skills: def.skills,
      ...(piTools ? { tools: piTools } : {}),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    opts.emit?.({
      id: eventId,
      parentToolUseId: eventId,
      agentType: agentName,
      description: def.description,
      prompt: task,
      ...(def.model ? { model: def.model } : {}),
      ...(worktree ? { cwd: workdir } : {}),
      phase: 'completed',
      status: 'failed',
      summary: `子代理启动失败：${message}`,
    })
    await worktree?.dispose().catch(() => null)
    return textResult(`Sub-agent "${agentName}" failed to start: ${message}`)
  }

  // promptSession 需要 resolved Model 对象（内部调 setModel）。
  // 单次 override 优先于 agent def（与 Claude AgentInput.model 同义）。
  const modelName = opts.modelOverride ?? def.model
  const resolvedModel = modelName ? resolveModel(modelName as any, result.modelRegistry as any) : undefined
  const displayModel = (resolvedModel as any)?.id ?? modelName

  let observer: ReturnType<typeof import('../subagent-events').createSubagentObserver> | undefined
  let stopReason: 'timeout' | 'aborted' | 'max-steps' | null = null
  let rejectStop: ((err: Error) => void) | undefined
  const stopPromise = new Promise<never>((_, reject) => { rejectStop = reject })
  stopPromise.catch(() => { /* raced out normally */ })

  const stop = (reason: 'timeout' | 'aborted' | 'max-steps') => {
    if (stopReason) return
    stopReason = reason
    abortSession(result.session)
    rejectStop?.(new Error(`sub-agent ${reason}`))
  }

  // 步数闸：pi-agent-core 的 agent-loop 是 `while (true)`，**没有步数上限**
  // （agent-loop.js:92）。子代理一旦陷入「读不到文件→换路径重试」的循环，
  // 就会一直跑下去 —— 实测跑过 400 步 / 4 分钟仍未停，token 只在 completed 时
  // 落库，于是作业坞那行永远是 0。超时（10min）能盖住，但 10 分钟内已经烧了很多钱。
  // 这里按 turn 计数（每轮模型调用 = 一步）硬停。

  if (opts.emit) {
    const { createSubagentObserver } = await import('../subagent-events')
    observer = createSubagentObserver(
      result.session,
      {
        id: eventId,
        parentToolUseId: eventId,
        agentType: agentName,
        description: def.description,
        prompt: task,
        ...(displayModel ? { model: displayModel } : {}),
      },
      opts.emit,
    )
  }

  const timer = setTimeout(() => stop('timeout'), timeoutMs)
  const onAbort = () => stop('aborted')
  signal?.addEventListener?.('abort', onAbort)

  // 步数计数与 observer 解耦：没传 emit（无观测面）时也必须能止损。
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS
  let stepCount = 0
  const unsubSteps = subscribeEvents(result.session, (event: any) => {
    if (event?.type !== 'turn_end') return
    stepCount += 1
    if (stepCount >= maxSteps) stop('max-steps')
  })

  const emitCompleted = (status: 'completed' | 'failed' | 'killed', summary: string, extra?: {
    diffStat?: string
    patchPath?: string
    usage?: SubagentUsage
  }) => {
    if (!opts.emit) return
    const stats = observer?.stats()
    opts.emit({
      id: eventId,
      parentToolUseId: eventId,
      agentType: agentName,
      description: def.description,
      prompt: task,
      ...(displayModel ? { model: displayModel } : {}),
      ...(worktree ? { cwd: workdir } : {}),
      ...(extra?.diffStat ? { diffStat: extra.diffStat } : {}),
      ...(extra?.patchPath ? { patchPath: extra.patchPath } : {}),
      ...(extra?.usage ? { usage: extra.usage } : {}),
      phase: 'completed',
      status,
      summary,
      ...(stats ? { toolUses: stats.toolUses, durationMs: stats.durationMs } : {}),
    })
  }

  // 终局状态要能让调用方（execute 的 done）拿到。之前靠解析返回文本猜，
  // 但失败文本长得像正常输出，猜不准 —— 显式回传。
  let outcome: { status: 'completed' | 'failed' | 'killed'; text: string } | null = null

  try {
    const { effortToThinkingLevel } = await import('../effort')
    const thinkingLevel = effortToThinkingLevel(opts.effort)
    await Promise.race([
      promptSession(result.session, task, {
        ...(resolvedModel ? { model: resolvedModel } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      }),
      stopPromise,
    ])
    observer?.flush()
    const messages = (result.session as any).agent?.state?.messages ?? []
    const lastAssistant = messages.filter((m: any) => m.role === 'assistant').pop()
    const textContent = lastAssistant?.content
      ?.filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join('') ?? ''
    const output = textContent || '(sub-agent produced no text output)'

    // 子代理自己的 token —— 与 MoA 专家同一个汇总函数（单源）。
    // 以前这里不算账，作业坞那行永远 0。
    const { sumUsage } = await import('../moa/artifacts')
    const usage = sumUsage(messages)

    // 捕获隔离 worktree 里的改动：产物是 patch，合不合由人决定。
    let diff: Awaited<ReturnType<NonNullable<typeof worktree>['dispose']>> = null
    try {
      diff = worktree ? await worktree.dispose() : null
    } catch {
      diff = null
    }

    const suffix = diff?.patchPath
      ? `\n\n---\nChanges captured in an isolated worktree (NOT applied): ${diff.stat || 'no diff'}\n` +
        `Patch: ${diff.patchPath}`
      : ''

    emitCompleted('completed', output + suffix, {
      usage,
      ...(diff?.stat ? { diffStat: diff.stat } : {}),
      ...(diff?.patchPath ? { patchPath: diff.patchPath } : {}),
    })
    outcome = { status: 'completed', text: output + suffix }
    return textResult(output + suffix)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // 失败路径也要收尾 worktree，否则会留下孤儿目录和分支。
    await worktree?.dispose().catch(() => null)

    if (stopReason === 'timeout') {
      emitCompleted('failed', `子代理超时（${Math.round(timeoutMs / 1000)}s）已中止。`)
      const text = `Sub-agent "${agentName}" timed out after ${Math.round(timeoutMs / 1000)}s and was aborted.`
      outcome = { status: 'failed', text }
      return textResult(text)
    }
    if (stopReason === 'aborted') {
      emitCompleted('killed', '主轮中断，子代理已中止。')
      const text = `Sub-agent "${agentName}" was aborted because the turn was stopped.`
      outcome = { status: 'killed', text }
      return textResult(text)
    }
    if (stopReason === 'max-steps') {
      emitCompleted(
        'failed',
        `子代理跑满 ${maxSteps} 步仍未得出结果，已强制中止（多半是找不到目标文件后在循环重试）。` +
          `请把任务范围说得更具体（具体文件、具体目录名），或换一个有相应工具的分身。`,
      )
      const text =
        `Sub-agent "${agentName}" was stopped after ${maxSteps} steps without finishing. ` +
        `It was most likely looping (re-searching after failing to find what it needed). ` +
        `Retry with a narrower prompt (name the exact file/directory), or use a role whose ` +
        `tools fit the job.`
      outcome = { status: 'failed', text }
      return textResult(text)
    }
    emitCompleted('failed', `子代理执行失败：${message}`)
    const text = `Sub-agent "${agentName}" failed: ${message}`
    outcome = { status: 'failed', text }
    return textResult(text)
  } finally {
    if (outcome) opts.onSettled?.(outcome)
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)
    unsubSteps()
    // 先断事件，再销毁会话 —— 否则 dispose 触发的事件打到已释放的 session。
    observer?.unsubscribe()
    disposeSession(result.session)
  }
}

/**
 * 构造生产用的单入口 `Task` 工具。
 *
 * 参数刻意与 Claude Agent SDK 的 Task 对齐（`description` / `prompt` / `subagent_type`），
 * 这样同一个模型在 claude / pi 两个 provider 下看到的是同一个工具、同一套参数。
 */
export function toTaskTool(
  agents: Record<string, OctopusAgentDef>,
  opts: SubAgentToolOptions,
): SubAgentTool {
  const names = Object.keys(agents)
  const namesLine = names
    .map((n) => `- ${n}: ${agents[n]?.description ?? ''}`.trim())
    .join('\n')

  const semaphore = createSemaphore(opts.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)
  const runOpts: SubAgentRunOptions = {
    maxDepth: opts.maxDepth,
    timeoutMs: opts.timeoutMs,
    maxSteps: opts.maxSteps,
    isolation: opts.isolation,
    onIsolationError: opts.onIsolationError,
  }

  return {
    name: 'Task',
    description:
      'Launch a sub-agent to handle one isolated task and return only its final report.\n' +
      'The sub-agent has its own system prompt, its own tools (usually read-only) and a fresh ' +
      'context — you do NOT see its intermediate steps, only the result. It cannot delegate further.\n' +
      'Emit several Task calls in one message to run them in parallel (max ' +
      `${opts.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY} concurrent).\n\n` +
      'subagent_type picks the role. Omit it (or pass "general-purpose") for a general-purpose ' +
      'sub-agent when no specialised role fits. Any installed clone name is accepted — the list ' +
      'below is just what is currently mounted; if the user names a clone you do not see here, ' +
      'pass that name anyway.\n\n' +
      'Known subagent_type:\n' + (namesLine || '- (none mounted)'),
    promptSnippet: 'Launch a sub-agent (Task)',
    parameters: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'A short (3-5 word) label for the task, shown to the user.',
        },
        prompt: {
          type: 'string',
          description: 'The complete task for the sub-agent. It has no context from this conversation.',
        },
        subagent_type: {
          type: 'string',
          //
          // 刻意**不设 enum**（2026-12-08）：分身是从文件系统动态发现的，用户随时
          // 可以新建一个、也可以 @ 一个还没进本会话 roster 的。把名单写死进 enum
          // 等于把「以后才存在的分身」永久挡在门外。Claude Agent SDK 的
          // `AgentInput.subagent_type` 也是自由 string。
          //
          // 防呆靠运行时：先查 agents，再走 resolveAgent 现查，都不命中时
          // 报错并列出当前已知项。
          description:
            'Which sub-agent role to run. Omit or pass "general-purpose" for a general-purpose ' +
            'sub-agent. Any installed clone name is accepted.',
        },
        model: {
          type: 'string',
          description:
            'Optional model override for this run (Claude AgentInput.model shape). ' +
            'Omit to use the role default. Set it only when the user asked for a ' +
            'specific model, e.g. a cheap one for a simple lookup.',
        },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh', 'max'],
          description:
            'Optional reasoning effort override for this run. Set it only when the user ' +
            'explicitly asked for a specific effort; otherwise omit.',
        },
      },
      required: ['description', 'prompt'],
    },
    execute: async (toolCallId: string, args: any, signal?: any, _onUpdate?: any, ctx?: any) => {
      const rawName = String(args?.subagent_type ?? '').trim()
      const agentName = rawName || GENERAL_PURPOSE_AGENT
      const prompt = String(args?.prompt ?? '').trim()

      if (!prompt) {
        return textResult('Error: Task requires a non-empty "prompt".')
      }

      // 1) 本会话 roster → 2) 内置通用型 → 3) 现场解析（用户新建 / @ 点名的分身）
      let def: OctopusAgentDef | undefined = agents[agentName]
      if (!def && agentName === GENERAL_PURPOSE_AGENT) def = GENERAL_PURPOSE_DEF
      if (!def && opts.resolveAgent) {
        try {
          const resolved = await opts.resolveAgent(agentName)
          if (resolved) def = resolved
        } catch {
          // 解析器自己挂了不该当成「名字不存在」——下面照常报未知
        }
      }
      if (!def) {
        const known = [GENERAL_PURPOSE_AGENT, ...names].join(', ')
        return textResult(
          `Error: unknown subagent_type "${agentName}". ` +
          `Known: ${known}${opts.resolveAgent ? '；任何已安装的分身名也接受' : ''}.`,
        )
      }

      // ── 派出去就是异步，没有第二个形态 ──────────────────────────────
      // 立即返回，由 provider 在轮末 join 并把结果注入下一轮。
      // 「主代理看情况继续做还是等」不需要开关：有事做就去做，没事时轮末自然等到。
      const parentCwd = typeof ctx?.cwd === 'string' && ctx.cwd ? ctx.cwd : opts.cwd
      const modelOverride = typeof args?.model === 'string' && args.model.trim() ? args.model.trim() : undefined
      const effortRaw = typeof args?.effort === 'string' ? args.effort.trim() : ''
      const effort = (['low', 'medium', 'high', 'xhigh', 'max'] as const).find((e) => e === effortRaw)
      const description = String(args?.description ?? '').trim() || agentName

      const ac = new AbortController()
      const linkParentAbort = () => ac.abort()
      signal?.addEventListener?.('abort', linkParentAbort)

      const done = (async () => {
        // 后台任务同样占并发槽，**完成时**才释放 —— 否则闸门对后台等于形同虚设。
        const release = await semaphore.acquire()
        let settled: { status: 'completed' | 'failed' | 'killed'; text: string } | null = null
        try {
          const res = await runSubAgent(
            toolCallId,
            agentName,
            def,
            prompt,
            parentCwd,
            {
              ...runOpts,
              ...(modelOverride ? { modelOverride } : {}),
              ...(effort ? { effort } : {}),
              onSettled: (o) => { settled = o },
              emit: opts.emit,
            },
            ac.signal,
          )
          const text = (res?.content ?? [])
            .filter((c: any) => c?.type === 'text')
            .map((c: any) => c.text)
            .join('')
          // 状态以 onSettled 为准（超时 / max-steps / 主轮中断都在那里定），
          // 拿不到才退化为「有输出就算完成」。
          const settledStatus = (settled as { status: 'completed' | 'failed' | 'killed' } | null)?.status
          const status = settledStatus ?? ((text.includes('aborted') && ac.signal.aborted) ? 'killed' : 'completed')
          return { status, output: text }
        } catch (err) {
          return { status: 'failed' as const, output: err instanceof Error ? err.message : String(err) }
        } finally {
          release()
          signal?.removeEventListener?.('abort', linkParentAbort)
        }
      })()

      opts.registerBackground({
        id: toolCallId,
        agentName,
        description,
        startedAt: Date.now(),
        done,
        abort: () => ac.abort(),
      })

      return textResult(
        `Task "${agentName}" started (id: ${toolCallId}).\n` +
        `It runs in the background — do NOT wait for it, do NOT dispatch it again, and do NOT ` +
        `invent its result. Keep working on your own steps; its report is handed to you ` +
        `automatically before this turn ends, and then you can summarise it for the user.`,
      )
    },
  }
}

export type { SubagentEvent }
