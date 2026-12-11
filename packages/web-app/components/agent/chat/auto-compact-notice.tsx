'use client'

// 自动压缩回执（displayType='auto_compact'，2026-12-11 用户）：
// 与「⇄ 上下文交接」（EngineHandoffCard）同一套单行 meta 行 —— 状态 / 耗时 /
// token 变化 / 费用 / ▸ 展开，不另造卡片。这条是引擎自己触发的压缩，不冒充
// 用户输入的 /compact；费用一律按我方 billing_price_config 现算（未定价显示
// 「—（未定价）」，不伪造 ¥0）。

import { useState } from 'react'
import { formatCost, formatDuration, formatTokenCount } from '@/lib/format'
import { useBillingCurrency } from '@/lib/billing-currency'
import { CLAUDE_AUTO_COMPACT_HEADROOM } from '@/lib/agent/composer-settings'
import type { AutoCompactMeta } from '@/lib/agent/types'

export function AutoCompactNotice({ payload }: { payload: AutoCompactMeta }) {
  const [open, setOpen] = useState(false)
  const currency = useBillingCurrency()
  const engine = payload.provider === 'pi' ? 'Pi SDK' : 'Claude SDK'
  const isPi = payload.provider === 'pi'
  const cost = payload.costUsd != null
    ? formatCost(payload.costUsd, true, currency)
    : '—（未定价）'
  const modelLabel = payload.model
    ? payload.model.slice(payload.model.lastIndexOf('/') + 1)
    : ''
  const usage = payload.usage
  const usageText = usage
    ? `摘要调用 ${formatTokenCount(usage.inputTokens, 0)} in · ${formatTokenCount(usage.outputTokens, 0)} out`
    : '摘要调用用量未返回'
  const pointText = payload.point != null
    ? (isPi
        ? `压缩点 ${formatTokenCount(payload.point, 0)}`
        : `实际压缩点 ${formatTokenCount(Math.max(0, payload.point - CLAUDE_AUTO_COMPACT_HEADROOM), 0)}（滑块 ${formatTokenCount(payload.point, 0)}）`)
    : null

  return (
    <div className="my-1" data-tui-msg="auto-compact" data-tui-meta-root>
      <div className="flex items-baseline gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 select-none flex-wrap items-center gap-x-1.5 gap-y-1 py-[2px] text-left text-[10.5px] text-pop-dim transition-colors hover:text-pop-ink"
          data-tui-meta={open ? 'open' : 'closed'}
          title="引擎检测到上下文到达压缩点后自动摘要了历史；点开看细节。"
        >
          <span className="font-semibold text-pop-cyan">⛁ 自动压缩</span>
          <span>{engine}</span>
          <span>·</span>
          <span className="font-semibold text-pop-green" data-tui-status>已完成</span>
          {payload.durationMs != null && payload.durationMs > 0 && (
            <>
              <span>·</span>
              <span className="text-pop-pink tabular-nums" data-tui-duration>
                {formatDuration(payload.durationMs, { secondsDigits: 1 })}
              </span>
            </>
          )}
          {(payload.before > 0 || payload.after > 0) && (
            <>
              <span>·</span>
              <span className="text-pop-green tabular-nums" data-tui-tokens>
                {formatTokenCount(payload.before, 0)} → {formatTokenCount(payload.after, 0)}
              </span>
            </>
          )}
          <span>·</span>
          <span className="text-pop-amber tabular-nums" data-tui-cost>{cost}</span>
          <span aria-hidden>{open ? '▾' : '▸'}</span>
        </button>
      </div>
      {open && (
        <div className="mt-1 ml-3 border-l border-pop-bd pl-3" data-tui-meta-body>
          <div className="text-[11px] leading-relaxed text-pop-dim">
            {pointText && <span className="font-mono text-pop-ink">{pointText}</span>}
            {pointText && ' · '}
            <span>{usageText}</span>
            {modelLabel && (
              <>
                {' · '}
                <span className="font-mono">按 {modelLabel} 价表</span>
              </>
            )}
          </div>
          <div className="mt-0.5 text-[9.5px] leading-relaxed text-pop-dim/70">
            历史已摘要为 1 段 · {isPi
              ? 'Pi 钩子 · 每轮结束后检查并自动追加一次 compact · 这条不是你的 /compact'
              : 'Claude CLI 原生压缩 · 阈值 = 设定值 − 33K · 不是你的 /compact'}
          </div>
        </div>
      )}
    </div>
  )
}
