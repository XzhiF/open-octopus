import { parseLocalCommand } from '@octopus/providers'

/**
 * Transient per-turn context (task status, spec notices, authoring resources)
 * must never mutate the system prompt: the provider cache is a prefix cache,
 * and the system prompt sits in front of the whole transcript. A changed
 * system prompt therefore invalidates the entire cached conversation.
 *
 * Attach such facts to the *user message* instead, after the cached prefix,
 * wrapped as a system-reminder. Persistence/SSE keep the raw user text.
 */
export function withTransientReminder(content: string, reminder?: string | null): string {
  const body = reminder?.trim()
  if (!body) return content
  return `${content}\n\n<system-reminder>\n${body}\n</system-reminder>`
}

/**
 * The text actually sent to the provider this turn.
 *
 * Pi executes `/clear` and `/compact` itself (provider-side interception). Any
 * handoff preamble or system-reminder appended to such a command turns it into
 * ordinary text — the model then "answers" it instead of running it (2026-12-03
 * user report). Send local commands bare; everything else keeps the wrapper.
 */
export function buildProviderMessage(
  userContent: string,
  opts: {
    provider?: string | null
    /** Engine-switch handoff summary (only when the engine just changed). */
    handoffPreamble?: string | null
    /** Role card / task state / cabin summary. */
    reminder?: string | null
  },
): string {
  if (opts.provider === 'pi' && parseLocalCommand(userContent)) return userContent
  const message = opts.handoffPreamble ? `${opts.handoffPreamble}\n\n${userContent}` : userContent
  return withTransientReminder(message, opts.reminder)
}
