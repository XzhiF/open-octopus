'use client'

// classic 变更窗（2026-12-02 用户 · 原型 docs/cabin-design/classic-v7.html）：
// 本舱 cwd 的工作区改动（git diff HEAD + 未跟踪），文件级 +/−，只读。
// 口径与全舱「本舱变更」同一份：GET /api/cabins/:id/worktree-changes；
// 提交 / 验收 / 归档仍在任务里做 —— 这里不提供任何写操作。

import { useCallback, useEffect, useState } from 'react'
import { GitCompare, RefreshCw } from 'lucide-react'
import {
  getCabinWorktreeChanges,
  type CabinWorktreeChangeFile,
  type CabinWorktreeChanges,
} from '@/lib/cabin-api'
import { cn } from '@/lib/utils'
import { useCabinContext } from '../cabin-provider'
import { WbH, WbNote } from './ui'

const STATUS_TONE: Record<string, string> = {
  A: 'border-pop-green/50 text-pop-green',
  D: 'border-pop-red/50 text-pop-red',
  R: 'border-pop-cyan/50 text-pop-cyan',
  C: 'border-pop-cyan/50 text-pop-cyan',
  M: 'border-pop-amber/50 text-pop-amber',
  T: 'border-pop-amber/50 text-pop-amber',
  '?': 'border-pop-bd text-pop-dim',
}

const REFRESH_MS = 10_000

export function CabinChanges() {
  const { cabinId, cabin } = useCabinContext()
  const [data, setData] = useState<CabinWorktreeChanges | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    getCabinWorktreeChanges(cabinId)
      .then((res) => {
        if (!alive) return
        setData(res)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!alive) return
        setError(err instanceof Error ? err.message : '读取本舱变更失败')
      })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [cabinId, reload])

  // 10s 兜底刷新：原型「按文件读 git status」同一口径。
  useEffect(() => {
    const timer = window.setInterval(() => setReload((v) => v + 1), REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [])

  const refresh = useCallback(() => setReload((v) => v + 1), [])

  const files = data?.repos.flatMap((repo) => repo.files.map((file) => ({ repo: repo.name, file }))) ?? []
  const adds = files.reduce((sum, row) => sum + row.file.adds, 0)
  const dels = files.reduce((sum, row) => sum + row.file.dels, 0)
  const branch = data?.repos[0]?.branch ?? null
  const repoError = data?.repos.find((repo) => repo.error)?.error ?? null

  return (
    <div data-testid="cabin-changes-body">
      <WbH
        icon={GitCompare}
        title="变更"
        cap={`${data?.dir ?? cabin?.path ?? '—'}${branch ? ` · ⎇ ${branch}` : ''} · ${files.length ? `${files.length} 个文件` : '工作区干净'}`}
      >
        <span className="ui-font ml-2 shrink-0 rounded-full border border-pop-bd px-2 py-px text-[9.5px] text-pop-dim">
          只读
        </span>
        <button
          type="button"
          title="重新读 cwd 工作区"
          aria-label="刷新变更"
          data-testid="cabin-changes-refresh"
          onClick={refresh}
          className="grid size-6 shrink-0 place-items-center rounded-md text-pop-dim transition-colors hover:bg-white/[0.07] hover:text-pop-ink"
        >
          <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
        </button>
      </WbH>

      {loading && !data ? (
        <div className="py-6 text-center text-[11px] text-pop-dim">读本舱 cwd 工作区…</div>
      ) : error && !data ? (
        <div className="rounded-xl border-[1.5px] border-dashed border-pop-red/40 p-5 text-center text-[11px] text-pop-red/80">
          {error}
        </div>
      ) : files.length === 0 ? (
        <div className="rounded-xl border-[1.5px] border-dashed border-pop-bd p-6 text-center text-[11px] text-pop-dim">
          {repoError
            ? `本舱 cwd 不可比：${repoError} · 变更入口只在 cwd 本身是独立 git 仓库时有内容`
            : '工作区干净 · 没有未提交的改动'}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border-[1.5px] border-pop-bd" data-testid="cabin-changes-list">
          {files.map(({ repo, file }) => (
            <ChangeRow key={`${repo}:${file.path}`} file={file} />
          ))}
        </div>
      )}

      <div className="mt-2.5 flex items-center gap-2 text-[10.5px] text-pop-dim">
        <span className="font-mono">
          <b className="text-pop-green">+{adds}</b> <b className="text-pop-red">−{dels}</b>
        </span>
        <span className="ml-auto font-mono text-[9.5px] text-pop-dim/70">按文件读 git status（10s 兜底刷新）</span>
        {error && data && <span className="text-pop-red/80">⚠ 刷新失败 · 下方沿上一帧</span>}
      </div>

      <WbNote className="mt-2">
        舱 cwd 的工作区改动 · 只读；提交 / 验收 / 归档在任务里做。
      </WbNote>
    </div>
  )
}

function ChangeRow({ file }: { file: CabinWorktreeChangeFile }) {
  const tone = STATUS_TONE[file.status] ?? STATUS_TONE.M
  return (
    <div className="flex items-center gap-2 border-b border-pop-bd/50 px-2.5 py-1.5 text-[11px] last:border-b-0 hover:bg-white/[0.03]">
      <span className={cn('w-[18px] shrink-0 rounded border text-center font-mono text-[9px] leading-[15px]', tone)}>
        {file.status}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-pop-ink/90" title={file.path}>
        {file.path}
      </span>
      {file.untracked && <span className="shrink-0 font-mono text-[8.5px] text-pop-dim/70">未跟踪</span>}
      <span className="shrink-0 font-mono text-[9.5px] text-pop-green">+{file.adds}</span>
      <span className="shrink-0 font-mono text-[9.5px] text-pop-red">−{file.dels}</span>
    </div>
  )
}
