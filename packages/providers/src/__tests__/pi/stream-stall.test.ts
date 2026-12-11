// Regression: a model stream that emits one token and then goes silent must
// surface IDLE_TIMEOUT instead of holding the chat turn forever.
// 2026-12-10 incident: pi turn stayed open 1h41m after the last token.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { PiAgentProvider } from '../../pi/provider'

let server: http.Server
let baseUrl = ''
const sockets = new Set<import('node:net').Socket>()

beforeAll(async () => {
  // Accepts the request, emits one delta, then keeps the connection open forever.
  server = http.createServer((req, res) => {
    req.resume()
    if (req.method !== 'POST' || !(req.url ?? '').includes('/chat/completions')) {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.flushHeaders?.()
    const chunk = {
      id: 'chunk-1',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'stall-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'hello' }, finish_reason: null }],
    }
    res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address() as any
  baseUrl = `http://127.0.0.1:${addr.port}/v1`
})

afterAll(async () => {
  for (const s of sockets) { try { s.destroy() } catch { /* ignore */ } }
  await new Promise<void>((r) => server.close(() => r()))
  delete process.env.DASHSCOPE_API_KEY
})

describe('pi stream stall watchdog', () => {
  it('silent stream after the first token yields IDLE_TIMEOUT (not an endless turn)', async () => {
    process.env.DASHSCOPE_API_KEY = 'test-key'
    const cwd = path.join(os.tmpdir(), 'octo-stall-test')
    fs.mkdirSync(cwd, { recursive: true })

    const controller = new AbortController()
    const chunks: any[] = []
    // Safety valve only: with the watchdog this never fires.
    const safety = setTimeout(() => controller.abort(), 10_000)

    for await (const c of new PiAgentProvider().sendQuery('say hello', cwd, undefined, {
      model: 'dashscope/stall-model',
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'Focus on stall tests.' },
      env: { DASHSCOPE_API_KEY: 'test-key' },
      customProviders: {
        dashscope: {
          base_url: baseUrl,
          api: 'openai-completions',
          env_key: 'DASHSCOPE_API_KEY',
          models: [{ id: 'stall-model', name: 'Stall', context_window: 131072, max_tokens: 4096, reasoning: false }],
        },
      },
      firstEventTimeoutMs: 10_000,
      streamIdleTimeoutMs: 1_500,
      backgroundWaitTimeoutMs: 20_000,
      abortSignal: controller.signal,
    }) as AsyncGenerator<any>) {
      chunks.push(c)
      if (c.type === 'error') break
    }
    clearTimeout(safety)

    expect(
      chunks.some((c) => c.type === 'text_delta' && String(c.content ?? '').includes('hello')),
      'stream must be live before the stall',
    ).toBe(true)

    // Pi reports the effective prompt (identity + append + <skills>/<cwd>) so
    // the debug inspector can show what the model actually received.
    const init = chunks.find((c) => c.type === 'system_init')
    expect(init?.data?.systemPrompt).toContain('You are running on the Octopus platform.')
    expect(init?.data?.systemPrompt).toContain('Focus on stall tests.')

    const error = chunks.find((c) => c.type === 'error')
    expect(error?.code).toBe('IDLE_TIMEOUT')
    expect(error?.sdkTerminalReason).toBe('idle_timeout')
  }, 30_000)
})
