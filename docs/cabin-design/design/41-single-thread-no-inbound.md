# 41 · 单线程汐音：零入站（不做路由会话）

状态：**用户已定稿（2026-12-09）**，取代 design 40 的「路由会话」部分。
design 40 保留的只有：主会话零注入这条原则、以及 `chat-event-bridge` 是串扰落点这个诊断。
**design 40 的 `cabins.router_session_id` / `inject_mode` / `session_type='router'` / `clone_locked` 全部作废，不实现。**

## 1. 用户口径（逐字）

> 1-不增加router了。
> 2-汐音的chat里不要再接受来自舱里的会话或者任务的反馈了， 他只负责创建，发指令，还有我用户可以让他去查相关信息， 然后还可以将他归档，归档之后就不再显示在编队里了。
> 3-inbox继续保持，有回复一了， 我就在inbox里点开会话处理。 这样简单，分工清晰。

## 2. 目标态（三条不变量）

| # | 不变量 | 可断言形式 |
|---|---|---|
| I1 | 汐音 chat 是**纯人机一对一**：只进用户自己说的话 | 任务从 draft 跑到 done 全程，`messages` 表里汐音会话**零入站新增**（用户发言除外） |
| I2 | 会话/任务的反馈**只落它自己的 thread** | 反馈卡/回执的 `session_id` 恒等于该任务/会话自己的 id，永不等于 `cabins.main_session_id` |
| I3 | inbox 是**唯一汇聚视图**，点行开该会话 | `view.attention` 是唯一事实源；点行打开的是 thread，不是汐音 |

配套：**归档** = 会话/任务处理完后的收尾动作，归档后从编队消失，历史可查。

## 3. 现状与差距（代码事实）

### 3.1 串扰的全部落点：`packages/server/src/services/activity/chat-event-bridge.ts`（2300 行）

`cabinMainSession(cabinId)` 读 `cabins.main_session_id`，即汐音会话。它被当成**投递目标**用了 8 处：

```
340  const cardSessionId = row.source_chat_session_id ?? (cabin 时回落 cabinMainSession)
341  const wakeSessionId  = cabinMainSession ?? row.source_chat_session_id   ← 优先级反了：舱主优先
533  mirrorCardToCabinMain → appendTaskCard({ sessionId: main })
598  if (main) row.source_chat_session_id = main     ← 目标改写
689  if (main) row.source_chat_session_id = main
778  if (main) row.source_chat_session_id = main
927  if (main) row.source_chat_session_id = main
1729 if (main) row.source_chat_session_id = main
1936 if (main) row.source_chat_session_id = main
2042 if (main) row.source_chat_session_id = main
2097 if (main) row.source_chat_session_id = main
1886 打回修复卡双写：mainSessionId 再 appendTaskCard + notifySession
449  high 信号 wake(wakeSessionId)  ← 直接对汐音开一轮 LLM（串了机制级根因）
```

### 3.2 复合伤害（为什么体感这么差）

1. **开轮**：`wake()` 走 `POST /api/agent/sessions/:id/chat {wake:true}`，等于在汐音会话上真的再开一轮 LLM —— 不是显示问题，是会抢输入、会重复确认、会烧 token 的机制。
2. **`queueWake`**：忙时排队、空闲补开轮（3s 重试 + 409 再排）。用户正在打字时被补进来的轮次打断，是「抢输入」的直接来源。
3. **`ephemeral` 跨会话**：卡在 thread、wake 在汐音并标 `ephemeral`，本意是「汐音不落重复消息」，实际导致**提问被隐藏、回答没隐藏** → 用户读到「无来由的回答」。
4. **双份显示**：`mirrorCardToCabinMain` + `mirrorCardToTaskThread` 让同一事实存在两份，加上 wake 再读一遍 = 同一件事读三遍。

### 3.3b 入站写手不止一个文件（2026-12-09 全量盘点后补）

P0 初稿以为只改 `chat-event-bridge.ts`。盘点后发现**三个文件**都在往舱主会话写：

| 文件 | 入站路径 | 写进去的样子 |
|---|---|---|
| `services/activity/chat-event-bridge.ts` | 8 处 `source_chat_session_id = main` 改写、`mirrorCardToCabinMain`、`wake(wakeSessionId)`、5 处 `INSERT INTO messages` | 事件卡 + 活动通知 + 唤醒开轮 |
| `services/cabin/cabin-delegation-service.ts` | `announceToMain()`、`wakeTriage()` | **`role='user'` 的结论行**（`✓ #D1 标题 · 结论`）+ 唤醒让汐音「审一道再 ack」 |
| `services/cabin/cabin-decision-service.ts` | `injectDecisionMessage()` / `appendReceipt()` / 讨论引导（L468/695/844） | 决策原文、回执行、讨论引导，**全是 `role='user'`** |

`role='user'` 这一条尤其致命：汐音 chat 里那些「不是你打的字」，是服务端以用户身份插进去的。用户看到自己"说过"没说过的话 —— 这是「串了」最直接的可视证据。

→ P0 的真实范围是**三个文件**（不是一个），且 `announceToMain` / `wakeTriage` / `injectDecisionMessage` / `appendReceipt` 四个方法一并下线或改指向 thread。

### 3.3 已经是对的、不要动的部分

- `appendTaskCard(thread)` + `notifySession(thread)`：卡落任务线程、未读角标 —— 保留
- `view.attention` → `CabinInbox`：inbox 已从 attention 取数，点行直接开对话窗（v7 已实现）—— **前端零改动**
- `cabinSignalHook` / `emitCabinView` / `lastTaskStatus` 去重：保留
- `OCTOPUS_CHAT_AUTO_WAKE=0` 全局闸：保留（作为全局熔断）

## 4. 实现方案

### P0 · 服务端一刀切（三个文件，见 §3.3b）

**P0-1 目标不再被改写**
删掉 8 处 `if (main) row.source_chat_session_id = main`。目标取 `tasks.source_chat_session_id` 原值；为空则不投递（不回落汐音）。

**P0-2 不再镜像进汐音**
删 3 处：
- `mirrorCardToCabinMain` 的调用（L435-447）
- 打回修复的双写块（L1886-1898）
- `cardSessionId` 的 cabin-main 回落（L340）

方法本体 `mirrorCardToCabinMain` 一并删除（不预留死代码）。

**P0-3 wake 目标改回 thread**
`wakeSessionId` 整个变量删除；high 信号 wake 目标改为 `cardSessionId`（即 thread）。
- thread 不存在 → **不 wake、不投递**（宁可不打扰，也不要落到汐音）
- `isThread` 为真时仍用 `{ ephemeral: true }`，这样 thread 里只有那张确定性卡、模型回执不重复落盘 —— 这里的 ephemeral 是**同会话内**的，不触发 3.2-3 那个 bug

**P0-4 `queueWake` 保留但降级**
保留（thread 忙时补轮是有意义的：doer 正在跑，回执晚一拍不丢）。但因为它不再指向汐音，抢输入问题随之消失。
另加一条硬约束：`wake()` 的 `target.sessionId` 断言 `!== cabins.main_session_id`，违规直接 return 并打 warn（防止以后有人再加回一条入站路径）。

**P0-5 `cabinMainSession()` 降为只读用途**
保留函数（编队视图/摘要还要读它），但在文件头注释写明：**禁止作为投递目标**。P0-4 的断言就是执行手段。

**P0-6 灰度开关**
`OCTOPUS_CHAT_MAIN_INBOUND=1` 可恢复旧行为（默认 0 = 新行为）。一个 env 值包住 P0-1/2/3 三处，方便你在真环境里对比一天，确认后删开关。

### P1 · 归档（2026-12-09 用户已定：四类实体全做）

**先例（已有代码，不是新发明）**：`cabin_delegations.archived_at` 就是这套语义，注释写得很清楚 ——

> 归档 ≠ 结束：`state=done` 只代表交完结论（编队写「待命」——人还能继续跟它互动）；归档是显式动作，写 `archived_at` 后编队才写「已归档」并沉到归档组。
> · 还在跑 / 排队的会话不能归档 · `waiting_input` 归档时顺手收口成 done · 已归档再调是幂等的。

`cabins` 表同样是 `status CHECK (... 'archived')` + `archived_at` 双轨。**新加的三个字段与这套完全同构，不是第二套语义。**

| 实体 | 字段 | 语义 | 备注 |
|---|---|---|---|
| 会话 | `sessions.archived_at`（新） | 处理完的会话收起来，历史可查 | 不复用 `is_deleted`（那是删除，历史查不回来） |
| 任务 | `tasks.archived_at`（新） | 完成 ≠ 归档：`status=done` 是交完活，`archived_at` 是「我不想再看见这张卡」 | 与 status 正交，不新增 status 值 |
| 工作流执行 | `executions.archived_at`（新） | 同上，编队里的工作流行 | `execution_archive` 是「永久存指标」，不是隐藏位，别混 |
| 委派 | `cabin_delegations.archived_at`（已存在） | 同上 | 编队过滤补上即可 |

统一规则（照抄 delegation 的 archive()）：
1. **跑着不许归档**（running/queued/streaming 先等终态或取消）
2. **幂等**（已归档再调直接返回）
3. **可撤销**（`unarchive`，只清 `archived_at`，不动 state/status）
4. **不删数据**（归档只加一个时间戳）
5. **归档即停投递**（`chat-event-bridge` 投递前查 `archived_at`，归档会话不再收事件 —— 否则会出现「归档了还在被写」）

落地：
1. 迁移：三个 `ALTER TABLE ... ADD COLUMN archived_at TEXT`
2. API：`POST /api/cabin/archive` `{ kind: 'session'|'task'|'execution'|'delegation', id }` + `/unarchive`（一个端点四类，省得四个入口）
3. 过滤点（四处，一次改完）：左栏父子树（sessions）、编队面板 `CabinFleet`（jobs = task/execution/delegation）、`CabinInbox`（attention 派生，需排除归档实体）、编队「已归档」组
4. 入口：行右键/行尾「⋯」里一个「归档」；详情面板里一个；归档后进「已归档」抽屉，可撤销
5. 谁触发：P1 只做**用户手动**。汐音代管（先反思写 wiki 再归档，delegation 注释里那条）留 P2

### P1 · UX 打磨（都是为了「不打扰也能看见」）

| 场景 | 现在的体感 | 目标 |
|---|---|---|
| 任务跑完 | 汐音聊天降一条播报 + 开一轮 | inbox 红点 +1，编队行转「已完成」，**汐音一个字都不说** |
| 需要你拍板 | 汐音被叫起来问你 | inbox「待你定」+1（红），点行开该会话，问题在窗里 |
| 你在打字 | 被补轮的转述打断 | 完全不会——没有入站 |
| 想知道进度 | 翻汐音聊天记录 | 编队面板（CabinFleet）实时行状态；inbox 只管要你动手的 |

## 5. 验收断言（5 条，都能自动跑）

1. **零入站**：跑一个 draft→done 的完整任务，断言 `messages WHERE session_id = <舱主会话>` 无新增（用户那条除外）。
2. **落点正确**：同一轮里所有 `displayType:'event'` 卡的 `session_id` 恒等于任务 thread id，且**没有任何一条**等于 `cabins.main_session_id`。
3. **inbox 齐**：`view.attention` 仍出现「待放行 / 待你定 / 待验收 / 受阻」四类（回归：不因为删了 mirror 就丢项）。
4. **点行开对窗**：inbox 点行打开的 session id = 该 attention 的 thread id，≠ 舱主会话。
5. **无来由的回答消失**：断言不存在「thread 有提问、汐音有回答」这种跨会话配对（3.2-3 的 bug 回归测试）。

## 6. 待拍板

**Q1（必须）**：归档的对象是谁？
- (a) **会话**（inbox 里处理完那条 → 归档 → 从左栏树/编队消失，历史进「已归档」）
- (b) **作业**（编队面板里的任务/工作流/分身行，任务已有自己的归档生命周期，直接用它收尾）
- (c) **两者都要**

**Q2**：任务完成时要不要**桌面通知**（不弹汐音、不弹对话，只一个系统通知）？Qwen 的建议是「红徽标 + 桌面通知兜底但不开轮」。默认我按「只红点，不通知」做。

**Q3**：`design/40` 里 `cabins.router_session_id` 等字段既然作废，是否连字段也不加？（建议：不加，字段都没有就没有回退路径，最省心）

## 7. 不做（明确排除）

- ❌ 第二个固定会话（router / 路由 / 汇总会话）
- ❌ `cabins.router_session_id` / `inject_mode` / `session_type='router'` / `clone_locked`
- ❌ 三态开关 `off / router / router+echo`
- ❌ 事件分级策略表 `silent / inject / wakeup` —— 单线程下只剩「落 thread」一种去向，策略表是过度设计
- ❌ steer seam（向运行中回合追加输入）—— 没有跨会话投递需求，就不需要它

## 8. 与三个 MoA 专家结论的关系

三家共识「路由会话该换掉、汇点是可拉取 inbox、默认不开轮」**与本方案同向**，本方案是他们结论的最小落点：
- DeepSeek 的「0 迁移 0 前端最小改动」= P0
- Qwen 的「55-65% 来自 wake、25-30% 来自双份显示」= P0-3 / P0-2 正好各治一半
- GLM 的「同一事实读三遍」= 删 mirror 后变一遍
- 三家都没提、但本方案多出来的一条：**归档**（用户新增的需求）
