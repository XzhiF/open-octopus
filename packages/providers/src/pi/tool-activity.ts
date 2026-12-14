// packages/providers/src/pi/tool-activity.ts
//
// pi 的在途工具登记：`tool_execution_start/end` 圈出前台工具的执行窗口。
// 窗口内模型本来就不产出事件 —— 看门狗据此切到工具预算，而不是把
// 长时间运行的前台命令（git push / 构建 / sleep）误判成死流（2026-12-14）。

import { normalizeToolName } from './event-mapper'
import { resolveToolWaitMs, type ToolActivityTracker } from '../idle-watchdog'

type PiToolEvent = {
  type?: string
  toolCallId?: string
  id?: string
  toolName?: string
  args?: unknown
  input?: unknown
}

/** pi 的 bash `timeout` 单位是秒；其余工具不声明 timeout。 */
export function piDeclaredToolTimeoutMs(event: PiToolEvent): number | undefined {
  if (normalizeToolName(event.toolName) !== 'Bash') return undefined
  const raw = ((event.args ?? event.input) as { timeout?: unknown } | null)?.timeout
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw * 1_000 : undefined
}

export function trackPiToolEvent(
  event: PiToolEvent,
  tracker: ToolActivityTracker,
  opts: { defaultMs?: number; floorMs?: number },
): void {
  if (event.type === 'tool_execution_start') {
    tracker.start(
      event.toolCallId ?? event.id,
      resolveToolWaitMs(piDeclaredToolTimeoutMs(event), opts),
    )
  } else if (event.type === 'tool_execution_end') {
    tracker.end(event.toolCallId ?? event.id)
  }
}
