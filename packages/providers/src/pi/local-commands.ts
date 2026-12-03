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

export function parseLocalCommand(prompt: string): PiLocalCommand | null {
  const text = prompt.trim()
  if (text === '/clear') return { kind: 'clear' }
  const match = /^\/compact(?:\s+([\s\S]*))?$/.exec(text)
  if (match) {
    const instructions = match[1]?.trim()
    return instructions ? { kind: 'compact', instructions } : { kind: 'compact' }
  }
  return null
}
