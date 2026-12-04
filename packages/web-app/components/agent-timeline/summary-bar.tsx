"use client"

import { cn } from "@/lib/utils"
import { formatCost, formatTokenCount, formatDuration } from "@/lib/format"
import { useBillingCurrency } from "@/lib/billing-currency"
import type { LLMCallAggregates } from "@/lib/types"
import { ArrowUp, ArrowDown, Coins, Zap } from "lucide-react"

interface SummaryBarProps {
  turnCount: number
  /** 工具调用总数（事件流中不同 tool_call_id 数）。 */
  toolCallCount?: number
  totalDurationMs: number
  totalInputTokens: number
  totalOutputTokens: number
  /** C3: null = 未定价 */
  totalCostUsd: number | null
  turnDurations?: { turnIndex: number; durationMs: number }[]
}

export function SummaryBar({ turnCount, toolCallCount, totalDurationMs, totalInputTokens, totalOutputTokens, totalCostUsd, turnDurations }: SummaryBarProps) {
  // 金额走展示币种：totalCostUsd 是账本 USD 基准（LLMCallAggregates），
  // 不传 display 会固定显示 $ 且不折人民币 —— 和同页其它角标对不上。
  const currency = useBillingCurrency()
  const maxDuration = turnDurations ? Math.max(...turnDurations.map(t => t.durationMs), 1) : 1

  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="flex items-center gap-3 text-sm">
        <span className="font-medium">{turnCount} turns</span>
        {!!toolCallCount && (
          <>
            <span className="text-muted-foreground">·</span>
            <span className="text-muted-foreground tabular-nums" title="工具调用总数">{toolCallCount} tools</span>
          </>
        )}
        <span className="text-muted-foreground">·</span>
        <span className="text-muted-foreground">{formatDuration(totalDurationMs)}</span>
        <span className="text-muted-foreground">·</span>
        <span className="flex items-center gap-1 tabular-nums">
          <ArrowUp className="h-3 w-3 text-pop-purple" />{formatTokenCount(totalInputTokens)}
        </span>
        <span className="flex items-center gap-1 tabular-nums">
          <ArrowDown className="h-3 w-3 text-pop-cyan" />{formatTokenCount(totalOutputTokens)}
        </span>
        <span className="text-muted-foreground">·</span>
        <span className="flex items-center gap-1 tabular-nums font-medium">
          <Coins className="h-3 w-3 text-pop-amber" />{formatCost(totalCostUsd, true, currency)}
        </span>
      </div>

      {turnDurations && turnDurations.length > 0 && (
        <div className="mt-2 flex items-end gap-0.5 h-4">
          {turnDurations.map((t, i) => (
            <div
              key={i}
              className="flex-1 rounded-sm bg-pop-purple/40 transition-all"
              style={{ height: `${Math.max((t.durationMs / maxDuration) * 100, 10)}%` }}
              title={`T${t.turnIndex}: ${formatDuration(t.durationMs)}`}
            />
          ))}
        </div>
      )}
    </div>
  )
}
