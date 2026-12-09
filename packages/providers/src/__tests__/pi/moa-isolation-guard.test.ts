import { describe, expect, it } from 'vitest'
import os from 'os'
import path from 'path'
import { createMoaIsolationGuard } from '../../pi/moa/isolation-guard'

/** 造一个 `.../runs/<runId>/<NN-slug>` 布局下的专家根目录。 */
const runsRoot = path.join(os.tmpdir(), 'moa-guard-cases', 'runs')
const runId = '20261209-171030-d2a632'
const ownDir = path.join(runsRoot, runId, '01-deepseek-v4-flash')

function harness(root: string, opts: Parameters<typeof createMoaIsolationGuard>[1] = {}) {
  let handler: ((event: any) => any) | undefined
  const pi = { on: (name: string, fn: (event: any) => any) => { handler = fn } }
  createMoaIsolationGuard(root, opts)(pi as any)
  return (event: any) => handler!(event)
}

describe('createMoaIsolationGuard v2（读放开 / 写收窄 / 同批隔离）', () => {
  const call = harness(ownDir)

  it('读：自己目录内相对与绝对路径都放行', () => {
    expect(call({ toolName: 'read', input: { path: 'artifacts/report.md' } })).toBeUndefined()
    expect(call({ toolName: 'read', input: { path: path.join(ownDir, 'a.md') } })).toBeUndefined()
    expect(call({ toolName: 'ls', input: {} })).toBeUndefined()
  })

  it('读：目录之外的仓允许读（这条是 v2 的核心变更）', () => {
    expect(call({ toolName: 'read', input: { path: 'C:\\xzf\\ai\\deepseek-harness\\README.zh.md' } })).toBeUndefined()
    expect(call({ toolName: 'read', input: { path: '/usr/share/doc/readme.txt' } })).toBeUndefined()
    expect(call({ toolName: 'ls', input: { path: 'C:\\xzf\\ai\\open-octopus\\packages' } })).toBeUndefined()
  })

  it('读：同批次其它专家的目录拒绝', () => {
    const res = call({ toolName: 'read', input: { path: path.join(runsRoot, runId, '02-qwen3.8-flash', 'artifacts/report.md') } })
    expect(res?.block).toBe(true)
    expect(res?.reason).toContain('another expert')
    expect(call({ toolName: 'read', input: { path: '../02-qwen3.8-flash/artifacts/report.md' } })?.block).toBe(true)
  })

  it('读：其它 MoA run 的目录拒绝', () => {
    const other = path.join(runsRoot, '20261209-154415-8f60b6', '01-deepseek-v4-flash', 'artifacts/report.md')
    const res = call({ toolName: 'read', input: { path: other } })
    expect(res?.block).toBe(true)
    expect(res?.reason).toContain('another MoA run')
  })

  it('读：自己 run 的清单（run 目录直下的文件）放行', () => {
    expect(call({ toolName: 'read', input: { path: path.join(runsRoot, runId, 'manifest.json') } })).toBeUndefined()
  })

  it('读：凭据与 agent 状态路径拒绝', () => {
    expect(call({ toolName: 'read', input: { path: path.join(os.homedir(), '.ssh', 'id_rsa') } })?.block).toBe(true)
    expect(call({ toolName: 'read', input: { path: path.join(os.homedir(), '.octopus', 'agent', 'memory', 'long-term.md') } })?.block).toBe(true)
    expect(call({ toolName: 'read', input: { path: 'C:\\repo\\.env' } })?.block).toBe(true)
    expect(call({ toolName: 'read', input: { path: 'C:\\repo\\certs\\server.pem' } })?.block).toBe(true)
  })

  it('写：只能落在自己目录内', () => {
    expect(call({ toolName: 'write', input: { path: 'artifacts/report.md', content: 'x' } })).toBeUndefined()
    expect(call({ toolName: 'edit', input: { path: './notes.md' } })).toBeUndefined()
    const outside = call({ toolName: 'write', input: { path: 'C:\\xzf\\ai\\open-octopus\\README.md', content: 'x' } })
    expect(outside?.block).toBe(true)
    expect(outside?.reason).toContain('writes must stay inside your workspace')
    expect(call({ toolName: 'write', input: { path: '../02-other/x.md' } })?.block).toBe(true)
  })

  it('写：即便目标是"可读的外部仓库"也不许写', () => {
    expect(call({ toolName: 'write', input: { path: 'C:\\xzf\\ai\\deepseek-harness\\README.md' } })?.block).toBe(true)
  })

  it('shell 工具全禁', () => {
    expect(call({ toolName: 'bash', input: { command: 'ls' } })?.block).toBe(true)
    expect(call({ toolName: 'powershell', input: { command: 'ls' } })?.block).toBe(true)
  })

  it('没有 path 的调用不管', () => {
    expect(call({ toolName: 'write', input: { content: 'hello' } })).toBeUndefined()
  })

  it('root 不在 runs/<runId>/<expert> 布局时不启用同批隔离（避免误伤）', () => {
    const plain = harness(path.join(os.tmpdir(), 'moa-plain-root'))
    expect(plain({ toolName: 'read', input: { path: path.join(os.tmpdir(), 'anything.txt') } })).toBeUndefined()
  })
})
