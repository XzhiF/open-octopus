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
})
