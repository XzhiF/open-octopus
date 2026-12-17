# 43 · Chat 里未配置 Coding Agent 的隐藏规则（简化版 v2）· 设计稿

> 状态：**待确认**（2026-12-17 v2；按用户反馈收敛，取代 v1 的「可用性检测/状态/引导」方案）
> 前置：`docs/cabin-design/design/42-desktop-setup.md`（首次启动向导已实现）
> 关联：`packages/server/src/routes/system.ts` · `packages/web-app/components/agent/chat/` · `packages/web-app/components/cabin/` · `packages/web-app/components/cockpit/` · `packages/providers/src/pi/provider.ts`

## 0. 用户反馈（逐字）

> 我觉得这里不应该是检测能用能用，启动时，看有没有配置，没配置的不显示在 chat的model里 应该就得了吧？ 还有pi的那个模型的加载我记得是实时的。

## 1. 结论（一句话）

**不做「能用不能用」的检测，也不做状态徽标 / 提示条 / 禁用发送 / 引导卡。**
启动时只看「有没有配置」：没配置的引擎直接从 chat 的模型选择器里隐藏；模型列表直接来自 `models.yaml` 的实时读取。

v1 的 `AgentAvailabilityService`、`/api/agents/availability`、文件指纹缓存、`needs_env / invalid / unknown` 状态、状态副文案、输入区警告条、双引擎空态卡全部**取消**。

## 2. 「有没有配置」怎么判

只做一次廉价判定，不跑 LLM、不 spawn CLI、不判断「是否可用」：

| 引擎 | 有配置判定 | 数据来源 | 说明 |
|---|---|---|---|
| **Pi** | `models.yaml` 能解析出可选的 Pi 模型 | `GET /api/system/models/available` 的 `pi` 数组非空 | `loadModelAliasConfig()` 每次请求直接读盘，不缓存；`/models/available` 已有实时性；数组为空即「没配置」→ 不显示 Pi |
| **Claude** | 存在 Claude 的配置 / 登录态（`ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `CLAUDE_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` 环境变量，或 `~/.claude/settings.json` 的 auth env，或 `~/.claude.json` 的登录态字段） | `/api/system/models/available` 服务端按配置存在性过滤：没配置 → `claude: []` | 不等价于「测试能跑通」；不调用 `where claude`（CLI 是否安装不算配置），不做连通性测试；有配置但 key 失效/未设置环境变量时仍显示，发送时按现有真实错误返回 |

> 说明：Pi 的默认 `providers.pi` 指向内置 dashscope 别名时，当前 `/models/available` 只列 `custom_providers` 下的模型；这属于现有列表逻辑，不在本次新增检测。若需要支持「只有内置 provider 别名」的 Pi 配置，再单独把 `providers.pi` 解析出的内置模型补进 `pi` 数组（且要求 `models.yaml` 存在，避免默认模板误判）。

**实现形态**：`GET /api/system/models/available` 服务端过滤后返回 `{ claude, pi }`：
- 未配置 Claude → `claude: []`
- Pi 无 `custom_providers` 模型 → `pi: []`（现状）
- 前端直接按 `availableModels[provider].length > 0` 判断该引擎是否显示；**不需要新增 availability 接口、状态字段或缓存服务**。
- Claude 配置读取只做环境变量 + 两个小 JSON 的字段存在性检查；不 spawn 子进程。该接口只在启动/打开模型弹层/保存配置/重新进入聊天时调用，没有轮询。

## 3. Pi 模型加载的实时性（核实结果）

**确认的部分**：
- `loadModelAliasConfig()` 没有跨请求缓存：`GET /api/system/models/available`、`GET /api/system/models/resolved` 每次调用都重新读取磁盘上的 `~/.octopus/models.yaml`（`packages/shared/src/config/model-alias.ts`）。
- 通过设置页保存模型配置（`PUT /api/system/models`）成功后会调用 `resetProviderInstances()`，Pi provider 会重新加载配置，保存即生效。

**现有两个小缺口（本次一并补上）**：
1. **前端只拉一次**：`ChatPane.tsx` / `CabinCreateHero.tsx` 的 `fetchAvailableModels()` 在挂载时 `useEffect([])` 只执行一次；页面开着时改 `models.yaml`（或保存后）模型列表不会自动刷新。
   - 修正：打开模型弹层时重拉一次（或监听保存成功事件 `models-changed` 刷新）；不轮询。
2. **PiProvider 实例缓存**：`PiAgentProvider.loadConfig()` 用 `configLoaded` 缓存了一次 `loadModelAliasConfig()`；通过设置页保存会 reset 实例，但用户**直接手改** `~/.octopus/models.yaml` 时，服务端 Pi provider 在重启前仍用旧配置。
   - 修正：`loadConfig()` 按 `models.yaml` 的 mtime/size 变化自动重载（或不缓存直接读盘；文件很小）；这样手改文件后下一次发送也能生效。

## 4. UI 规则（极简）

1. **模型选择器只列有配置的引擎和模型**
   - 只配置了 Pi → chat 里只出现 Pi 的模型；不显示 `Claude SDK / Pi SDK` 双引擎切换，也不显示任何警告条。
   - 只配置了 Claude → 只出现 Claude 模型。
   - 两个都配置了 → 保留现有引擎切换，模型各自列出。
   - 两个都没配置 → 不伪造 `pro-max / pro / se`，模型触发器显示 `未配置模型`（点击弹层只有一行「还没有配置模型」+ 去模型设置/启动向导的入口）；不阻塞已有历史消息展示。
2. **不再回退假模型**：`ComposerModelPopover` 中 `modelOptions` 为空时，不再回退到硬编码 `MODELS` 名单；未配置的引擎不渲染任何模型行。
3. **默认选中**：
   - 本机已记住的引擎仍有效且已配置 → 用它；
   - 记忆为空或指向未配置引擎 → 选已配置的（Pi 优先，其次 Claude）；
   - 未配置的引擎不参与默认值。
4. **已有会话**：历史照常显示；模型弹层只列已配置引擎，切到已配置引擎沿用现有待生效/交接逻辑；不新增顶部警告条。
5. **不做的**：不做状态徽标（未配置/缺 KEY/未登录）、不做输入区提示条、不禁用发送、不做双引擎空态大卡、不做错误中文映射、不做轮询/刷新按钮（模型弹层打开重拉即可）。

## 5. 实施落点（确认后）

- `packages/server/src/routes/system.ts` ✓ `GET /models/available`：Claude 未配置返回 `[]`；Pi 保持现有实时读 `models.yaml` 的逻辑；复用 `detection.ts` 里的 Claude 凭据存在性判断，但传入 `hasCli: () => false`（不 spawn CLI）。
- `packages/providers/src/pi/provider.ts` ✓ `loadConfig` 按 `models.yaml` 指纹/mtime 重载（外部手改实时生效）。
- `packages/web-app/components/agent/chat/composer-model-popover.tsx` ✓ 接收 `availableProviders`（或从非空 `modelOptions` 推导）+ `providers` 可选列表；只渲染有配置的引擎；空列表不回落 `MODELS`。
- `packages/web-app/components/agent/chat/ChatPane.tsx` ✓ 根据 `availableModels` 非空过滤引擎、默认引擎选择、挂载/弹层打开时重拉。
- `packages/web-app/components/cabin/CabinCreateHero.tsx` ✓ 同样过滤与默认选择。
- `packages/web-app/components/cockpit/bridge/CockpitModelPopover.tsx` / `CockpitConsoleTelemetry.tsx` ✓ 透传同一可用引擎列表（只显示已配置）。
- 测试：`system-routes` 补「Claude 未配置 → `claude: []`」「有配置 → 正常返回」；前端补「未配置引擎不显示 / 默认选已配置 / 无配置不显示假模型」；模型配置保存后弹层重拉能看到新模型。

## 6. 需要你确认的口径

1. **Claude「有配置」** = 凭据/登录态环境变量或 `~/.claude/settings.json` / `~/.claude.json` 字段存在（不测连通性、不跑 CLI）。
2. **两个都没配置时**：模型触发器显示 `未配置模型` + 弹层一行去设置/向导入口（不伪造列表）。还是你希望这种情况下模型触发器整个不出现？
3. **Pi 实时性**：按上面把「模型弹层打开重拉 + PiProvider 文件变更重载」一起补上，可以吧？
