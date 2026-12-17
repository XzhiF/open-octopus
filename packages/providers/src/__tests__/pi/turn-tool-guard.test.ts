/**
 * 按轮工具护栏（2026-12-08）。
 *
 * 背景：pi 的 customTools 只能在 createSession 时固化，而 `moa_*` /
 * `compact_plan` 是按轮挂载的。SessionCache 采用「只增不减」，所以 `/moa` 那一轮
 * 之后这些工具会留在 session 里被后续普通轮看到 —— 它们的 handler 绑的是已经收口
 * 的那一轮（SSE 流已关），误调会往死流写。
 *
 * 护栏语义：**每次执行**都查「本轮该有哪些工具」（惰性求值，不是建 tool 时捕获），
 * 不在集合里就返回错误文本，不真的执行 handler。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  customTools: null as any[] | null,
  eventCbs: [] as Array<(e: any) => void>,
  turnHooks: [] as Array<() => Promise<void> | void>,
  handlerCalls: 0,
}))

vi.mock('../../pi/pi-sdk-adapter', () => ({
  createSession: async (opts: any) => {
    h.customTools = opts?.customTools ?? []
    return {
      session: {
        subscribe: (cb: (e: any) => void) => {
          h.eventCbs.push(cb)
          return () => { h.eventCbs = h.eventCbs.filter((c) => c !== cb) }
        },
        agent: { state: { messages: [{ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }] } },
        setModel: async () => {},
        setThinkingLevel: () => {},
        abort: () => {},
        dispose: () => {},
      },
      // 固定 id：第二轮才命中 SessionCache（key = cwd:resumeSessionId）
      sessionId: 'sess-fixed',
      modelRegistry: { find: (provider: string, id: string) => ({ provider, id, reasoning: true }), getAll: () => [] },
    }
  },
  ensureCustomProvidersRegistered: () => {},
  subscribeEvents: (_s: any, cb: (e: any) => void) => {
    h.eventCbs.push(cb)
    return () => { h.eventCbs = h.eventCbs.filter((c) => c !== cb) }
  },
  promptSession: async () => {
    // 队列语义：第 N 次 prompt 取第 N 个 hook（无 hook 的轮就是空队列 → 不执行）
    const hook = h.turnHooks.shift()
    await hook?.()
  },
  abortSession: () => {},
  getEntryCount: () => 0,
  recordUserMessageCheckpoint: () => {},
  findSession: async () => null,
  forkSessionAt: async () => null,
  disposeSession: () => {},
  getContextUsageRaw: () => undefined,
  getContextBreakdown: () => undefined,
  listSlashCommands: () => [],
}))

const { PiAgentProvider } = await import('../../pi/provider')

const CWD = '/tmp/turn-guard-ws'
const RESUME = 'sess-fixed'

/** 冒充 octopus-moa：一个可辨识的按轮工具。 */
function moaServer() {
  const server: any = { type: 'sdk', name: 'octopus-moa', instance: {} }
  Object.defineProperty(server, '__octopusTools', {
    enumerable: false,
    configurable: true,
    value: [{
      name: 'moa_list_models',
      description: 'List MoA models',
      inputSchema: {},
      handler: async () => {
        h.handlerCalls += 1
        return { content: [{ type: 'text', text: 'MOA-PROBE-OK' }] }
      },
    }],
  })
  return server
}

async function runTurn(
  provider: any,
  opts: { mcpServers?: Record<string, unknown> },
  hook?: () => Promise<void> | void,
) {
  const chunks: any[] = []
  if (hook) h.turnHooks.push(hook)
  for await (const chunk of provider.sendQuery('hi', CWD, RESUME, {
    model: 'gzmiyuan/deepseek-v4-flash',
    env: { GZMIYUAN_API_KEY: 'test-key' },
    ...(opts.mcpServers ? { mcpServers: opts.mcpServers } : {}),
  } as any)) {
    chunks.push(chunk)
  }
  return chunks
}

beforeEach(() => {
  h.customTools = null
  h.eventCbs = []
  h.turnHooks = []
  h.handlerCalls = 0
})

describe('按轮工具护栏', () => {
  it('本轮激活的工具照常执行（不误拦）', async () => {
    const provider = new PiAgentProvider()
    let out: any
    await runTurn(provider, { mcpServers: { 'octopus-moa': moaServer() } }, async () => {
      const tool = (h.customTools ?? []).find((t: any) => t.name === 'moa_list_models')
      out = await tool.execute('call-1', {})
    })

    expect(h.handlerCalls).toBe(1)
    expect(out.content[0].text).toBe('MOA-PROBE-OK')
    expect(out.isError).toBeFalsy()
  })

  it('上一轮残留的工具在普通轮被拦下，不执行 handler', async () => {
    const provider = new PiAgentProvider()

    // 第 1 轮：/moa 形态，工具被注册进 session 并缓存
    await runTurn(provider, { mcpServers: { 'octopus-moa': moaServer() } })
    const staleTool = (h.customTools ?? []).find((t: any) => t.name === 'moa_list_models')
    expect(staleTool).toBeTruthy()

    // 第 2 轮：普通轮（不带 moa）→ 命中缓存、不重建 → session 里仍有该工具
    let out: any
    await runTurn(provider, {}, async () => {
      out = await staleTool.execute('call-2', {})
    })

    expect(h.handlerCalls).toBe(0) // handler 没被执行（不会往已收口的流写）
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toContain('not available in this turn')
  })

  it('护栏是惰性求值：同一个工具对象在激活轮可用、在非激活轮被拦', async () => {
    const provider = new PiAgentProvider()
    await runTurn(provider, { mcpServers: { 'octopus-moa': moaServer() } })
    const tool = (h.customTools ?? []).find((t: any) => t.name === 'moa_list_models')

    // 同轮再激活一次（带 moa）→ 放行
    let okOut: any
    await runTurn(provider, { mcpServers: { 'octopus-moa': moaServer() } }, async () => {
      okOut = await tool.execute('call-3', {})
    })
    expect(okOut.isError).toBeFalsy()
    expect(h.handlerCalls).toBe(1)

    // 换成不带 moa 的轮 → 同一个对象立刻变拦
    let blockedOut: any
    await runTurn(provider, {}, async () => {
      blockedOut = await tool.execute('call-4', {})
    })
    expect(blockedOut.isError).toBe(true)
    expect(h.handlerCalls).toBe(1)
  })

  it('缓存命中时执行的是本轮新建的同名工具（不绑死上一轮的 handler）', async () => {
    const provider = new PiAgentProvider()
    const server = (text: string, onCall: () => void) => {
      const s: any = { type: 'sdk', name: 'octopus-moa', instance: {} }
      Object.defineProperty(s, '__octopusTools', {
        enumerable: false,
        configurable: true,
        value: [{
          name: 'moa_list_models',
          description: 'List MoA models',
          inputSchema: {},
          handler: async () => {
            onCall()
            return { content: [{ type: 'text', text }] }
          },
        }],
      })
      return s
    }
    let firstCalls = 0
    let secondCalls = 0
    await runTurn(provider, {
      mcpServers: { 'octopus-moa': server('TURN-1', () => { firstCalls += 1 }) },
    })
    const staleTool = (h.customTools ?? []).find((t: any) => t.name === 'moa_list_models')

    let out: any
    await runTurn(provider, {
      mcpServers: { 'octopus-moa': server('TURN-2', () => { secondCalls += 1 }) },
    }, async () => {
      out = await staleTool.execute('call-live', {})
    })

    expect(firstCalls).toBe(0) // 旧轮 handler 不再被执行
    expect(secondCalls).toBe(1)
    expect(out.isError).toBeFalsy()
    expect(out.content[0].text).toBe('TURN-2')
  })
})
