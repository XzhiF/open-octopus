import { describe, it, expect } from 'vitest'
import { runSubAgent } from '../../pi/extensions/sub-agent-tool'
import type { OctopusAgentDef } from '../../types'

/**
 * 旧 `toSubAgentTool` 已删除（2026-12-08：生产路径是单个 `Task`）。
 * 这里保留一个最小外壳，只为继续验证 `runSubAgent` 的 depth 保护。
 */
function makeTool(name: string, def: OctopusAgentDef, cwd: string, opts: Record<string, any> = {}) {
  return {
    execute: (id: string, args: { task: string }, signal?: any) =>
      runSubAgent(id, name, def, args?.task ?? '', cwd, opts, signal),
  }
}

describe('SubAgent 运行内核（原 toSubAgentTool 已退役）', () => {
  it('blocks nesting depth > 1 (TC-033)', async () => {
    const def: OctopusAgentDef = {
      description: 'Nested agent',
      prompt: 'Test',
    }
    const tool = makeTool('nested', def, '/tmp', { depth: 1 })
    const result = await tool.execute('call-1', { task: 'delegate again' })
    expect(result.content[0].text).toContain('nesting depth exceeded')
  })
})
