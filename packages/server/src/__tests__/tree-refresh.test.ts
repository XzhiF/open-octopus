// /api/tree/refresh 的房间语义（2026-12-04 修复回归）
//
// 老实现用 getOrCreateYDoc 拿 doc：在没有活跃 WS 连接的根上会造出一个
// `conns.size === 0` 的房间 —— 那个房间永远走不到 ws.on("close") 的回收分支
// （没有连接可断），doc 全树 + chokidar watcher 就常驻到进程重启。
//
// 这里钉死：没人看的时候 refresh 必须是纯 no-op，绝不产生房间、绝不启动 watcher。

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createTreeRoutes } from '../routes/tree-routes'
import { peekYDoc, treeRoomStats } from '../routes/yjs-ws'
import { setTreeScopeResolver, type TreeScopeResolver } from '../services/tree-scope'

let root = ''
let resolver: TreeScopeResolver

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'octo-tree-refresh-'))
  fs.mkdirSync(path.join(root, 'docs'))
  fs.writeFileSync(path.join(root, 'docs', 'a.md'), 'hi')
  resolver = {
    findWorkspacePath: (id) => (id === 'ws-1' ? root : null),
    findCabinPath: () => null,
    findRepoRoot: () => null,
    isWritableRoot: () => true,
  }
  setTreeScopeResolver(resolver)
})

afterEach(() => {
  setTreeScopeResolver(null)
  try {
    fs.rmSync(root, { recursive: true, force: true })
  } catch {
    // 临时目录清理失败不影响断言
  }
})

const post = (scope: string) => {
  const router = createTreeRoutes()
  return router.request(`/refresh?scope=${encodeURIComponent(scope)}`, { method: 'POST' })
}

describe('POST /api/tree/refresh · 房间语义', () => {
  it('没有活跃房间时是纯 no-op：不建房间、不启 watcher', async () => {
    const before = treeRoomStats()

    const res = await post('workspace:ws-1')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, rebuilt: false })

    // 关键断言：房间没有被造出来
    expect(peekYDoc('workspace:ws-1')).toBeNull()
    const after = treeRoomStats()
    expect(after.rooms).toBe(before.rooms)
    expect(after.watchers).toBe(before.watchers)
  })

  it('非法 scope 直接 404，也不建房间', async () => {
    const res = await post('workspace:不存在')
    expect(res.status).toBe(404)
    expect(peekYDoc('workspace:不存在')).toBeNull()
  })

  it('缺 scope 参数 → 400', async () => {
    const router = createTreeRoutes()
    const res = await router.request('/refresh', { method: 'POST' })
    expect(res.status).toBe(400)
  })

  it('根目录不存在 → 404（不因为读盘失败去建房间）', async () => {
    fs.rmSync(root, { recursive: true, force: true })
    const res = await post('workspace:ws-1')
    expect(res.status).toBe(404)
    expect(peekYDoc('workspace:ws-1')).toBeNull()
  })
})
