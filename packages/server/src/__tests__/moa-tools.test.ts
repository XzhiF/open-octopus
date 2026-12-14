import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ModelAliasConfigSchema } from '@octopus/shared'
import type { MoaRunResult } from '@octopus/providers'
import { MoaSessionState } from '../services/chat/moa-session-state'
import { MoaRunRegistry } from '../services/chat/moa-runs'
import {
  buildMoaTools,
  detectExplicitModels,
  resolveMoaCandidates,
  type MoaToolOptions,
} from '../services/chat/moa-tools'

const tmpDirs: string[] = []
function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const configFull = ModelAliasConfigSchema.parse({
  default: 'pro',
  providers: { pi: { pro: 'miyuanai/deepseek-v4-flash' } },
  custom_providers: {
    miyuanai: {
      base_url: 'https://ai-gateway.example/v1',
      env_key: 'MIYUANAI_API_KEY',
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
        { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash' },
        { id: 'ZHIPU/GLM-5.3-Flash', name: 'GLM-5.3 Flash' },
      ],
    },
  },
  moa: {
    models: [
      { id: 'miyuanai/deepseek-v4-flash', label: 'DeepSeek V4 Flash' },
      { id: 'miyuanai/qwen3.8-flash', label: 'Qwen3.8 Flash' },
      { id: 'miyuanai/ZHIPU/GLM-5.3-Flash', label: 'GLM-5.3 Flash', effort: 'high' },
    ],
    presets: [
      {
        label: '推荐 3 模型',
        models: ['miyuanai/deepseek-v4-flash', 'miyuanai/qwen3.8-flash', 'miyuanai/ZHIPU/GLM-5.3-Flash'],
      },
    ],
  },
})
const config = configFull.moa

const FAKE_RESULT: MoaRunResult = {
  run_id: 'run-1',
  run_dir: '/tmp/run-1',
  ok: true,
  experts: [
    {
      index: 1,
      model: 'miyuanai/deepseek-v4-flash',
      label: 'DeepSeek V4 Flash',
      status: 'completed',
      summary: 'deepseek 摘要',
      artifacts: ['/tmp/run-1/01-miyuanai-deepseek-v4-flash/artifacts/report.md'],
      dir: '/tmp/run-1/01-miyuanai-deepseek-v4-flash',
      startedAt: new Date().toISOString(),
      durationMs: 1000,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
    },
    {
      index: 2,
      model: 'miyuanai/qwen3.8-flash',
      label: 'Qwen3.8 Flash',
      status: 'completed',
      summary: 'qwen 摘要',
      artifacts: ['/tmp/run-1/02-miyuanai-qwen3.8-flash/artifacts/report.md'],
      dir: '/tmp/run-1/02-miyuanai-qwen3.8-flash',
      startedAt: new Date().toISOString(),
      durationMs: 1200,
      usage: { input: 20, output: 8, cacheRead: 0, cacheWrite: 0 },
    },
  ],
  failed: [],
  path_list_markdown: '- DeepSeek V4 Flash: /tmp/...',
}

function harness(overrides?: Partial<MoaToolOptions> & { pending?: Record<string, unknown> }) {
  const state = new MoaSessionState()
  const space = { dir: tmp('moa-tools-space-'), kind: 'cwd' as const, fallback: false }
  const runMoaImpl = vi.fn(async () => FAKE_RESULT)
  const onComplete = vi.fn()
  const tokenUsageDao = { insertLlmCall: vi.fn() } as any
  const runs = new MoaRunRegistry()
  let resolveSettled: () => void = () => undefined
  const settled = new Promise<void>((resolve) => { resolveSettled = resolve })
  const onFinished = vi.fn(() => { resolveSettled() })

  state.begin({
    sessionId: 's1',
    topic: '设计离线优先的笔记同步方案',
    runId: 'run-1',
    space,
    modelsConfirmed: true,
    userTurns: 0,
    ...(overrides?.pending ?? {}),
  })

  const opts: MoaToolOptions = {
    sessionId: 's1',
    state,
    config,
    configFull,
    space,
    tokenUsageDao,
    onComplete,
    runs,
    runMoaImpl: runMoaImpl as any,
    onFinished,
    ...overrides,
  }
  const tools = buildMoaTools(opts)
  const byName = (name: string) => tools.find((t) => t.name === name)
  return { state, space, runMoaImpl, onComplete, onFinished, runs, settled, tokenUsageDao, tools, byName }
}

describe('resolveMoaCandidates', () => {
  it('resolves moa.models to full provider/model ids', () => {
    const { available, unavailable } = resolveMoaCandidates(config, configFull)
    expect(available.map((m) => m.id)).toEqual([
      'miyuanai/deepseek-v4-flash',
      'miyuanai/qwen3.8-flash',
      'miyuanai/ZHIPU/GLM-5.3-Flash',
    ])
    expect(available[2].effort).toBe('high')
    expect('role' in available[2]).toBe(false)
    expect(unavailable).toEqual([])
  })

  it('flags config models that are not in custom_providers', () => {
    const cfg = { ...config, models: [{ id: 'miyuanai/nope', label: 'Nope' }, ...config.models] }
    const { available, unavailable } = resolveMoaCandidates(cfg, configFull)
    expect(unavailable).toEqual([{ id: 'miyuanai/nope', label: 'Nope' }])
    expect(available).toHaveLength(3)
  })

  it('falls back to every custom_provider model when moa.models is empty', () => {
    const { available } = resolveMoaCandidates({ ...config, models: [] }, configFull)
    expect(available).toHaveLength(3)
  })
})

describe('detectExplicitModels', () => {
  const candidates = [
    { id: 'miyuanai/deepseek-v4-flash', label: 'DeepSeek V4 Flash' },
    { id: 'miyuanai/qwen3.8-flash', label: 'Qwen3.8 Flash' },
    { id: 'miyuanai/ZHIPU/GLM-5.3-Flash', label: 'GLM-5.3 Flash' },
  ]

  it('detects models named by id or label', () => {
    expect(detectExplicitModels('用 deepseek-v4-flash 和 qwen3.8-flash 各做一版', candidates)).toEqual([
      'miyuanai/deepseek-v4-flash',
      'miyuanai/qwen3.8-flash',
    ])
    expect(detectExplicitModels('DeepSeek V4 Flash 与 GLM-5.3 Flash', candidates)).toHaveLength(2)
  })

  it('returns one hit when only one model is named', () => {
    expect(detectExplicitModels('只用 qwen3.8-flash', candidates)).toEqual(['miyuanai/qwen3.8-flash'])
  })
})

describe('moa tools', () => {
  it('moa_list_models returns candidates and presets', async () => {
    const { byName } = harness()
    const res: any = await byName('moa_list_models').handler({})
    const body = JSON.parse(res.content[0].text)
    expect(body.max_models).toBe(5)
    expect(body.models).toHaveLength(3)
    expect(body.presets[0].label).toBe('推荐 3 模型')
  })

  it('rejects moa_run before the user confirmed models', async () => {
    const { byName, runMoaImpl } = harness({ pending: { modelsConfirmed: false, userTurns: 0 } })
    const res: any = await byName('moa_run').handler({ models: ['miyuanai/deepseek-v4-flash', 'miyuanai/qwen3.8-flash'] })
    expect(res.isError).toBe(true)
    expect(res.content[0].text).toContain('请先让用户确认模型选择')
    expect(runMoaImpl).not.toHaveBeenCalled()
  })

  it('returns started immediately, then writes topic/manifest, completes state and ledgers in the background', async () => {
    const h = harness({ pending: { modelsConfirmed: false, userTurns: 1 } })
    const res: any = await h.byName('moa_run').handler({
      models: ['miyuanai/deepseek-v4-flash', 'qwen3.8-flash'],
      artifact_contract: 'report.md',
    })
    expect(res.isError).toBeUndefined()
    const body = JSON.parse(res.content[0].text)
    // 异步：工具立刻返回 started，主 Agent 本轮可以收尾。
    expect(body.status).toBe('started')
    expect(body.run_id).toBe('run-1')
    expect(body.space_dir).toBe(h.space.dir)
    expect(body.experts).toHaveLength(2)
    expect(h.runMoaImpl).toHaveBeenCalledTimes(1)
    // 主轮工具不再挂载；专家仍在后台跑。
    expect(h.state.get('s1')).toBeNull()

    await h.settled

    const runRoot = path.join(h.space.dir, '.octopus', 'moa', 'runs', 'run-1')
    expect(fs.readFileSync(path.join(runRoot, 'topic.md'), 'utf-8')).toContain('笔记同步')
    expect(JSON.parse(fs.readFileSync(path.join(runRoot, 'manifest.json'), 'utf-8')).run_id).toBe('run-1')

    expect(h.onComplete).toHaveBeenCalledWith(FAKE_RESULT)
    expect(h.onFinished).toHaveBeenCalledWith(FAKE_RESULT, undefined)
    expect(h.tokenUsageDao.insertLlmCall).toHaveBeenCalledTimes(2)
  })

  it('same-prompt invariant: every expert gets the shared topic/requirements/contract and no per-model role', async () => {
    const h = harness({ pending: { modelsConfirmed: false, userTurns: 1 } })
    const res: any = await h.byName('moa_run').handler({
      models: ['miyuanai/deepseek-v4-flash', 'qwen3.8-flash'],
      requirements: '统一约束：中文回答',
      artifact_contract: 'report.md',
      // 老调用方可能还带 per_model_role：必须被忽略，不能写进专家（2026-12-14）。
      per_model_role: { 'miyuanai/deepseek-v4-flash': '只写文献章节' },
    })
    expect(res.isError).toBeUndefined()
    const call = h.runMoaImpl.mock.calls[0][0] as any
    expect(call.topic).toBe('设计离线优先的笔记同步方案')
    expect(call.requirements).toBe('统一约束：中文回答')
    expect(call.artifactContract).toBe('report.md')
    expect(call.experts).toHaveLength(2)
    for (const expert of call.experts) expect('role' in expert).toBe(false)
    const body = JSON.parse(res.content[0].text)
    for (const expert of body.experts) expect('role' in expert).toBe(false)
    await h.settled
  })

  it('rejects unknown models and count mismatches', async () => {
    const h = harness()
    const unknown: any = await h.byName('moa_run').handler({ models: ['nope', 'miyuanai/qwen3.8-flash'] })
    expect(unknown.isError).toBe(true)
    expect(unknown.content[0].text).toContain('不在 MoA 候选里')

    const counted = harness({ pending: { count: 3 } })
    const mismatch: any = await counted.byName('moa_run').handler({
      models: ['miyuanai/deepseek-v4-flash', 'miyuanai/qwen3.8-flash'],
    })
    expect(mismatch.isError).toBe(true)
    expect(mismatch.content[0].text).toContain('指定了 3 个模型')
  })

  it('cannot swap models that the user named in the command', async () => {
    const h = harness({
      pending: {
        models: ['miyuanai/deepseek-v4-flash', 'miyuanai/qwen3.8-flash'],
        modelsConfirmed: true,
      },
    })
    const res: any = await h.byName('moa_run').handler({
      models: ['miyuanai/deepseek-v4-flash', 'miyuanai/ZHIPU/GLM-5.3-Flash'],
    })
    expect(res.isError).toBe(true)
    expect(res.content[0].text).toContain('不能使用')
    expect(h.runMoaImpl).not.toHaveBeenCalled()
  })

  it('moa_cancel clears the pending state', async () => {
    const h = harness()
    const res: any = await h.byName('moa_cancel').handler({})
    expect(res.content[0].text).toContain('已取消')
    expect(h.state.get('s1')).toBeNull()
  })
})
