# 子代理（subagent）机制对齐 —— 现状诊断与改造方案

> 2026-12-08 · 舱调度者 · 状态：**方案待实施**（用户拍板：这一块后面要大改造）
>
> 起因：用户在 pi provider 会话里说「调用子代理去帮我查一下 qoder agent sdk 的资料」，
> 期望看到一次真子代理调用，实际得到的是一个新建的 D 号委派会话。

---

## 1. TL;DR

有三件事，必须分开看：

1. **pi 侧子代理的运行时是对的**：独立 systemPrompt / skills / 工具集、独立子会话、只回最终文本、depth 限 1、超时与中断、过程事件可观测。
2. **偏的是「暴露形态」**：pi 把 `options.agents` 展开成 **N 个工具**（`delegate_to_<name>`），而 Claude Agent SDK 是 **1 个 `Task` 工具 + `subagent_type` 参数**。同一个输入，两种形态，直接导致模型不用它（真机生产调用 **0 次**）。
3. **用户那次实际走的是 `cabin_delegate_task`**（真开 D 号会话），完全没碰 `delegate_to_*`。

改造方向：把 pi 侧换成与 claude 同形的 `Task` 工具（工具数 10 → 1），再补 cwd 隔离 / 并行 / usage 归集。

---

## 2. 现状：四套「派活」机制

| # | 机制 | 入口 | 上下文 | 新会话? | 编队可见 | 模型认知度 |
|---|---|---|---|---|---|---|
| 1 | **服务端角色切换** `role-switch` | chat ＋ 面板「切换」、`@分身` | **共享本会话** | 否 | 否 | 高（用户直接控制） |
| 2 | **子代理** `delegate_to_<name>` | 仅模型自决调用 | 隔离子会话（进程内） | 否 | 否（作业坞卡片） | **几乎为零** |
| 3 | **轻量委派** `cabin_delegate_task` | 模型调 | 全新会话 | 是（D1/D2） | 是 | 高（描述贴近「派活」） |
| 4 | **任务** `cabin_dispatch_task` | 模型调 / 用户说建任务 | 全新会话 + worktree | 是（T1） | 是 | 高 |

### 2.1 UI 上的「委派」按钮走的是哪条

`packages/web-app/components/agent/chat/composer-attach-popover.tsx:10`

> 分身类：**委派**（一次性子代理，随下一条消息消费）/ **切换**（会话长期身份）

- 「委派」→ 请求体 `subagents: [{id,label}]` → `clone-resolver.ts:resolveCloneSubagents()` → `options.agents` → **本轮生成该分身的 `delegate_to_X` 工具**（机制 2）
- 「切换」→ `role-switch` 角色卡注入 provider transcript（机制 1，`clone/index.ts:946`、`chat-routes.ts:1171`）
- `@分身` → `parseCloneMentions()` → 同上「委派」（机制 2，一次性）

⚠️ 注意：因为 `session-expert-roster.ts` 会把**全部**可咨询分身一次性写进 roster，所以即使不点「委派」，那 10 个工具也一直存在。

### 2.2 那次 qoder 调研的真实链路

| 时间 | 事件 |
|---|---|
| 03:11:10 | 用户：「调用子代理去帮我查一下qoder agent sdk的资料，接入方式」（session `83937a5f`） |
| 03:11:19 | assistant 调 **`cabin_delegate_task`**，建 D2 委派会话 `f95a9c7f` |

模型自己的 thinking 原文（DB `messages.tool_calls`）：

> 用户说"调用子代理"，应该是指派一个委派（D 号）或者调用某个分身。…**不过用户说"调用子代理"，可能是指 delegate_to_archive 或 delegate_to_workspace？**「查资料」更像调研。`cabin_delegate_task` 是轻量委派…

它**想到过** `delegate_to_*`，最后没选。同期 `sdk_options.agents` 里 10 个分身都在，不是「没有工具」。

---

## 3. 真机证据：生产子代理 0 次调用

从 pi 会话 transcript 的 `toolName` 统计（`~/.pi/agent/sessions/**`）：

```
delegate_to_math-expert      2     测试假 agent
delegate_to_code-reviewer    2     测试假 agent
delegate_to_skills-test      1     测试
delegate_to_readonly-test    1     测试
delegate_to_identity-test    1     测试
delegate_to_echo             1     2026-12-08 探针

—— 10 个生产分身（workspace/archive/task-doer/...）：0 次 ——
```

同期真实工具使用：`bash 3207 / edit 293 / read 260 / write 226 / bg_run 140`。

结论：模型在这条路上一次都没走过。不是偶发，是稳定行为。

### 3.1 为什么（两条根因）

**根因 A —— 工具形态不在模型先验里**

- `Task(description, prompt, subagent_type)` —— Claude Code 两年多的公共语料，模型天然会用
- `delegate_to_archive` —— 只有这个项目这么叫，模型没有行为样本

10 个长得很像的陌生名字摆出来，模型的选择是：要么自己 `bash`，要么抓一个语义更清楚的 `cabin_delegate_task`。

**根因 B —— 为了 KV cache，roster 只能全量**

`packages/server/src/services/agent/session-expert-roster.ts` 注释原文：

> **Sessions therefore register the FULL clone roster from turn 0**; clones created later union in on first use (a new id costs one reset, never a remove/re-add cycle).
>
> The `agents` map is part of the prompt prefix that the provider caches.

即：`agents` 在 prompt 前缀里，逐轮增删会打碎 cache，所以「从第 0 轮全量注册、只增不减」。

形态 A 与 B 相乘的结果：**10 个常驻工具 ≈ 800 token/轮 + 10 选 1 的选择困难 + 0 次使用**。

> 注：一轮里把描述写长（2026-12-08 `720f3c70`）是治标 —— 它确实让描述更清楚，但治不了「名字陌生 + 数量多」。

---

## 4. 目标形态（对齐 Claude Agent SDK）

```ts
// packages/providers/src/pi/extensions/sub-agent-tool.ts（改造后）
export function toTaskTool(agents: Record<string, OctopusAgentDef>, cwd: string, opts) {
  return {
    name: 'Task',                                  // 与 claude 侧同名同形
    description: `Launch a sub-agent to run an isolated task. Available: ${keys(agents).join(', ')}`,
    parameters: {
      description:   { type: 'string' },           // 3-5 词任务名
      prompt:        { type: 'string' },           // 完整任务
      subagent_type: { type: 'string', enum: keys(agents) },
    },
    required: ['description', 'prompt', 'subagent_type'],
    execute: (toolCallId, { subagent_type, prompt }) =>
      runSubAgent(toolCallId, agents[subagent_type], prompt, opts),
  }
}
```

`sub-agent-tool.ts` 现有运行时（observer / timeout / abort / depth / Promise.race）**全部保留**，只换外壳。

### 4.1 收益

| 项 | 现在 | 改造后 |
|---|---|---|
| 工具数 | 10（= 分身数） | **1** |
| 工具表 token | ~800/轮 | ~120/轮 |
| 模型认知 | 陌生名字 | `Task` + `subagent_type`（同 claude） |
| 加分身 | 多一个工具 | enum 多一项 |
| cache 影响 | 增删工具 = 前缀变化 | 只改 enum 字符串 |
| 两个 provider 一致性 | 行为不同、要写两套引导 | **同形同参** |

### 4.2 缺口清单（改造时分批补）

| Claude Agent SDK 能力 | pi 现状 | 优先级 |
|---|---|---|
| 1 个 Task 工具 + subagent_type | ✗ N 个工具 | **P0** |
| 独立 cwd / 工作区隔离 | ✗ 共享 `ctx.cwd`（写型子代理会污染主仓） | P1 |
| 同 turn 多 Task 并行 | 未实测 | P1 |
| 子代理 token 归集到 usage | ✗ `SubagentEvent` 无 usage 字段 | P2 |
| 后台运行 + stopTask/getTaskOutput | ✗（claude 侧有 `onBackgroundControl`） | P2 |

---

## 5. 改造方案

### P0 —— 换形态（一次解决「偏了」与「10 个没用」）

1. `packages/providers/src/pi/provider.ts:369-373`：`for (agents) push(toSubAgentTool(...))` → `push(toTaskTool(agents, ...))`
2. `packages/providers/src/pi/extensions/sub-agent-tool.ts`：把 `execute` 主体抽成 `runSubAgent(toolCallId, name, def, task, opts)`，原 `toSubAgentTool` 改为 `toTaskTool` 的薄 wrapper（保留一版旧导出给测试）
3. 前端 / TUI 里对工具名的展示：`delegate_to_x` → `Task(x)`
4. 角色卡（`builtin-clones.ts`）里「用子代理」一条同步改成 `Task(subagent_type=...)`
5. 测试：`sub-agent-tool.test.ts` / `subagent-wiring.test.ts` / `turn-tool-guard.test.ts` 全量盘点

**验收**：同一句「调用子代理去查 X」，模型产出 `Task(subagent_type='archive')`；工具表只有 1 项；`subagent_runs` 落 `agent_type=archive`。

### P0 —— 换形态（已完成，commit 见文末）

已落地：

1. `packages/providers/src/pi/extensions/sub-agent-tool.ts`：新增 `toTaskTool(agents, opts)`，
   内核抽成 `runSubAgent(...)`；旧 `toSubAgentTool` 降级为 `@deprecated` 薄 wrapper。
2. `packages/providers/src/pi/provider.ts`：`for (agents) push(toSubAgentTool)` → `push(toTaskTool(agents))`。
3. `packages/providers/src/types.ts`：`SendQueryOptions.subagentConcurrency`、`OctopusAgentDef.writable`、
   `SubagentEvent.cwd/diffStat/patchPath`。
4. 角色卡与 `cabin_delegate_task` 描述同步改口径（`Task` + `subagent_type`）。
5. `routes/agent/main-agent-route.ts`：删掉教模型调 `delegate_to_*` 的死提示词（那条路由从来没注册过这些工具）。

**验收**：`Task` 工具唯一；参数 `description/prompt/subagent_type`；enum = 全部可咨询分身。

### P1 —— 隔离与并行（已完成）

#### P1-a 写隔离：git worktree

新文件 `packages/providers/src/pi/subagent-worktree.ts`。只在 `def.writable === true` 时启用
（当前所有分身的 consult 工具集是 `Read/Grep/Glob`，所以**默认行为不变**；这是为将来自如授权写工具准备的地基）。

流程（对齐 `pi-superagents` 的 worktrees internals）：

1. 校验父目录是 git 工作树 + **工作树干净**（脏 → 抛 `WorktreeError('dirty-working-tree')`，不静默降级）
2. 自动把 `.octopus/` 写进 `.gitignore`
3. `git worktree add .octopus/worktrees/<agent>-<runid> -b octo-sub/<agent>-<runid> HEAD`
4. `node_modules` 软链接进去（跑 tsc/vitest 用，捕获 diff 前移除）
5. 跑完：`git rm --cached node_modules` → `git add -A` → `git diff --cached --stat` → 全 patch 写 `.octopus/subagent-runs/<runid>/changes.patch`
6. `git worktree remove --force` + `git branch -D` 自动清理

**不自动合入** —— patch 只是产物，回传给主会话，合不合由人或主 agent 决定。
失败策略 `onIsolationError: 'fail' | 'shared'`，默认 `fail`（宁可报错也不静默把写型子代理放到主仓跑）。

#### P1-b 并行：pi-agent-core 原生 + 并发闸门

读源 `@earendil-works/pi-agent-core@1.7.0` 确认：`agent-loop.js` 里
`executeToolCalls()` 默认走 `executeToolCallsParallel()` → 对每个 tool call 收集闭包后
`Promise.all`，结果按原顺序落 message。只有当 `config.toolExecution === 'sequential'`
或某个 tool 声明 `executionMode: 'sequential'` 时才串行。

所以我们**不需要**在工具层再搞 `tasks[]` 数组（`pi-superagents` 那套是为了跨进程 spawn）：
模型在同一轮发多个 `Task` 调用，引擎自然并发。我们只加一道有界闸门：

- `createSemaphore(maxConcurrency)`，默认 **3**（可经 `SendQueryOptions.subagentConcurrency` 覆盖）
- 超出的排队等待，不丢弃、不报错
- 事件 id = `toolCallId`，并行时天然唯一，UI 不会串台

有意**没有**采用 `pi-superagents` 的 `tasks: TaskItem[]` 单调用多任务形态：模型对
「一条消息里发多个 Task」已有先验（Claude 就是这么用的），多一套参数只是多一个选错的入口。

### P2 —— 归集与后台（未做）

### P2 —— 归集与后台

- `SubagentEvent` 增 `usage`（input/output/cacheRead），累加进父轮统计
- 后台任务化：返回 taskId，支持 `stopTask` / `getTaskOutput`（对齐 claude 的 `onBackgroundControl`）

### 不做（暂时）

- 统一 `delegate(agent, task, mode: inline|session)` 单入口 —— 设计上更干净，但要打通 cabin 委派与子代理两套后端。**等 P0/P1 落地后再评估**。

---

## 6. 需要一起清的历史包袱

| 项 | 位置 | 处理 |
|---|---|---|
| `delegate_to_cabin-orchestrator`（派自己 = 递归） | `clone-resolver.ts:listConsultableClones()` 只过滤了 `main-agent` | 加 `!== 当前分身` |
| `harness-agent` 从未注册（不在 agents 列表） | `~/.octopus/agent/built-in/harness-agent/` | 确认用途后删除或正式注册 |
| roster 全量注册（cache 权衡） | `session-expert-roster.ts` | P0 之后收益变小，可选择保留不动 |

---

## 7. 代码位置索引

| 关注点 | 文件:行 |
|---|---|
| pi 侧展开成 N 个工具 | `packages/providers/src/pi/provider.ts:369-373` |
| 子代理运行时（建会话/观测/超时/中断） | `packages/providers/src/pi/extensions/sub-agent-tool.ts` |
| 子会话事件 → SubagentEvent | `packages/providers/src/pi/subagent-events.ts` |
| claude 侧（对照：直传 SDK） | `packages/providers/src/claude/provider.ts:544` |
| roster 全量 + cache 注释 | `packages/server/src/services/agent/session-expert-roster.ts` |
| 分身 → subagent def | `packages/server/src/services/agent/clone-resolver.ts:170` |
| UI 委派/切换入口 | `packages/web-app/components/agent/chat/composer-attach-popover.tsx:10` |
| cabin 委派（真开会话） | `packages/server/src/services/chat/cabin-tools.ts:218` |

---

## 8. 开源参考（Pi 生态的 subagent 实现）

写 P1 前先摸了 Pi 社区已有的实现，采用的 / 有意不采用的都记在这里：

| 项目 | 与我们相关的点 | 采用？ |
|---|---|---|
| **`teelicht/pi-superagents`**（Pi 生态扩展，从 `pi-subagents` fork） | 单个 `subagent` 工具 + `tasks[]` 并行；git worktree 隔离（`.worktrees/` + node_modules 软链 + `git add -A && git diff --cached` + 自动清理）；`sessionMode: standalone/lineage-only/fork`；严格同步阻塞、无 async/cancel；子代理输出 inline 不写仓根 report；bounded 角色**不能**获得 subagent 工具（防递归）；project trust 镜像（`--approve` / `--no-approve`） | ✅ worktree 流程与清理顺序；✅「隔离失败不静默」；✅ 防递归；❌ `tasks[]` 参数（我们用引擎原生并发，见 P1-b）；❌ 子进程模型（我们是 in-process） |
| **`nicobailon/pi-subagents`** | superagents 的原始 ground-work | 间接（经 superagents） |
| **`hazat/pi-interactive-subagents`** | session-mode 实现（父会话可见性） | ❌ 现在不需要：我们的子会话不进 `/tree`，事件走 `SubagentEvent` 到作业坞 |
| **`tintinweb/pi-subagents`** | UI / 状态行呈现 | ❌ 已有作业坞卡片，不重复做 |
| **`@earendil-works/pi-agent-core@1.7.0`**（我们自己的引擎） | `executeToolCallsParallel` 是默认路径；`executionMode: 'sequential'` 只影响单个 tool；`agent_end` 不携带 usage | ✅ 并行不加新机制，只加闸门 |

关键差别：**superagents 是「spawn 子进程」模型，我们是「in-process session」模型**。
它的 `tasks[]`（一次调用唤醒 N 个子进程再 join）对我们没有必要 —— 引擎本来就并发执行同一轮的
多个 tool call；我们要补的只是**隔离**与**闸门**。

---

## 9. 实施记录（2026-12-08 晚）

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | `Task` 单入口（`toTaskTool` + `runSubAgent` 内核）；角色卡与 `cabin_delegate_task` 描述改口径；删 main-agent 死提示词 | ✅ |
| P1-a | `subagent-worktree.ts`：worktree 建/捕/清；`writable` 才启用；脏树拒绝；patch 不自动合入 | ✅ |
| P1-b | pi-agent-core 原生并行（读源确认）+ `createSemaphore` 并发闸门（默认 3） | ✅ |
| 测试 | `task-tool.test.ts`(5)、`semaphore.test.ts`(5)、`subagent-worktree.test.ts`(8)；providers 全量 **340 passed** | ✅ |
| P2 | usage 归集、后台任务（stopTask/getTaskOutput） | ⚠️ 部分完成（见下） |

### P2 实施记录（2026-12-08 晚 · 第二轮）

| 项 | 状态 | 说明 |
|---|---|---|
| 子代理 token 归集 | ✅ | `SubagentEvent.usage`（`SubagentUsage`，`UsageSum` 改为它的 alias —— 与 MoA 单源）；`runSubAgent` 用 `sumUsage(messages)` 汇总；server `completed` 分支直接写 token 列，带了 usage 就**跳过** `refreshUsage`（否则读空的 jsonl 会盖掉真值） |
| `model` 单次覆盖 | ✅ | Task 参数；对齐 `AgentInput.model` |
| `effort` 单次覆盖 | ✅ | Task 参数；经 `effortToThinkingLevel()` 单一映射源（`max → xhigh`，避免之前 `'maximum'` 不在 pi 枚举导致思考被关的坑）；非法值静默忽略 |
| `name` | ❌ 不做 | Claude 的 `name` 是给 `SendMessage({to:name})` 追加指令用的。我们没有 SendMessage 通道，只做个展示字段是半残功能 |
| `run_in_background` | ✅ | 见下（**默认 true**，对齐 Claude） |

#### `run_in_background` 实施记录（2026-12-08 晚 · 第三轮）

Claude 的语义（`AgentInput` 注释）：子代理默认后台跑，主 agent 继续做别的事，完成时通知；
只有「你的下一步就必须靠它」时才传 false。

in-process 模型下的等价实现：

1. `Task` 参数新增 `run_in_background`。后台模式下 `execute` **立即返回**
   「已派发到后台，别等它」；
2. 任务登记进 provider 的 `bgSubagents`（按 cwd），句柄带 `done` / `abort`。
   后台任务**完成时才释放并发槽**（否则闸门对后台形同虚设）；
3. 主轮 prompt 结算后，`joinBackgroundSubagents()` 等它们（10min 总超时；
   单个子代理自己的 `timeoutMs` 独立生效），把报告拼成一条
   `[后台子代理完成报告]` 提醒喂回同一个 session → 模型接着开口汇报；
4. 防失控两道闸：`BG_MAX_ROUNDS = 2`；超时的子代理丢弃不注入；
5. 主轮 abort / 异常收尾 → `abortBackgroundSubagents()` 跟死，
   不让事件打到已关的桥上。

**默认值：true**（`backgroundByDefault` 缺省即后台，2026-12-08 晚修正）。

第一版我保守地设成 false，理由是「未实测不改交互」。用户当场指出这不合理：
模型派完子代理手就是空的，让它干等是纯浪费。这个判断是对的 ——

- 同轮多个 Task 本来就是 `Promise.all` 并行（`agent-loop.js:372`），所以「同步」
  并不会把 3 个子代理变成串行，只是把**主线程**也一起拖住；
- 异步唯一的代价是可能多一次注入轮，且有 `BG_MAX_ROUNDS=2` 兜着；
- 对齐 Claude 的缺省语义（`AgentInput` 注释：只有「你的下一步就必须靠它」才 false）。

要退回全同步，传 `backgroundByDefault: false`（或模型显式传 `run_in_background: false`）。

#### 代价与风险（保留作参考）

真正要解决的从来不是一个 bug，而是交互设计：① execute 要立刻返回；② 跑完得能唤醒主 agent
（不然完成通知没人收）；③ 超时 / 中断 / 并发闸门语义要重定义（后台任务占着并发槽不放，
会堵住后续 Task）；④ 主轮已 end 而子代理还在跑时的事件归属。
以上四条上面都已经给出解法，但都靠单测锁行为 —— **仍需实机跑一次「主轮继续 + 完成后唤醒」**。
