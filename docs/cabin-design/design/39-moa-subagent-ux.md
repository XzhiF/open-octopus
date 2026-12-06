# 39 · `/moa` 专家按「子代理」呈现（异步运行 + 活动面 + 唤醒汇总）

> 状态：**已实现并真机验收**（2026-12-06）· 原型：`../cockpit-v22-moa.html`（基于 `cockpit-v22.html`）
> 实施记录与真机验收明细见 `docs/specs/moa-chat-design.md` §17。
> 触发：用户在 cockpit（`/cabin/:id/cockpit`）实测 `/moa`，四个问题：
> ① 右侧「活动」里没有子代理式的专家；② chat 里只看得到 `mcp__octopus-moa__moa_run` 一个工具调用，没有进度；
> ③ 运行中想说话只能中断；④ 不确定专家 token 有没有进总消耗。
> 一句话：**把每位 MoA 专家做成一条「子代理」活动（事件流 + DB + 右栏 + 详情），并把 MoA 从阻塞工具改成后台运行 + 完成唤醒汇总。**

---

## 0. 结论摘要

| 问题 | 现状根因 | 结论 |
|---|---|---|
| 右栏没有专家 | `runMoa` 在 MCP handler 里**阻塞执行**，不向宿主发任何事件；只有结束时一条 `moa_run` 系统行 | 让 runner 逐专家发 `started/progress/log/completed`，映射进 `subagent_runs`（`agent_type='moa'`），右栏直接复用子代理的列表/详情 |
| chat 只看到 tool call | provider 不知道工具内部发生了什么；`moa_run` 期间无 `tool_progress`、无子事件 | 服务端在会话状态里挂「MoA 运行中」；前端用运行卡（轮询 `subagent_runs`）+ 完成后的确定性结果卡 |
| 想说话只能中断 | 主 Agent 卡在工具调用里，stream phase = `generating`，输入框被锁 | **改成异步**：`moa_run` 立即返回 `started`，主 Agent 本轮收尾；专家完成后服务端发 `wake` 轮做汇总。运行期间输入框完全可用（不是在阻塞轮里排队） |
| token 有没有算 | **有**：`recordMoaLedger` 已按专家写 `llm_calls`（`source_path='global_chat'`，带 `session_id`）。实测 3 行，会话账本 `/api/sessions/:id/llm-calls` 的 `aggregates` 已包含 | 保留并补两点：① 账本行带 `message_id`（本轮 assistant 行）→ 逐轮统计精确归属；② 卡片显式写「已计入本会话账本 +N tok」。费用为 `—` 是因为模型未配价，不是没记账 |

**推荐方案：C（异步运行 + 唤醒汇总）**。A（只加进度事件，仍阻塞）能修②，修不了③；B（阻塞 + `background-wait` + 注入排队）能解锁输入，但消息只能等工具返回后才被模型看到，且停止语义仍然粗。C 才是「观感上就是派了子代理」的同构做法。

---

## 1. 原生子代理 vs 当前 MoA（数据流对比）

### 1.1 Claude 原生子代理（已落地的链路）

```
Claude SDK
  system:task_started   ─┐
  system:task_progress   ├─→ providers/claude/provider.ts 产出 `subagent` MessageChunk
  assistant/user 消息    │      （id / prompt / toolUses / durationMs / summary）
  system:task_updated   ─┘
        │
        ▼
chat-routes.ts  case 'subagent'
        │  SubagentRunService.applyEvent(sessionId, event, {cwd})
        ▼
subagent_runs（DB 行：status / prompt / steps / model / tokens / sdk_session_id）
        │
        ├─ GET /sessions/:id/subagents          → 右栏「活动」4s 轮询
        ├─ GET /sessions/:id/subagents/:agentId → 详情窗（SubagentWindow，2s 轮询）
        └─ token 读侧从 `subagents/agent-<id>.jsonl` 汇总回填
```

关键点：**事件在工具执行过程中就流出来了**，DB 行先于工具结果存在；UI 的数据源是 DB 行，不是工具返回。

### 1.2 当前 MoA

```
主 Agent（Pi）
  → tool_call: mcp__octopus-moa__moa_run
      → server 进程内 MCP handler（moa-tools.ts）
          → runMoa()：创建 2–5 个 Pi session，Promise.all 等全部完成
          → 写 manifest.json / llm_calls / 一条 moa_run 系统行
      ← tool_result（全部完成后才返回）
  → 主 Agent 汇总
```

`runMoa` 内部有 `onExpertEvent`，但只接了 `started/completed/failed`，而且 `createMoaToolServer` **没有传**这个回调；即使传了，也只会进服务端日志，不会进 DB / SSE。

| 维度 | 原生子代理 | 当前 MoA |
|---|---|---|
| 生命周期事件 | `subagent` chunk，工具执行中实时 | 无（只有最终 tool_result） |
| 活动 DB 行 | `subagent_runs`，运行中就在 | 无 |
| 右栏 / 活动日志 | 自动出现 | 不出现 |
| 详情（指令/过程/汇报） | `SubagentWindow` | 无；只有最终系统行的摘要文本 |
| 运行中 token | 运行中持续回填 | 无；结束一次性写账本 |
| 输入框 | 主 Agent 等工具；同样会锁（原生 Agent 工具也阻塞） | 同 |
| 停止 | 停止整轮会取消工具 | 停止整轮 → abort → `runMoa` abortSession；但用户只能整轮停 |
| 完成后续 | 工具返回 summary，主 Agent 同一轮汇总 | 同 |
| 产物 | transcript 在 cwd | 每专家独立目录 + `artifacts/` |

**结论**：MoA 不是「另一种子代理」，它只是**没有接观测管线**。专家本身已经是独立 Pi session，和子代理在语义上同构；缺的是事件、存储、展示与生命周期解耦。

---

## 2. 目标形态（与原型逐项对应）

1. **右栏「活动」**：新增 `MoA 专家` 组（violet ◈），每个模型一行：
   `模型 · 角色` + `运行 · 01:42` + `miyuanai/... · 14 步 · 110.3K tok`；点开详情 = 需求 / 角色 / 过程日志 / 摘要 / **产物绝对路径** / token。
   完成后仍留档在「更多 → 活动日志」。
2. **主对话运行卡**（`subagent_runs` 驱动，运行中出现）：
   `✸ MoA · 专家并行 · 3 位 · 01:42` + 每行（模型 / 角色 / 当前工具 / 运行时长 / token）+「■ 停止」；
   底部 `可以直接说话 · 不打断专家`。点任意专家行 → 右栏详情。
3. **输入不锁**：`moa_run` 立即返回，主 Agent 本轮结束。用户随时可以发新消息（普通轮），不会被 MoA 阻塞。
4. **完成**：服务端落确定性系统行 `displayType='moa_run'`（已有 `formatMoaRow`），并**唤醒一轮**让主 Agent 只依据摘要 + 路径做汇总。
   结果卡 = 3/3、耗时、合计 token、每个产物的完整绝对路径；汇总正文跟在卡后。
5. **停止**：卡上「停止」/ 详情里「停止本次 MoA」→ 只中断专家，保留已写产物；主对话与其它会话不受影响。
6. **token**：实时行显示已用量；完成后卡片写「合计 N tok · 已计入本会话账本」。费用未配价显示 `—`。

---

## 3. 推荐架构（C：异步运行 + 唤醒汇总）

### 3.1 运行生命周期

```
moa_run(args)
  ├─ 闸门校验（pending / running / modelsConfirmed）
  ├─ 建 runDir、topic.md
  ├─ registry.start(runId, experts, signal)      ← 不 await
  └─ 立即 return { status:'started', run_id, experts:[{index,model,label,role}] }

后台：
  runMoa({ onExpertEvent, signal })
    ├─ started   → 写 subagent_runs 行（status=running）
    ├─ progress  → 更新 tool_uses / duration / steps
    ├─ log       → 追加 steps（thinking / tool / text，限长）
    └─ completed → 落 summary / tokens / status；artifacts 写入
  finish:
    ├─ manifest.json
    ├─ llm_calls 逐专家（message_id = 触发轮 assistant id）
    ├─ moa_run 系统行（确定性路径）
    ├─ pending 清空 / registry 收口
    └─ wake 汇总（POST /chat，{wake:true, ephemeral:true}）
```

### 3.2 事件契约（providers）

在 `MoaExpertEvent` 上扩展（保留现有字段，旧调用不受影响）：

```ts
type MoaExpertEvent =
  | { phase:'started';  expertIndex; model; label; role? }
  | { phase:'progress'; expertIndex; model; lastToolName?; toolUses?; durationMs? }
  | { phase:'log';      expertIndex; model; blocks: SubagentLogBlock[] }
  | { phase:'usage';    expertIndex; model; usage: UsageSum }
  | { phase:'completed';expertIndex; model; status; summary?; artifacts; usage; durationMs }
  | { phase:'failed';   expertIndex; model; error }
```

`runOne` 里 `session.subscribe()` 映射：
- `tool_execution_start/end` → `progress` + `log(tool)`（同 `event-mapper.ts` 的 tool 归一）；
- 文本/思考段 → `log(think/text)`，节流（≥200ms 或 ≥80 字）；
- `message_end/agent_end` 的 usage → `usage`（Pi 会话实测，非估算）；
- 结束时 `scanArtifacts` → `completed.artifacts`。
- 取消/超时仍走现有 `stoppedResult`，但要发 `completed(status:'aborted'|'timeout')`。

### 3.3 存储：复用 `subagent_runs`

不新建表。映射：

| 列 | MoA 专家 |
|---|---|
| `id` | `moa:<runId>:<index>` |
| `session_id` | 主会话 |
| `agent_type` | `moa` |
| `description` | `<label> · <role>` |
| `prompt` | topic + requirements + role（专家 system prompt 的业务部分） |
| `model` | 解析后的 `provider/model` |
| `cwd` | 专家目录（`<runDir>/NN-slug`） |
| `status` | `running/completed/failed/aborted/timeout` |
| `steps` | `SubagentLogBlock[]`（thinking / tool / text） |
| `tool_uses` / `duration_ms` / 四类 token | 事件累加；结束时写最终值 |
| `sdk_session_id` | `NULL`（token 来自事件，不读 agent transcript） |

新增一列 `artifacts TEXT`（JSON 数组，绝对路径 + bytes），迁移写在 `schema.sql` + `applySchema`；`SubagentRunView` 透出。右栏详情用它渲染「产物」块。

`SubagentRunService` 增加 `applyMoaEvent(sessionId, event, ctx)`，与 `applyEvent` 共用 upsert；`refreshUsage` 跳过 `agent_type==='moa'`（避免去读不存在的 transcript）。

### 3.4 运行注册表与取消

新 `MoaRunRegistry`（`services/chat/moa-runs.ts`）：
```ts
{ runId, sessionId, startedAt, status, experts, controller: AbortController }
```
- `moa_run` 创建；`runMoa` 的 `signal` 来自它（**不再用请求的 AbortController**，否则主轮结束就 abort 专家）；
- `POST /api/agent/sessions/:id/moa/:runId/cancel` → `controller.abort()`；runner 走 `stoppedResult`，落 `aborted`；
- 进程退出/会话删除时 `abortAll()`；
- `/running` 或 `/sessions/:id/moa` 返回运行中的 run（可选；前端也可只轮询 `subagents`）。

### 3.5 唤醒汇总

完成后内部 POST（与 `cabin-init-service.ts` / `ChatEventBridge.wake` 同款）：

```json
{ "wake": true, "ephemeral": true, "message": "[MoA 完成 · run ...] ..." }
```

消息体只含：原始需求 + 每专家 `label/model/status/耗时/token/summary/artifacts` + 「不要读产物正文、不要再次 moa_run、逐条列出全部绝对路径」。
`409`（主轮未收尾）→ 退避重试 3 次；仍失败则只保留系统行（路径已在行里，不丢）。

> 注意：`wake` 轮不带 `octopus-moa` 工具（`moaActive` 已清），避免模型再次派工。

### 3.6 前端

| 位置 | 改动 |
|---|---|
| 右栏活动 | `activity-model.ts` 增加 `kind:'moa'` 分组与图标；`CockpitActivityPopover` 增加「MoA 专家」组；`CockpitActivityWindow` 用 `SubagentWindow` 渲染，补产物块；`subagent-format.ts` 识别 `agent_type==='moa'` |
| 主对话运行卡 | 新 `components/agent/chat/MoaLiveCard.tsx`：当会话内存在 `agent_type='moa' && status='running'` 的行时渲染（数据源复用 `/sessions/:id/subagents`，2–4s 轮询；只在会话含 `/moa` 消息或曾出现 `moa_run` 行时启用）；点行 → 右栏详情 |
| 完成卡 | `TuiTranscript` 增加 `displayType==='moa_run'` 分支：从 `metadata.moa` 渲染结果卡（状态 / 耗时 / token / 全部产物路径），不再退化成一条普通系统文本 |
| 输入 | 异步后无需特殊处理；`phase` 不会停留在 `generating`。运行卡底部固定「可以直接说话 · 不打断专家」 |
| 停止 | 运行卡 / 详情调用 cancel 端点 |

---

## 4. 文件级改动清单

**providers**
- `src/pi/moa/runner.ts`：事件扩展、`session.subscribe` 映射、`completed.artifacts/usage`、取消时也发终态事件。
- `src/pi/moa/artifacts.ts`：`scanArtifacts` 已返回 path+bytes，直接复用。
- `src/pi/moa/index.ts` / `src/index.ts`：导出新事件类型。

**server**
- `services/chat/moa-tools.ts`：`moa_run` 改异步启动；`onExpertEvent` / `onFinished` / `signal` 注入；账本带 `messageId`；失败/取消收口。
- `services/chat/moa-runs.ts`（新）：运行注册表、cancel、abortAll。
- `services/agent/subagent-runs.ts`：`applyMoaEvent`、`artifacts` 字段、MoA 跳过 transcript 回填。
- `services/chat/moa-command.ts`：提醒词改写（`moa_run` 返回 started 后本轮可结束；不要轮询）。
- `db/schema.sql` + `applySchema`：`subagent_runs.artifacts`。
- `routes/agent/chat-routes.ts`：注入事件回调 / registry / wake；新增 cancel 路由；`/sessions/:id/subagents` 已可用无需改。
- `services/chat/moa-wake.ts`（新）：409 退避、幂等（同 run 只唤醒一次）。

**web-app**
- `lib/subagent-format.ts`、`components/cockpit/rail/activity-model.ts`、`CockpitActivityPopover.tsx`、`CockpitActivityWindow.tsx`
- `components/chat-workbench/subagent-window.tsx`：产物块
- `components/agent/chat/MoaLiveCard.tsx`（新）、`ChatArea.tsx` 挂载、`TuiTranscript.tsx` 的 `moa_run` 分支
- `lib/agent/api.ts`：`SubagentRunSummary.artifacts`、cancel 调用

**测试**
- providers：事件序列（started→progress→log→completed）、取消终态、usage。
- server：`moa_run` 立即返回；事件落 `subagent_runs`；cancel；wake 409 重试；账本 `message_id`。
- web：活动分组 / 运行卡 / 结果卡路径 / 取消按钮；`activity-model` 纯函数。
- live：自由对话 / 舱 / 任务线程各一次；运行中发消息；完成唤醒；停止；账本核对。

---

## 5. 风险与取舍

1. **协议变化**：`moa_run` 从「阻塞返回结果」变「返回 started」。所有调用方（主 Agent 提示词、测试）都要改；汇总改由 wake 轮完成。
   好处是与原生子代理/后台作业同构；坏处是多一轮 LLM 调用（汇总轮）。
2. **唤醒竞态**：用户正在说话时专家完成 → 409 → 退避。若用户连续发言，汇总可能延后；可接受（路径已落系统行）。不合并到用户轮，避免打断。
3. **上下文**：wake 轮只喂摘要，不读产物正文；主 Agent 仍能在会话历史里看到原始 `/moa` 需求。
4. **停止语义**：主轮结束后停止钮不再代表 MoA；必须提供卡片/详情级停止。`/moa cancel` 仍只清 pending，不杀已启动的 run（可加 `cancel` 也 abort registry）。
5. **token 归属**：异步跑跨用户轮时，按 `message_id` 归到触发轮更稳定；会话总量不变。
6. **未配价**：`costUsd` 为 `null` 是正确行为；不要用 0 冒充。
7. **磁盘**：run 目录跟随空间（舱/任务/工作区），清理沿用空间清理；右栏行只存摘要，不存产物正文。
8. **安全**：专家仍只挂 `read/write/edit/ls` + 隔离守卫；不新增密钥；wake 内部请求沿用 `Authorization: Bearer agent`。

---

## 6. 验收（live，anti-fake）

1. 舱内 `/moa`：2 秒内右栏出现 N 条 MoA 专家（运行中），chat 出现运行卡；无 `mcp__octopus-moa__moa_run` 长时间空转。
2. 运行中发一条普通消息：立即得到主 Agent 回复；专家不中断、进度继续。
3. 完成后：系统行 + 结果卡列出**每个产物的完整绝对路径**；wake 轮汇总回复出现；右栏行转已完成并进活动日志。
4. 停止：卡上停止 → 专家 `aborted`、已写产物保留、系统行写「已中断」；无孤儿 session。
5. 账本：`llm_calls` 每位专家一行（`source_path='global_chat'`、`session_id`、`message_id`）；`/sessions/:id/llm-calls` 的 `aggregates.usage` 含专家 token；逐轮 meta 行含专家 token。
6. 自由对话 / 任务线程同样通过；`/moa` 无模型确认时仍先问用户。

---

## 7. 实施顺序（建议）

1. providers 事件 + server `subagent_runs` 落行（右栏立即可见，仍阻塞）——先让「看得见」。
2. `moa_run` 异步 + registry + cancel + 运行卡 ——再让「能说话 / 能停」。
3. wake 汇总 + 结果卡 + 账本 `message_id` ——最后让「完成后自动汇总」。
4. live 验收 + 文档回写。

> 原型只做视觉与交互验证；真实数据来源、轮询节流、错误态按本文执行。

---

## 8. 二轮体验修订（2026-12-06 用户）

| 反馈 | 处理 |
| --- | --- |
| 默认几乎每次都出 `report.html` | 三处提示统一为「只写 `report.md`；用户明确要 HTML / 页面原型才加 html」。 |
| chat 里产物路径没有点开按钮 | 结果卡与子代理产物块整行可点（↗），走 `octopus:open-doc`；正文裸路径识别补 POSIX 根。 |
| 活动日志被对话窗压住，未按最近点开置顶 | 关闭态浮窗不取号；「更多」展开时右栏进入共享 z 栈；谁最后点谁在上。 |
| 活动浮层 MoA 只显示运行中，批次被拆散 | MoA 特例：同批还有专家在跑时，已完成的同批专家继续显示（组头 `在跑/总数`），整批结束才离场。 |
| 活动日志产物路径不可点 | `SubagentWindow` 产物块同样整行可点，打开只读文档窗。 |
| 文档窗看长报告太窄 | 只读文档窗支持全屏 / 还原：头部 ⛶（或双击标题栏），全屏贴左 5 / 上 52，还原回原落点。 |
