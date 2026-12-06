import { describe, it, expect } from 'vitest'
import { z } from 'zod'
import { mcpServersToPiTools } from '../../pi/mcp-tools-bridge'

// The bridge turns in-process Claude-SDK MCP servers (tagged with the raw
// `__octopusTools`) into Pi custom ToolDefinitions. This locks the shape Pi's
// agent loop needs: name / description / JSON-Schema parameters / execute.

function fakeServer(tools: any[]) {
  return { type: 'sdk', name: 'fake', instance: {}, __octopusTools: tools }
}

describe('mcpServersToPiTools', () => {
  it('converts a tagged MCP tool to a pi tool with JSON-Schema parameters', () => {
    const handler = async (args: any) => ({ content: [{ type: 'text', text: 'ok:' + args.q }] })
    const servers = {
      'octopus-workflow': fakeServer([
        {
          name: 'list_workflows',
          description: 'List workflows',
          inputSchema: { q: z.string().min(1).describe('query') },
          handler,
        },
      ]),
    }

    const tools = mcpServersToPiTools(servers)
    expect(tools).toHaveLength(1)
    const t = tools[0]
    expect(t.name).toBe('list_workflows')
    expect(t.description).toBe('List workflows')
    // zod → JSON Schema
    expect(t.parameters.type).toBe('object')
    expect(t.parameters.properties.q.type).toBe('string')
    expect(t.parameters.properties.q.description).toBe('query')
    expect(t.parameters.required).toContain('q')
  })

  it('execute forwards args to the original handler and returns pi content', async () => {
    const servers = {
      srv: fakeServer([
        { name: 'echo', description: 'echo', inputSchema: { q: z.string() }, handler: async (a: any) => ({ content: [{ type: 'text', text: 'ok:' + a.q }] }) },
      ]),
    }
    const [tool] = mcpServersToPiTools(servers)
    const res = await tool.execute('call-1', { q: 'hi' })
    expect(res.content[0]).toEqual({ type: 'text', text: 'ok:hi' })
  })

  it('marks handler isError as { isError: true }', async () => {
    const servers = {
      srv: fakeServer([
        { name: 'boom', description: 'boom', inputSchema: {}, handler: async () => ({ content: [{ type: 'text', text: 'nope' }], isError: true }) },
      ]),
    }
    const [tool] = mcpServersToPiTools(servers)
    const res = await tool.execute('c', {})
    expect(res.isError).toBe(true)
  })

  it('forwards the Pi AbortSignal into extra.signal (stop-button propagation)', async () => {
    let seen: any
    const servers = {
      srv: fakeServer([
        {
          name: 'moa_run',
          description: 'run',
          inputSchema: {},
          handler: async (_args: any, extra: any) => {
            seen = extra?.signal
            return { content: [{ type: 'text', text: 'ok' }] }
          },
        },
      ]),
    }
    const [tool] = mcpServersToPiTools(servers)
    const controller = new AbortController()
    await tool.execute('c', {}, controller.signal)
    expect(seen).toBe(controller.signal)
  })

  it('ignores servers without __octopusTools and empty input', () => {
    expect(mcpServersToPiTools(undefined)).toEqual([])
    expect(mcpServersToPiTools({ plain: { type: 'stdio', command: 'x' } as any })).toEqual([])
  })
})
