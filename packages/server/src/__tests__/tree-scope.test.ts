// 目录统一的寻址层（2026-12-03）：scope 语法 / rootKey 归一 / 可写判定。
//
// 三条不变量在这里钉死：
//   1. 同一根的不同入口（workspace:<id> / cabin:<id>）必须拿到同一个 rootKey
//      —— 这是「classic 与全舱共用一份 Yjs 实例」的前提；
//   2. rootKey 与平台大小写无关（Windows 同一目录不能分裂成两个 key）；
//   3. 可写 = 舱 cwd / 舱内工作树 / 带任务的 workspace；项目 main_path 永远只读（D1=A）。

import { describe, it, expect, beforeEach } from 'vitest'
import path from 'path'
import {
  parseScope,
  normalizeRoot,
  rootKeyFor,
  resolveTreeScope,
  setTreeScopeResolver,
  createTreeScopeResolver,
  type TreeScopeResolver,
} from '../services/tree-scope'

const CABIN_PATH = process.platform === 'win32' ? 'C:/ws/cabin' : '/ws/cabin'
const WORKTREE = path.join(CABIN_PATH, 'projects', 'ledger')
const MAIN_PATH = process.platform === 'win32' ? 'C:/src/octopus' : '/src/octopus'
/** 作业详情「文件」页签的根（task home）：独立于舱与项目。 */
const TASK_HOME = process.platform === 'win32' ? 'C:/ws/tasks/t1' : '/ws/tasks/t1'

const fakeResolver: TreeScopeResolver = {
  findWorkspacePath: (id) => (id === 'ws-cabin' ? CABIN_PATH : id === 'ws-task' ? WORKTREE : null),
  findCabinPath: (id) => (id === 'c1' ? CABIN_PATH : null),
  findRepoRoot: (cabinId, repo) => (cabinId === 'c1' && repo === 'ledger' ? WORKTREE : null),
  findTaskHome: (id) => (id === 't1' ? TASK_HOME : null),
  isWritableRoot: (root) => normalizeRoot(root) !== normalizeRoot(MAIN_PATH),
}

beforeEach(() => {
  setTreeScopeResolver(null)
})

describe('parseScope · scope 语法', () => {
  it('四种入口都能解析（含 2026-12-07 新加的 task home）', () => {
    expect(parseScope('workspace:ws-1')).toEqual({ kind: 'workspace', workspaceId: 'ws-1' })
    expect(parseScope('cabin:c1')).toEqual({ kind: 'cabin', cabinId: 'c1' })
    expect(parseScope('cabin:c1:repo:ledger')).toEqual({
      kind: 'cabin-repo',
      cabinId: 'c1',
      repoName: 'ledger',
    })
    expect(parseScope('task:t-9')).toEqual({ kind: 'task', taskId: 't-9' })
  })

  it('repo 名带 URL 编码 / 冒号也能取回来', () => {
    expect(parseScope('cabin:c1:repo:a%2Fb')).toEqual({ kind: 'cabin-repo', cabinId: 'c1', repoName: 'a/b' })
  })

  it('语法不对一律 null（不碰磁盘）', () => {
    expect(parseScope('')).toBeNull()
    expect(parseScope('workspace:')).toBeNull()
    expect(parseScope('task:')).toBeNull()
    expect(parseScope('cabin')).toBeNull()
    expect(parseScope('cabin:c1:repo')).toBeNull()
    expect(parseScope('cabin:c1:bogus:ledger')).toBeNull()
    expect(parseScope('C:/abs/path')).toBeNull()
  })
})

describe('rootKeyFor · 同一根只有一个 key', () => {
  it('win 大小写 / 尾部分隔符 / 相对段都归一到同一 key', () => {
    const key = rootKeyFor(CABIN_PATH)
    expect(rootKeyFor(CABIN_PATH.toLowerCase())).toBe(key)
    expect(rootKeyFor(`${CABIN_PATH}${path.sep}`)).toBe(key)
    expect(rootKeyFor(path.join(CABIN_PATH, 'projects', '..'))).toBe(key)
    expect(key.startsWith('t:')).toBe(true)
  })

  it('不同目录不同 key', () => {
    expect(rootKeyFor(CABIN_PATH)).not.toBe(rootKeyFor(WORKTREE))
  })
})

describe('resolveTreeScope · 入口合流', () => {
  it('resolver 未装配 → null（调用方必须拒连，不能退化成空 doc）', () => {
    expect(resolveTreeScope('cabin:c1')).toBeNull()
  })

  it('cabin:<id> 与 workspace:<同 path 的 id> 拿到同一个 rootKey', () => {
    setTreeScopeResolver(fakeResolver)
    const viaCabin = resolveTreeScope('cabin:c1')
    const viaWorkspace = resolveTreeScope('workspace:ws-cabin')
    expect(viaCabin?.rootKey).toBe(viaWorkspace?.rootKey)
    expect(viaCabin?.root).toBe(viaWorkspace?.root)
  })

  it('工作树入口解析到 worktree 目录 + 可写 mode=full', () => {
    setTreeScopeResolver(fakeResolver)
    const target = resolveTreeScope('cabin:c1:repo:ledger')
    expect(target?.root).toBe(path.resolve(WORKTREE))
    expect(target?.writable).toBe(true)
    expect(target?.mode).toBe('full')
  })

  it('只读根 → mode=structure（不搬文件内容）', () => {
    setTreeScopeResolver({ ...fakeResolver, isWritableRoot: () => false })
    const target = resolveTreeScope('cabin:c1')
    expect(target?.writable).toBe(false)
    expect(target?.mode).toBe('structure')
  })

  it('查不到的 id / 项目 / 任务 → null', () => {
    setTreeScopeResolver(fakeResolver)
    expect(resolveTreeScope('cabin:nope')).toBeNull()
    expect(resolveTreeScope('cabin:c1:repo:nope')).toBeNull()
    expect(resolveTreeScope('workspace:nope')).toBeNull()
    expect(resolveTreeScope('task:nope')).toBeNull()
  })

  it('task home 也能解析（作业详情文件页签）', () => {
    setTreeScopeResolver(fakeResolver)
    const target = resolveTreeScope('task:t1')
    expect(target?.kind).toBe('task')
    expect(target?.root).toBe(path.resolve(TASK_HOME))
    expect(target?.rootKey).toBe(rootKeyFor(TASK_HOME))
  })
})

describe('createTreeScopeResolver · 可写判定（D1=A）', () => {
  const resolver = createTreeScopeResolver({
    workspaceDAO: {
      findPathById: (id) => (id === 'ws-cabin' ? CABIN_PATH : id === 'ws-task' ? WORKTREE : null),
      findByPath: (p) =>
        normalizeRoot(p) === normalizeRoot(MAIN_PATH) ? { task_id: null } : null,
    },
    cabin: {
      get: (id) => (id === 'c1' ? { path: CABIN_PATH } : (() => { throw new Error('nope') })()),
      list: () => [{ path: CABIN_PATH }],
      listRepos: () => [
        {
          name: 'ledger',
          main_path: MAIN_PATH,
          worktree_path: WORKTREE,
        },
      ],
    },
    resolveRepoMainPath: (_cabinPath, entry) => entry.main_path ?? null,
    resolveTaskHome: (taskId) => (taskId === 't1' ? TASK_HOME : null),
  })

  it('舱 cwd 可写', () => {
    expect(resolver.isWritableRoot(CABIN_PATH)).toBe(true)
  })

  it('舱内 projects/** 工作树可写', () => {
    expect(resolver.isWritableRoot(WORKTREE)).toBe(true)
    expect(resolver.isWritableRoot(path.join(CABIN_PATH, 'projects', 'other', 'deep'))).toBe(true)
  })

  it('项目 main_path（共享主仓）只读', () => {
    expect(resolver.isWritableRoot(MAIN_PATH)).toBe(false)
  })

  it('项目根解析：worktree 优先，其次 main_path', () => {
    expect(resolver.findRepoRoot('c1', 'ledger')).toBe(WORKTREE)
    expect(resolver.findRepoRoot('c1', 'missing')).toBeNull()
    expect(resolver.findCabinPath('c1')).toBe(CABIN_PATH)
    expect(resolver.findCabinPath('missing')).toBeNull()
  })
})
