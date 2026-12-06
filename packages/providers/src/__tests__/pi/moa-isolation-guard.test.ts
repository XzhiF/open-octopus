import { describe, expect, it } from 'vitest'
import os from 'os'
import path from 'path'
import { createMoaIsolationGuard } from '../../pi/moa/isolation-guard'

function harness(root: string) {
  let handler: ((event: any) => any) | undefined
  const pi = { on: (name: string, fn: (event: any) => any) => { handler = fn } }
  createMoaIsolationGuard(root)(pi as any)
  return (event: any) => handler!(event)
}

describe('createMoaIsolationGuard', () => {
  const root = path.join(os.tmpdir(), 'moa-guard-root')
  const call = harness(root)

  it('allows relative paths inside the workspace', () => {
    expect(call({ toolName: 'read', input: { path: 'artifacts/report.md' } })).toBeUndefined()
    expect(call({ toolName: 'write', input: { path: './notes/x.md' } })).toBeUndefined()
  })

  it('allows absolute paths inside the workspace', () => {
    expect(call({ toolName: 'read', input: { path: path.join(root, 'a.md') } })).toBeUndefined()
  })

  it('blocks parent escape', () => {
    const res = call({ toolName: 'read', input: { path: '../02-other/artifacts/report.md' } })
    expect(res?.block).toBe(true)
    expect(res?.reason).toContain('outside your workspace')
  })

  it('blocks absolute paths outside the workspace', () => {
    expect(call({ toolName: 'read', input: { path: '/etc/passwd' } })?.block).toBe(true)
    expect(call({ toolName: 'ls', input: { path: '~/.octopus/models.yaml' } })?.block).toBe(true)
  })

  it('blocks shell tools outright', () => {
    expect(call({ toolName: 'bash', input: { command: 'ls' } })?.block).toBe(true)
    expect(call({ toolName: 'powershell', input: { command: 'ls' } })?.block).toBe(true)
  })

  it('ignores tools without a path', () => {
    expect(call({ toolName: 'write', input: { content: 'hello' } })).toBeUndefined()
  })
})
