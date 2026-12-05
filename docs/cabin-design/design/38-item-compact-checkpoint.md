# 38 · 计划检查点：prompt 触发、每完成一步自动 compact（compact_checkpoint）

> 状态：**已实现 · 待验收**（2026-12-05 拍板 · 同日按用户反馈改向：触发在 prompt，不在勾选）· 原型：`../cockpit-v22-item-compact.html`
> 适用：全域座舱（全仓模式）主对话 + classic 舱主对话；v1 不动分身 / 任务线程。
> 一句话：指挥官在 prompt 里把活拆成 N 步并说「每完成一步 compact 一次」，**Agent 识别后自建步骤计划**；
> 每步收轮设检查点 → 轮末确定性压缩 → 自动续跑下一步。输入框上方常驻**计划步骤条**，与排队条同屏共存。

---

## 0. 增量总览

| # | 能力 | 生产落点 | 原型对应 |
|---|---|---|---|
| 1 | `compact_checkpoint` 进程内 MCP 工具（主对话） | `services/chat/` 新工具 server，挂进 `chat-routes.ts` toolServers | 转录中的 `◆ 检查点` 行 |
| 2 | 轮末「压缩 → 续跑」循环（服务端状态机） | `chat-routes.ts` streamSSE 收尾处新钩子 | `⛁ /compact` 行 + `⟳ 自动续跑` 行 |
| 3 | **计划卡**（输入框上方常驻，整框圆角矩形 + 顶部进度条） | 通讯台 composer 上方新槽位，由计划消息驱动渲染 | `#conPlan`（紫调圆角卡） |
| 4 | 计划与排队**同屏共存、视觉区分** | 计划卡 = 紫/青圆角卡；排队卡 = 琥珀圆角卡（每条 prompt 单独成 pill）→ 计划跑着时人可继续输入 → 排队 | `#conPlan` + `#conQueue` |
| 5 | 最小增量守卫（增量 < 阈值跳过压缩） | 循环内判定，阈值走配置 | compact 行的「跳过」态 |
| 6 | prompt 识别的系统提示约定 | 系统提示组装加一段（何时拆计划、何时调工具） | 原型用正则模拟触发 |

**不做的**：不在事项窗加任何开关/签（**触发只认 prompt 语义，由模型识别**，不做勾选、不做关键词嗅探的硬编码——原型里的正则只是演示替身）；
不改 auto compact（SDK 阈值压缩照旧）；不改任务 / 工作流引擎；不让模型自行关项。

---

## 1. 现状与约束（为什么必须挂在轮边界）

代码事实（2026-12-05 核对）：

- 手动 `/compact` 已有完整机器：路由拦截（`chat-routes.ts:1099`）→ provider 同轮执行
  （pi `session.compact()` / claude CLI 排队本地命令）→ `compaction` chunk → 宿主 `contextInvalidated`。
- pi provider 有 `pendingInjectedCommand`：轮末 / 空闲时自动执行注入的 `/compact`（`pi/provider.ts:624-764`）。
- 轮末钩子现成：`onTurnComplete`、排队自动送出（`useItemsQueueAutoDrain` / `flushQueue`）。
- 排队条（`#conQueue`）已支持「主对话在跑时人继续说话 → 排队 → 收口自动送达」，本方案复用同一本排队账。

**硬约束**：压缩只能发生在 **turn 边界**。Claude CLI 的 `/compact` 是轮间排队命令；
pi 压缩进行中拒绝提交新 prompt。同一 turn 内（模型工具循环中途）无法可靠压缩。
⇒ 本质：**把每一步拆成独立 turn**，压缩与续跑全在轮末钩子上，模型只负责「拆计划 + 报边界」。

---

## 2. 触发：prompt 语义，模型自己认

不加开关、不嗅探关键词。系统提示里加一段常驻约定（§5），模型据此判断：

- 指挥官的指令里**同时**具备「多步骤/多任务」与「每完成一步压缩一次」两层语义 → 进入计划模式；
- 只说「compact 一下」= 普通手动压缩，不触发；只说「按顺序都做掉」= 普通多任务，不触发；
- 事项投递的正文若也带这种语义（如 MD 文档粘贴进消息），同一机制照走——**认的是消息内容，不是入口**。

进入计划模式后模型做两件事：
1. **举步骤计划**（结构化输出 → 前端渲染计划卡 + 输入框上方计划条）；
2. 每完成一步：汇报 → 调 `compact_checkpoint` → 收轮。

---

## 3. 工具面（`compact_plan` + `compact_checkpoint`）

计划模式只在模型判断「多步骤 + 每完成一步压缩一次」时进入；进入后先举计划，再逐步收轮：

```ts
// services/chat/compact-plan.ts（新增，进程内 MCP server：octopus-compact-plan）
tool('compact_plan', {
  steps: z.array(z.string()).min(2).max(12),  // S1..SN 的短标题，按执行顺序
})
// 返回：「计划已记录（N 步）。请开始第一步；每完成一步调用 compact_checkpoint 收轮。」

tool('compact_checkpoint', {
  step:      z.string(),   // 刚完成的那一步：'S2 舱籍列表时间列加宽' / 'P2 逐仓复检'
  remaining: z.number(),   // 还剩几步（0 = 全部完成）
  note:      z.string().optional(),  // 遗留给压缩后上下文的锚点（改了哪些文件 / 下一步入口）
})
// 返回给模型的工具结果（固定文案）：
// 「检查点已记录（剩 N 步）。请立即结束本轮：输出本步汇报后停止工具调用，
//   系统将压缩上下文并自动让你继续下一步。不要在同一轮里开始下一步。」
```

工具本身**不执行压缩**——只做两件事：① 把计划 / 检查点写进进程内账本；② 用返回文案约束模型收轮。
真正的压缩由服务端轮末循环做（§4）。计划条与转录计划卡都从落库的计划消息渲染，
**不存在第二份真相**（前端 `deriveCompactPlanRun` 只读消息行）。

> 2026-12-05 实现备注：design 原文只写了 `compact_checkpoint`，但「首条结构化输出」
> 没有可靠的结构可解析 —— 实现补齐 `compact_plan` 作为唯一的计划声明入口；系统提示
> 由 MCP server 的 `instructions` 带入，不额外占用户消息。

---

## 4. 轮末「压缩 → 续跑」循环（服务端状态机）

```
指挥官 prompt：「3 个任务：1… 2… 3…。每完成一个 compact 一次」
   │ 模型识别（系统提示约定）→ 举步骤计划（S1..S3）→ 开始 S1
   ▼
Turn k：模型做第 k 步 → 汇报 → compact_checkpoint(remaining=N-k)
   │
   ▼ 轮末钩子（streamSSE finally 之后）
检查点存在？
   ├─ 否 / remaining=0 ──→ 收工：输入框上方计划条消失，转录末尾补一条全 ✓ 计划卡 ✓
   └─ 是
       ├─ 最小增量守卫：本步期间上下文增量 < 阈值？
       │     ├─ 是 → 跳过压缩（计划条/转录记「增量不足，跳过」）→ 直接续跑
       │     └─ 否 ↓
       ├─ 注入 /compact（现成机器：pi pendingInjectedCommand / claude 排队命令）
       │     → compaction 事件 → contextInvalidated ✓
       │     → 失败：提示一行，计失败数；连续 2 次失败 → 停下等人；否则跳过继续
       ▼
自动续跑消息（服务端代发 user 轮，via='auto-continue'）：
   「继续下一步：S(k+1) <标题>。检查点锚点：<note>。完成后同样调 compact_checkpoint 收轮。」
   │
   ▼
Turn k+1 …… 循环直到 remaining=0 或失败停
```

要点：

- **续跑消息逐字带下一步标题 + note 锚点**：压缩会摘要掉历史，续跑不指望摘要保真；
  步骤细节多时（MD 文档 phase），note 里带文档路径，模型自己回读。
- **每轮重发一次性上下文**：`contextInvalidated` 机制已保证角色卡 / playbook 重发。
- **计划跑着 ≠ 会话锁死**：人随时可再输入 → 进排队条（琥珀色，与紫色计划条同屏区分），
  计划收口后自动送达；人也随时可插话终止循环（人工输入优先）。
- **上限保险**：单次计划最多驱动 N 轮（N = 步骤数，模型报 remaining）+ 绝对上限（默认 12 轮 (估)）防失控。

---

## 5. 系统提示约定（常驻，一段话）

```
当指挥官的指令同时包含「多个步骤/任务」与「每完成一步压缩一次上下文」的要求时，进入计划模式：
1. 先把指令拆成步骤清单（S1..SN）并举出来，再开始执行；
2. 一次只做一步；做完 → 汇报（做了什么/证据）→ 调 compact_checkpoint → 立即结束本轮，
   不要在同一轮里开始下一步——系统会压缩上下文并自动让你继续；
3. compact_checkpoint 的 note 写清：改了哪些文件、下一步入口，供压缩后的你接续；
4. 只有指令里明确有「逐项压缩」语义才进计划模式；普通「compact 一下」仍走手动 /compact。
```

---

## 6. UI 可见性（原型 `cockpit-v22-item-compact.html` 已实现）

| 位置 | 展示 | 与既有元素的关系 |
|---|---|---|
| **输入框上方 · 计划卡** | **就是转录里那张「✦ 步骤计划」框，常驻在输入框上方**（不随对话滚走）：整框圆角矩形（12px 圆角、四边 1px 边框，不用切角）；标题行 `✦ 步骤计划 · 3 步 · 每步收轮后 ⛁ 压缩一次` + 右侧 `进行中 · S1/3`（停止时 `已停止 · S1/3`）+ `⛁ 已压缩 N 次`；标题下 2px 进度条；步骤行 `S1 标题 ◆ 完成后压缩 ● 进行中`（等待→进行中→✓ 实时翻）。**标题行最右侧折叠钮可收缩 / 展开**：收起后整卡只剩一行 `✦ 步骤计划 · S2 当前标题 ● 进行中 → S3 下一步标题 · 1/4`（当前 / 下一个 / 进度）+ 底部 2px 进度条。**计划收口后整卡从输入框上方消失**（不再常驻「完成 · N/N」），回执由转录末尾的收口卡承担。**没有用户侧关闭钮**——终止 = 输入框右侧停止钮（停当前轮）+ 指挥官说「取消这个多任务」由 Agent 回话并移除计划卡 | 新增槽位 `#conPlan`，**紫/青调圆角卡**；在 `#conIn` 之前、不在滚动转录区内——滚动对话时进度始终可见 |
| **排队卡** | 计划跑着时人再输入 → 琥珀圆角卡：标题行 `⏳ 排队 N` + `计划进行中 · 收口后自动送达` + `全部撤回`；每条 prompt 单独成 pill（序号 / 指令·事项 / 正文 / 单条撤回 ✕），最多折行，不再挤成一行 | 既有 `#conQueue` 重绘，**琥珀调圆角卡**；与计划卡上下同屏、颜色区分，账本复用 `state.msgQueue` |
| 转录 · 收口计划卡 | **计划开始时不在转录里出现**（进度只看输入框上方）；全部收口后，在最后一条内容之后补一条完整计划卡：S1..SN 全 ✓ 完成，卡片同样是整框圆角矩形（不用切角） | 新消息类型 `who='plan'`（收口回执行 `compact_plan_done`） |
| 转录 · 检查点行 | `◆ compact_checkpoint · S1「…」完成 · 剩余 2 步` | 新消息类型 `who='ckpt'` |
| 转录 · 压缩行 | **按生产 provider 的真实回执渲染**：`✳ 上下文已压缩：422.6K → 114.2K tokens`（`formatCompactReceipt` / `formatCompactTokens` 逐字一致）；摘要行是 statsOnly 的 TuiMeta（✦ 汐音 / 已完成 / 耗时 / tok / 费用，无步数/工具/思考、无 ▸） | 沿用 assistant 行（`who='cmpct'`）；不再用旧 TUI 的 `⛁ /compact + 前后对比条`。守卫跳过时用系统行记「增量不足，跳过」 |
| 转录 · 续跑行 | `⟳ 自动续跑` 签的 user 轮（服务端代发，与人发的可区分） | meta `via='auto-continue'` |
| 上下文遥测 | ctx 百分比随每次压缩真实回落 | 既有 |

生产落点：转录行都是 SSE 消息 meta 的渲染分支（`chat-timeline` / `TuiTranscript`）；
计划卡是 composer 上方新槽位，由计划消息派生——不新增实时通道。

> 2026-12-05 用户：生产代码**没有**输入框上方的「当前行」块（原型旧 `con-cur`），已移除；
> 对话全量留在转录区滚动，输入框上方只允许计划卡 / 排队卡这两个新槽位。闲聊与动作旁白只进
> 立绘气泡（对齐 `CockpitCrew` 的 `ck12-speech`，台词取自 `XY_LINES` / `IDLE_POSE_LINES`），不写 chat。
>
> 2026-12-05 用户：转录的轮次摘要行按生产 `TuiTranscript` 的 `TuiMeta` 逐字对齐 —— 12.5px mono /
> pop 色板（已完成 green、耗时 pink、N 步 ink/85%、工具 cyan、思考 purple、tok green、费用 amber），
> 行尾复制 + HH:MM（`.ck12-msgacts`）；用户行 `❯ YOU`、助手段首 `✳` 同生产 cockpit。压缩回执也改回
> provider 的真实文案与 assistant 行形状，不再保留旧 TUI 的 `⛁ /compact + 对比条`。
>
> 2026-12-05 用户：计划卡要能**收缩 / 展开**。收起时只留一行，展示「当前步骤 · → 下一步 · 进度 1/4」，
> 底部保留 2px 进度条；展开恢复完整步骤行。折叠态随计划状态实时刷新（步骤翻页 / 收口后显示 `✓ 完成 → 全部步骤已收口`）。
>
> 2026-12-05 用户决策（**取代「用户点 ✕ 收起」**）：折叠 / 展开钮放标题行**最右侧**；计划卡**没有
> 用户侧关闭按钮**。终止多任务的唯一路径 = 输入框右侧停止钮先终止当前轮（计划停在原地、不自动续跑）
> → 指挥官输入「取消这个多任务」→ 模型回话确认并移除计划卡，转录留一行 `✕ 多任务计划已取消`。
> 理由：计划的生死应由 Agent 的执行语义决定；用户直接关掉卡会出现「计划还在跑但看不见」，而
> 「停下来 + 一句话取消」能让模型把已停步骤、已落证据交代清楚。
>
> 2026-12-05 用户决策（**再次修正转录形态**）：**计划开始时转录里不展示计划卡** —— 进度只看输入框
> 上方常驻卡（避免一开头就顶一大块）；**全部步骤收口后**，在最后一条内容（最后一次压缩回执 /
> 末轮汇报）之后**补一条完整计划卡**（S1..SN 全 ✓ 完成）作为收口回执；同一时刻输入框上方的常驻卡
> **消失**，不再常驻「完成 · N/N」。停止态常驻卡保留（等人决定继续 / 取消）；取消仍由 Agent 移除。

---

## 7. 数据与协议变更

- **不新增表**。计划 / 检查点 / 压缩 / 续跑都是消息流上的行；事项状态机不变。
- 消息 meta 新增（可空）：
  - `displayType:'compact_plan'` + `plan:{steps:[{n,title}]}`（计划开始行；**转录不渲染**，只供输入框上方常驻卡派生进度）
  - `displayType:'compact_checkpoint'` + `checkpoint:{step,remaining,note}`（检查点行）
  - `displayType:'compact_plan_done'` + `plan:{steps}`（收口回执行；服务端在最后一步之后补，转录渲染为全 ✓ 计划卡）
  - `via:'auto-continue'`（服务端代发的续跑轮）
- 配置：`compact.minDeltaTokens`（默认 20000 (估)）、`compact.maxAutoTurns`（默认 12）。

---

## 8. 失败与边界

| 情况 | 行为 |
|---|---|
| compact 失败 | 提示一行 + 跳过压缩继续下一步；连续 2 次失败 → 停下等人 |
| 模型误判进计划模式（其实不想压） | 计划卡举出来后人才看见；人说一句「不用压」即退出循环——误判成本 = 一次收轮 |
| 模型漏调工具、一轮包办 | 不纠错不重试——只是没压，auto compact 兜底 |
| 人在循环中插话 | 指令进排队条，计划收口后送达；人按停止钮 → 本轮终止、计划停在当前步骤（不自动续跑） |
| 计划正常完成 | 输入框上方的常驻卡消失；转录末尾补一条完整计划卡（S1..SN 全 ✓）作为收口回执 |
| 用户想结束计划 | 停止钮停轮 → 输入「取消这个多任务」→ 模型回话并移除计划卡；**界面不提供关闭钮**，计划不会「看不见但还在跑」 |
| remaining 与实际对不上 | 信模型 + 绝对上限兜底；步骤数以计划消息为准，不二次猜 |
| 压缩后 note 丢失 | 续跑消息逐字带下一步 + note，不依赖摘要保真 |

---

## 9. 测试计划

1. **单测**：检查点工具 schema / 返回文案；轮末循环状态机（有检查点 / remaining=0 / 守卫跳过 / 失败计数）。
2. **集成**（仿 `chat-inject.test.ts`）：计划 prompt → 断言 N 个续跑轮、每轮前有 compaction 事件、
   计划进行中注入排队正常（沿用 IT-1 门禁：压缩进行中拒绝注入）。
3. **E2E**（matt-e2e）：真会话说「3 个任务每完成一个 compact 一次」→ 断言计划卡 ×1、检查点行 ×3、
   压缩行 ≥1、计划条步骤翻状态、排队条共存。
4. **回归**：普通「compact 一下」仍走手动 /compact；无逐项语义的多任务指令行为与现状一致。

---

## 10. 实施拆分（建议顺序）

| 票 | 内容 | 依赖 |
|---|---|---|
| 01 | `compact_checkpoint` 工具 server + 挂进主对话 toolServers + 系统提示约定段 | — |
| 02 | 轮末循环状态机（注入 /compact → 续跑消息 → 循环 / 停）+ 守卫 + 配置 + 失败策略 | 01 |
| 03 | 计划消息落库（meta `plan`）+ 前端计划卡 / 检查点行 / 压缩行 / 续跑行渲染 | 01 |
| 04 | 输入框上方计划步骤条（`#conPlan` 槽位）+ 与排队条共存（排队账本复用） | 03 |
| 05 | E2E + 回归（手动 compact 不误触） | 02,04 |

---

## 11. 实现落点（2026-12-05）

| 层 | 文件 | 内容 |
|---|---|---|
| 服务端账本 / 工具 | `packages/server/src/services/chat/compact-plan.ts` | 进程内 `CompactPlanRegistry`；`compact_plan` / `compact_checkpoint`；取消意图、续跑提示词、进度快照、最小增量守卫 |
| 服务端循环 | `packages/server/src/routes/agent/chat-routes.ts` | 挂 `octopus-compact-plan` MCP server（自由主对话 / 舱主会话）；轮末 `/compact` → 代发续跑 user 轮 → 再跑一步；停止 / 连续两次压缩失败 / 12 轮上限 → 落「已停止」行；全部走完 → 落 `compact_plan_done` 收口行；取消 prompt → 收账本 + 落「已取消」行 |
| 目录 | `packages/server/src/services/chat/mcp-catalog.ts` | 「计划检查点」server 元数据（与源码集合断言同步） |
| 前端派生 | `packages/web-app/lib/agent/compact-plan.ts` | `deriveCompactPlanRun(messages, streaming)`：计划 / 检查点 / 停止 / 取消 / 压缩计次，唯一真相是消息行 |
| 前端卡 | `packages/web-app/components/agent/chat/CompactPlanStrip.tsx` | 输入框上方常驻卡：整框圆角、标题行 + 状态 + 计次 + 进度条 + 步骤行；折叠钮最右；无关闭钮；**收口后整卡消失** |
| 前端接入 | `ChatArea.tsx` / `TuiTranscript.tsx` / `useAgentChat.ts` / `lib/agent/sse.ts` / `types.ts` / `api.ts` | `plan_message` SSE 行；计划开始行不渲染；`compact_plan_done` 渲染为全 ✓ 收口卡；检查点 / 停止 / 取消行；`⟳ 自动续跑` 来源签 |
| 测试 | `packages/server/src/services/chat/__tests__/compact-plan.test.ts`（11）· `packages/server/src/__tests__/chat-compact-plan.test.ts`（2）· `packages/web-app/lib/agent/__tests__/compact-plan.test.ts`（9）· `compact-plan-strip.test.tsx`（5）· `chat-area-compact-plan.test.tsx`（2）· `packages/web-app/e2e/tests/compact-plan-fidelity.spec.ts`（5） | 账本 / 工具 / 轮末循环 + 收口回执 / 取消 / 派生 / 卡片交互 / ChatArea 接入 / 真座舱四态与造型 |

未覆盖：真模型 E2E（需要实机 provider；建议用 matt-e2e 跑「3 个任务每完成一个 compact 一次」）。
`chat-inject.test.ts` 的 IT-1 用例在本地环境偶发超时（stash 掉本次改动后同样失败），与本次实现无关。

---

## 12. 真机验收记录（2026-12-05 · 服务已启动）

服务：`pnpm dev` → web `http://localhost:3000` · server `http://localhost:3001`（dev DB）。

| 轮次 | 命令 | 结果 |
|---|---|---|
| 原型 | `node docs/cabin-design/_verify-item-compact.mjs` | **ALL PASS**（运行 / 折叠 / 停止 / 取消 / 排队共存） |
| 真座舱 UI | `npx playwright test e2e/tests/compact-plan-fidelity.spec.ts` | **5 passed**：完成态（常驻卡消失 + 末尾收口卡）/ 已停止 / 已取消 / 进行中（命中流挂起，不烧模型）/ 无计划 |
| 组件 + 派生 | `npx vitest run components/agent/chat lib/agent` | **344 passed / 71 files** |
| 服务端计划链 | 3 个计划测试文件 | **19 passed**（含收口回执行落库 / `plan_message` ×3） |
| 前端构建 | `npm run build`（web-app） | ✅ |
| 类型 / 静态 | `tsc --noEmit` 改动文件无报错（仓库既有其它报错未动）· `eslint` 改动文件干净 | ✅ |

造型按原型逐项核对：整框 **12px** 圆角、1px 紫边（`rgba(123,77,255,.5)`）、紫→青渐变、
顶部 2px 进度条、折叠钮标题行**最右**、卡内**只有折叠这一个按钮**（无关闭钮）。
生命周期：**开始时转录不展示计划卡**（进度只看输入框上方）→ 全部收口后常驻卡消失、
转录末尾补一条三步全 ✓ 的收口卡。
截图（生产座舱，1600×900）：
`../shots-v22/prod-design38/01-complete-done-card.png` · `02-running-folded.png` ·
`03-halted-folded.png` · `04-cancelled.png` · `05-no-plan.png` · `06-running.png`

测试实现备注：静态会话（冷加载、无在飞流）下未完成的计划按产品语义显示「已停止」；
「进行中」用例用 Playwright 挂起本轮命中流（不触发模型）驱动真实 ChatArea `streaming`
状态，断言青色状态签、当前步 `● 进行中` 与 50% 进度条。