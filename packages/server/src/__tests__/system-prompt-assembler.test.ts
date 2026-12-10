import { describe, it, expect } from 'vitest'
import { SystemPromptAssembler } from '../services/agent/system-prompt-assembler'

// The core protocol is branched per provider: pi exposes lowercase tool names
// and injects exact skill paths in its own <skills> section, so it must not be
// told to use Claude's `Read` tool or core-pack paths.
function coreSegment(provider: 'claude' | 'pi'): string {
  const segments = new SystemPromptAssembler('test').getSegments({ provider })
  return segments.find((s) => s.name === 'core_identity')?.content ?? ''
}

describe('system prompt core segment · provider branch', () => {
  it('claude keeps Read + core-pack skill paths', () => {
    const content = coreSegment('claude')
    expect(content).toContain('使用 `Read` 工具')
    expect(content).toContain('packages/core-pack/skills')
  })

  it('pi uses read + the injected <skills> locations', () => {
    const content = coreSegment('pi')
    expect(content).toContain('使用 `read` 工具')
    expect(content).toContain('<skills> 段')
    expect(content).not.toContain('packages/core-pack/skills')
  })
})

describe('system prompt context segment', () => {
  it('omits the empty org section when no org is bound', () => {
    const segments = new SystemPromptAssembler('').getSegments({ provider: 'claude' })
    const context = segments.find((s) => s.name === 'context')?.content ?? ''
    expect(context).not.toContain('组织信息')
  })
})
