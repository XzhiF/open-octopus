// 对话索引（右侧「用户输入历史」/ 全域标题栏 ≡N轮）的数据源。
//
// role='user' 不全是「我打出去的字」：任务事件卡（displayType='event'，
// 含「[任务提问 · 待回答] …」镜像卡）也以 user 落库，汐音代你转达的
// 回执同样是 user 行。把它们混进索引，点条目只会跳到一张卡/一行回执，
// 看起来就是「点了没反应」（2026-11-17 用户）。
//
// 索引只收真人输入：排除事件卡、role_switch 标记、代理发言、空正文，
// 以及 compact_plan 的代发续跑轮（via='auto-continue'，正文是
// 「继续下一步：S2 …」—— 你没打过这句，它不该占一个轮次）。

import type { AgentMessage } from './types'
import { proxyTurnOf } from './display-content'

export interface UserTurnItem {
  id: string
  text: string
}

/** 判断一条消息是不是「真人输入的一轮」。
 *
 *  2026-12-08：这一条是**双份实现**里的前端那一份 —— 服务端
 *  `AgentSessionDAO.USER_TURN_PREDICATE` 是同一套规则的 SQL 版（权威轮数
 *  `countUserTurns` / 轮次索引 `/sessions/:id/turns` 用它）。改规则两边一起改，
 *  否则「≡ N 轮」的数和点开后的列表会各说一套。 */
export function isUserPromptTurn(message: AgentMessage): boolean {
  if (message.role !== 'user') return false
  if (message.displayType === 'event') return false
  if (message.roleSwitch) return false
  if (message.via === 'auto-continue') return false
  if (proxyTurnOf(message.content)) return false
  return message.content.trim().length > 0
}

export function userPromptTurns(messages: readonly AgentMessage[]): UserTurnItem[] {
  return messages
    .filter(isUserPromptTurn)
    .map((message) => ({ id: message.id, text: message.content.trim() }))
}

/** 任务线程的兜底索引：线程由汐音转达 / 舱事件驱动时没有「你亲手打的字」，
 *  但 user 行（事件卡、代述）仍是可跳转的锚点。只给舱对话浮窗用 ——
 *  主对话索引仍走 userPromptTurns（2026-11-17 的口径不变）。 */
export function threadAnchorTurns(messages: readonly AgentMessage[]): UserTurnItem[] {
  return messages
    .filter((message) =>
      message.role === 'user' &&
      !message.roleSwitch &&
      message.via !== 'auto-continue' &&
      message.content.trim().length > 0)
    .map((message) => ({ id: message.id, text: message.content.trim() }))
}
