import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { runMoa, type MoaExpertSpec, type MoaRunnerDeps } from '../../pi/moa/runner'

const tmpDirs: string[] = []

function makeRunDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moa-run-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const EXPERTS: MoaExpertSpec[] = [
  { model: 'miyuanai/deepseek-v4-flash', label: 'DeepSeek V4 Flash' },
  { model: 'miyuanai/qwen3.8-flash', label: 'Qwen3.8 Flash' },
]

function makeDeps(opts?: {
  failModelContains?: string
  writeArtifact?: boolean
  hang?: boolean
  reportText?: string
  assistantSummary?: string
}): MoaRunnerDeps & { calls: Array<{ cwd: string; prompt: string }>; aborts: () => number } {
  const calls: Array<{ cwd: string; prompt: string }> = []
  const hangers = new Map<any, (err: Error) => void>()
  let abortCount = 0

  const deps = {
    calls,
    aborts: () => abortCount,
    buildSessionEnv: () => ({ HOME: os.homedir() }),
    createOctopusHooks: () => () => undefined,
    createSession: async (o: any) => {
      if (opts?.failModelContains && String(o.cwd).includes(opts.failModelContains)) {
        throw new Error('model_not_found: boom')
      }
      return {
        session: { __cwd: o.cwd, agent: { state: { messages: [] } } },
        modelRegistry: {
          find: (provider: string, id: string) => ({ provider, id }),
          getAll: () => [],
        },
      }
    },
    promptSession: async (session: any, prompt: string) => {
      calls.push({ cwd: session.__cwd, prompt })
      if (opts?.hang) {
        return new Promise<void>((_resolve, reject) => { hangers.set(session, reject) })
      }
      if (opts?.writeArtifact !== false) {
        fs.mkdirSync(path.join(session.__cwd, 'artifacts'), { recursive: true })
        fs.writeFileSync(path.join(session.__cwd, 'artifacts', 'report.md'), opts?.reportText ?? '# report')
      }
      session.agent.state.messages = [{
        role: 'assistant',
        content: [{ type: 'text', text: opts?.assistantSummary ?? '核心结论摘要' }],
        usage: { input: 10, output: 5, cacheRead: 1, cacheWrite: 0 },
      }]
    },
    abortSession: (session: any) => {
      abortCount++
      hangers.get(session)?.(new Error('Operation aborted'))
    },
    disposeSession: () => undefined,
  } as MoaRunnerDeps & { calls: any[]; aborts: () => number }
  return deps
}

function baseOpts(runDir: string, overrides: Partial<Parameters<typeof runMoa>[0]> = {}) {
  return {
    runDir,
    topic: '设计离线优先的笔记同步方案',
    artifactContract: 'artifacts/report.md',
    experts: EXPERTS,
    timeoutMs: 5_000,
    maxSummaryChars: 200,
    ...overrides,
  }
}

describe('runMoa', () => {
  it('runs experts in distinct isolated directories and collects artifacts', async () => {
    const runDir = makeRunDir()
    const deps = makeDeps()
    const result = await runMoa(baseOpts(runDir), deps)

    expect(result.ok).toBe(true)
    expect(result.experts.map((e) => e.status)).toEqual(['completed', 'completed'])
    const dirs = result.experts.map((e) => e.dir)
    expect(new Set(dirs).size).toBe(2)
    for (const e of result.experts) {
      expect(e.artifacts).toHaveLength(1)
      expect(e.artifacts[0].endsWith(path.join('artifacts', 'report.md'))).toBe(true)
      expect(fs.existsSync(path.join(e.dir, '.moa-expert.json'))).toBe(true)
    }
    expect(result.path_list_markdown).toContain('DeepSeek V4 Flash')
    expect(result.path_list_markdown).toContain('Qwen3.8 Flash')
  })

  // 2026-12-14 用户：MoA 的专家必须收到完全相同的题目与 system prompt —— 之前
  // 主 Agent 用 per_model_role 按模型拆章节，变成了分工而不是 MoA。
  it('every expert gets the identical prompt and system prompt (differs only by work dir)', async () => {
    const runDir = makeRunDir()
    const systemPrompts: Array<{ cwd: string; systemPrompt: string }> = []
    const deps = makeDeps()
    const realCreate = deps.createSession!
    deps.createSession = async (o: any) => {
      systemPrompts.push({ cwd: o.cwd, systemPrompt: o.systemPrompt })
      return realCreate(o)
    }
    await runMoa(baseOpts(runDir, { requirements: '统一约束：只写中文' }), deps)

    expect(deps.calls).toHaveLength(2)
    expect(new Set(deps.calls.map((c) => c.prompt)).size).toBe(1)
    expect(deps.calls[0].prompt).toContain('统一约束：只写中文')
    const normalized = systemPrompts.map((s) => s.systemPrompt.split(s.cwd).join('<DIR>'))
    expect(new Set(normalized).size).toBe(1)
    expect(normalized[0]).not.toContain('你的视角')
  })

  it('one failing expert does not take down the others', async () => {
    const runDir = makeRunDir()
    const deps = makeDeps({ failModelContains: 'qwen3.8-flash' })
    const result = await runMoa(baseOpts(runDir), deps)

    expect(result.ok).toBe(false)
    expect(result.experts[0].status).toBe('completed')
    expect(result.experts[1].status).toBe('failed')
    expect(result.failed).toEqual([
      { model: 'miyuanai/qwen3.8-flash', error: 'model_not_found: boom' },
    ])
  })

  it('retries once when no artifact was written, then marks artifact_missing', async () => {
    const runDir = makeRunDir()
    const deps = makeDeps({ writeArtifact: false })
    const result = await runMoa(baseOpts(runDir), deps)

    expect(result.experts.every((e) => e.status === 'artifact_missing')).toBe(true)
    // two experts × (first prompt + retry)
    expect(deps.calls).toHaveLength(4)
    expect(deps.calls.filter((c) => c.prompt.includes('你没有在 artifacts/'))).toHaveLength(2)
  })

  it('sums usage per expert', async () => {
    const runDir = makeRunDir()
    const result = await runMoa(baseOpts(runDir), makeDeps())
    expect(result.experts[0].usage).toEqual({ input: 10, output: 5, cacheRead: 1, cacheWrite: 0 })
  })

  it('falls back to the report head when the expert only replies with a receipt', async () => {
    const runDir = makeRunDir()
    const result = await runMoa(
      baseOpts(runDir),
      makeDeps({
        assistantSummary: '已写入 artifacts/report.md',
        reportText: '# 结论\n采用 CRDT 合并。',
      }),
    )
    expect(result.experts[0].summary).toBe('结论 采用 CRDT 合并。')
  })

  it('keeps a substantive assistant summary as-is', async () => {
    const runDir = makeRunDir()
    const long = '结论：采用 CRDT。'.repeat(10)
    const result = await runMoa(
      baseOpts(runDir),
      makeDeps({ assistantSummary: long, reportText: '# 完全不同的正文' }),
    )
    expect(result.experts[0].summary).toBe(long.slice(0, 200))
  })

  it('times out a hung expert and aborts its session', async () => {
    const runDir = makeRunDir()
    const deps = makeDeps({ hang: true })
    const result = await runMoa(baseOpts(runDir, { timeoutMs: 30 }), deps)

    expect(result.experts.every((e) => e.status === 'timeout')).toBe(true)
    expect(deps.aborts()).toBe(2)
  })

  it('does not start when the signal is already aborted', async () => {
    const runDir = makeRunDir()
    const deps = makeDeps()
    const controller = new AbortController()
    controller.abort()
    const result = await runMoa(baseOpts(runDir, { signal: controller.signal }), deps)

    expect(result.experts.every((e) => e.status === 'aborted')).toBe(true)
    expect(deps.calls).toHaveLength(0)
  })

  it('aborts a session that finishes creating after the stop button was pressed', async () => {
    const runDir = makeRunDir()
    const controller = new AbortController()
    const base = makeDeps()
    let releaseCreate: (() => void) | undefined

    const deps: MoaRunnerDeps = {
      ...base,
      createSession: (o: any) => new Promise((resolve) => {
        releaseCreate = () => resolve({
          session: { __cwd: o.cwd, agent: { state: { messages: [] } } },
          modelRegistry: { find: () => ({ provider: 'p', id: 'i' }), getAll: () => [] },
        })
      }),
    }

    const running = runMoa(baseOpts(runDir, { signal: controller.signal, experts: [EXPERTS[0]] }), deps)
    await new Promise((r) => setTimeout(r, 0))
    controller.abort()
    releaseCreate!()
    const result = await running

    expect(result.experts[0].status).toBe('aborted')
    expect(base.aborts()).toBe(1)
    expect(base.calls).toHaveLength(0)
  })

  it('emits subagent-shaped events: started → log/progress/usage → completed with artifacts', async () => {
    const runDir = makeRunDir()
    const events: any[] = []
    const listeners: Array<(event: any) => void> = []
    const deps = makeDeps()
    deps.createSession = async (o: any) => {
      const session = {
        __cwd: o.cwd,
        agent: { state: { messages: [] as any[] } },
        subscribe: (cb: (event: any) => void) => {
          listeners.push(cb)
          return () => { /* unsubscribe */ }
        },
      }
      return {
        session,
        modelRegistry: {
          find: (provider: string, id: string) => ({ provider, id }),
          getAll: () => [],
        },
      }
    }
    deps.promptSession = async (session: any) => {
      fs.mkdirSync(path.join(session.__cwd, 'artifacts'), { recursive: true })
      fs.writeFileSync(path.join(session.__cwd, 'artifacts', 'report.md'), '# report')
      session.agent.state.messages = [{
        role: 'assistant',
        content: [{ type: 'text', text: '核心结论摘要' }],
        usage: { input: 10, output: 5, cacheRead: 1, cacheWrite: 0 },
      }]
      for (const listener of listeners) {
        listener({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '先想一下' } })
        listener({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'write', args: { file_path: 'artifacts/report.md' } })
        listener({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'write', result: { content: [{ type: 'text', text: 'ok' }] } })
        listener({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '核心结论' } })
        listener({ type: 'message_end' })
      }
    }

    const result = await runMoa(
      baseOpts(runDir, { experts: [EXPERTS[0]], onExpertEvent: (event) => events.push(event) }),
      deps,
    )

    expect(result.experts[0].status).toBe('completed')
    expect(events[0]).toMatchObject({ phase: 'started', expertIndex: 1, model: EXPERTS[0].model })
    expect(events.some((e) => e.phase === 'log' && e.blocks.some((b: any) => b.kind === 'tool_use' && b.toolName === 'Write'))).toBe(true)
    expect(events.some((e) => e.phase === 'log' && e.blocks.some((b: any) => b.kind === 'tool_result'))).toBe(true)
    expect(events.some((e) => e.phase === 'log' && e.blocks.some((b: any) => b.kind === 'thinking'))).toBe(true)
    expect(events.some((e) => e.phase === 'progress' && e.toolUses === 1)).toBe(true)
    expect(events.some((e) => e.phase === 'usage' && e.usage.input === 10)).toBe(true)
    const completed = events.find((e) => e.phase === 'completed')
    expect(completed?.status).toBe('completed')
    expect(completed?.artifacts?.[0]?.path.endsWith(path.join('artifacts', 'report.md'))).toBe(true)
  })
})
