'use client'

// design 38 · 输入框上方的常驻计划卡（整框圆角矩形、紫/青调）。
// 2026-12-05 用户决策：折叠/展开钮在最右侧；没有用户侧关闭钮 —— 计划只能由
// Agent 在收到「取消这个多任务」后移除（取消行由服务端落库）。

import { useState } from 'react'
import type { CompactPlanRun } from '@/lib/agent/compact-plan'

function Chevron() {
  return (
    <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  )
}

export function CompactPlanStrip({ plan }: { plan: CompactPlanRun | null }) {
  const [folded, setFolded] = useState(false)
  if (!plan || plan.cancelled) return null
  const total = plan.steps.length
  if (total === 0) return null
  const done = Math.min(plan.done, total)
  const curIdx = Math.min(done, total - 1)
  const cur = plan.steps[curIdx]
  const nxt = plan.steps[done + 1]
  const stepNo = Math.min(done + 1, total)
  const pct = Math.round((done + (plan.running && done < total ? 0.5 : 0)) / total * 100)
  const runLabel = plan.running
    ? `进行中 · ${stepNo}/${total}`
    : plan.halted ? `已停止 · ${stepNo}/${total}` : `完成 · ${done}/${total}`

  return (
    <div
      data-compact-plan
      data-plan-state={plan.running ? 'running' : plan.halted ? 'halted' : 'done'}
      className="mb-1.5 overflow-hidden rounded-xl border border-pop-purple/50 bg-gradient-to-b from-pop-purple/[0.14] via-pop-cyan/[0.04] to-transparent shadow-pop-sm"
    >
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[10px] font-black tracking-wide text-[#C9B6FF]">
          {folded ? '✦ 步骤计划' : `✦ 步骤计划 · ${total} 步 · 每步收轮后 ⛁ 压缩一次`}
        </span>
        {folded ? (
          <>
            <span className="flex min-w-0 shrink items-baseline gap-1 font-mono text-[10px]" data-plan-current>
              <b className="shrink-0 text-pop-cyan">S{cur.n}</b>
              <span className="max-w-[30vw] truncate text-pop-ink">{cur.title}</span>
              <span className={plan.halted ? 'shrink-0 text-pop-amber' : done >= total ? 'shrink-0 text-pop-green' : 'shrink-0 text-pop-cyan'}>
                {plan.halted ? '⏹ 已停止' : done >= total ? '✓ 完成' : '● 进行中'}
              </span>
            </span>
            <span className="shrink-0 text-[10px] text-pop-dim">→</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-pop-dim" data-plan-next>
              {nxt ? <><b className="text-pop-dim">{`S${nxt.n}`}</b> {nxt.title}</> : '全部步骤已收口'}
            </span>
            <span className="shrink-0 rounded-full border border-pop-purple/50 bg-pop-purple/15 px-1.5 font-mono text-[10px] font-black text-[#C9B6FF]" data-plan-progress>
              {stepNo}/{total}
            </span>
          </>
        ) : (
          <>
            <span
              data-plan-status
              className={
                'shrink-0 rounded-full border px-1.5 font-mono text-[10px] font-black tracking-tight ' +
                (plan.running
                  ? 'border-pop-cyan/45 bg-pop-cyan/10 text-pop-cyan'
                  : plan.halted
                    ? 'border-pop-amber/45 bg-pop-amber/10 text-pop-amber'
                    : 'border-pop-green/45 bg-pop-green/10 text-pop-green')
              }
            >
              {runLabel}
            </span>
            <span className="shrink-0 font-mono text-[10px] text-pop-cyan">⛁ 已压缩 {plan.compacts} 次</span>
          </>
        )}
        <button
          type="button"
          data-plan-fold
          aria-expanded={!folded}
          title={folded ? '展开计划' : '收起计划'}
          onClick={() => setFolded((v) => !v)}
          className="grid size-4 shrink-0 place-items-center rounded-[5px] bg-white/[0.06] text-[#C9B6FF] transition-colors hover:bg-pop-purple/40 hover:text-pop-ink"
        >
          <span className={folded ? '-rotate-90 transition-transform' : 'transition-transform'}><Chevron /></span>
        </button>
      </div>
      <div className="mx-2.5 mb-1.5 h-[2px] overflow-hidden rounded-full bg-pop-dim/20">
        <i
          className="block h-full rounded-full bg-gradient-to-r from-[#7B4DFF] to-pop-cyan shadow-[0_0_8px_rgba(46,230,214,.5)] transition-[width] duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>
      {!folded && (
        <div>
          {plan.steps.map((s, i) => {
            const isDone = i < done
            const isActive = plan.running && i === done
            const isHalted = plan.halted && i === done && !isDone
            return (
              <div
                key={`${s.n}:${s.title}`}
                data-plan-row={s.n}
                className="flex items-center gap-2 border-t border-[#B9B3D9]/[0.07] px-2.5 py-1 text-[11px] text-pop-ink/90"
              >
                <span className="shrink-0 font-mono text-[10px] font-black text-pop-cyan">S{s.n}</span>
                <span className={'min-w-0 flex-1 truncate ' + (isDone ? 'text-pop-dim line-through' : 'text-pop-ink')}>{s.title}</span>
                <span className="shrink-0 font-mono text-[9.5px] text-[#B79CFF]">◆ 完成后压缩</span>
                <span
                  className={
                    'shrink-0 rounded-md border border-transparent px-1.5 text-[9.5px] font-black ' +
                    (isDone
                      ? 'bg-pop-green/15 text-pop-green'
                      : isHalted
                        ? 'bg-pop-amber/15 text-pop-amber'
                        : isActive
                          ? 'bg-pop-cyan/15 text-pop-cyan'
                          : 'bg-pop-dim/10 text-pop-dim')
                  }
                >
                  {isDone ? '✓ 完成' : isHalted ? '⏹ 已停止' : isActive ? '● 进行中' : '· 等待'}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
