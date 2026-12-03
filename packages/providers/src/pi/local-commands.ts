/**
 * Local slash commands Pi must execute itself.
 *
 * Under Claude the SDK CLI handles `/clear` and `/compact` internally and emits
 * `conversation_reset` / `compaction` chunks. Pi treats a bare `/compact` as
 * ordinary prompt text, so the provider intercepts these two before prompting.
 * `/clear` forgets the transcript pointer; `/compact` runs Pi's manual
 * compaction (`session.compact()`).
 */

export type PiLocalCommand =
  | { kind: 'clear' }
  | { kind: 'compact'; instructions?: string }

/** Names Pi answers itself — advertised in the composer `/` menu. */
export const PI_LOCAL_COMMAND_NAMES = ['clear', 'compact'] as const

/** Hosts append per-turn context (task state / cabin summary / role card) as a
 *  trailing `<system-reminder>` block. Strip it before matching so `/clear`
 *  keeps its command meaning instead of leaking to the model as plain text. */
function stripTrailingReminders(text: string): string {
  let out = text.trim()
  for (;;) {
    const end = out.lastIndexOf('</system-reminder>')
    if (end < 0) return out
    // 标签只是正文的一部分（后面还有字）：原样返回，别吞正文。
    if (out.slice(end + '</system-reminder>'.length).trim() !== '') return out
    const start = out.lastIndexOf('<system-reminder>', end)
    if (start < 0) return out
    out = out.slice(0, start).trim()
  }
}

export function parseLocalCommand(prompt: string): PiLocalCommand | null {
  const text = stripTrailingReminders(prompt)
  if (text === '/clear') return { kind: 'clear' }
  const match = /^\/compact(?:\s+([\s\S]*))?$/.exec(text)
  if (match) {
    const instructions = match[1]?.trim()
    return instructions ? { kind: 'compact', instructions } : { kind: 'compact' }
  }
  return null
}
