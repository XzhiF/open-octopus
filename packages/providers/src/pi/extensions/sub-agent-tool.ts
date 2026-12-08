/**
 * `delegate_to_<agent>` 自定义 tool —— pi 侧的子代理委派入口。
 *
 * 2026-12-08 改造（P0）：从「黑盒同步调用」升级为可观测子代理。
 *
 * 旧实现只有 `createSession → prompt → 取最后一条 assistant 文本 → dispose`：
 *   - 子会话过程对宿主完全不可见（UI 一片空白到出结果）；
 *   - 收到了 `signal` 却没用 → 主轮中断，子会话还在烧 token；
 *   - 没有超时 → 子代理挂住 = 整轮永久阻塞；
 *   - 异常直接漏给模型，没有结构化失败原因。
 *
 * 现在：
 *   - 通过 `createSubagentObserver` 把子会话事件映射成与 claude 同形的
 *     `SubagentEvent`，经 `emit` 推给 provider（→ `bridge.pushChunk`）；
 *   - 超时 / 中断都走 `session.abort()`，并且用 Promise.race 保证一定会 settle
 *     （MoA 实测：`abort()` 通常会让 `prompt()` reject，但不能把这个当承诺）；
 *   - 失败路径也发 `completed(status=failed)`，作业坞能看到为什么挂；
 *   - 事件 id 用主 Agent 的 `toolCallId`，重放不会产生第二行。
 */

import type { OctopusAgentDef, SubagentEvent } from '../../types'
import type { SubagentEmit } from '../subagent-events'

interface SubAgentToolOptions {
  depth?: number
  /** 祖先 agent 链（诊断用：`scout → planner → worker`）。 */
  chain?: string[]
  /** 嵌套上限，默认 1（子代理内部不能再派子代理）。 */
  maxDepth?: number
  /** 单次委派的最长墙钟时间，默认 10 分钟。 */
  timeoutMs?: number
  /** 子代理过程事件出口。不传 = 保持旧的黑盒行为（只返回最终文本）。 */
  emit?: SubagentEmit
}

export interface SubAgentTool {
  name: string
  label: string
  description: string
  promptSnippet: string
  parameters: Record<string, any>
  execute: (toolCallId: string, args: { task: string }, signal?: any, onUpdate?: any, ctx?: any) => Promise<any>
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000

function textResult(text: string): any {
  return { content: [{ type: 'text', text }] }
}

export function toSubAgentTool(
  name: string,
  def: OctopusAgentDef,
  cwd: string,
  opts: SubAgentToolOptions = {},
): SubAgentTool {
  const maxDepth = opts.maxDepth ?? 1
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const toolName = `delegate_to_${name}`

  return {
    name: toolName,
    label: toolName,
    /**
     * 触发词写进描述里是有原因的：模型在「子代理」和「派个活」之间分不清，
     * 真机发生过用户说「调用子代理去查一下」→ 模型调了轻量委派工具、
     * 真的新开了一个会话。这两个机制成本差一个量级，描述里必须把边界写明。
     */
    description:
      `Delegate a task to the ${name} sub-agent. ${def.description} ` +
      `USE THIS when the user says 子代理 / subagent / 派个分身看看 / 并行调研几条线: ` +
      `it runs as an **isolated in-process sub-session** and returns only the final text — ` +
      `fast (seconds), no new chat session, not visible in the 编队. ` +
      `If the user wants a **persistent delegated session they can follow up in** (a D-number 委派), ` +
      `that is a different tool — do not fake it by opening a new session yourself.`,
    promptSnippet: `Delegate tasks to ${name} sub-agent`,
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task description to delegate to the sub-agent' },
      },
      required: ['task'],
    },
    execute: async (toolCallId: string, args: { task: string }, signal?: any, _onUpdate?: any, ctx?: any) => {
      const depth = opts.depth ?? opts.chain?.length ?? 0
      if (depth >= maxDepth) {
        const chain = [...(opts.chain ?? []), name].join(' → ')
        return textResult(
          `Error: Sub-agent nesting depth exceeded (max=${maxDepth}). ` +
          `Cannot delegate from within a sub-agent (${chain}).`,
        )
      }
      if (signal?.aborted) {
        return textResult(`Error: ${toolName} aborted before start.`)
      }

      const { createOctopusHooks } = await import('./octopus-hooks')
      const { buildSessionEnv } = await import('../security')
      const { createSession, promptSession, disposeSession, abortSession } = await import('../pi-sdk-adapter')
      const { resolveModel } = await import('../model-resolver')
      const filteredEnv = buildSessionEnv()

      // Map tool names from PascalCase (Claude SDK convention) to lowercase (Pi SDK convention)
      const piTools = def.tools?.map(t => t.toLowerCase())

      // 事件 id：优先主 Agent 的 toolCallId（幂等），兜底生成一个。
      const eventId = toolCallId || `subagent-${name}-${Date.now()}`
      const workdir = typeof ctx?.cwd === 'string' && ctx.cwd ? ctx.cwd : cwd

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
        // 连会话都没建起来 —— 也要让作业坞留一行，否则用户只能看到模型在瞎猜。
        opts.emit?.({
          id: eventId,
          parentToolUseId: eventId,
          agentType: name,
          description: def.description,
          prompt: args.task,
          ...(def.model ? { model: def.model } : {}),
          phase: 'completed',
          status: 'failed',
          summary: `子代理启动失败：${message}`,
        })
        return textResult(`Sub-agent "${name}" failed to start: ${message}`)
      }

      // promptSession 需要 resolved Model 对象（内部调 setModel）。
      const resolvedModel = def.model
        ? resolveModel(def.model as any, result.modelRegistry as any)
        : undefined
      const displayModel = (resolvedModel as any)?.id ?? def.model

      let observer: ReturnType<typeof import('../subagent-events').createSubagentObserver> | undefined
      let stopReason: 'timeout' | 'aborted' | null = null
      let rejectStop: ((err: Error) => void) | undefined
      const stopPromise = new Promise<never>((_, reject) => { rejectStop = reject })
      stopPromise.catch(() => { /* raced out normally */ })

      const stop = (reason: 'timeout' | 'aborted') => {
        if (stopReason) return
        stopReason = reason
        abortSession(result.session)
        rejectStop?.(new Error(`sub-agent ${reason}`))
      }

      // 事件出口：订阅子会话 → 与 claude 同形的 subagent 事件
      if (opts.emit) {
        const { createSubagentObserver } = await import('../subagent-events')
        observer = createSubagentObserver(
          result.session,
          {
            id: eventId,
            parentToolUseId: eventId,
            agentType: name,
            description: def.description,
            prompt: args.task,
            ...(displayModel ? { model: displayModel } : {}),
          },
          opts.emit,
        )
      }

      const timer = setTimeout(() => stop('timeout'), timeoutMs)
      const onAbort = () => stop('aborted')
      signal?.addEventListener?.('abort', onAbort)

      const emitCompleted = (
        status: 'completed' | 'failed' | 'killed',
        summary: string,
      ) => {
        if (!opts.emit) return
        const stats = observer?.stats()
        opts.emit({
          id: eventId,
          parentToolUseId: eventId,
          agentType: name,
          description: def.description,
          prompt: args.task,
          ...(displayModel ? { model: displayModel } : {}),
          phase: 'completed',
          status,
          summary,
          ...(stats ? { toolUses: stats.toolUses, durationMs: stats.durationMs } : {}),
        })
      }

      try {
        await Promise.race([
          promptSession(result.session, args.task, resolvedModel ? { model: resolvedModel } : {}),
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
        emitCompleted('completed', output)
        return textResult(output)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (stopReason === 'timeout') {
          emitCompleted('failed', `子代理超时（${Math.round(timeoutMs / 1000)}s）已中止。`)
          return textResult(
            `Sub-agent "${name}" timed out after ${Math.round(timeoutMs / 1000)}s and was aborted.`,
          )
        }
        if (stopReason === 'aborted') {
          emitCompleted('killed', '主轮中断，子代理已中止。')
          return textResult(`Sub-agent "${name}" was aborted because the turn was stopped.`)
        }
        emitCompleted('failed', `子代理执行失败：${message}`)
        return textResult(`Sub-agent "${name}" failed: ${message}`)
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
        // 先断事件，再销毁会话 —— 否则 dispose 触发的事件打到已释放的 session。
        observer?.unsubscribe()
        disposeSession(result.session)
      }
    },
  }
}
