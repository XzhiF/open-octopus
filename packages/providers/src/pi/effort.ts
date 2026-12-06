/**
 * Octopus effort level → Pi SDK thinkingLevel.
 *
 * Lives in its own module so the MoA runner can use it without importing
 * provider.ts (which pulls in the whole provider stack). provider.ts re-exports
 * it, so the existing public surface is unchanged.
 */
export function effortToThinkingLevel(
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | number | undefined,
): string | undefined {
  if (effort === undefined) return undefined
  if (typeof effort === 'number') return String(effort)
  const map: Record<string, string> = {
    low: 'minimal',
    medium: 'low',
    high: 'medium',
    xhigh: 'high',
    max: 'maximum',
  }
  return map[effort] ?? undefined
}
