'use client'

// v20（design 29 §3.3）：双模式同步的本地 sys 回执 —— overlay 在转录底部，
// 不写服务端转录（真 transcript 仍是服务端唯一真源）。mono 居中小字，
// 与原型 con-log 的 sys 行同语义；只展示最近 2 条，全量在 title 里。
//
// 2026-12-08 用户：「✓ D2按「三个全上」交代下去」这种回执一直压在输入框上
// 不消失，挡住了输入框。它是**一次性同步提示**，不是常驻状态：
//   · 6s 自动过期（provider 侧按条计时，见 RECEIPT_TTL_MS）；
//   · 点整块立即清掉（不再需要等它自己走）；
//   · 只留最近 2 条（3 条会翘到输入行上）。

import { useCockpitState } from '../state/CockpitStateProvider'

export function CockpitReceipts({ threadKey }: { threadKey: string }) {
  const { threads: api } = useCockpitState()
  const list = api.receipts[threadKey] ?? []
  if (!list.length) return null
  const shown = list.slice(-2)

  return (
    <button
      type="button"
      className="ck12-comms-receipts"
      data-testid="cockpit-receipts"
      title={`${list.map((r) => r.text).join('\n')}\n\n点一下清掉（6 秒后自动消失）`}
      aria-live="polite"
      aria-label="同步回执，点一下清掉"
      onClick={() => api.clearReceipts(threadKey)}
    >
      {shown.map((receipt) => (
        <span key={receipt.id} className="ck12-receipt">⌁ {receipt.text}</span>
      ))}
    </button>
  )
}
