/**
 * 子代理写隔离 —— 每个写型子代理一个独立 git worktree。
 *
 * 2026-12-08 P1。设计参考 Pi 官方 subagent 扩展家族
 * （`@teelicht/pi-superagents` docs/worktrees.md 的 internals 一节）：
 *
 *   1. `git worktree add` 给每个 agent 一个 worktree，默认根目录在仓根的
 *      `.worktrees/`（我们收在 `.octopus/worktrees/`，避免和其他工具的约定撞车）；
 *   2. 每个 agent 在自己的 worktree cwd 里跑；
 *   3. 捕获 diff 之前先摘掉合成出来的 helper 路径（node_modules 软链）；
 *   4. `git add -A && git diff --cached` 捕获全部改动；
 *   5. diff stat 进返回值，完整 patch 落到产物目录；
 *   6. worktree 与临时分支自动清理。
 *
 * 三条我们自己的额外规则：
 *   - **父工作树必须干净**。脏树上开 worktree，子代理会看到一份「别人没提交的
 *     改动」的 HEAD 快照，产出无法归因。宁可失败，不静默降级。
 *   - **不自动合入**。patch 只是产物，合不合由人或主会话决定 —— 子代理不是人。
 *   - **隔离失败不静默**。调用方必须拿到明确原因（见 `WorktreeError.code`），
 *     只能显式选择「降级共享 cwd」或「放弃这次委派」。
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const exec = promisify(execFile)

export interface WorktreeDiff {
  /** `git diff --stat` 的末行摘要，例如 `3 files changed, 42 insertions(+)`。 */
  stat: string
  /** 完整 patch 的绝对路径；没有改动时为 null。 */
  patchPath: string | null
  /** 改动文件数。 */
  files: number
}

export interface WorktreeHandle {
  /** 子代理应该使用的 cwd。 */
  path: string
  /** 临时分支名（清理时删）。 */
  branch: string
  /** 捕获 diff 并清理。keep=true 时保留 worktree 供人检查。 */
  dispose: (opts?: { keep?: boolean }) => Promise<WorktreeDiff | null>
}

export type WorktreeErrorCode =
  | 'not-a-git-repo'
  | 'dirty-working-tree'
  | 'worktree-add-failed'
  | 'git-missing'

export class WorktreeError extends Error {
  constructor(
    readonly code: WorktreeErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WorktreeError'
  }
}

/** `.octopus/` 是我们的产物根；它必须被忽略，否则 worktree 自己会变成「未跟踪改动」。 */
const OCTOPUS_DIR = '.octopus'
const WORKTREES_DIR = `${OCTOPUS_DIR}/worktrees`
const RUNS_DIR = `${OCTOPUS_DIR}/subagent-runs`

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec('git', args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    return stdout
  } catch (err: unknown) {
    const e = err as { code?: string; stderr?: string | Buffer; message?: string }
    if (e.code === 'ENOENT') {
      throw new WorktreeError('git-missing', 'git executable not found on PATH')
    }
    throw new WorktreeError('worktree-add-failed', (e.stderr?.toString() || e.message || 'git failed').trim())
  }
}

/** 父目录是不是 git 工作树。非 git 目录（普通文件夹）不该因为要隔离而报错。 */
export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    const out = await git(cwd, ['rev-parse', '--is-inside-work-tree'])
    return out.trim() === 'true'
  } catch {
    return false
  }
}

/** 工作树是否干净。未跟踪文件也算脏 —— 它们会同样出现在每个 worktree 的 HEAD 快照之外。 */
export async function isWorkingTreeClean(cwd: string): Promise<boolean> {
  const out = await git(cwd, ['status', '--porcelain'])
  return out.trim().length === 0
}

/** 确保 `<cwd>/.octopus/worktrees` 与 `subagent-runs` 被 git 忽略。 */
function ensureIgnored(repoCwd: string): void {
  const gitignore = join(repoCwd, '.gitignore')
  let content = ''
  if (existsSync(gitignore)) {
    try {
      content = readFileSync(gitignore, 'utf-8')
    } catch {
      content = ''
    }
  }
  const lines = content.split(/\r?\n/)
  if (lines.some((l) => l.trim() === `${OCTOPUS_DIR}/` || l.trim() === OCTOPUS_DIR)) return
  const next = (content.endsWith('\n') || content === '' ? content : `${content}\n`) +
    `\n# Octopus 子代理产物（worktree / patch）\n${OCTOPUS_DIR}/\n`
  writeFileSync(gitignore, next, 'utf-8')
}

function slug(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'agent'
}

/**
 * 给一个写型子代理开 worktree。
 *
 * 抛 `WorktreeError` 的三种情况都由调用方显式处理（不许 catch 完当没发生）：
 * 非 git 仓 / 工作树脏 / git 命令失败。
 */
export async function createSubagentWorktree(
  repoCwd: string,
  label: string,
  runId: string,
): Promise<WorktreeHandle> {
  const repo = resolve(repoCwd)
  if (!(await isGitRepo(repo))) {
    throw new WorktreeError('not-a-git-repo', `${repo} is not a git work tree`)
  }
  if (!(await isWorkingTreeClean(repo))) {
    throw new WorktreeError(
      'dirty-working-tree',
      `${repo} has uncommitted changes — commit or stash first so the sub-agent's diff can be attributed`,
    )
  }

  ensureIgnored(repo)
  const wtRoot = join(repo, WORKTREES_DIR)
  mkdirSync(wtRoot, { recursive: true })

  const suffix = runId.replace(/[^a-zA-Z0-9]/g, '').slice(-8) || Date.now().toString(36)
  const branch = `octo-sub/${slug(label)}-${suffix}`
  const path = join(wtRoot, `${slug(label)}-${suffix}`)

  await git(repo, ['worktree', 'add', '-b', branch, path, 'HEAD'])

  // node_modules 软链：子代理跑 tsc / vitest 时需要依赖，但不该在每个 worktree 里
  // 重新 install。软链在捕获 diff 之前会被摘掉（不能被当成改动）。
  const nm = join(repo, 'node_modules')
  const nmLink = join(path, 'node_modules')
  let linkedNodeModules = false
  if (existsSync(nm) && !existsSync(nmLink)) {
    try {
      symlinkSync(nm, nmLink, 'junction')
      linkedNodeModules = true
    } catch {
      // Windows 上偶发权限问题 —— 不是致命错误，子代理只是装不了依赖。
    }
  }

  const captured: WorktreeDiff | null = null
  void captured

  return {
    path,
    branch,
    dispose: async ({ keep = false } = {}) => {
      let diff: WorktreeDiff | null = null
      try {
        // 先摘掉合成路径，避免 node_modules 软链出现在 diff 里。
        if (linkedNodeModules) {
          try {
            await git(path, ['rm', '--cached', '-r', '--ignore-unmatch', 'node_modules'])
          } catch {
            // 没被跟踪就什么都不用做
          }
        }
        await git(path, ['add', '-A'])
        const statRaw = await git(path, ['diff', '--cached', '--stat'])
        const stat = statRaw.trim().split('\n').filter(Boolean).pop() ?? ''
        const patch = await git(path, ['diff', '--cached'])
        const files = Number(/(\d+) files? changed/.exec(stat)?.[1] ?? 0)

        if (patch.trim()) {
          const runDir = join(repo, RUNS_DIR, runId)
          mkdirSync(runDir, { recursive: true })
          const patchPath = join(runDir, 'changes.patch')
          writeFileSync(patchPath, patch, 'utf-8')
          diff = { stat, patchPath, files }
        } else {
          diff = { stat: '', patchPath: null, files: 0 }
        }
      } catch {
        diff = null
      } finally {
        if (!keep) {
          try {
            await git(repo, ['worktree', 'remove', '--force', path])
          } catch {
            // worktree 已不在或删不掉，不阻塞主流程
          }
          try {
            await git(repo, ['branch', '-D', branch])
          } catch {
            // 分支可能已被合并/删除
          }
        }
      }
      return diff
    },
  }
}
