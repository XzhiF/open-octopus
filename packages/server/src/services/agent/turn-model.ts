// packages/server/src/services/agent/turn-model.ts
//
// 请求级模型上下文（不落库）：当前 chat 请求的 provider / model / effort /
// maxContext 在调用时向下传递。汐音工具、舱委派、新舱 init 门禁等「由当前
// 对话触发」的动作，把这一份上下文显式带给新建会话的首次 wake / chat。

export type TurnMessageProvider = 'claude' | 'pi'

export interface TurnModelContext {
  provider?: TurnMessageProvider
  model?: string
  effort?: string | number
  maxContext?: string
}

/** 把上下文展开成 /chat 请求 body 的字段（只带已定义的键）。 */
export function turnModelBody(ctx?: TurnModelContext | null): Record<string, string> {
  if (!ctx) return {}
  const out: Record<string, string> = {}
  if (ctx.provider) out.provider = ctx.provider
  if (ctx.model) out.model = ctx.model
  if (ctx.effort) out.effort = String(ctx.effort)
  if (ctx.maxContext) out.maxContext = ctx.maxContext
  return out
}
