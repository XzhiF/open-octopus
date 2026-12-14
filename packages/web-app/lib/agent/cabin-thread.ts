// 「这是舱主对话吗」—— 身份派生的唯一判据（design 反馈 2026-12-06）。
//
// 2026-12-06 用户实机：在舱里点「开启新对话」，新会话的身份被钉成「汐音舰长」
// 只读、切换选择器整块不传、placeholder 还写「问汐音舰长…」。
//
// 原因：ChatPane 当时用 `cabinId` 判断「舱主对话」，而舱壳对**任何**会话都传
// cabinId（那是「这个面板属于哪个舱」，不是「当前会话是谁」）。于是舱内新建的
// 草稿会话、左栏打开的普通会话，全都被当成舱主对话。
//
// 真正的判据只有一个：`sessionId === cabin.main_session_id`。
//   · 舱主会话        → 固定汐音舰长，只读（原设计保留）
//   · 舱内其它会话    → 普通会话：默认主 Agent，可切分身
//   · 新建草稿        → sessionId 还是 null，同样不是舱主对话
//   · 不在舱里        → 不是
//
// 抽成纯函数是为了能单测这条语义（ChatPane 太大，渲染成本高）。

export interface CabinThreadArgs {
  /** 面板所属舱（舱壳恒传；只表示「在舱里」，不表示「是舱主对话」）。 */
  cabinId?: string | null
  /** 舱的 main_session_id —— 舱主对话那条会话。缺省（老调用方没传）按「不是」。 */
  cabinMainSessionId?: string | null
  /** 当前会话；新建草稿时为 null。 */
  sessionId?: string | null
  /** 任务线程（草稿任务 / 已落盘任务）一律不是舱主对话。 */
  taskThread?: boolean
}

export function isCabinMainThread(args: CabinThreadArgs): boolean {
  if (args.taskThread) return false
  if (!args.cabinId) return false
  if (!args.cabinMainSessionId) return false
  if (!args.sessionId) return false
  return args.sessionId === args.cabinMainSessionId
}

export interface CabinTaskBarArgs extends CabinThreadArgs {
  /** 编队独立 chat 窗：这一栏就是跟该 agent 的直聊，不需要「回主对话」条。 */
  directThreadIdentity?: string | null
}

/**
 * 「← 回主对话」条 —— 只在舱内任务线程出现（2026-12-14 用户实机）。
 *
 * 它只是导航，不再伴生只读 composer：任务线（含汐音派发的）都有自己的输入框。
 * 普通会话不是任务线程，也没有这条；编队独立窗本身就是直聊，同样不挂。
 */
export function isCabinTaskThread(args: CabinTaskBarArgs): boolean {
  if (args.directThreadIdentity) return false
  if (!args.taskThread) return false
  if (!args.cabinId || !args.cabinMainSessionId) return false
  if (!args.sessionId || args.sessionId === args.cabinMainSessionId) return false
  return true
}
