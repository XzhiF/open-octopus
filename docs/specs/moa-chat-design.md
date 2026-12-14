# /moa 对话 MoA 设计（多模型独立作答 + 主 Agent 汇总）

> 状态：设计稿 v3 · 2026-12-06 · **已实现并完成真机验收**
> 范围：**所有对话会话**（自由主对话 / 作战舱 / 任务线程）里的 `/moa` 命令
> 关联：工作流引擎里的 `swarm mode=moa` 是另一条内部执行链，本设计**不复用、不改造**它。

## 0. 已确认决策（2026-12-06）

| # | 决策 | 结论 |
|---|---|---|
| 1 | 模型选择 UX | 主 Agent + `AskUserQuestion`（预设组合 + Other 自定义）；同时支持 `/moa --models=` |
| 2 | 默认产物契约 | `artifacts/report.md` 必写、`report.html` 按需；**不强制** `report.json` |
| 3 | 覆盖范围 | **所有会话都支持**，包括作战舱、任务线程。模型确认是系统行为，不是自由聊天专属 |
| 4 | 目录归属 | MoA run 目录放进**发起该会话的空间**，随空间一起清理（见 §5.1） |
| 5 | 隔离强度 | 逻辑隔离（目录 + 工具白名单 + 路径守卫），不上进程级隔离；**v2 起读写分治**：写只许自己目录、读放开到全机器（除同批次作答与凭据） |
| 6 | 新增模型 | 在 `miyuanai` 网关增加 `qwen3.8-flash`、`ZHIPU/GLM-5.3-Flash`；已实测可用（见 §4.1） |
| 7 | 两个新模型的上下文 | **都是 1M（1048576）**；`max_tokens` 仍取保守值（Qwen 64K / GLM 128K），压测后再调 |
| 8 | 思考强度 | 两个新模型都支持到 **high**（`efforts: [low, medium, high]`）；MoA 默认 `effort: high` |
| 9 | 是否改运行配置 | **直接改 `~/.octopus/models.yaml`**：加两个模型 + 顶层 `moa` 段 |
| 10 | 实现顺序 | shared → 配置 → providers → server → web → 真机验收（自由对话 / 舱 / 任务 / 取消） |

### 0.1 实现状态

- ✅ `packages/shared`：`MoaConfigSchema` / `MoaModelRefSchema` / `MoaPresetSchema`，`ModelAliasConfigSchema.moa`
- ✅ `~/.octopus/models.yaml`：两个新模型 + `moa` 段（候选 3、预设 2）
- ✅ `packages/providers/src/pi/moa/*`：`runMoa` / 路径守卫 / 产物扫描 / 专家提示词
- ✅ `packages/server/src/services/chat/moa-*.ts`：命令解析 / pending 状态 / 空间解析 / 三个工具
- ✅ `chat-routes` 接线：所有会话、系统级确认闸门、确定性系统行、`slash_commands` 合并
- ✅ `web-app`：`COMMAND_DESCRIPTIONS.moa`
- ✅ 单测：shared 7 / providers 24 / server 37（含路由）/ web 4，全部通过
- ✅ 真机：两个新模型各出一份 report.md；`--models` 直达；停止按钮中断；账本落 2 行
- ✅ 舱 / 任务线程：均以真实会话跑通（`space_kind=cabin` / `task`，目录随空间）

---

## 1. 目标与非目标

### 1.1 目标

用户在对话框输入：

```
/moa 帮我设计一个离线优先的笔记应用同步方案
```

系统让 **2–5 个不同的 Pi provider 模型**各自独立完成同一主题，每人必须写出产物文件（md / html 等），最后由**当前主 Agent 汇总对比**，回复里逐条给出每个模型产物的**完整绝对路径**，方便用户打开比较后自己做决策。

### 1.2 非目标（v1 不做）

- 不做工作流节点 / 不做 Swarm 引擎改造；`/moa` 是对话侧的一次性并行咨询。
- 不做多轮 refine / 多轮 aggregator（引擎 MoA 才有 `rounds`）。
- 不做跨会话的 MoA 历史浏览 UI（产物落盘、路径可点即可）。
- 不承诺 OS 级沙箱：这里是「写收挑 + 读放开 + 工具白名单 + 路径守卫」的逻辑隔离，见 §13 风险。

---

## 2. 用户流程

### 2.1 推荐路径（用户没点名模型）

```
用户  ── /moa <需求> ──────────────────────────────►  服务端
                                                       │ 解析命令、建 pending MoA、注册 octopus-moa 工具
                                                       │ 解析「发起空间」→ run 目录（§5.1）
                                                       ▼
                                              主 Agent（当前会话模型）
                                                       │ moa_list_models
                                                       │ AskUserQuestion（预设组合 + Other 自定义）
                                                       ▼
用户  ── 选「推荐 3 模型」/ 自定义 ───────────────────►
                                                       │ pending 状态仍在
                                                       ▼
                                              主 Agent: moa_run(models=[...], artifact_contract=...)
                                                       │ 并行创建 2–5 个 Pi 独立会话
                                                       │ 每个会话一个隔离目录
                                                       ▼
                                              每个专家写 artifacts/report.md (+ report.html)
                                                       │
                                                       ▼
                                              moa_run 返回：摘要 + 产物绝对路径 + 用量
                                                       │
                                              主 Agent 汇总对比
                                                       │
                                              服务端再落一条确定性系统行（防止模型漏路径）
                                                       ▼
用户看到：模型间结论对比 + 每个模型全部产物的绝对路径
```

> 自由主对话、作战舱会话、任务线程走的是同一套 `/sessions/:id/chat`，
> 因此 `/moa` 的识别、pending 状态、工具注册对三种会话完全一致。
> 差别只在 **run 目录落在哪个空间**（§5.1）与任务线程已有的写面约束。

### 2.2 用户已点名模型

支持两种写法，服务端直接解析，跳过提问：

```
/moa --models=miyuanai/deepseek-v4-flash,miyuanai/qwen3.8-flash 帮我设计...
/moa --models=miyuanai/qwen3.8-flash,miyuanai/ZHIPU/GLM-5.3-Flash --count=2 帮我设计...
/moa --count=2 帮我设计...
```

也支持自然语言点名（由主 Agent 解析）：

```
/moa 用 deepseek-v4-flash 和 qwen3.8-flash 各做一版...
```

### 2.3 取消

- 输入 `/moa cancel`：服务端清掉 pending 状态，不进入模型。
- 主 Agent 在提问阶段判断用户取消时，可调用 `moa_cancel`（可选工具，见 §6.4）。

---

## 3. 分层与模块

```
┌──────────────────────────────────────────────────────────────┐
│ web-app                                                      │
│  · COMMAND_DESCRIPTIONS.moa（composer 菜单）                  │
│  · （可选）moa_run 系统行卡片：displayType='moa_run'          │
└──────────────────────────────────────────────────────────────┘
                     ▲ SSE / session_updated
┌──────────────────────────────────────────────────────────────┐
│ server                                                       │
│  services/chat/moa-command.ts        解析 /moa、--models      │
│  services/chat/moa-session-state.ts  pending 状态（内存 + TTL）│
│  services/chat/moa-tools.ts          octopus-moa MCP 工具集   │
│  routes/agent/chat-routes.ts         接线 / 注册 / 系统行      │
│  services/chat/slash-commands.ts     合并 SERVER_SLASH_COMMANDS│
└──────────────────────────────────────────────────────────────┘
                     ▼ 调用
┌──────────────────────────────────────────────────────────────┐
│ providers (pi)                                               │
│  src/pi/moa/runner.ts          并行拉起 Pi 会话、收集结果      │
│  src/pi/moa/prompt.ts          专家 system prompt / 输出契约   │
│  src/pi/moa/isolation-guard.ts 路径守卫扩展                    │
│  src/pi/moa/artifacts.ts       产物扫描 / 校验                 │
└──────────────────────────────────────────────────────────────┘
                     ▼ 读取
┌──────────────────────────────────────────────────────────────┐
│ shared                                                       │
│  config/model-alias.ts  MoaConfigSchema（models.yaml 的 moa）  │
└──────────────────────────────────────────────────────────────┘
```

**为什么 `moa_run` 放在 server 的 MCP 工具层，而执行器放在 providers：**

- 对话侧编排（pending、SSE、系统行、账本）属于 server。
- 拉起 Pi 会话、模型解析、路径守卫属于 Pi SDK 边界，必须留在 providers。
- 这样 Claude 主 Agent 也能用 `/moa`（工具走原生 MCP），所有**专家模型**始终是 Pi。

---

## 4. models.yaml 配置

在现有 `~/.octopus/models.yaml` 增加顶层 `moa` 段。`MoAConfigSchema` 加进 `ModelAliasConfigSchema`，老的 yaml 不改也能跑（全部有默认值）。

```yaml
moa:
  # 硬上限，代码里再夹一次，防止配置写大
  max_models: 5
  # 用户没指定数量时的默认数量（2–5）
  default_count: 3
  # 单个专家超时（秒）
  timeout_seconds: 900
  # 没写产物是否失败（true = 重试一次后仍无产物则标记 artifact_missing）
  artifact_required: true
  # 回给主 Agent 的单专家摘要上限（字符）
  max_summary_chars: 1200

  # 候选模型：全部来自 custom_providers 里的 Pi 模型
  # 省略 models 时 = custom_providers 下的全部模型
  models:
    - id: miyuanai/deepseek-v4-flash
      label: DeepSeek V4 Flash
    - id: miyuanai/qwen3.8-flash
      label: Qwen3.8 Flash
    - id: miyuanai/ZHIPU/GLM-5.3-Flash
      label: GLM-5.3 Flash
      effort: high               # 可选：思考强度
    # 2026-12-14 用户定：不再支持每模型 role —— MoA 是同一题目多模型独立作答，
    # 不能按模型拆章节/侧重点（旧 yaml 写了 role 会被静默忽略）。

  # AskUserQuestion 的预设组合（可选；不写则由代码生成「全部 / 前 N / 自定义」）
  presets:
    - label: 推荐 3 模型
      models: [miyuanai/deepseek-v4-flash, miyuanai/qwen3.8-flash, miyuanai/ZHIPU/GLM-5.3-Flash]
    - label: 轻量 2 模型
      models: [miyuanai/deepseek-v4-flash, miyuanai/qwen3.8-flash]
```

> `ZHIPU/GLM-5.3-Flash` 的 id 本身带 `/`。`resolveModel` 只按**第一个**
> `/` 切 provider，所以完整写法是 `miyuanai/ZHIPU/GLM-5.3-Flash`；
> 裸写 `ZHIPU/GLM-5.3-Flash` 也能在 registry 里按 id 反查，但建议带 provider
> 前缀避免歧义。

### 4.1 实测记录（2026-12-06）

网关：`https://ai-gateway.gzmiyuan.com/v1`（`miyuanai`，`env_key=MIYUANAI_API_KEY`）。

`GET /v1/models` 返回 21 个模型，其中与本次相关的有：

```
deepseek-v4-flash
qwen3.8-flash
ZHIPU/GLM-5.3-Flash
glm-5.2
glm-5.3
qwen3.7-max / qwen3.7-plus / qwen3.6-flash / qwen3.6-plus
```

`POST /v1/chat/completions` 实测：

| model | HTTP | 正文 | reasoning_content | 备注 |
|---|---|---|---|---|
| `deepseek-v4-flash` | 200 | ✅ | ✅ | 现有基线 |
| `qwen3.8-flash` | 200 | ✅ | ✅ | `usage.completion_tokens_details.reasoning_tokens` 非 0 |
| `ZHIPU/GLM-5.3-Flash` | 200 | ✅ | ✅ | 8 token 时只出 reasoning；200 token 正常出正文 |

**Pi provider 级实测**（`PiAgentProvider.sendQuery`，`customProviders` 含三模型，
cwd = 临时空目录，`maxTurns=1`）：

| model | 正文 | usage（input / output） |
|---|---|---|
| `miyuanai/qwen3.8-flash` | `pong` | 2428 / 17 |
| `miyuanai/ZHIPU/GLM-5.3-Flash` | `pong` | 2138 / 3 |

结论：这两个模型不仅网关通，Pi 的模型注册、`resolveModel`、会话创建、流式
返回与 token 记账都正常。

> 环境注意：`MIYUANAI_API_KEY` 在本机只存在于交互式 zsh（`~/.zshrc`），
> 当前 dev server（3001）进程 env 里没有，所以 `/api/system/models/test`
> 会报「环境变量未配置」。做 UI/真机验收前，启动 dev server 的 shell 必须
> 先 export 这个 key；测试脚本/密钥不要写进仓库。

网关 `/v1/models` 不返回 context window / max tokens。2026-12-06 用户确认
**这三个模型都是 1M 上下文、思考强度到 high**；`max_tokens` 仍取保守值
（DeepSeek 384K / Qwen 64K / GLM 128K），后续用真实长输出压测再校正：

```yaml
custom_providers:
  miyuanai:
    base_url: https://ai-gateway.gzmiyuan.com/v1
    api: openai-completions
    env_key: MIYUANAI_API_KEY
    models:
      - id: deepseek-v4-flash
        name: DeepSeek V4 Flash
        context_window: 1048576
        max_tokens: 393216
        reasoning: true
        efforts: [low, high, max]
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

      - id: qwen3.8-flash
        name: Qwen3.8 Flash
        # 用户确认：1M 上下文；思考强度到 high
        context_window: 1048576
        max_tokens: 65536
        reasoning: true
        efforts: [low, medium, high]
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

      - id: ZHIPU/GLM-5.3-Flash
        name: GLM-5.3 Flash
        # 用户确认：1M 上下文；思考强度到 high
        context_window: 1048576
        max_tokens: 131072
        reasoning: true
        efforts: [low, medium, high]
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
```

> 这三个模型共享同一个 `MIYUANAI_API_KEY`，不需要新增 provider。
> 如果以后要接 DashScope 原生端点，`qwen3.8-flash` 也已用 `DASHSCOPE_API_KEY`
> 实测可用；但 v1 统一走 miyuanai 网关，减少一套 env 与计费口径。

### 4.2 Zod 结构（shared）

```ts
export const MoaModelRefSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
})

export const MoaPresetSchema = z.object({
  label: z.string().min(1),
  models: z.array(z.string().min(1)).min(2).max(5),
})

export const MoaConfigSchema = z.object({
  max_models: z.number().int().min(2).max(5).default(5),
  default_count: z.number().int().min(2).max(5).default(3),
  timeout_seconds: z.number().int().positive().default(900),
  artifact_required: z.boolean().default(true),
  max_summary_chars: z.number().int().positive().default(1200),
  models: z.array(MoaModelRefSchema).default([]),
  presets: z.array(MoaPresetSchema).default([]),
})

// ModelAliasConfigSchema 增加：
moa: MoaConfigSchema.default({}),
```

`DEFAULT_MODEL_ALIASES.moa` 同步给默认值。`GET/PUT /api/system/models` 现有校验会自然接纳新段。

### 4.3 候选模型解析规则

1. `moa.models` 非空 → 只允许这些。
2. `moa.models` 为空 → 回落到 `custom_providers` 下全部模型。
3. 每项先按 `resolveModelAlias(id, 'pi', config)` 解析别名，再用 `resolveModel(resolved, registry)` 校验。
4. 去重按解析后的真实 id。
5. 可用候选 < 2 → `moa_list_models` 明确报错，主 Agent 告诉用户先去配 models.yaml。

---

## 5. 目录布局与隔离

### 5.1 目录：跟随发起空间

MoA run 目录不再固定放全局 `~/.octopus/moa`，而是放进**发起会话所属的空间**，
这样清理空间时 MoA 产物一起被清掉，不会留下孤儿目录。

```
<spaceDir>/.octopus/moa/
└── runs/
    └── 20261206-153012-a1b2c3/              # runId = 时间戳 + 随机后缀
        ├── manifest.json                     # 运行清单（人可读）
        ├── topic.md                          # 原始需求快照
        ├── 01-miyuanai-deepseek-v4-flash/
        │   ├── .moa-expert.json              # 该专家配置 / 状态
        │   ├── artifacts/
        │   │   ├── report.md                 # 必须
        │   │   └── report.html               # 可选
        │   └── (专家自己的临时文件)
        ├── 02-miyuanai-qwen3.8-flash/
        │   ├── .moa-expert.json
        │   └── artifacts/
        │       └── report.md
        └── ...
```

`<spaceDir>` 解析优先级：

| 会话形态 | 判定 | `<spaceDir>` | 清理联动 |
|---|---|---|---|
| 作战舱会话 | `session.cabin_id` 非空 | `cabins.path`（舱根目录） | 删舱 / 清舱目录时一起清 |
| 任务线程 | `taskThread.resolveForSession()` 命中 | `taskHome`（`~/.octopus/tasks/{id}`） | 归档 / 清任务 home 时一起清 |
| 工作区会话 | `session.workspace_id` 非空 | `workspaces.path` | 删工作区时一起清 |
| 自由对话 / 克隆会话 | 有 `session.cwd` | `session.cwd` | 清该目录时一起清 |
| 兜底 | 以上都无 | `~/.octopus/agent` | 清 agent 目录时一起清 |

- 用 `.octopus/moa/`（而不是裸 `.moa/`）是为了和 `workspace-paths.ts` 的
  `OCTOPUS_RUNTIME_DIR = ".octopus"` 约定一致：工作区/舱本来就把配置、日志放在
  `<root>/.octopus/`，MoA 产物是同一类运行时数据。
- 如果 `<spaceDir>` 不可写（只读仓库、无权限目录），`moa_run` 回退到
  `~/.octopus/agent/.octopus/moa/runs/<runId>/`，并在结果里写明 `space_fallback: true`
  与实际路径；不要静默写到别处。
- 每个专家会话的 `cwd` = 自己的 `NN-<provider>-<model>` 目录。
- 专家**可以读**自己目录之外的内容（项目仓库、参考实现、文档都行），用绝对路径读；
  **写**必须落在自己目录内。仍然不可读的只有三类：同批次其他专家目录、其它 MoA run 的产物、
  凭据与 agent 状态目录（见 §5.2 R2）。
- `manifest.json` 记录 `space.dir` / `space.kind` / topic / 模型 / 目录 / 状态 / 摘要 / 产物 / 用量 / 起止时间。

### 5.2 三层隔离

| 层 | 做法 | 目的 |
|---|---|---|
| 会话层 | 每次 `createSession` 新建，**不 resume**；`skills: []`；`noContextFiles: true` | 不继承任何历史、技能、CLAUDE.md/AGENTS.md |
| 工具层 | 只给 `read` / `write` / `edit` / `ls`，**不给** `bash` / `powershell` / `grep` / `find` | 消除跑命令、跨目录搜索的逃逸面 |
| 路径层 | Pi 扩展 `createMoaIsolationGuard(root)` 挂 `pi.on('tool_call')`：**读写分治**（R1 写收挑 / R2 读放开 / R3 shell 全禁） | 允许读外部仓库事实，但同批作答与凭据不外泄 |

守卫规则（v2，2026-12-09 用户要求放开读取）：

| 规则 | 内容 |
|---|---|
| R1 写收挑 | `write` / `edit` 等写工具的路径必须在自己 run 目录内；写外部（即便可读）一律拒 |
| R2 读放开 | `read` / `ls` 可读机器任意位置，除了：a) 同批其他专家目录 `runs/<runId>/<别的 NN-slug>`；b) 其它 run `runs/<别的 runId>`；c) 凭据与 agent 状态（`~/.ssh` `~/.aws` `~/.gnupg` `~/.docker` `~/.claude` `~/.octopus/agent`、`.env`、`id_rsa*`、`*.pem`、`*.key`、`credentials*`、`secrets*`） |
| R3 shell 全禁 | `bash` / `powershell` 仍然不给：有 shell 则 R1/R2 形同虚设 |

守卫实现（`packages/providers/src/pi/moa/isolation-guard.ts`）：

```ts
export function createMoaIsolationGuard(root: string, options: { runsRoot?: string; home?: string } = {}) {
  const rootAbs = path.resolve(root)
  const runDir = path.dirname(rootAbs)          // .../runs/<runId>
  const runsRoot = options.runsRoot ?? (basename(dirname(runDir)) === 'runs' ? dirname(runDir) : undefined)

  return (pi) => pi.on('tool_call', (event) => {
    if (BLOCKED_TOOLS.has(name)) return { block: true, reason: 'shell tools are not allowed.' }
    const abs = resolvePath(input.path ?? input.file_path)   // 展开 ~、以自己目录为基准

    if (WRITE_TOOLS.has(name)) {                             // R1
      return relInside(rootAbs, abs) === null
        ? { block: true, reason: `writes must stay inside your workspace (${rootAbs})` }
        : undefined
    }
    return sameBatchBlockReason(abs) ?? sensitiveBlockReason(abs)  // R2
  })
}
```

> 同一批次的判定：路径落在 `runs/<runId>/` 下、第一段目录不属于自己 → 拒；
> 路径落在 `runs/<别的 runId>/` → 拒；run 目录直放的清单文件（`manifest.json`）仍可读。
> 当 root 不在 `.../runs/<runId>/<expert>` 布局下（如临时目录、单测）不启用同批隔离，避免误伤。

守卫示意：

```ts
export function createMoaIsolationGuard(root: string): ExtensionFactory {
  const rootAbs = path.resolve(root)
  const inside = (p: string) => {
    const abs = path.resolve(rootAbs, p)
    return abs === rootAbs || abs.startsWith(rootAbs + path.sep)
  }
  return (pi) => {
    pi.on('tool_call', (event) => {
      if (event.toolName === 'bash' || event.toolName === 'powershell') {
        return { block: true, reason: 'MoA isolation: shell tools are not allowed.' }
      }
      const p = (event.input as any)?.path
      if (typeof p === 'string' && !inside(p)) {
        return { block: true, reason: `MoA isolation: "${p}" is outside your workspace.` }
      }
      return undefined
    })
  }
}
```

> `read`/`ls` 的默认参数是 cwd，省略 path 时天然落在 root 内。
> 不开放 `bash` 后，专家无法创建符号链接或在外面写文件；root 每次 run 新建，不存在预置软链。

### 5.3 专家 system prompt（核心）

```text
你是 Octopus MoA 的独立专家之一。你只负责从自己的模型视角，对给定需求
给出完整、可执行的方案。

硬性规则：
1. 你的工作目录是：<dir>
   写：只能写这个目录内的文件（产物一律落在 <dir>/artifacts/）。
   读：可以读机器上其它路径（项目仓库、参考实现、文档都行，直接用绝对路径）。需要事实
   支撑时就去读源码，不要凭印象推断；读不到就写“未读到”，不要说成已读。
   仍然禁止读：同一批次其他专家的目录、其它 MoA run 的产物、凭据与私钥类文件。
   不提供 shell：bash / powershell 一律不可用。
2. 不要询问用户，不要请求澄清。需求里的不确定处按显式假设处理，
   并在产物中列出假设。
3. 必须在 <dir>/artifacts/ 下写产物：至少 report.md。
   如果需求涉及界面、可视化、原型，另写 report.html（单文件，可直接打开）。
4. 产物要求：
<artifact_contract>
5. 最终回复只给 3–8 行摘要：核心结论、关键理由、主要风险、产物路径。
   不要把产物全文贴回。
```

- `artifact_contract` 由主 Agent 传入；缺省为：
  ```
  artifacts/report.md 必须包含：结论 / 方案 / 关键权衡 / 风险 / 落地步骤。
  中文书写，结构清晰。
  ```
- **所有专家收到完全相同的 topic、requirements 与 artifact_contract**（2026-12-14
  用户定）：不按模型分配角色 / 章节 / 侧重点，专家的唯一差异是模型本身。
- 注意 prompt 里**不出现其他模型、不出现 MoA 汇总结构**，避免专家互相污染。

---

## 6. 工具契约（`octopus-moa` MCP server）

服务端用 `createSdkMcpServer({ tools: [tool(...)] })` 创建；Pi 走 `mcpServersToPiTools` 桥接，Claude 走原生 MCP。工具只有三个。

### 6.1 `moa_list_models`

无参数。返回：

```json
{
  "max_models": 5,
  "default_count": 3,
  "models": [
    { "id": "miyuanai/deepseek-v4-flash", "label": "DeepSeek V4 Flash" },
    { "id": "miyuanai/qwen3.8-flash", "label": "Qwen3.8 Flash" },
    { "id": "miyuanai/ZHIPU/GLM-5.3-Flash", "label": "GLM-5.3 Flash" }
  ],
  "presets": [
    { "label": "推荐 3 模型", "models": ["miyuanai/deepseek-v4-flash", "miyuanai/qwen3.8-flash", "miyuanai/ZHIPU/GLM-5.3-Flash"] }
  ]
}
```

用途：主 Agent 拿候选列表去构造 `AskUserQuestion`。**不返回价格/上下文窗口**也可以；v1 保持轻量。

### 6.2 `moa_run`

输入 schema：

```ts
{
  models: z.array(z.string()).min(2).max(5)
    .describe('Pi model ids or labels chosen by the user. Must be distinct.'),
  artifact_contract: z.string().optional()
    .describe('What each expert must write, shared verbatim by ALL experts.'),
  requirements: z.string().optional()
    .describe('Extra spec/constraints shared verbatim by ALL experts. Do NOT assign per-model focuses.'),
}
```

注意：**topic 不从入参传**。服务端 pending 状态里保存原始需求，`moa_run` 直接读取，避免主 Agent 转述走样。`requirements` 只允许追加对全部专家都适用的约束/规格；**没有 `per_model_role`**（2026-12-14 移除：按模型拆章节不是 MoA）。

行为：

1. 校验 pending 状态存在且未过期；不存在 → 返回错误「请重新 /moa」。
   校验系统级确认闸门：`modelsConfirmed || userTurns >= 1`；不满足 → 返回 isError
   「请先让用户确认模型选择」，不启动专家。
2. 解析 `models`：支持 id / label；解析别名；去重；数量 2–`max_models`；必须都在候选内。
3. 创建 run 目录与每个专家目录（幂等）。
4. 调 `runMoa(...)` 并行执行。
5. 写 `manifest.json`。
6. 返回结构化 JSON（见下）。
7. 清除 pending 状态。

返回内容（同时作为 tool 文本返回给主 Agent）：

```json
{
  "run_id": "20261206-153012-a1b2c3",
  "run_dir": "/Users/xzf/.octopus/moa/runs/20261206-153012-a1b2c3",
  "ok": true,
  "experts": [
    {
      "index": 1,
      "model": "miyuanai/deepseek-v4-flash",
      "label": "DeepSeek V4 Flash",
      "role": null,
      "status": "completed",
      "summary": "≤1200 字的核心结论…",
      "artifacts": [
        "/Users/xzf/.octopus/moa/runs/20261206-153012-a1b2c3/01-miyuanai-deepseek-v4-flash/artifacts/report.md"
      ],
      "dir": "/Users/xzf/.octopus/moa/runs/20261206-153012-a1b2c3/01-miyuanai-deepseek-v4-flash",
      "duration_ms": 53210,
      "usage": { "input": 12000, "output": 3400, "cacheRead": 0, "cacheWrite": 0 }
    }
  ],
  "failed": [],
  "path_list_markdown": "- DeepSeek V4 Flash: /Users/.../01-miyuanai-deepseek-v4-flash/artifacts/report.md\n- Qwen3.8 Flash: /Users/.../02-miyuanai-qwen3.8-flash/artifacts/report.md"
}
```

`path_list_markdown` 是给主 Agent **原样复制**的路径清单，降低它改路径/漏路径的概率。

### 6.3 `moa_cancel`

无参数或 `{ reason?: string }`。清除当前会话 pending 状态并返回确认文本。用于用户在提问阶段说「算了 / 不用了」。

### 6.4 工具描述（写给模型看）

- `moa_run` 描述里必须写清：
  - 只在用户确认模型后调用；
  - 每个专家会写产物，返回摘要与绝对路径；
  - **不要读取产物全文**，不要把自己的结论塞给专家；
  - 至少 2 个、最多 5 个模型。
- `moa_list_models` 描述里写清：先调用它，再用 `AskUserQuestion` 给用户选。

---

## 7. 服务端接线

### 7.1 命令解析

`packages/server/src/services/chat/moa-command.ts`：

```ts
export interface MoaCommand {
  topic: string
  models?: string[]   // --models=a,b
  count?: number      // --count=N
}

export function parseMoaCommand(text: string): MoaCommand | null
```

- 匹配 `^/moa(?:\s+([\s\S]*))?$`。
- 先剥掉尾部 `<system-reminder>`（沿用 `parseLocalCommand` 的 strip 思路）。
- 解析 `--models=a,b` / `--count=N`，剩余正文作为 `topic`。
- `topic === 'cancel'` → 特殊值，服务端直接清状态。

### 7.2 pending 状态

`packages/server/src/services/chat/moa-session-state.ts`：

```ts
interface PendingMoa {
  sessionId: string
  topic: string
  runId: string
  /** 发起空间解析结果（dir + kind + fallback），见 §5.1。 */
  space: MoaSpaceResolution
  models?: string[]          // --models 指定时直接带上
  count?: number             // --count 指定时用于校验
  /** 系统级确认闸门：用户是否已经给过模型选择（见下）。 */
  modelsConfirmed: boolean
  /** /moa 之后用户又说了几轮话；续轮 +1。 */
  userTurns: number
  createdAt: number
  expiresAt: number          // 默认 30 分钟
}
```

**系统级确认闸门**（对应「模型确认是系统行为」）：

- 首次 `/moa`：
  - `--models` 解析出 ≥2 个可用模型 → `modelsConfirmed = true`；
  - 否则扫描 topic 里是否出现 ≥2 个候选模型 id / label → 是则 `true`；
  - 都不满足 → `false`，主 Agent 必须先用 `AskUserQuestion` 问用户。
- 续轮：每来一条用户消息，`userTurns += 1`。
- `moa_run` 执行前检查：`modelsConfirmed || userTurns >= 1`。
  不满足 → 工具返回 isError「请先让用户确认模型选择」，不启动任何专家。
- 这样即使主 Agent 想自己挑模型，也必须经过至少一轮用户回复；
  用户显式在命令里点名 / 用 `--models` 则可以直接跑。

begin(sessionId, input): PendingMoa
get(sessionId): PendingMoa | null   // 过期自动清理
complete(sessionId, runId): void
cancel(sessionId): void
```

内存 Map 即可，和 `compactPlanRegistry` 同定位：重启丢失只影响「等用户答模型」这一小段，不影响已落盘产物。

### 7.3 chat-routes 接线点

在 `POST /sessions/:id/chat` 的 handler 里，`userContent`、`turnReminder`、`toolServers` 都在同一作用域：

1. **解析**：
   ```ts
   const moaCmd = !body.wake && !body.ephemeral ? parseMoaCommand(userContent) : null
   ```
2. **`/moa cancel`**：直接 `moaState.cancel(id)`，落一条 system 行「已取消 MoA」，结束本轮，不调 provider。
3. **首次 `/moa`**：
   - `moaState.begin({ topic, space, runId, models, count, modelsConfirmed, userTurns: 0 })`
   - `modelsConfirmed = --models ≥2 || topic 里点名 ≥2 个候选模型`
   - `moaActive = true`
   - `providerContent = moaCmd.topic`（不要把 `/moa` 字样送进模型）
4. **续轮（pending 存在）**：
   - `moaActive = true`
   - `moaState.noteUserTurn(id)`（系统级确认闸门用）
   - `providerContent = userContent`（用户对模型选择的回答）
5. **注册工具**（在 `streamSSE` 内、`turnMcpServers` 计算处，与 `compactPlanToolServer` 同位置）：
   ```ts
   if (moaActive) {
     const moaServer = createMoaToolServer({
       sessionId: id,
       org,
       state: moaState,
       config: moaConfig,
       configFull: modelConfig,
       space: activeMoa.space,
       tokenUsageDao,
       onComplete: async (result) => {
         // 落一条确定性系统行 + SSE，保证路径一定出现在转录里
         const row = insertPlanRow('system', formatMoaRow(result), {
           displayType: 'moa_run',
           moa: result,
         })
         await emitPlanRow(row)   // 复用 plan_message SSE
       },
     })
     turnMcpServers = { ...(turnMcpServers ?? {}), 'octopus-moa': moaServer }
   }
   ```
6. **注入提醒**：把 `moaReminder` 拼进 `turnReminder`（见 §8）。
7. **providerMessage**：首次用 `moaCmd.topic`，续轮用原消息。

> **所有会话都挂**：自由主对话、作战舱会话、任务线程、克隆会话走同一条
> `chat-routes` 路径，`moaActive` 时都注册 `octopus-moa`。
> 任务线程原有的 `octopus-task` / 写面守卫不动；MoA 专家在独立目录里跑，
> 不写任务 workspace，因此两套工具可以共存。
> 作战舱只是 `session.cabin_id` 非空，鉴权/注意力派生不受影响。

### 7.4 composer 菜单

- `packages/web-app/components/agent/chat/SlashCommandAutocomplete.tsx`：
  ```ts
  moa: '多模型独立作答并汇总对比',
  ```
  加进 `COMMAND_DESCRIPTIONS` 后，`FALLBACK_SLASH_COMMANDS` 自动包含它。
- CLI 的 `slash_commands` 不会 advertise `moa`，所以在服务端合并：
  ```ts
  // packages/server/src/services/chat/slash-commands.ts
  export const SERVER_SLASH_COMMANDS = ['moa'] as const

  export function mergeServerSlashCommands(commands: string[]): string[] {
    return [...new Set([...commands, ...SERVER_SLASH_COMMANDS])]
  }
  ```
  在 `chat-routes.ts` 和 `main-agent-route.ts` 的 `case 'slash_commands'` 里先用它合并，再缓存/推送。
- 这样 Pi 和 Claude 两个 provider 的 `/` 菜单都会出现 `moa`。

### 7.5 确定性系统行

在 `moa_run` 完成时，服务端落一条 `role='system'`、`displayType='moa_run'` 的消息：

```
✸ MoA 完成 · 3/3 个模型 · run 20261206-153012-a1b2c3
- DeepSeek V4 Flash · 52s · 1 个产物
  /Users/.../01-miyuanai-deepseek-v4-flash/artifacts/report.md
- Qwen3.8 Flash · 61s · 2 个产物
  /Users/.../02-miyuanai-qwen3.8-flash/artifacts/report.md
  /Users/.../02-miyuanai-qwen3.8-flash/artifacts/report.html
- GLM-5.3 Flash · 70s · 1 个产物
  /Users/.../03-miyuanai-zhipu-glm-5.3-flash/artifacts/report.md
```

作用：**不依赖模型是否听话**，路径一定出现在转录里。主 Agent 的正文仍然是主对比面；系统行是兜底与可回看索引。

> `displayType='moa_run'` 先按普通 system 文本渲染即可；后续可以加一个卡片组件，行为与 `compact_plan` 一样走 `plan_message` SSE。

---

## 8. 主 Agent 提示（moaReminder）

拼进本轮 user message 尾部的 `<system-reminder>`（不改进 system prompt，保护缓存前缀）：

```text
MoA 模式（本轮由 /moa 触发）
- 原始需求：<topic 前 2000 字，续轮时由 pending 状态提供>
- 可用模型：先调用 moa_list_models 获取候选与预设组合。
- 模型数量：2–5 个；用户已点名就用点名的；没有点名时：
  1) 调用 moa_list_models；
  2) 用 AskUserQuestion 给用户选（选项用预设组合，用户可选 Other 自定义）；
  3) 得到用户确认后再调用 moa_run。
- 系统闸门：模型确认是系统行为；未确认且用户还没答过时，moa_run 会被拒绝。
- 调用 moa_run 时：
  · models 只用用户确认过的模型；
  · artifact_contract 由你根据需求写清产物结构（默认 report.md；
    涉及界面/原型时要求 report.html）；
  · requirements 只写补充规格/约束，不要把别的模型结论或你自己的结论塞进去。
- 汇总纪律：
  · 不要读取任何产物全文，不要用文件工具打开 artifacts/；
  · 只依据 moa_run 返回的 summary 和 artifacts 路径；
  · 对比要指出共识、分歧、独有洞察、风险，不要揉成温吞的平均答案；
  · 最终回复必须逐条列出每个模型的全部产物完整绝对路径（原样复制 path_list_markdown 或 experts[].artifacts）；
  · 有模型失败就照实说明，不要隐藏。
- 用户取消时调用 moa_cancel，并简短确认。
```

### 8.1 主 Agent 最终回复模板

```markdown
## 结论对比

| 模型 | 核心结论 | 分歧/独有洞察 |
|---|---|---|
| DeepSeek V4 Flash | … | … |
| Qwen3.8 Flash | … | … |
| GLM-5.3 Flash | … | … |

## 各模型产物

### 1. DeepSeek V4 Flash
- 摘要：…
- 产物：
  - /abs/.../01-miyuanai-deepseek-v4-flash/artifacts/report.md

### 2. Qwen3.8 Flash
- 摘要：…
- 产物：
  - /abs/.../02-miyuanai-qwen3.8-flash/artifacts/report.md
  - /abs/.../02-miyuanai-qwen3.8-flash/artifacts/report.html

### 3. GLM-5.3 Flash
- 摘要：…
- 产物：
  - /abs/.../03-miyuanai-zhipu-glm-5.3-flash/artifacts/report.md

## 我的汇总
（共识 / 分歧 / 风险 / 推荐；明确说明这是主 Agent 的判断）
```

---

## 9. 执行器：`runMoa`（providers）

### 9.1 入口

```ts
export interface MoaExpertSpec {
  model: string            // 已解析的真实 id（provider/model）
  label: string
  role?: string
  effort?: 'low'|'medium'|'high'|'xhigh'|'max'
}

export interface MoaRunOptions {
  runDir: string
  topic: string
  artifactContract: string
  requirements?: string
  experts: MoaExpertSpec[]
  timeoutMs: number
  maxSummaryChars: number
  customProviders?: Record<string, unknown>
  signal?: AbortSignal
  onExpertEvent?: (event: MoaExpertEvent) => void
}

export async function runMoa(opts: MoaRunOptions): Promise<MoaRunResult>
```

### 9.2 单个专家

```ts
const dir = path.join(runDir, `${String(i + 1).padStart(2, '0')}-${slug(expert.model)}`)
fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true })
fs.writeFileSync(path.join(dir, 'topic.md'), topic)

const filteredEnv = buildSessionEnv()
injectCustomProviderEnv(filteredEnv, customProviders)   // 与 PiProvider 同口径

const { session, modelRegistry } = await createSession({
  cwd: dir,
  filteredEnv,
  systemPrompt: buildExpertSystemPrompt({ dir, artifactContract, role: expert.role }),
  extensions: [createOctopusHooks(), createMoaIsolationGuard(dir)],
  tools: ['read', 'write', 'edit', 'ls'],
  skills: [],
  customProviders,
})

const resolvedModel = resolveModel(expert.model, modelRegistry)
if (!resolvedModel) throw new Error(`model_not_found: ${expert.model}`)

await promptSession(session, buildExpertUserPrompt({ topic, requirements }), {
  model: resolvedModel,
  thinkingLevel: effortToThinkingLevel(expert.effort),
})
```

### 9.3 产物校验与重试

```ts
let artifacts = scanArtifacts(dir)
if (artifacts.length === 0 && artifactRequired) {
  await promptSession(session, MISSING_ARTIFACT_RETRY_PROMPT)   // 再给一次机会
  artifacts = scanArtifacts(dir)
}
if (artifacts.length === 0) status = 'artifact_missing'
```

- `scanArtifacts` 只扫 `dir/artifacts/`，递归、排除隐藏文件，返回绝对路径 + 字节数。
- 不读文件内容（主 Agent 也不该读）。

### 9.4 摘要与用量

- 摘要：最后一条 assistant 消息的 text 内容，截断到 `maxSummaryChars`。若为空，用「(专家未返回文本摘要)」并在结果里标记。
- 用量：遍历 `session.agent.state.messages` 的 `message.usage`，汇总 input/output/cacheRead/cacheWrite。
- 每个专家写 `.moa-expert.json`：
  ```json
  { "model": "...", "label": "...", "role": "...", "status": "completed",
    "startedAt": "...", "endedAt": "...", "durationMs": 53210,
    "usage": {...}, "artifacts": ["..."], "error": null }
  ```

### 9.5 并行、超时、取消

```ts
const results = await Promise.all(experts.map((e, i) => runOne(e, i)))
```

- 每个 `runOne` 用 `Promise.race([promptPromise, timeout])`；超时调 `abortSession(session)`。
- 外部 `signal` 监听：触发时对所有 session 调 `abortSession`，并标记 `aborted`。
- `finally` 一定 `disposeSession(session)`。
- 单个失败不影响其他；`Promise.all` 内每个 `runOne` 自己 catch，返回 `status: 'failed'`。
- 全局并发：一个 run 最多 5 个会话；v1 不做跨 run 全局信号量，后续可加 `max_concurrent_runs`。

### 9.6 账本

`moa_run` 的 handler 在 run 结束后，为每个成功/失败的专家写一条 `llm_calls`：

- `sourcePath: 'global_chat'`
- `sessionId` = 主对话会话 id
- `model` = 专家真实模型
- `usage` = 该专家用量
- `stopReason` = `end_turn` / `timeout` / `interrupted`
- `startedAtMs` / duration

这样主对话的 tok/¥ 角标能覆盖 MoA 的真实花费。复用 `recordLlmCall` / `recordProviderResultUsage` 的现有公式，不另算价。

---

## 10. 失败、取消与边界

| 场景 | 行为 |
|---|---|
| 候选模型 < 2 | `moa_list_models` 返回错误；主 Agent 告诉用户先配 models.yaml |
| 用户选了 1 个 / 6 个 | `moa_run` 返回 isError，说明 2–5；主 Agent 重新问 |
| 主 Agent 未确认就调用 `moa_run` | 工具返回 isError「请先让用户确认模型选择」；不启动专家 |
| 模型解析失败 | 该专家 `status='failed', error='model_not_found'`；其余继续 |
| Provider 鉴权缺失 | 该专家 `auth_missing`；其余继续；结果里提示检查 env |
| 专家超时 | abort 该会话；`status='timeout'`；已写产物仍收集 |
| 专家没写产物 | 重试一次；仍无 → `artifact_missing`，但摘要可用 |
| 用户按停止 | abort 所有专家；`aborted=true`；已落盘产物保留；系统行标注中断 |
| 发起空间不可写 | 回退到 `~/.octopus/agent/.octopus/moa/runs/...`；结果里标 `space_fallback: true` 和实际路径 |
| 服务重启 | pending 丢失；已落盘 run 不受影响；用户重新 `/moa` |
| 重复 `/moa` | 新 run 覆盖 pending；旧 run 若在跑不受影响（独立目录） |
| 作战舱 / 任务线程 | 与自由对话同一条路径；舱的 attention / 任务的写面守卫不被 MoA 工具触碰 |
| 主 Agent 想读产物 | 提示层禁止；工具只回摘要 + 路径。**不额外做技术封锁**（主 Agent 仍有 read 工具），靠契约 + 摘要质量 |

---

## 11. 逐文件改动清单

### 11.1 shared

| 文件 | 改动 |
|---|---|
| `packages/shared/src/config/model-alias.ts` | 新增 `MoaModelRefSchema` / `MoaPresetSchema` / `MoaConfigSchema`；`ModelAliasConfigSchema` 加 `moa`；默认值 |
| `packages/shared/src/index.ts` | export MoA config 类型 |

### 11.2 providers

| 文件 | 改动 |
|---|---|
| `packages/providers/src/pi/moa/prompt.ts` | 新增：专家 system prompt / user prompt / 缺产物重试 prompt |
| `packages/providers/src/pi/moa/isolation-guard.ts` | 新增：`createMoaIsolationGuard` |
| `packages/providers/src/pi/moa/artifacts.ts` | 新增：`scanArtifacts` / `sumUsage` / `slugify` |
| `packages/providers/src/pi/moa/runner.ts` | 新增：`runMoa` |
| `packages/providers/src/index.ts` | export `runMoa` 及类型 |
| `packages/providers/src/pi/mcp-tools-bridge.ts` | `toPiTool.execute` 把 Pi 的 `signal` 作为 `extra.signal` 传给 handler（取消传播） |

### 11.3 server

| 文件 | 改动 |
|---|---|
| `packages/server/src/services/chat/moa-command.ts` | 新增：`parseMoaCommand` |
| `packages/server/src/services/chat/moa-session-state.ts` | 新增：pending 状态（TTL） |
| `packages/server/src/services/chat/moa-space.ts` | 新增：`resolveMoaSpaceDir`（舱 / 任务 / 工作区 / cwd / 兜底） |
| `packages/server/src/services/chat/moa-tools.ts` | 新增：`createMoaToolServer`（3 个工具 + 系统行回调） |
| `packages/server/src/services/chat/slash-commands.ts` | 新增 `SERVER_SLASH_COMMANDS` / `mergeServerSlashCommands` |
| `packages/server/src/routes/agent/chat-routes.ts` | 解析 `/moa`、注册工具（所有会话）、拼 reminder、providerContent 用 topic、合并 slash_commands、系统行 |
| `packages/server/src/routes/agent/main-agent-route.ts` | 合并 slash_commands（保持菜单一致；`/api/agent/chat` 的 MoA 执行留待 v2） |
| `packages/server/src/services/llm-call-ledger.ts` | （复用现有 `recordLlmCall`，不新增接口；如需便捷函数可加） |

### 11.4 web-app

| 文件 | 改动 |
|---|---|
| `packages/web-app/components/agent/chat/SlashCommandAutocomplete.tsx` | `COMMAND_DESCRIPTIONS.moa` |
| （可选）`packages/web-app/components/agent/chat/TuiTranscript.tsx` | `displayType='moa_run'` 卡片；v1 用 system 文本即可 |

### 11.5 测试

| 文件 | 覆盖 |
|---|---|
| `packages/shared/src/__tests__/moa-config.test.ts` | 默认值 / 上限 / presets / 缺省回落 |
| `packages/providers/src/__tests__/pi/moa-isolation-guard.test.ts` | root 内放行 / root 外 block / bash block / `..` 解析 |
| `packages/providers/src/__tests__/pi/moa-artifacts.test.ts` | 递归扫描 / 隐藏文件 / 空目录 |
| `packages/server/src/__tests__/moa-command.test.ts` | `/moa`、`--models`、`--count`、cancel、空 topic、尾部 reminder |
| `packages/server/src/__tests__/moa-session-state.test.ts` | begin/get/complete/cancel/TTL |
| `packages/server/src/__tests__/moa-tools.test.ts` | 用 fake `runMoa` 验证参数校验 / 结果形状 / 账本调用 |
| `packages/web-app/components/agent/chat/__tests__/slash-command-list.test.ts` | 菜单里出现 `moa`（如改前端合并逻辑） |

---

## 12. 验收场景

1. **首次 `/moa`**：不点名模型 → 出现 AskUserQuestion（预设组合 + Other）→ 用户选 3 个 → 3 个隔离目录生成 → 每个目录 `artifacts/report.md` 存在 → 回复里 3 条绝对路径齐全。
2. **显式指定**：`/moa --models=a,b <需求>` → 不提问，直接 2 个专家；路径齐全。
3. **隔离**：在专家会话里模拟 `read ../02-.../artifacts/report.md` / `read ~/.ssh/id_rsa` → 被守卫 block；`read C:\xzf\ai\deepseek-harness\README.zh.md`（外部参考仓）→ 放行；`write C:\...\外部文件` → 被拒。
4. **部分失败**：其中一个模型超时 → 其余完成；回复明确写「X 超时」；已写产物仍列出。
5. **无产物**：专家只回文本不写文件 → 重试一次；仍无 → `artifact_missing` 被标出，不悄悄当成功。
6. **停止按钮**：主对话停止 → 所有子会话 abort；无残留进程；系统行标注中断。
7. **上限**：选 6 个 / 1 个 → 工具报错，主 Agent 重新问，不会静默截断。
8. **对账**：主对话 tok/¥ 角标包含 MoA 各专家的用量。
9. **作战舱会话**：在 `/cabin/:id` 的舱主会话里 `/moa` → 目录落在 `cabin.path/.octopus/moa/runs/...`；删舱/清舱目录后 MoA 产物一起消失。
10. **任务线程**：任务主对话 `/moa` → 目录落在 `~/.octopus/tasks/{id}/.octopus/moa/runs/...`，不写任务 workspace；任务归档清理时一起清。
11. **模型清单**：`/api/system/models/available` 的 `pi` 列表包含 `miyuanai/qwen3.8-flash` 与 `miyuanai/ZHIPU/GLM-5.3-Flash`；`moa_list_models` 能看到并选中它们。

---

## 13. 风险与后续

1. **逻辑隔离不是 OS 沙箱**：如果模型找到 Pi 工具的实现漏洞，理论上仍可能越界。不给 shell、每次新建目录、路径守卫已覆盖主要逃逸面。要更强隔离，可把每个专家放进子进程/容器（引擎已有 `process-isolation.ts` 可参考）。**v2 起读已放开**（专家可读任意仓库路径），风险面从「读到不该读的」变成「写错地方」与「读到凭据」：前者由 R1 完全拦住，后者靠敏感路径黑名单，黑名单需要随环境维护。
2. **产物落在用户目录里**：MoA run 目录跟随发起空间，可能出现在一个 git 仓库的 `.octopus/moa/` 下。工作区/舱的 `.octopus/` 本来就是运行时目录，通常已被忽略；如果发起目录是普通项目仓库，建议在 `.gitignore` 里加 `.octopus/moa/`。清理空间时整目录一起删，不留孤儿。
3. **主 Agent 偷看产物**：工具只回摘要 + 路径，但主 Agent 仍有 `read`。提示层禁止；若必须硬约束，可给主 Agent 的 `read` 加一层「禁止读 moa run 目录」的 per-turn guard（`onBeforeToolCall` 已在 Claude 侧可用，Pi 侧需要类似扩展）。
4. **成本**：5 个模型并行 = 5 份完整上下文 + 输出。v1 靠用户选择控制；后续可在 AskUserQuestion 的描述里展示粗估成本，或加 `max_budget_usd`。
5. **模型同质化**：如果候选里是同一底座的不同网关，结果会很像。配置层建议列真正不同的模型；2026-12-14 起专家不再接受 per-model `role`（按模型拆视角/章节不是 MoA）。
6. **上下文缺失**：专家只拿到 `/moa` 的需求，拿不到本轮之前的聊天历史。需要历史时，由主 Agent 在 `requirements` 里显式带上相关上下文（并提醒用户这会进入每个专家的输入）。
7. **长时间工具调用**：一次 run 可能 5–15 分钟。主对话 SSE 有 15s heartbeat，Pi provider 无 idle watchdog，不会被误杀；但浏览器/代理的超时策略需要在真机验证。若公司代理会断长连接，可把 `moa_run` 改成"先返回 run_id，后台跑，完成后系统行 + 用户再问"的异步模式（v2）。
8. **工作流引擎 MoA 的关系**：引擎的 `swarm mode=moa` 有 experts / aggregator / rounds，是工作流节点；本设计的对话 MoA 是「主 Agent 即聚合器」的一次性咨询。两者共享 `resolveMoaModel` 的别名解析思路，但不共享执行代码。若以后要统一，可把 `runMoa` 作为引擎 MoA 的一个 executor 实现。

---

## 14. 决策状态与剩余确认

### 已拍板（2026-12-06）

1. **模型选择 UX**：主 Agent + `AskUserQuestion`（预设组合 + Other 自定义）；同时支持 `/moa --models=`。
2. **默认产物契约**：`report.md` 必写、`report.html` 按需；不强制 `report.json`。
3. **范围**：所有会话都支持，包括作战舱与任务线程。
4. **目录归属**：`<spaceDir>/.octopus/moa/runs/<runId>/`，随发起空间一起清理。
5. **隔离强度**：逻辑隔离（目录 + 工具白名单 + 路径守卫）。
6. **新增模型**：`qwen3.8-flash`、`ZHIPU/GLM-5.3-Flash` 加入 `miyuanai` 候选；已实测 200。

### 用户追加确认（2026-12-06）

1. **窗口与强度**：三个模型都是 **1M 上下文**；两个新模型思考强度**到 high**
   （`efforts: [low, medium, high]`）。`max_tokens` 暂保持保守值。
2. **运行配置**：**直接改** `~/.octopus/models.yaml`，不要求用户手工粘贴。
3. **实现顺序**：按 §15 推进，并要求**完整验收**（自由对话 / 舱 / 任务 / 取消 / 账本）。

---

## 15. 建议实现顺序

1. shared：`MoaConfigSchema` + 默认值；`moa` 配置解析（半天）。
2. 配置：`miyuanai` 增加 `qwen3.8-flash` / `ZHIPU/GLM-5.3-Flash`；`/api/system/models/available` 能看到（半天，含连通性回归）。
3. providers：`runMoa` + guard + artifacts + prompt（1–2 天，含单测）。
4. server：`moa-command` / `moa-session-state` / `moa-space` / `moa-tools` / chat-routes 接线（1–2 天）。
5. web：菜单 + 系统行（半天）。
6. 真机：自由对话 2 模型 → 3 模型 → 作战舱 → 任务线程 → 超时 / 取消 / 空间回退（1–2 天）。
7. 账本对账 + 文档收口（半天）。

总计约 5–7 个工作日。

---

## 16. v2 · 子代理观感（2026-12-06 用户实测反馈）

> 状态：**已实现并真机验收**（2026-12-06）。原型 `docs/cabin-design/cockpit-v22-moa.html`，
> 设计与差距分析 `docs/cabin-design/design/39-moa-subagent-ux.md`。

实测 cockpit 后确认四个体验问题：活动栏没有专家、chat 只有 `moa_run` 工具调用、运行中只能中断才能说话、
token 是否入总账不确定。排查结论与方案见 `docs/cabin-design/design/39-moa-subagent-ux.md`，原型
`docs/cabin-design/cockpit-v22-moa.html`。要点：

1. **专家 = 子代理**：runner 逐专家发 `started/progress/log/completed`，服务端落 `subagent_runs`
   （`agent_type='moa'`），右栏「活动」与详情窗直接复用子代理那套；行 id 为
   `moa:<runId>:<index>`。
2. **异步运行**：`moa_run` 立即返回 `started`（不再阻塞主轮）；专家在后台跑，完成后服务端发
   `wake` 轮，只喂摘要 + 产物路径让主 Agent 汇总。运行中用户可正常说话，不需要中断。
3. **停止下移**：运行卡 / 专家详情提供「停止本次 MoA」，只 abort 专家，保留已写产物；
   主轮停止钮不再负责已脱离请求的 MoA run。
4. **账本**：现状已把每位专家写入 `llm_calls`（`source_path='global_chat'` + `session_id`），
   会话 `aggregates` 已包含；v2 补 `message_id` 以便逐轮精确归属，并在结果卡写明
   「合计 N tok · 已计入本会话账本」。费用未配价仍显示 `—`（不伪造 0）。
5. **验收补充**：活动栏 N 条实时进度 / 运行中发消息不中断专家 / 完成唤醒汇总含全部绝对路径 /
   卡片停止只影响本次 run / 账本与逐轮统计核对。

---

## 17. v2 实施记录（2026-12-06）

### 17.1 落点

**providers**
- `pi/moa/runner.ts`：`MoaExpertEvent` 扩展为 `started / progress / log / usage / completed / failed`；
  `session.subscribe` 映射 tool / thinking / text / usage（`message_end` 起节流）；完成事件带
  `artifacts: ArtifactFile[]` 与最终 usage；取消 / 超时也发 `completed(status=aborted|timeout)`。
- `MoaRunnerDeps.subscribeEvents` 作为测试注入点；旧的自定义 runner deps 不受影响。

**server**
- `services/chat/moa-runs.ts`（新）：进程级运行注册表（runId → AbortController），
  `start / get / findLive / abort / abortAllForSession / finish`。
- `services/chat/moa-wake.ts`（新）：完成后内部 POST `{wake:true, ephemeral:true}`；
  会话仍在流式或 409 时固定间隔退避，最多 12 次；`OCTOPUS_MOA_WAKE=0` 可关。
- `services/chat/moa-tools.ts`：`moa_run` 立即返回 `status=started`；后台执行 `runMoa`，
  使用注册表 controller（不再用请求 signal）；收口写 manifest / 账本 / 系统行，再回调
  `onFinished` 唤醒；账本行带触发轮 `message_id`。
- `services/agent/subagent-runs.ts`：新增 `applyMoaEvent`（id=`moa:<runId>:<index>`、
  `agent_type='moa'`、artifacts JSON、usage 直接来自事件）；`refreshUsage` 跳过 MoA
  （无 transcript）；构造时把上一进程遗留的 `status='running'` MoA 行标成 `aborted`
  （服务重启孤儿清理，避免右栏永远「运行中」）。
- `db/schema.sql` + `schema.ts`：`subagent_runs.artifacts TEXT`（旧库启动时 ALTER）。
- `routes/agent/chat-routes.ts`：专家事件 → `applyMoaEvent`；系统行 + workspace SSE；
  `POST /sessions/:id/moa/:runId/cancel`；`tryClaudeSDK` 回传 assistant 行 id 给异步账本归属。
- `services/chat/moa-command.ts`：主 Agent 提醒改为「立即返回 → 本轮收尾 → 唤醒后汇总」；
  新增 `buildMoaWakeMessage`。

**web-app**
- `components/agent/chat/MoaLiveStrip.tsx`（新）：输入框上方实时卡；只在会话出现过 `/moa`
  或 `moa_run` 行时轮询 `/subagents`，3s 一次；列出模型/步数/token/计时 + 停止。
- `components/agent/chat/TuiTranscript.tsx`：`displayType='moa_run'` 渲染 `MoaRunCard`
  （专家行 / 摘要 / 全部产物绝对路径 / 合计 token / 已计入账本 / 中断态）。
- `lib/agent/{types,api}.ts`：`MoaRunPayload`、`SubagentArtifact`、`artifacts` 字段、
  `cancelMoaRun()`、metadata 解析 `moa`。
- `components/cockpit/rail/*`：活动浮层 / 活动日志新增「MoA 专家」组与筛选；详情窗复用
  `SubagentWindow`，新增产物块与「停止本次 MoA」。
- `components/chat-workbench/subagent-window.tsx`：MoA 行显示产物绝对路径 + 停止按钮。
- `components/cockpit/face/CockpitJobAgents.tsx`：MoA 专家与子代理同列。

### 17.2 真机验收（dev，2026-12-06）

1. `/moa --models=deepseek-v4-flash,qwen3.8-flash …`：`moa_run` 立即返回
   `status=started`；主轮数秒内收尾，`/running` 变 `running:false`。
2. `GET /sessions/:id/subagents` 在专家运行时返回
   `moa:<runId>:1|2`（`status=running`，steps / tool_uses / token 持续增长）。
3. 专家运行期间发送普通消息：立即得到主 Agent 回复（「是的，两位专家仍在后台并行运行中」），
   专家未中断。
4. 完成：转录落 `displayType='moa_run'` 系统行（2/2、每位专家产物绝对路径），
   随后 wake 轮输出共识 / 分歧 / 独有洞察 / 风险 + 全部产物路径。
5. 停止：`POST /sessions/:id/moa/:runId/cancel` → 两行 `aborted`，系统行
   「✸ MoA 已中断 · 0/2」，已完成专家产物保留；主对话不受影响。
6. 账本：`llm_calls` 每位专家一行，`message_id` = 触发轮 assistant 行 id；
   `/api/sessions/:id/llm-calls` 的 aggregates 包含专家 token；自定义模型仍 `cost_usd=null`。
7. 测试：providers runner 10/10；server moa-tools 11/11 + subagent-runs 6/6；
   web activity-model / CockpitActivity / subagent-window / MoaRunCard 全绿。

---

## 18. 体验修订（2026-12-06 二轮反馈）

1. **默认只写 report.md**：专家提示词、`moa_run` 工具描述、`/moa` 提醒三处统一改为
   「默认 markdown；只有用户明确要 HTML / 页面原型时才写 report.html」。
2. **产物路径可点开**：`MoaRunCard` 的每条产物、`SubagentWindow` 的产物块都改成整行按钮
   （`↗` + 虚线下划线），点击发 `octopus:open-doc` → 只读文档窗。`TuiTranscript` 的裸路径
   识别扩到常见 POSIX 根（`/Users`、`/home`…），macOS 上主 Agent 汇总里的路径也能点。
3. **窗口层级**：`useFloatingZ` 关闭态不再取号（此前十几个常驻空窗把共享 z 抬到 200+，
   主 chat 一开窗就压住一切）；「更多」展开时整条右栏参与共享 z 栈，先开的对话窗不再
   盖住后来打开的活动日志 / 菜单。
4. **活动浮层 MoA 整批保留**：同一 `runId` 只要还有一位专家在跑，已完成的同批专家也留在
   浮层（组头显示 `在跑/总数`）；整批结束才一起离场。其他类型仍只列运行中。
5. **活动日志产物可点开**：子代理详情（含 MoA 专家）的产物路径同样点击打开只读文档窗。
6. **文档窗全屏**：只读文档窗（活动产物 / 正文路径共用）新增 ⛶ / 双击标题栏全屏，还原回原落点；关闭重开不复用全屏态。
