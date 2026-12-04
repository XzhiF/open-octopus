/**
 * Compact receipt token counts (both engines): 504.2K → 50.5K reads better
 * than raw digits, and the two providers must render the same wording.
 */
export function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return String(n)
}
