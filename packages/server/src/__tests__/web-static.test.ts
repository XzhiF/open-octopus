import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createWebStaticHandler } from '../web/static'

interface Captured {
  status: number
  headers: Record<string, string>
  body: Buffer | string | null
}

function makeRes(): { res: ServerResponse; out: Captured } {
  const out: Captured = { status: 0, headers: {}, body: null }
  const res = {
    writeHead(status: number, headers: Record<string, string>) {
      out.status = status
      out.headers = headers
      return this
    },
    end(body?: Buffer | string) {
      if (body !== undefined) out.body = body
      return this
    },
  } as unknown as ServerResponse
  return { res, out }
}

function call(
  handler: (req: IncomingMessage, res: ServerResponse) => boolean,
  url: string,
  headers: Record<string, string> = {},
): Captured | null {
  const { res, out } = makeRes()
  const req = { method: 'GET', url, headers: { host: '127.0.0.1', ...headers } } as unknown as IncomingMessage
  const handled = handler(req, res)
  return handled ? out : null
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'octo-web-static-'))
  dirs.push(root)
  fs.writeFileSync(path.join(root, 'index.html'), '<html></html>')
  fs.mkdirSync(path.join(root, 'cabin', 'classic'), { recursive: true })
  fs.writeFileSync(path.join(root, 'cabin', 'classic', 'xiyin-idle.webp'), 'RIFFxxxxWEBP')
  return root
}

describe('createWebStaticHandler 缓存校验', () => {
  it('静态图带 ETag / Last-Modified 且有新鲜期；HTML 仍 no-cache', () => {
    const handler = createWebStaticHandler(makeRoot())!
    const first = call(handler, '/cabin/classic/xiyin-idle.webp')!
    expect(first.status).toBe(200)
    expect(first.headers['Content-Type']).toBe('image/webp')
    // 同源下换图不能再走网络（连接/事件循环会被 SSE 与轮询占满）
    expect(first.headers['Cache-Control']).toContain('max-age=3600')
    expect(first.headers['Cache-Control']).toContain('stale-while-revalidate')
    expect(first.headers.ETag).toMatch(/^W\/"/)
    expect(first.headers['Last-Modified']).toBeTruthy()

    const html = call(handler, '/')!
    expect(html.headers['Cache-Control']).toBe('no-cache')

    const again = call(handler, '/cabin/classic/xiyin-idle.webp', { 'if-none-match': first.headers.ETag! })!
    expect(again.status).toBe(304)
    expect(again.body).toBeNull()

    const byDate = call(handler, '/cabin/classic/xiyin-idle.webp', {
      'if-modified-since': first.headers['Last-Modified']!,
    })!
    expect(byDate.status).toBe(304)
  })

  it('文件更新后 ETag 变化 → 重新 200', () => {
    const root = makeRoot()
    const handler = createWebStaticHandler(root)!
    const first = call(handler, '/cabin/classic/xiyin-idle.webp')!
    fs.writeFileSync(path.join(root, 'cabin', 'classic', 'xiyin-idle.webp'), 'RIFFyyyyyyyyWEBP')
    const changed = call(handler, '/cabin/classic/xiyin-idle.webp', { 'if-none-match': first.headers.ETag! })!
    expect(changed.status).toBe(200)
    expect(changed.headers.ETag).not.toBe(first.headers.ETag)
  })

  it('SPA 路由仍回落 index.html，/assets 缺失仍 404', () => {
    const handler = createWebStaticHandler(makeRoot())!
    const spa = call(handler, '/cabin/da282a9b')!
    expect(spa.status).toBe(200)
    expect(spa.headers['Content-Type']).toBe('text/html; charset=utf-8')
    const missing = call(handler, '/assets/nope.js')!
    expect(missing.status).toBe(404)
  })
})
