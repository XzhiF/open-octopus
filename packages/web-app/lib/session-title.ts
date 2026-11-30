/**
 * 会话标题的确定性派生（客户端版）。
 *
 * 与服务端 `packages/server/src/services/agent/session-title.ts` 同口径：去掉
 * 对话式开头、切在第一个句读、最多 40 字。客户端只在「第一轮还没收尾、服务端
 * 标题还没回来」时用它当窗头 / 编队行的占位（2026-11-30 用户：不要裸截断串）；
 * 服务端自动标题（含 LLM 精炼）定稿后会覆盖掉它。
 */
export function deriveSessionTitle(message: string): string {
  const rawMsg = message.replace(/\n/g, ' ').trim()
  const stripped = rawMsg
    // 长词在前：JS 交替是「先匹配先赢」，`帮我` 写在 `帮我看看` 前会把
    // 「看看」留在标题里（2026-11-30 用户：窗头别带这种残句）。
    .replace(/^(帮我看看|帮我|请|我想|给我|把|将|能不能|可以|看看)\s*/g, '')
    .replace(/^(please |help me |can you |i want |i need )/gi, '')
  let title = stripped.slice(0, 40)
  const cutPoint = title.search(/[，。！？,.!?]/)
  if (cutPoint > 4) title = title.slice(0, cutPoint)
  if (title.length > 40) title = title.slice(0, 37) + '...'
  return title.trim() || rawMsg.slice(0, 30) || '新会话'
}
