# 43 · Chat 里未配置 Coding Agent 的隐藏规则（简化版 v2）· 设计稿

> 状态：**已实现**（2026-12-17 v2；按用户反馈收敛，取代 v1 的「可用性检测/状态/引导」方案）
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

**核对结果 / 本次只补一个前端小缺口**：
1. **前端只拉一次（本次修）**：`ChatPane.tsx` / `CabinCreateHero.tsx` 的 `fetchAvailableModels()` 在挂载时 `useEffect([])` 只执行一次；页面开着时改 `models.yaml`（或保存后）模型列表不会自动刷新。
   - 修正：打开模型弹层时重拉一次，并监听保存成功事件 `octopus:models-changed` 刷新；不轮询。
2. **PiProvider 实例缓存（保持原行为 + 缺失模型时重读一次）**：`PiAgentProvider.loadConfig()` 仍用 `configLoaded` 缓存一次 `loadModelAliasConfig()`；通过设置页保存会 `resetProviderInstances()` → 立即生效。另按用户口径：如果传进来的模型在缓存配置里读不到（新 custom provider / 已有 provider 下新增 model），`sendQuery` 会立即重读一次 `~/.octopus/models.yaml` 再解析 + 刷新注册表（`ensureCustomProvidersRegistered` 发现模型缺失时重新注册 provider）。平时仍只读一次懒缓存。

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
- `packages/providers/src/pi/provider.ts` ✓ 保持原有 `configLoaded` 懒缓存（设置页保存会 reset provider 实例，立即生效）。
- `packages/web-app/components/agent/chat/composer-model-popover.tsx` ✓ 接收 `availableProviders`（或从非空 `modelOptions` 推导）+ `providers` 可选列表；只渲染有配置的引擎；空列表不回落 `MODELS`。
- `packages/web-app/components/agent/chat/ChatPane.tsx` ✓ 根据 `availableModels` 非空过滤引擎、默认引擎选择、挂载/弹层打开时重拉。
- `packages/web-app/components/cabin/CabinCreateHero.tsx` ✓ 同样过滤与默认选择。
- `packages/web-app/components/cockpit/bridge/CockpitModelPopover.tsx` / `CockpitConsoleTelemetry.tsx` ✓ 透传同一可用引擎列表（只显示已配置）。
- 测试：`system-routes` 补「Claude 未配置 → `claude: []`」「有配置 → 正常返回」；前端补「未配置引擎不显示 / 默认选已配置 / 无配置不显示假模型」；模型配置保存后弹层重拉能看到新模型。

## 6. 已确认口径 / 实现记录（2026-12-17）

1. **Claude「有配置」** = 凭据/登录态环境变量或 `~/.claude/settings.json` / `~/.claude.json` 字段存在（不测连通性、不跑 CLI）。
2. **两个都没配置时**：模型触发器显示 `未配置模型` + 弹层占位「还没有配置模型 · 去模型设置」。
3. **Pi 实时性**：模型列表接口实时读盘 + 前端弹层打开/保存后重拉；**PiProvider 保持原缓存行为**（设置页保存重置实例立即生效，手改文件重启后生效）。

### 6.1 实现落点

- `packages/server/src/services/setup/detection.ts`：新增 `isClaudeConfigured()`（只看 env / settings.json / .claude.json，`hasCli: () => false` 不 spawn）。
- `packages/server/src/routes/system.ts`：`GET /models/available` 中 Claude 未配置时返回 `claude: []`；Pi 保持从 `models.yaml` 实时读取。
- `packages/providers/src/pi/provider.ts`：保持原有 `configLoaded` 懒缓存（设置页保存 `resetProviderInstances()` 立即生效）；新增 `resolveModelNameWithFallback()`：传入模型在缓存里读不到时 `reloadConfig()` 重读一次 models.yaml 再解析。
- `packages/providers/src/pi/pi-sdk-adapter.ts`：`ensureCustomProvidersRegistered()` 改为模型列表不齐时重新注册 provider（缓存会话才能拿到新模型）。
- `packages/web-app/lib/model-config-api.ts`：`configuredProvidersOf()`（成功响应看 key；请求失败返回 `undefined` 保持旧行为不隐藏）。
- `packages/web-app/lib/agent/composer-provider.ts`：`pickConfiguredProvider()`（没配置的引擎不选；回退 Pi 优先）。
- `packages/web-app/components/agent/chat/composer-model-popover.tsx`：新增 `availableProviders` / `onOpenChange`；只渲染有配置的引擎；单引擎不显示切换（当前会话引擎未配置时除外）；catalog 已加载且无模型时不再回退 `pro-max/pro/se`，显示「未配置模型 / 还没有配置模型」占位；`onOpenChange` 打开时触发重拉。
- `packages/web-app/components/agent/chat/ChatPane.tsx`、`ChatArea.tsx`：模型目录重拉（挂载/弹层打开/`octopus:models-changed` 事件）、配置过滤、默认引擎回退；telemetry 透传 `availableProviders` / `reloadModels`。
- `packages/web-app/components/cabin/CabinCreateHero.tsx`：同过滤 + 默认引擎回退 + 弹层打开重拉。
- `packages/web-app/components/cockpit/state/cockpit-state.ts`、`cockpit/bridge/CockpitModelPopover.tsx`、`cockpit/chat/CockpitConsoleTelemetry.tsx`：引擎切换只列有配置的；未配置时不回退假档位；芯片显示 `未配置模型`；打开模型弹层时重拉。
- `packages/web-app/components/system/model-config-page.tsx`：保存成功后广播 `octopus:models-changed`。

### 6.2 验证

- 单测：server `system-routes`（17）+ `setup-detection`（14）+ `setup-routes`（7）= 38 passed；providers `pi/provider` **8 passed**（含懒缓存保持、缺失模型触发重读一次、provider 模型扩容重注册）；web 相关 26 个测试文件 193 passed（含新增 `composer-popover` 未配置/单引擎用例、`telemetry-model-drop`、`composer-provider`）。
- 真机 Playwright（隔离 HOME）四场景：
  - 都没配置：触发噘 `未配置模型`，弹层占位，无 `pro-max`；
  - 仅 Pi：不显示引擎切换/Claude SDK，列 Alpha/Beta，无假档位；手改 `models.yaml` 加 Gamma 后重开弹层出现 Gamma（实时）；
  - 仅 Claude：不显示引擎切换/Pi SDK，列 Sonnet/Haiku；
  - 都配置：显示双引擎切换（Claude SDK + Pi SDK）；console errors = 0。
