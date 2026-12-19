'use client'

// design 38 · 输入框上方的常驻计划卡（整框圆角矩形、紫/青调）。
// 折叠/展开钮在最右侧。2026-12-05 曾决策「没有用户侧关闭钮」；2026-12-19 用户
// 调整：已停止（不再运行）的计划卡会一直赖在输入框上方，因此停止态给一个 ✕
// （`onDismiss`），点击走服务端取消并落 `compact_plan_cancel` 行。

import { useState } from 'react'
import type { CompactPlanRun } from '@/lib/agent/compact-plan'

function Chevron() {
  return (
    <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  )
}

export function CompactPlanStrip({
  plan,
  onDismiss,
}: {
  plan: CompactPlanRun | null
  /** 停止态的手动关闭（服务端落 cancel 行并告知模型）。 */
  onDismiss?: () => void | Promise<void>
}) {
  const [folded, setFolded] = useState(false)
  const [dismissing, setDismissing] = useState(false)
  if (!plan || plan.cancelled) return null
  const total = plan.steps.length
  if (total === 0) return null
  // 2026-12-05 用户：计划收口后输入框上方不再常驻「完成 · N/N」—— 收口回执
  // 由转录末尾的完整计划卡承担；常驻卡只服务「进行中 / 已停止（等人决定）」。
  if (!plan.running && !plan.halted) return null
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
      className="mb-1.5 flex flex-col overflow-hidden rounded-[12px] border border-[rgba(123,77,255,.5)] bg-[linear-gradient(180deg,rgba(123,77,255,.16),rgba(46,230,214,.05)_62%,rgba(10,8,24,.5))] shadow-[0_6px_20px_rgba(6,4,18,.35),inset_0_1px_0_rgba(255,255,255,.05)]"
    >
      <div className="flex items-center gap-[7px] px-2.5 pt-[6px] pb-[5px]">
        <span className="min-w-0 flex-1 truncate text-[9px] font-extrabold tracking-[.08em] text-[#C9B6FF]">
          {folded ? '✦ 步骤计划' : `✦ 步骤计划 · ${total} 步 · 每步收轮后 ⛁ 压缩一次`}
        </span>
        {folded ? (
          <>
            <span className="flex min-w-0 shrink items-baseline gap-1 font-mono text-[8.5px]" data-plan-current>
              <b className="shrink-0 font-extrabold text-[#35C7F0]">S{cur.n}</b>
              <span className="max-w-[30vw] truncate text-white">{cur.title}</span>
              <span className={plan.halted ? 'shrink-0 text-[8px] font-extrabold tracking-[.03em] text-[#FFB020]' : done >= total ? 'shrink-0 text-[8px] font-extrabold tracking-[.03em] text-[#3DDC97]' : 'shrink-0 text-[8px] font-extrabold tracking-[.03em] text-[#35C7F0]'}>
                {plan.halted ? '⏹ 已停止' : done >= total ? '✓ 完成' : '● 进行中'}
              </span>
            </span>
            <span className="shrink-0 text-[8.5px] text-[#8D86B8]">→</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[8.5px] text-[#8D86B8]" data-plan-next>
              {nxt ? <><b className="font-extrabold text-[#A9A3C8]">{`S${nxt.n}`}</b> {nxt.title}</> : '全部步骤已收口'}
            </span>
            <span className="shrink-0 rounded-full border border-[rgba(123,77,255,.45)] bg-[rgba(123,77,255,.14)] px-[6px] py-px font-mono text-[8.5px] font-extrabold tracking-[.02em] text-[#C9B6FF]" data-plan-progress>
              {stepNo}/{total}
            </span>
          </>
        ) : (
          <>
            <span
              data-plan-status
              className={
                'shrink-0 rounded-full border px-[7px] py-px font-mono text-[8.5px] font-extrabold tracking-[.03em] ' +
                (plan.running
                  ? 'border-[rgba(53,199,240,.45)] bg-[rgba(53,199,240,.1)] text-[#35C7F0]'
                  : plan.halted
                    ? 'border-[rgba(255,176,32,.45)] bg-[rgba(255,176,32,.1)] text-[#FFB020]'
                    : 'border-[rgba(61,220,151,.45)] bg-[rgba(61,220,151,.1)] text-[#3DDC97]')
              }
            >
              {runLabel}
            </span>
            <span className="shrink-0 font-mono text-[8.5px] text-[#2EE6D6]">⛁ 已压缩 {plan.compacts} 次</span>
          </>
        )}
        {plan.halted && onDismiss && (
          <button
            type="button"
            data-plan-dismiss
            aria-label="关闭计划"
            title="关闭计划（不再续跑）"
            disabled={dismissing}
            onClick={() => {
              setDismissing(true)
              void Promise.resolve(onDismiss()).finally(() => setDismissing(false))
            }}
            className="grid size-4 shrink-0 place-items-center rounded-[5px] bg-[rgba(255,176,32,.14)] text-[10px] leading-none text-[#FFB020] transition-colors hover:bg-[rgba(255,176,32,.35)] hover:text-white disabled:opacity-50"
          >
            ✕
          </button>
        )}
        <button
          type="button"
          data-plan-fold
          aria-expanded={!folded}
          title={folded ? '展开计划' : '收起计划'}
          onClick={() => setFolded((v) => !v)}
          className="grid size-4 shrink-0 place-items-center rounded-[5px] bg-white/[0.06] text-[#C9B6FF] transition-colors hover:bg-[rgba(123,77,255,.4)] hover:text-white"
        >
          <span className={folded ? '-rotate-90 transition-transform' : 'transition-transform'}><Chevron /></span>
        </button>
      </div>
      <div className="mx-2.5 mb-[5px] h-[2px] overflow-hidden rounded-full bg-[rgba(185,179,217,.16)]">
        <i
          className="block h-full rounded-full bg-[linear-gradient(90deg,#7B4DFF,#2EE6D6)] shadow-[0_0_8px_rgba(46,230,214,.5)] transition-[width] duration-500"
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
                className="flex items-center gap-2 border-t border-[rgba(185,179,217,.07)] px-2.5 py-1 text-[10.5px] text-[#A9A3C8]"
              >
                <span className="shrink-0 font-mono text-[9px] font-extrabold text-[#35C7F0]">S{s.n}</span>
                <span className={'min-w-0 flex-1 truncate ' + (isDone ? 'text-[#8D86B8] line-through' : 'text-white')}>{s.title}</span>
                <span className="shrink-0 font-mono text-[8.5px] text-[#B79CFF]">◆ 完成后压缩</span>
                <span
                  className={
                    'shrink-0 rounded-[5px] px-[7px] text-[8px] font-extrabold leading-[15px] tracking-[.05em] ' +
                    (isDone
                      ? 'bg-[rgba(61,220,151,.16)] text-[#3DDC97]'
                      : isHalted
                        ? 'bg-[rgba(255,176,32,.14)] text-[#FFB020]'
                        : isActive
                          ? 'bg-[rgba(53,199,240,.16)] text-[#35C7F0]'
                          : 'bg-[rgba(185,179,217,.1)] text-[#8D86B8]')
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
