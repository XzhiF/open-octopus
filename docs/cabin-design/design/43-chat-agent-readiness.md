# 43 · Chat 里 Coding Agent 未配置态（可用性缓存 + UI）· 设计稿 v1

> 状态：**待确认**（2026-12-17）· 未实现
> 前置：`docs/cabin-design/design/42-desktop-setup.md`（首次启动向导已实现）
> 关联：`packages/server/src/services/setup/detection.ts` · `packages/web-app/components/agent/chat/` · `packages/web-app/components/cabin/` · `packages/web-app/components/cockpit/`

## 0. 需求原文

> Q2。如果每次都检测，同样是不是会有性能问题， 我觉得这个还需要设计一下，包括UI。

**背景（2026-12-17 排查结论）**：当前 chat 基本没有前置适配——引擎选择器始终可选，未配置时没有状态/引导；模型弹层在空列表时还会回退到硬编码的 `pro-max / pro / se`；只有发送失败后才出现一行原始英文错误。

本文档同时回答两件事：
1. **性能**：聊天里显示「Pi / Claude 是否就绪」不能每次打开/渲染/发送都调用 `detectSetup()`；要怎么缓存、怎么失效。
2. **UI**：未配置时在 chat 里长什么样、哪些可点、如何跳到配置。

---

## 1. 结论（一页）

- **检测很贵，绝不能进 chat 热路径**：`detectSetup()` 目前包含同步读取/解析最多 5MB 的 `~/.claude.json`、解析 `models.yaml` YAML，以及 `execFileSync('where', ['claude'])`（同步子进程，超时 1.2s，会卡 Node event loop）。
- **服务端做一个分层缓存的 `AgentAvailabilityService`**：
  - CLI 探测结果按进程缓存（只 spawn 一次；首次也改为异步 spawn）。
  - 配置检测按「文件指纹（mtime+size）+ 环境变量存在位」缓存；指纹没变直接返回内存结果（<1ms），文件变了才重读。
  - 写入口主动失效：保存 `models.yaml`、向导 complete/reset。
  - 提供 `GET /api/agents/availability`（复用 `SetupAgentInfo` 结构）；`?refresh=1` 强制重测。
- **前端只拉一次、全局共享**：`AgentAvailabilityProvider` 挂在应用壳/Cockpit 根，ChatPane、模型弹层、新建会话 hero 共用同一份 context；不在每次渲染/每个 ChatPane 各发一次；不轮询。
- **UI 原则**：就绪时保持安静（只一个小绿点，不占空间）；未配置才出现引导；**绝不显示假模型列表**；未配置时发送禁用但保留草稿；空聊天 + 两个引擎都没配 → 中央「还差一步」引导卡；已有会话中途失效 → 顶部/输入区提示条 + 切换引擎/重新检测/打开配置向导。
- **默认引擎规则**：用户没有本机显式选择时，优先选就绪的引擎（Pi 优先，其次 Claude）；一旦用户手动选过，尊重用户选择，不静默覆盖。当前引擎未配置时只提示 + 一键切换，不自动换。

---

## 2. 为什么不能每次检测（成本量化）

`detection.ts` 单次 `detectSetup()` 当前做的事情：

| 步骤 | 操作 | 成本 / 风险 |
|---|---|---|
| 读 `~/.octopus/models.yaml` | `fs.existsSync` + `readFileSync` + `js-yaml` parse + `ModelAliasConfigSchema.safeParse` | 小文件约 1–5ms；同步 I/O |
| 读 `~/.claude/settings.json` | 读 + JSON.parse（上限 2MB） | 小文件 <1ms |
| 读 `~/.claude.json` | `statSync` + 读 + JSON.parse（上限 5MB） | 本机 183KB 尚可；大的用户文件可能几十 ms；**同步** |
| Claude CLI 探测 | `execFileSync('where', ['claude'])`（win）/ `which` | **同步子进程**，实测几十~几百 ms，超时 1.2s；会**阻塞整个 Node event loop** |
| 环境变量检查 | 读 `process.env` | 忽略不计 |

如果 chat 组件每次 mount / 模型弹层展开 / window focus / 定时刷新都调 `/api/setup/status`：
- 每个 ChatPane / 新会话 hero / cockpit 弹层可能各发一次（多窗格叠加）；
- 服务端每次都可能 `where claude` 同步子进程 + 读 183KB JSON，所有 SSE / 请求共用 event loop，会被拖慢；
- 用户实际只修改配置的瞬间需要状态变化，绝大多数请求都是浪费。

**结论**：检测结果必须在服务端做成「有指纹的缓存」，chat 走缓存接口，而不是复用向导的「总是新鲜」的 `/api/setup/status`。

---

## 3. 性能设计

### 3.1 服务端：`AgentAvailabilityService`（新）

位置建议：`packages/server/src/services/setup/availability.ts`，复用 `detection.ts` 的 `detectClaude` / `detectPi` / `buildSetupPaths`。

```ts
interface AvailabilityResult {
  recommended: 'pi'
  agents: SetupAgentInfo[]      // 与向导完全同形：pi / claude，status/detail/missingEnvKey/configPath
  paths: SetupPaths
  checkedAt: string             // 本次结果计算时间
  cached: boolean               // 是否命中缓存（给调试/测试用，UI 不展示）
}
```

**三层缓存**：

1. **CLI 探测缓存（按进程）**
   - 键：`bin`（目前只有 `claude`）；值：`boolean`。
   - 仅首次调用探测一次，且改为**异步** `execFile`（不阻塞 event loop）；之后整个进程生命周期复用。
   - 安装/卸载 CLI 通常需要重启应用才有意义；`?refresh=1` 可清掉重探。
2. **配置检测缓存（按 home + 文件指纹）**
   - 指纹输入：
     - `models.yaml`：`exists` / `mtimeMs` / `size`
     - `~/.claude/settings.json`：同上
     - `~/.claude.json`：同上
     - 环境变量存在位：`ANTHROPIC_API_KEY` 等 4 个 + `PI_PROVIDER_ENV_MAP` 的 10 个（只记 boolean，不记值；进程内环境不会变，但纳入指纹更稳）
   - 每次请求只做几次 `fs.statSync`（微秒级）；
   - 指纹命中 → 直接返回内存中的 `agents`（不读文件、不解析 YAML、不碰 JSON）；
   - 指纹变化 → 重新计算一次（仅文件被修改后的第一次请求承担）。
   - 独立于向导缓存：`/api/setup/status` 仍可强制新鲜（向导的「重新检测」需要准确）；`availability` 则走缓存。两者共享底层检测函数与 CLI 缓存。
3. **显式失效 / 强制刷新**
   - `GET /api/agents/availability`：默认走缓存；
   - `GET /api/agents/availability?refresh=1`：清指纹缓存 + CLI 缓存后重算（用于「重新检测」按钮）；
   - 主动 invalidation：
     - `PUT /api/system/models` 成功后清配置缓存；
     - `POST /api/setup/complete` / `POST /api/setup/reset` 后清缓存；
   - **不需要 TTL 轮询**：进程内 env 不变；文件变化由指纹捕获；CLI 结果进程内缓存。若担心极端情况，可加 5 分钟兜底过期（只在下次请求时触发，不主动定时器）。

**接口返回**：
- 不包含任何密钥值，只有变量名；错误信息最多说「缺少 XXX」。
- 可在 payload 中带 `cached` / `checkedAt`，前端不依赖（便于测试和排查）。

### 3.2 前端：只拉一次、全局共享

- 新增 `AgentAvailabilityProvider`（放在 `components/providers/` 或 `components/agent/`，与 `AppShell` / Cockpit 根同级）：
  - `useAgentAvailability()` 返回 `{ availability, loading, refresh }`；
  - 挂载时**只发一次** `GET /api/agents/availability`（懒加载：有组件首次调用 hook 才请求；或 AppShell 启动后延迟请求，二者选一，推荐 AppShell 首次挂载后请求一次）；
  - 各 ChatPane、`ComposerModelPopover`、新会话 hero、cockpit 模型弹层全部消费同一 context，不各自 fetch。
- **刷新触发点（仅这些）**：
  1. 应用启动后首次拉取（命中服务端缓存也极快）；
  2. 向导完成/跳过/重置之后；
  3. 模型设置保存成功（`saveModelConfig`）之后；
  4. 用户点「重新检测」→ `refresh()` 带 `?refresh=1`；
  5. 可选：window focus 且距上次检查 > 60s 时静默刷新一次（走缓存，不强制）；**不做定时轮询**。
- **失败/加载中**：
  - `unknown` 期间不显示「未配置」误导，也不阻塞输入（保持现有行为）；
  - 请求失败保留上次结果；首次失败按 `unknown` 处理；不弹全局报错。
- **发送时**：不额外发检测请求；用 context 里的最新状态。环境变量变更仍需重启 Octopus（文案提示已在向导里）；重启后进程缓存自然清空。
- 浏览器多标签页/座舱多窗格共享同一 context；不会每个 ChatPane 重复请求。

### 3.3 验收指标

- 向导完成后启动 → **0 次检测调用**（Q1 已实现）；打开 chat → 最多 1 次 `GET /api/agents/availability`。
- 服务端命中缓存时：无子进程 spawn、无文件读取解析；p95 < 5ms（本机微基准验证）。
- 修改 `models.yaml` 或通过设置保存 → 下一次 availability 请求自动反映（指纹变化或主动失效）；点「重新检测」立即刷新。
- 首次检测的 CLI 探测不再阻塞 event loop（异步化）——可加单测：`hasCli` 注入异步函数。

---

## 4. UI 设计

### 4.1 状态来源与统一判定

每个引擎（`pi` / `claude`）的可用状态直接取 `SetupAgentInfo.status`：

| status | 文案（示例，取自检测 detail） | UI 标记 |
|---|---|---|
| `ready` | Pi：`3 个模型可用 · GZMIYUAN_API_KEY 已设置`；Claude：`检测到登录态 / API Key` | 绿点 + 简短副文案；不弹任何引导 |
| `needs_env` | `已找到 models.yaml，但环境变量 XXX 未设置（设置后需重启 Octopus）` | 琥珀点 + `缺环境变量`；副文案带变量名 |
| `not_configured` | Pi：`未找到 ~/.octopus/models.yaml`；Claude：`未检测到登录态 / API Key` | 灰/琥珀点 + `未配置` |
| `invalid` | `models.yaml 解析失败：…` / `校验失败：…` | 红点 + `配置有误` |
| `error` | 读取失败 | 红点 + `检测失败`（可重试） |
| `unknown`（前端） | — | 不显示状态，按现状可操作（不阻塞） |

**原则**：
- **就绪 = 安静**：不增加常驻横幅；只在模型弹层的引擎按钮上留一个小绿点/副文案。
- **未配置 = 明确但不挡历史**：引导只出现在「模型弹层」「输入区提示条」「新会话空态」三处；不弹模态框。
- **绝不显示假模型**：`modelOptions` 为空时，绝不回退到硬编码 `pro-max/pro/se`；由状态卡接管。
- **草稿不丢**：未配置时输入框仍可输入文字，只禁用发送；配置好后直接发送。
- **不静默切引擎**：除「无用户偏好时选就绪引擎」外，永远不自动换当前会话引擎；只给一键切换按钮。

### 4.2 组件一：模型弹层里的引擎选择行

位置：`ComposerModelPopover` 的「运行引擎」区（classic 新会话草稿、CabinCreateHero、cockpit 模型弹层共用）。

```
运行引擎                                      发送后生效
┌─────────────────────────┐ ┌─────────────────────────┐
│ ● Pi SDK        [主推]  │ │ ● Claude SDK    [备选]  │
│ 3 个模型可用 · KEY 已设  │ │ 未检测到登录态           │
└─────────────────────────┘ └─────────────────────────┘
```

- 两列按钮高度由 28px 调到约 38–40px（第一行名称 + 第二行 9.5–10px 状态副文案）；`ready` 用绿点，未就绪用琥珀/红点。
- 两个引擎都始终可点（选未配置的引擎会看到配置引导，而不是死按钮）。
- 原有 `hint: 完整 / 实验` 文案去掉或保留在 tooltip；状态副文案更实用。

### 4.3 组件二：选中未配置引擎时的模型区（替代模型列表）

模型列表区不再出现 `pro-max / pro / se` 或其他假模型，改为一张内嵌配置卡（弹层宽度内）：

```
┌────────────────────────────────────────────┐
│  ⚠ Pi 尚未配置                              │
│  未找到 ~/.octopus/models.yaml              │
│                                            │
│  [打开配置向导]  [去模型设置]               │
│  ── 或 ──                                  │
│  [切到 Claude SDK（已就绪）]                │
└────────────────────────────────────────────┘
```

- 标题 / 原因复用检测返回的 `detail`（不重复维护文案）。
- `needs_env`：副文案强调「设置 XXX 后需重启 Octopus」。
- `invalid`：给「去模型设置」（打开 `models.yaml` 编辑器）为主按钮，附错误摘要。
- Claude 未就绪：主按钮「打开配置向导」/「查看登录说明」（跳向导 Step 3 的 Claude 文案）或「去模型设置」；如果 Pi 就绪，加「切到 Pi（主推）」。
- 弹层底部的思考强度 / 自动压缩点 / 模型窗口区域：未配置时整体隐藏（没有模型可设）。
- 切到另一已就绪引擎：如果用户点卡片里的切换，等同于点击对应引擎按钮（新会话直接换；已有会话走现有 `pendingProvider` 待生效逻辑）。

### 4.4 组件三：输入区提示条（已选未配置引擎）

位置：composer 输入框上方（`ChatArea` 内），仅当**当前即将使用的引擎**未就绪时出现；已就绪不显示。

```
┌──────────────────────────────────────────────────────────────────┐
│ ⚠ Pi 尚未配置 · 未找到 ~/.octopus/models.yaml                     │
│   [打开配置向导]   [去模型设置]   [重新检测]   [切到 Claude]     │
└──────────────────────────────────────────────────────────────────┘
```

- 发送按钮：置灰 + tooltip「先完成 Pi 配置」；输入框仍可编辑（保留草稿）。
- 已有会话中当前引擎未就绪：
  - 历史消息照常显示、可滚动；
  - 提示条同样显示，提供「重新检测」「切到 Claude（如果已就绪）」「打开配置向导」；
  - 切换引擎复用现有待生效/交接语义；旧引擎不可用导致交接摘要失败时按现有降级路径继续（服务端已有降级）。
- 如果两个引擎都未就绪：提示条只留「打开配置向导」「去模型设置」「重新检测」，不显示无意义的切换按钮。
- `loading`/`unknown`：不显示提示条、不禁用发送（保持现状）。

### 4.5 组件四：新会话空态（双侧都未配置）

位置：ChatPane 空会话 hero 区域（`newSessionFooter` 上方/替代空态主区）；cockpit 新会话同理。

```
┌──────────────────────────────────────────────────────┐
│  还差一步：配置 Coding Agent                          │
│                                                      │
│  ┌────────────────────────┐ ┌────────────────────────┐│
│  │ π  Pi（主推）           │ │ ◇  Claude Code（备选）  ││
│  │ 自定义多模型 + MoA      │ │ 自动检测本机登录态       ││
│  │ 未找到 models.yaml      │ │ 未检测到登录态           ││
│  └────────────────────────┘ └────────────────────────┘│
│                                                      │
│  [打开配置向导]   [去模型设置]                        │
└──────────────────────────────────────────────────────┘
```

- 只在一处提醒，不与提示条重复堆叠（空态卡存在时，输入区提示条可省略或合并）。
- 若只有一个引擎未就绪、另一个就绪：新会话默认选就绪的那个，只在模型弹层留状态，不显示空态卡。
- 「打开配置向导」：若向导状态已是 completed（不会再自动弹），点击后需要**强制打开**（例如 `POST /api/setup/reset` 后重载/或支持 `?setup=force=1` 在 Gate 里直接展示向导，不删除偏好）；重开后再完成会重新写状态。**不删除用户已有模型配置**。

### 4.6 组件五：默认引擎与草稿偏好

- localStorage `octopus.composer.provider.v1` 有值 → 尊重用户选择（即使未配置，也显示它 + 引导，提供一键切换）。
- 无值（首次/清缓存）：
  - `pi.status === 'ready'` → 默认 Pi；
  - 否则 `claude.status === 'ready'` → 默认 Claude；
  - 否则默认 Pi（主推）+ 显示配置引导。
- 向导完成写入 `preferredAgent` 后，`preferredAgent` 作为初值（与现有行为一致）。
- 不因 availability 变化改写已有 localStorage 选择（只在用户点选时写）。

### 4.7 兜底：运行时错误映射

即使有前置引导，仍可能因登录态过期 / 网关 4xx 等失败：
- 在 `ChatBubble` / `TuiTranscript` 的 `message.error` 渲染层保留现有红色行；
- 对已知 code 加中文动作提示（原 code 保留）：
  - `auth_missing` → `Pi 配置缺少环境变量（详情）` + `打开配置向导` / `重新检测`
  - `model_not_found`（Pi 且 models 为空/KEY 未设）→ `Pi 模型不可用，可能是 models.yaml 或 API Key 未配置` + 同上
  - Claude 认证类失败（SDK/CLI 原文含 auth/login/api key）→ `Claude 登录态不可用` + `查看登录说明`
- 原始英文 `error.message` 不删除，折叠在副行/详情里方便排查。
- 这两处渲染组件如果拿不到 availability context（如独立渲染/测试），按无 context 降级为现状，不报错。

---

## 5. 实施落点（确认后）

### 5.1 服务端

| 文件 | 改动 |
|---|---|
| `packages/server/src/services/setup/availability.ts`（新） | CLI 缓存、文件指纹缓存、`getAgentAvailability({ refresh })`、`invalidateAgentAvailability()` |
| `packages/server/src/services/setup/detection.ts` | 抽出可注入的 CLI 异步探测；保持 `detectSetup` 行为与单测兼容（`hasCli` 可注入同步/异步） |
| `packages/server/src/routes/agents.ts`（新）或挂 `system.ts` | `GET /api/agents/availability`（`?refresh=1`）；不泄露密钥 |
| `packages/server/src/routes/system.ts` | `PUT /models` 成功后调用 `invalidateAgentAvailability()` |
| `packages/server/src/routes/setup.ts` | `/complete`、`/reset` 后 invalidate；`/status` 可继续强制新鲜 |

单测：缓存命中（无读取/无 spawn）、文件指纹变化重算、`?refresh=1` 强制刷新、`PUT /models` 失效、CLI 只探测一次、返回值不含密钥。

### 5.2 前端

| 文件 | 改动 |
|---|---|
| `packages/web-app/lib/agents-availability-api.ts`（新） | 类型与 fetch（复用 `SetupAgentInfo`） |
| `packages/web-app/components/providers/agent-availability.tsx`（新） | `AgentAvailabilityProvider` + `useAgentAvailability()`；单次拉取、共享、refresh |
| `packages/web-app/components/providers/app-shell.tsx` / cockpit 根 | 挂 provider |
| `packages/web-app/components/agent/chat/composer-model-popover.tsx` | 引擎行状态副文案；空模型列表→配置引导卡（去掉 `MODELS` 假回退）；未配置时隐藏模型设置区 |
| `packages/web-app/components/agent/chat/ChatPane.tsx` / `ChatArea.tsx` | 当前引擎未就绪提示条、禁用发送、默认引擎选择规则 |
| `packages/web-app/components/agent/chat/ChatBubble.tsx` / `TuiTranscript.tsx` | 错误 code 中文引导（可选 CTA） |
| `packages/web-app/components/cabin/CabinCreateHero.tsx` / cockpit 新会话 | 复用同一状态与空态卡 |
| `packages/web-app/lib/agent/composer-provider.ts` | 保持读写；默认选择逻辑放在 hook/state 初始化处，不破坏已有测试 |

### 5.3 测试 / 验收

1. **性能**：`availability` 连续请求 N 次 → CLI `hasCli` 只调用 1 次、文件读 0 次（指纹不变）；改 mtime → 重算 1 次；`refresh=1` → 重算。
2. **UI 单测**：
   - Pi 未配置 + Claude 就绪：默认选 Claude（无偏好时）；弹层中 Pi 行显示未配置，选 Pi 时模型区是引导卡而不是 `pro-max/pro/se`；提示条出现；点切换到 Claude 可用。
   - 两者未配置：新会话空态卡 + 发送禁用 + CTA；点「打开配置向导」触发强制打开（不删已有配置）。
   - Pi 就绪 + Claude 未配置：默认 Pi，正常可发送，无横幅。
   - 已有会话在 Pi 失效后：历史保留、提示条出现、可切到就绪的 Claude。
   - 报错兜底：`auth_missing` / `model_not_found` 渲染中文提示。
3. **E2E（隔离 HOME）**：新机未配置 → 打开 chat 看到空态卡 → 点打开向导完成/关闭 → 配好 Pi 后刷新（或重新检测）→ 空态消失、默认 Pi、可正常发消息；请求日志确认 `/api/agents/availability` 仅少量调用且命中缓存。
4. **回归**：已有 chat/模型选择/引擎交接测试不破；向导 `/status` 仍新鲜；Q1 零检测启动保持。

---

## 6. 待确认 / 取舍

- **「重新检测」按钮位置**：提示条与模型配置引导卡里各放一个；点它调 `?refresh=1`。可接受？
- **打开配置向导语义**：已完成向导后从 chat 点「打开配置向导」——推荐新增 `?setup=force=1` 或 `openSetupWizard()` 直接打开向导（不删状态/不重置偏好）；比 `POST /reset` 删除状态更安全。若同意按此实现。
- **发送禁用**：当前设计是「未配置引擎禁用发送、保留草稿」；若希望允许发送并让后端报错，需要改这一条（不推荐，体验差）。
- **默认引擎**：无偏好时按「Pi ready → Claude ready → 默认 Pi」；用户手动选过永不覆盖。可接受？

## 7. 风险

| 风险 | 处理 |
|---|---|
| 指纹只覆盖 mtime+size，极快连续写同尺寸可能漏判 | 写入口主动 invalidate；`?refresh=1` 强制；5 分钟内首次请求若可疑可加 TTL 兜底（可选项） |
| 首次 availability 仍需读 `.claude.json` / 探测 CLI | CLI 异步 + 缓存；配置分层读，只在文件变化时重读；UI 不等待（unknown 期间不阻塞） |
| macOS 环境变量需重启后才被 sidecar 读到 | 检测/提示条文案明示「设置后需重启 Octopus」；重启后缓存清空 |
| 用户已有偏好指向未配置引擎 | 不静默改；提示条 + 一键切换，尊重选择 |
| 向导已完成后用户删配置 | 不再自动弹向导（Q1 口径）；由 chat 提示条/空态卡引导手动重开 |
