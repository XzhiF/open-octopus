/**
 * 子代理写隔离回归（2026-12-08 P1）。
 *
 * 设计参考 Pi 官方 subagent 扩展（`@teelicht/pi-superagents` 的 worktrees internals）：
 * 每个写型子代理一个 `git worktree add`，跑完 `git diff --cached` 抓 patch，自动清理。
 *
 * 我们额外钉住两条自己的规则：
 *   - **父工作树脏就拒绝**（脏树上开的 worktree 会看到一份不可归因的 HEAD 快照）；
 *   - **不自动合入**（patch 只是产物，合不合由人决定）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSubagentWorktree, isGitRepo, isWorkingTreeClean, WorktreeError } from '../../pi/subagent-worktree'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', windowsHide: true })
}

/** 建一个有一次提交的干净仓。 */
function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'octo-wt-'))
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'test@octopus.local'])
  git(root, ['config', 'user.name', 'Octopus Test'])
  writeFileSync(join(root, 'README.md'), '# test\n', 'utf-8')
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'init'])
  return root
}

let repo: string | null = null

beforeEach(() => {
  repo = makeRepo()
})

afterEach(() => {
  if (repo && existsSync(repo)) rmSync(repo, { recursive: true, force: true })
  repo = null
})

describe('subagent worktree 隔离', () => {
  it('识别 git 仓与干净工作树', async () => {
    expect(await isGitRepo(repo!)).toBe(true)
    expect(await isWorkingTreeClean(repo!)).toBe(true)

    writeFileSync(join(repo!, 'dirty.txt'), 'x', 'utf-8')
    expect(await isWorkingTreeClean(repo!)).toBe(false)
  })

  it('非 git 目录报 not-a-git-repo，而不是静默降级', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'octo-plain-'))
    try {
      await expect(createSubagentWorktree(plain, 'scout', 'run1')).rejects.toMatchObject({
        code: 'not-a-git-repo',
      })
    } finally {
      rmSync(plain, { recursive: true, force: true })
    }
  })

  it('父工作树脏时拒绝（改动无法归因）', async () => {
    writeFileSync(join(repo!, 'dirty.txt'), 'x', 'utf-8')
    await expect(createSubagentWorktree(repo!, 'writer', 'run2')).rejects.toMatchObject({
      code: 'dirty-working-tree',
    })
  })

  it('干净树上开 worktree：子代理的改动被捕获成 patch，worktree 被清理', async () => {
    const wt = await createSubagentWorktree(repo!, 'writer', 'run-abc123')
    expect(existsSync(wt.path)).toBe(true)
    expect(wt.branch).toContain('octo-sub/writer')

    // 子代理在自己的 worktree 里写文件
    writeFileSync(join(wt.path, 'feature.ts'), 'export const x = 1\n', 'utf-8')
    mkdirSync(join(wt.path, 'src'), { recursive: true })
    writeFileSync(join(wt.path, 'src', 'nested.ts'), 'export const y = 2\n', 'utf-8')

    const diff = await wt.dispose()
    expect(diff).not.toBeNull()
    expect(diff!.files).toBe(2)
    expect(diff!.stat).toContain('2 files changed')
    expect(diff!.patchPath).toBeTruthy()
    const patch = readFileSync(diff!.patchPath!, 'utf-8')
    expect(patch).toContain('feature.ts')
    expect(patch).toContain('src/nested.ts')

    // 自动清理：worktree 目录与临时分支都不该留下
    expect(existsSync(wt.path)).toBe(false)
    const branches = git(repo!, ['branch', '--list']).toString()
    expect(branches).not.toContain('octo-sub/writer-run-abc123')

    // 主仓不受影响（没有自动合入）
    expect(existsSync(join(repo!, 'feature.ts'))).toBe(false)
  })

  it('自动忽略 .octopus/，避免 worktree 自己变成未跟踪改动', async () => {
    const wt = await createSubagentWorktree(repo!, 'scout', 'run-ignore1')
    await wt.dispose()
    const gitignore = readFileSync(join(repo!, '.gitignore'), 'utf-8')
    expect(gitignore).toContain('.octopus/')
  })

  it('没有改动时返回 0 文件、不写 patch', async () => {
    const wt = await createSubagentWorktree(repo!, 'reader', 'run-nochange')
    const diff = await wt.dispose()
    expect(diff).not.toBeNull()
    expect(diff!.files).toBe(0)
    expect(diff!.patchPath).toBeNull()
  })

  it('keep=true 时保留 worktree 供人检查', async () => {
    const wt = await createSubagentWorktree(repo!, 'writer', 'run-keep1')
    writeFileSync(join(wt.path, 'wip.ts'), 'wip\n', 'utf-8')
    await wt.dispose({ keep: true })
    expect(existsSync(wt.path)).toBe(true)
    rmSync(wt.path, { recursive: true, force: true })
  })

  it('WorktreeError 带 code，调用方能分支处理', async () => {
    const err = new WorktreeError('dirty-working-tree', 'boom')
    expect(err.code).toBe('dirty-working-tree')
    expect(err.name).toBe('WorktreeError')
    expect(err).toBeInstanceOf(Error)
  })
})
