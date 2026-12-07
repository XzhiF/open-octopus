/**
 * Octopus effort level → Pi SDK thinkingLevel.
 *
 * Lives in its own module so the MoA runner can use it without importing
 * provider.ts (which pulls in the whole provider stack). provider.ts re-exports
 * it, so the existing public surface is unchanged.
 *
 * 返回值必须是 pi 的合法档位枚举：off / minimal / low / medium / high / xhigh。
 * 2026-12-07 修：max 原本映射 'maximum' —— 这个值不在 pi 的
 * EXTENDED_THINKING_LEVELS 里，clampThinkingLevel() 对未知 level 会把 indexOf 返回
 * -1 然后 fall back 到 availableLevels[0]，也就是 **off**：用户选「最大」反而把思考
 * 关掉了。改为 'xhigh'（pi 的最高档），再经 model.thinkingLevelMap 折到厂商原生值
 * （如 GLM 的 max）。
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
    max: 'xhigh',
  }
  return map[effort] ?? undefined
}
