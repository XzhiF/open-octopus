# 42 · 桌面端首次启动向导（多 Coding Agent 支持）· 设计稿 v1

> 状态：**已实现**（2026-12-17；原型与待确认项已确认，按 A 方案落成生产代码）
> 原型：`docs/cabin-design/desktop-setup-v1.html`（自包含 HTML，直接打开）
> 实现：`packages/server/src/routes/setup.ts` · `packages/server/src/services/setup/` · `packages/web-app/components/setup/` · `packages/web-app/lib/setup-api.ts`
> 关联：`packages/desktop` · `packages/providers` · `packages/server/src/routes/system.ts` · `packages/web-app/components/system/model-config-page.tsx`
> 说明：用户原话里的「cloud」按上下文理解为 **Claude（Claude Code）**；「派」理解为 **pi**。

## 0. 需求原文（逐字）

> OK。 现在我希望是打包了桌面端，给别人安装，有个向导。 可以简单，给出可以复制的信息，让别人的coding agent做。 然后出这个之前. 希望我是支持多种coding agent, 例如是cloud还有pi。如果没有安装claude 的话，我们是优先推荐他配置派的相关的配置文件的。然后的话claude的话，这个应该它是会自检测的.主要的是这一个，然后的话，我想你先帮我设计一下去html原型。我确定了，然后还有相关的细节的话，在一个相应的mD文档里面，我确定了再进行这一块的开发，做好全面的分析

**2026-12-16 用户确认 / 新增要求（逐字）**：

> 1-没问题。 2-Pi 配置确认就是 ~/.octopus/models.yaml + 环境变量 是的。 但是这里我希望能给出models.yaml 完成配置的样例给agent参考。 包括moa这些。 强烈建议pi优先，并且主推pi  . 3-是的，收集，给他们自己的agent自己做。 4-这个我没懂意思， 可以说一下。 5-强烈推荐pi

> 解读：Q1 按原建议；Q2 确认 Pi 配置源并补充「完整 models.yaml 样例（含 MoA）」；**推荐顺序改为 Pi 优先 / 主推 Pi**；Q3 确认由用户自己的 coding agent 去收集信息并完成配置；Q4 待解释后拍板；Q5 两者都可用时也强烈推荐 Pi。
>
> **2026-12-17 追加确认（逐字）**：
> 1. cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } 。 这个如果没需要的了的话，不用题词在prompt里的。因为我们使用的是设置里定价。
> 2. 那安装包做完a先。
> 3. Codex / Gemini 这些没有sdk， 不考虑先。
>
> 解读：**样例 / prompt 去掉 `cost` 字段**（模型计价走 Octopus 设置里的定价，不靠 models.yaml）；Q4 选 **A**（先做现有 zip 桌面端内嵌首次启动向导，系统安装包另列）；Q7 确认 v1 只做 Pi（主推）+ Claude（备选），Codex / Gemini 等暂无 SDK 的 agent 暂不考虑。

## 1. 一页结论

1. **做在哪**：在 Octopus 桌面端内部做「首次启动向导」（全屏浮层 / 独立路由，在主界面之前出现），而不是只做在 OS 安装器里。这样便携 zip 与将来的安装包都能用同一套向导，且能读取本机真实环境。
2. **向导要解决的事**：让一个新机器上的 Octopus 尽快具备可用的 Coding Agent，而不是把所有模型配置表单塞进向导。
   - **主推 Pi**：Pi 支持自定义多模型与 MoA，推荐顺序最高；默认选中 Pi，无论 Claude 是否可用都优先展示 Pi。
   - **Claude 走自动检测**：读取本机已有的 Claude 登录态 / API Key（`~/.claude/settings.json`、`~/.claude.json`、相关环境变量），检测到就展示「已自动检测，可直接使用」；不要求用户填路径或 Key，作为**备选**。
   - **未检测到 Claude / Pi 未配置 → 主推配置 Pi**：给出一段**可复制的配置信息 + 完整 `models.yaml` 完成样例（含 `moa` 段）**，让用户自己的 coding agent（Claude Code / Pi / 其他）去收集网关信息、写 `~/.octopus/models.yaml` 并设置环境变量；向导自己不收 Key、不代写敏感文件。
   - **多种 Coding Agent**：v1 支持 `pi`（主推）与 `claude`（备选）两个引擎；检测、推荐、复制文案走统一 adapter 结构。Codex / Gemini 等暂无 SDK 的 agent 暂不考虑。
3. **交互最小化**：4 步 —— 环境检测 → 选择默认 Agent → 配置 / 复制信息 → 完成。Pi 已就绪时第二步之后可直接完成；Pi 未配置时第三步就是「复制给 coding agent（含完整样例）」的主场景。Claude 已就绪时可选择它直接完成。
4. **本轮交付**：HTML 原型 + 本文档；**不动生产代码**，待麻子哥确认原型与 §11 的待确认项后再排实现。
5. **打包范围（2026-12-17 已确认 A）**：本轮只做「现有 zip 桌面端内嵌首次启动向导」（`electron-builder target: dir` + CI zip 保持不变）；NSIS / dmg 系统安装包与签名/公证另列打包任务。向导本身与打包形态解耦，以后加安装器可复用。

## 2. 现状盘点（代码证据）

### 2.1 桌面端打包与启动

| 项 | 现状 | 证据 |
|---|---|---|
| 打包 target | win / mac / linux 均为 `dir`，产出解压目录 | `packages/desktop/electron-builder.yml`（`win.target: dir`、`mac.target: dir`、`linux.target: dir`） |
| CI 出包 | GitHub Actions 打包 Windows x64 的 `win-unpacked`，压成 zip artifact（14 天过期） | `.github/workflows/package-desktop.yml` |
| 桌面壳 | Electron 窗口加载本地 sidecar 托管的 SPA；固定回环端口 `47820` | `packages/desktop/src/main.ts`（`DESKTOP_PORT = 47820`、`loadURL(BASE_URL)`） |
| 冷启动 | 先显示 loading HTML，再等 `/api/actuator/ready`，最长 120s；本机实测 44–75s | `packages/desktop/src/main.ts`（`LOADING_HTML`、`waitFor(..., 120_000)`） |
| sidecar 环境 | Windows 继承用户环境；macOS 从登录 shell 合并**白名单**变量（`*_API_KEY` / `*_API_TOKEN` / `*_AUTH_TOKEN` / `*_BASE_URL` / `*_ENDPOINT` / `PI_*` / 代理） | `packages/desktop/src/main.ts`（`resolveShellEnv`、`isAllowedShellEnvKey`） |
| 首次启动 | **没有**针对桌面端的首次启动向导；直接进入主界面 | `packages/web-app/components/providers/app-shell.tsx` 直接渲染 `<Desktop />` |
| 现有 onboarding | 只有主 Agent 页的 4 步介绍卡，写的是 agent config 的 `onboarding_completed`，不负责 provider / 模型配置 | `packages/web-app/components/agent/shared/OnboardingCard.tsx`、`packages/web-app/components/agent/layout/AgentLayout.tsx`、`packages/server/src/services/agent/config-schema.ts` |
| 可复用 IPC | `window.octopusDesktop.revealPath(absPath)` 可在系统文件管理器中定位文件 | `packages/desktop/src/preload.ts`、`packages/desktop/src/main.ts` |

**结论**：向导应作为一个新的「桌面端首次启动 UX」做在 Web 前端里，由后端提供检测 / 完成状态接口。它不能依赖主界面里的 Agent onboarding，也不该把 `onboarding_completed` 复用成两件事（作用域不同：Agent 配置是 org 级，桌面向导是本机级）。

### 2.2 两个 Coding Agent 的真实运行方式（关键）

Octopus 内部用 **provider** 表示执行引擎，聊天会话出生时可选 `claude`（默认）或 `pi`，后续可做引擎交接：

- `packages/server/src/routes/agent/sessions.ts`：`provider: body.provider === 'pi' ? 'pi' : 'claude'`
- `packages/server/src/routes/agent/chat-routes.ts`：按会话 `provider` 取 `getProvider('claude' | 'pi')`
- `packages/web-app/components/agent/chat/ChatPane.tsx`：对话窗已有 provider 切换与模型选择
- 相关原型：`docs/cabin-design/chat-provider-switch-v1.html`

#### Claude（`claude`）

- 实现：`packages/providers/src/claude/provider.ts`，依赖包内 `@anthropic-ai/claude-agent-sdk`（桌面打包时随 server 依赖一起进包，README 提到 Claude SDK 平台包）。
- 认证读取逻辑（`buildSubprocessEnv`）：
  - 读 `~/.claude/settings.json` 的 `env` 段并合并进子进程环境；
  - 识别 `ANTHROPIC_API_KEY` / `CLAUDE_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN`，以及 settings 里的 `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`；
  - 如果都没有显式认证，会设置 `CLAUDE_USE_GLOBAL_AUTH=true`（依赖本机 Claude Code 全局登录态）。
- **含义**：用户说的「安装 Claude」在 Octopus 里不只是 PATH 上有没有 `claude` 命令，更准确的是**本机有没有可用的 Claude 登录态 / 凭据**。SDK 是随包的；检测应覆盖「CLI 存在（辅助信号） + 凭据 / 登录态（决定性）」。

#### Pi（`pi`）

- 实现：`packages/providers/src/pi/provider.ts` + `pi-sdk-adapter.ts`，依赖包内 `@earendil-works/pi-coding-agent`。
- **重要事实**：`pi-sdk-adapter.ts` 是 **hermetic** 的：
  - `ModelRuntime.create({ authPath: <tmp>, modelsPath: null, allowModelNetwork: false })`；
  - `settingsManager = SettingsManager.inMemory()`；
  - 不读取用户真实的 `~/.pi/agent` 登录态 / `models.json` / `settings.json`；
  - 模型 provider 由 `~/.octopus/models.yaml` 的 `custom_providers` + 环境变量 `env_key` 显式注册。
- 模型配置：`packages/shared/src/config/model-alias.ts`
  - 结构：`default`、`providers`（按 provider 的档位别名，如 `pi: { pro: ... }`）、`custom_providers`（`base_url`、`api` 默认 `openai-completions`、`env_key`、`models[]`）、`model_presets`、`moa`；
  - 加载优先级：`{orgDir}/models.yaml` > 全局 `~/.octopus/models.yaml` > 内置默认；
  - 每个模型可配 `id / name / context_window / max_tokens / reasoning / efforts / thinking_format / cost`。
- 内置 provider 环境变量映射见 `packages/providers/src/pi/provider.ts`（`anthropic → ANTHROPIC_API_KEY`、`openai → OPENAI_API_KEY`、`dashscope → DASHSCOPE_API_KEY` 等）。
- 已有管理入口：`GET/PUT /api/system/models`（`packages/server/src/routes/system.ts`）、`packages/web-app/components/system/model-config-page.tsx`（YAML 编辑器 + 保存 + provider 连通测试）。
- 本机样例 `~/.octopus/models.yaml` 使用自定义网关 `custom_providers.gzmiyuan`，密钥只通过 `env_key: GZMIYUAN_API_KEY` 注入，不写进 YAML。

**结论**：向导里的「配置 Pi 的配置文件」就是指 **`~/.octopus/models.yaml` + 环境变量**，而不是 `~/.pi/agent`（2026-12-16 已与麻子哥确认）；复制信息必须给出完整配置样例（含 MoA）。

### 2.3 相关限制 / 易踩的坑

1. **环境变量在启动时确定**：桌面 sidecar 启动时拿到环境；向导运行中用户/ coding agent 新写入的环境变量通常**不会立刻反映到已运行的 sidecar**，需要重启 Octopus 后再「重新检测」。文案和 UI 必须明确这一点。
2. **macOS 登录 shell 白名单**：`resolveShellEnv` 只合并匹配 `_API_KEY` / `_API_TOKEN` / `_AUTH_TOKEN` / `_BASE_URL` / `_ENDPOINT` 等模式的环境变量。因此 Pi 的 `env_key` 命名建议以 `_API_KEY` 结尾（如 `MY_GATEWAY_API_KEY`）；否则即使写进 `~/.zshrc`，GUI 启动的桌面端也可能拿不到。
3. **Windows**：GUI 进程继承用户环境变量，但修改环境变量后一般也要重启应用才能读到。
4. **Pi 的重启/缓存**：`PUT /api/system/models` 会清 provider 实例缓存；但环境变量变化无法在进程内刷新（见 1）。
5. **密钥不能进 YAML / 仓库 / 复制文案**：现有规范（见 `docs/specs/moa-chat-implementation.md` 等）明确 `env_key` 只写变量名；复制的 prompt 也绝不能带真实 Key。
6. **桌面端没有系统安装器**：现在只是 zip 解压运行；如要双击安装，还需 electron-builder NSIS/dmg 与签名。

## 3. 目标与非目标

### 3.1 目标（v1）

- 新机器首次打开 Octopus 桌面端时，出现一个**轻量向导**，自动检测：
  - Claude 是否已有可用登录态 / 凭据（自动检测，无需手填）；
  - Pi 是否已有可用的 `~/.octopus/models.yaml` 配置及对应环境变量。
- 支持两种 Coding Agent：`claude` 与 `pi`，可选择默认 Agent，之后可随时在对话窗 / 设置切换。
- 推荐策略（2026-12-16 用户确认：Pi 优先 / 主推 Pi）：
  1. **始终主推 Pi、默认选中 Pi**；Pi 可用时直接使用 Pi 继续；Pi 未配置时给复制文案（含完整样例）配置 Pi；
  2. Claude 可用时展示「已自动检测，可直接使用」，作为备选；用户可在 Step 2 改选 Claude；
  3. 两者都不可用时仍主推 Pi，给出可复制文案，让用户自己的 coding agent 去收集信息并完成配置。
- 复制的信息要**足够清楚、可执行、安全**：目标文件、完整 YAML 样例（含 MoA）、环境变量处理、不含密钥、让 agent 动手前先问。
- 不阻塞用户：可「稍后配置」跳过，之后可在设置里重新触发向导。

### 3.2 非目标（v1）

- 不做 OS 安装器改造（NSIS / dmg / 签名 / 公证 / 自动更新）——单列打包任务；向导内嵌于应用即可同时服务 zip 与未来的安装包。
- 不自动安装 Claude Code CLI，不自动写用户 shell profile，不自动收 API Key。
- 不做代理/网关连通性自动探活（现有 `/api/system/models/test` 已有能力，可在完成后由设置页提供，向导不把它作为主流程门槛）。
- 不迁移 / 修改用户已有的 Claude 配置。
- 不重做 `/system/models` 模型配置页；复用并链接过去。
- 不在 v1 实现 Codex / Gemini 等其他 agent（没有对应 SDK，暂不考虑）；只支持 Pi（主推）+ Claude（备选），内部结构保持清晰便于以后再加。

## 4. 概念与推荐规则

### 4.1 界面用词

| 界面文案 | 对应代码 / 配置 |
|---|---|
| Coding Agent | provider：`claude` / `pi` |
| Claude Code | `ClaudeSDKProvider`，使用 Claude Agent SDK + 本机 Claude 登录态 / API Key |
| Pi | `PiAgentProvider`，使用 Pi Coding Agent SDK + `~/.octopus/models.yaml` + 环境变量 |
| Pi 的配置文件 | 主指 `~/.octopus/models.yaml`（不是 `~/.pi/agent/*`，见 §2.2） |

### 4.2 检测结果模型

```ts
type SetupAgentStatus = 'ready' | 'not_configured' | 'needs_env' | 'invalid' | 'error'

interface SetupAgentInfo {
  id: 'claude' | 'pi'
  label: string
  status: SetupAgentStatus
  detected: boolean         // 是否发现了本机痕迹 / 配置
  detail: string            // 给人看的一句话（不包含任何密钥）
  source?: string           // 例：'~/.claude/settings.json' / '~/.octopus/models.yaml'
  configPath?: string       // 绝对路径（本机路径，可给“打开位置”用）
  missingEnvKey?: string    // needs_env 时只返回变量名，绝不返回值
  models?: number           // Pi 可用模型数
}

interface SetupStatusResponse {
  completed: boolean
  skipped?: boolean
  recommended: 'pi'        // 2026-12-16 用户确认：恒为主推 Pi（类型保留 union 便于以后扩展）
  agents: SetupAgentInfo[]
  paths: {
    modelsYaml: string
    claudeSettings: string
    claudeJson: string
    piAgentDir: string      // 仅作信息展示；Octopus Pi 运行时不读
  }
  checkedAt: string
}
```

### 4.3 推荐矩阵（2026-12-16 用户确认：**Pi 优先 / 主推 Pi**）

`recommended` **恒为 `pi`**，默认选中 **Pi**；Claude 自动检测命中只作为「备选，可直接使用」。

| Claude 状态 | Pi 状态 | `recommended` | 默认选中 | 主按钮 / 下一步 |
|---|---|---|---|---|
| 任意 | ready | `pi` | Pi | 「使用 Pi 继续」/ 下一步即可完成 |
| ready | 非 ready | `pi` | Pi | **主推配置 Pi** → 复制文案；也可在 Step 2 改选 Claude 直接完成（备选） |
| 非 ready | 非 ready / needs_env / invalid | `pi` | Pi | **「配置 Pi（主推）」** → 复制文案（含完整样例） |
| 任意 | needs_env / invalid | `pi` | Pi | 先显示缺失变量 / YAML 错误；给出修复文案，同时可改选 Claude（若 ready） |

判定规则：

- Claude `ready`：检测到有效凭据（环境变量 / `~/.claude/settings.json` 的 auth env / `~/.claude.json` 登录态）即可；PATH 上有 `claude` 只作为辅助展示，不作为必要条件。
- Pi `ready`：`~/.octopus/models.yaml` 能通过 schema 校验，`providers.pi` 至少有一个别名能解析到已声明模型，并且该模型所属 provider 所需的 `env_key` 在 sidecar 进程环境中非空。
- Pi `needs_env`：配置存在且可解析，但对应 `env_key` 未设置（返回变量名）；`invalid`：YAML 解析 / schema 校验失败；`not_configured`：文件不存在或没有可用 provider/model。

## 5. 流程与状态机

### 5.1 入口与触发

- 触发点：桌面端启动进入 SPA 后，先调用 `GET /api/setup/state`（只读 `desktop-setup.json`，**不检测**）。
- 仅当 `active && !state.completed`（桌面端且尚未完成/跳过）时，才再调用 `GET /api/setup/status` 做环境检测并展示全屏向导；完成后写入 `~/.octopus/desktop-setup.json`。
- `completed` / `skipped` 后每次启动**不再调用检测接口**，直接进主界面；在「设置 → 模型管理」点「启动向导」（`POST /api/setup/reset`）可手动重开。
- 状态里带 `wizardVersion`（当前 1），供未来向导重大改版时判断是否需要重弹；普通迭代不弹。
- 老用户升级时若没有状态文件，首次会看到一次向导（已配置的话 Step 1 直接显示就绪，确认即可）。
- dev 环境（`pnpm dev`）默认不自动弹，避免打扰开发；桌面端通过 `OCTOPUS_BRANCH=desktop` / 桌面 run 标记启用，也可以通过环境变量 `OCTOPUS_DESKTOP_SETUP=1` 强制打开用于联调。

### 5.2 四步流程

```
启动 → [1 环境检测] → [2 选择默认 Agent] → [3 配置 / 复制信息] → [4 准备就绪] → 进入主界面
             │                    │                     │
             └ 重新检测           └ 返回上一步           ├ 复制文案（发给 coding agent）
                                                      ├ 我配好了，重新检测
                                                      ├ 手动编辑 models.yaml（跳 /system/models）
                                                      └ 稍后配置，继续
```

- **Step 1 环境检测**：扫描动画（Claude / Pi / 本地服务）后显示两张检测卡 + 推荐条。Pi 卡常驻「主推」角标；Pi 已就绪显示主推直接开始，Pi 未就绪显示主推配置 Pi（即使 Claude 已检测到也仍主推 Pi，并注明 Claude 可直接使用）。
- **Step 2 选择 Agent**：两张单选卡，默认选中 Pi；Pi 卡标明「自定义多模型 + MoA」「`~/.octopus/models.yaml` + 环境变量」并带「主推」角标；Claude 卡标明「自动检测（无需手填）」「备选」。
- **Step 3 配置 / 复制信息**：
  - 选中 Pi 且未 ready：显示可选的网关信息输入（只用于填入文案，不保存） + 复制区（三个 tab：发给 Claude Code / 发给 Pi / 完整 YAML 样例（含 MoA）） + 复制按钮 + 安全提示；
  - 选中 Pi 且 ready：绿色就绪卡 + 可查看配置说明 / 模型配置页；
  - 选中 Claude 且 ready：无需配置，展示检测来源（并注明仍推荐 Pi）；
  - 选中 Claude 且未 ready：给出 Claude 登录 / API Key 检查的可复制文案（备选路径）。
- **Step 4 准备就绪**：展示默认 Agent、配置来源、检测状态、3 条 checklist；「进入 Octopus」完成向导。
- **稍后配置**：任意时刻顶部入口可跳过，写入 skipped，进入主界面；Step 4 显示「已跳过」。

### 5.3 边界状态

| 情况 | 处理 |
|---|---|
| 两者都不可用 | Step 1 主推 Pi；Step 2 默认选 Pi；Step 3 直接给复制文案（含样例）；允许「稍后配置，继续」 |
| Claude 可用、Pi 未配置 | Step 1 显示 Claude「已自动检测」+ Pi「主推」；默认仍选 Pi → Step 3 配置 Pi；用户可在 Step 2 改选 Claude 直接完成（备选） |
| Claude 不可用 + Pi 可用 | 主推 Pi，一步可完成，不强制用户看复制区 |
| Claude + Pi 都可用 | 默认仍选 Pi（主推）；Claude 作为备选可一键切换 |
| Pi 配置缺环境变量 | 显示 `needs_env` 与变量名；提示「设置后需重启 Octopus」；仍是推荐配置 Pi 文案的修复入口 |
| Pi YAML 非法 | 显示 `invalid` 与错误摘要（不含敏感内容）；链接打开 `/system/models` 手动修复 |
| 用户电脑完全没装任何 coding agent | 仍可把复制文案发给任何可用的 coding agent，或手动编辑 YAML；本向导不负责安装 agent |
| 检测接口失败 / 超时 | 显示「检测失败，可重试或稍后配置」；不阻塞进入主界面 |
| 用户在向导外更新了环境变量 | 需要重启 Octopus 才能在 sidecar 进程内可见；UI 明确提示 |

## 6. 检测逻辑（实现口径）

> 原则：**只读、无副作用、不返回密钥、超时短**。向导的 `/api/setup/status` 不缓存跨请求（重新检测总是新鲜）；单个检测项失败不应拖垮整个向导。
> Chat 里的可用性展示不复用这个「总是新鲜」接口，改用带缓存的 `/api/agents/availability`（设计见 `43-chat-agent-readiness.md`）。

### 6.1 Claude 检测

建议顺序（从上到下，命中即记录来源，但可合并展示）：

1. 环境变量（sidecar 进程内）：`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`CLAUDE_API_KEY`、`CLAUDE_CODE_OAUTH_TOKEN` 非空 → `ready`，`source` 只写「环境变量」。
2. `~/.claude/settings.json`：读取 `env.ANTHROPIC_API_KEY` / `env.ANTHROPIC_AUTH_TOKEN` 非空 → `ready`，`source: '~/.claude/settings.json'`；可顺带检查 `ANTHROPIC_BASE_URL` 是否配置（只展示布尔值）。
3. `~/.claude.json`：检查文件存在且包含 Claude 账号 / 登录态字段（只做存在性与关键布尔判断，不把内容回传；文件可能很大，按需限制读取大小）→ `ready`，`source: '~/.claude.json 登录态'`。
4. `claude` CLI 是否在 PATH（`where claude` / `which claude`，带 1.5s 超时）→ 仅作为 `detected` 辅助信号 / `detail` 展示；如果以上都没有凭据，则结果 `not_configured`，文案提示「可以做一次 Claude Code 登录」。
5. **重要**：不要通过实际发一次 LLM 请求来检测（耗时 / 花钱 / 可能失败）；用凭据/登录态证据判断。若用户继续进入后实际调用失败，再由对话侧错误提示引导。

### 6.2 Pi 检测

1. 读取并解析 `~/.octopus/models.yaml`（与 `loadModelAliasConfig` 同源 schema；为了能报告 `invalid`，需要加载时保留 parse/validation 错误，而不是静默回落默认配置）。路径解析复用 `system.ts` 的 HOME 候选逻辑 / `loadModelAliasConfig` 的可信路径规则。
2. 校验 `ModelAliasConfigSchema`；失败 → `invalid` + 第一条错误摘要。
3. 解析 `providers.pi` 别名（`pro-max / pro / se` 或配置里存在的 key）：
   - 若别名指向 `custom_providers.<name>` 的模型，则检查该自定义 provider 的 `env_key`（缺省 `${NAME}_API_KEY`）；
   - 若别名指向内置 provider（`dashscope/...`、`openai/...` 等），按 `pi/provider.ts` 的环境变量映射检查；
   - 收集候选 `env_key` 列表。
4. 若至少有一个可用模型且对应环境变量非空 → `ready`，返回模型数量与配置路径；
   - 若配置可解析且有模型但环境变量缺失 → `needs_env`，返回 `missingEnvKey`（取第一个缺失变量名）；
   - 若 `custom_providers` 与可用内置模型都为空 → `not_configured`。
5. `~/.pi/agent`：检查存在性并放在 `paths` / `detail` 里提示「仅检测到 Pi CLI 配置；Octopus 运行时读取的是 `~/.octopus/models.yaml`」，**不**把它当 `ready`。
6. 注意：org 级 `orgDir/models.yaml` 可能覆盖全局；向导默认操作全局文件，检测可展示当前生效来源。

### 6.3 API 提案

```http
GET /api/setup/state      // Gate 启动时先读（廉价，不检测）
→ 200 { active, completed, skipped, preferredAgent, completedAt, wizardVersion }

GET /api/setup/status     // 仅 active && !completed 时调用；强制新鲜检测
→ 200 SetupStatusResponse（见 §4.2，含 wizardVersion）

POST /api/setup/complete
body: { "action": "completed" | "skipped", "preferredAgent": "claude" | "pi" }
→ 200 { ok: true, active, state: { completed, skipped, preferredAgent, completedAt, wizardVersion } }

POST /api/setup/reset     // 设置页“重新打开启动向导”用
→ 200 { ok: true, active, state }
```

- 持久化位置：`~/.octopus/desktop-setup.json`（原子写：临时文件 + rename）。**不要**复用 agent config 的 `onboarding_completed`（那是 org 级 Agent 配置，见 §2.1）。
- 现有 `/api/system/models` 继续作为手动编辑器与模型连通测试入口，向导只读取/链接。
- 安全：接口只绑定桌面 sidecar 回环（`127.0.0.1:47820`）；响应中绝不包含 env 值、token 片段、`~/.claude.json` 内容；日志同样只记变量名。

## 7. 复制给 coding agent 的信息（核心交付）

### 7.1 设计原则

- **主路径是“复制一段信息”**，不是让用户在向导里填一堆表单；**用户自己的 coding agent 负责收集真实信息并落盘**（2026-12-16 确认）：
  - 文案明确目标文件 `~/.octopus/models.yaml`；
  - **必须附带一份完整的 `models.yaml` 完成配置样例，包含 `moa` 段**，让 coding agent 有结构参考（§7.2）；
  - 说明密钥只放环境变量 `env_key`，**禁止写进 YAML / 仓库 / 聊天**；
  - 建议 `env_key` 以 `_API_KEY` 结尾（兼容 macOS 登录 shell 白名单）；
  - 要求「缺少网关地址 / 模型 / 环境变量名时先问我」；
  - 提醒「完成后重启 Octopus，再回来点重新检测」。
- 原型提供三个 tab：
  1. **发给 Claude Code**：面向 Claude Code 的自然语言指令 + 内嵌完整样例；
  2. **发给 Pi**：面向 Pi coding agent 的同类指令（强调 Octopus 不吃 `~/.pi/agent`）+ 完整样例；
  3. **完整 YAML 样例**：直接可复制/让 agent 合并的 `models.yaml`（含 `custom_providers`、`providers.pi`、`providers.claude`、`moa.models`、`moa.presets`）。
- 可选输入（网关地址 / 模型 ID / 环境变量名）：仅用于实时填充复制文案里的示例值；**不保存、不发送**；留空时使用自洽的示例值（`https://your-gateway.example/v1` / `deepseek-v4-flash` / `MY_GATEWAY_API_KEY`），并在文案中要求 agent 按用户真实信息替换。
- 安全提示常驻：`文案不含任何真实 API Key；样例里的网关地址 / 模型 ID / env_key 是示例值，由 coding agent 替换`。

### 7.2 完整 `models.yaml` 完成样例（含 MoA）

> 这份样例同时嵌入「发给 Claude Code / 发给 Pi」的复制文案，也作为原型里的「完整 YAML 样例」tab。
> 它通过了当前 `ModelAliasConfigSchema` 的字段结构（`packages/shared/src/config/model-alias.ts`）；实际字段按用户网关替换。

```yaml
# ~/.octopus/models.yaml · 完整配置样例（含 MoA）
# 样例值：把 my_gateway / base_url / env_key / 模型列表换成你的真实信息。
# 密钥不要写进本文件，只放环境变量 MY_GATEWAY_API_KEY。
default: pro

providers:
  pi:
    pro-max: my_gateway/deepseek-v4-flash
    pro: my_gateway/deepseek-v4-flash
    se: my_gateway/qwen3.8-flash
  claude:
    pro-max: opus
    pro: sonnet
    se: haiku

custom_providers:
  my_gateway:
    base_url: https://your-gateway.example/v1
    api: openai-completions
    env_key: MY_GATEWAY_API_KEY
    models:
      - id: deepseek-v4-flash
        name: My Gateway Model
        context_window: 1048576
        max_tokens: 65536
        reasoning: true
        efforts: [low, high, max]
      - id: qwen3.8-flash
        name: Qwen3.8 Flash
        context_window: 1048576
        max_tokens: 65536
        reasoning: true
        thinking_format: qwen
      - id: ZHIPU/GLM-5.3-Flash
        name: GLM-5.3 Flash
        context_window: 1048576
        max_tokens: 65536
        reasoning: true
        efforts: [low, high, max]

# MoA：/moa 并行拉起 2–5 个模型专家；至少配置 2 个模型。
moa:
  max_models: 5
  default_count: 3
  timeout_seconds: 900
  artifact_required: true
  max_summary_chars: 1200
  models:
    - id: my_gateway/deepseek-v4-flash
      label: My Gateway Model
      effort: high
    - id: my_gateway/qwen3.8-flash
      label: Qwen3.8 Flash
    - id: my_gateway/ZHIPU/GLM-5.3-Flash
      label: GLM-5.3 Flash
      effort: high
  presets:
    - label: 推荐 3 模型
      models:
        - my_gateway/deepseek-v4-flash
        - my_gateway/qwen3.8-flash
        - my_gateway/ZHIPU/GLM-5.3-Flash
    - label: 轻量 2 模型
      models:
        - my_gateway/deepseek-v4-flash
        - my_gateway/qwen3.8-flash
```

样例说明：

- `providers.pi` 把 `pro-max / pro / se` 指向自定义网关模型；`default: pro` 保持不变。
- `providers.claude` 保留默认三档别名，方便用户之后切到 Claude。
- `custom_providers` 里每个 provider 必须有 `base_url`、`api`、`env_key`、`models[]`；`models[]` 至少 1 个。
- `efforts` 与 `thinking_format` 是可选能力声明（按上游模型真实能力填写，不确定可省略让 Pi 自动探测）。
- **不写 `cost`**（2026-12-17 确认）：Octopus 的模型计价走设置里的定价（计费价目表），`models.yaml` 的 `cost` 字段可不填；schema 有默认值，省略不影响加载。
- `moa.models` 引用格式是 `provider/model`，2–5 个；`moa.presets` 每组至少 2 个模型。
- `model_presets` 可选（批量提供默认字段），v1 样例不展开；需要时按同一 schema 添加 `id` 等字段。
- 若用户只配置 1 个模型：去掉 `moa` 段或再补一个模型，否则 `/moa` 会提示至少需要 2 个模型。

### 7.3 Pi 复制文案（发给 Claude Code / Pi，内嵌样例）

```text
请帮我配置 Octopus 桌面版的 Pi 模型（由 Claude Code 执行）：

注意：Octopus 的 Pi 运行时只读 ~/.octopus/models.yaml 和环境变量，
不读取 ~/.pi/agent 下的登录态或模型文件。

缺少网关地址 / 模型 / 环境变量名时先问我。下面是一份**完成配置样例（含 MoA）**，
请按我的实际信息替换示例值，写入 ~/.octopus/models.yaml（已有文件先备份为 models.yaml.bak，尽量保留原有配置）：

<插入 §7.2 完整 YAML 样例>

要求：
1. 密钥只通过环境变量 MY_GATEWAY_API_KEY 注入，不要写进 models.yaml、仓库或提交历史；
2. providers.pi 指向你选择的模型；MoA 至少保留 2 个可用模型；
3. 修改后确认 YAML 可解析且字段符合上面的结构；
4. 完成后告诉我如何重启 Octopus，并说明回向导点「重新检测」。
```

发给 Pi 的版本结构相同，只是开头变成「（由 Pi coding agent 执行）」。完整 YAML 样例 tab 只返回 §7.2 的 YAML 本身。

### 7.3 Claude 备用文案（仅未检测到 Claude 且用户想用 Claude 时）

```text
请帮我检查并配置本机的 Claude Code 登录态（供 Octopus 桌面版自动检测）：
1. 检查 ~/.claude/settings.json 与现有 Claude Code 登录状态；
2. 如果尚未登录，请指导我完成 Claude Code 登录；
3. 如需使用网关，请把 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN 配到
   用户环境变量或 ~/.claude/settings.json 的 env 段；
4. 不要打印我的 API Key / Token；完成后告诉我重启 Octopus 并重新检测。
```

## 8. 视觉与交互规范（对应 HTML 原型）

- **风格**：沿用全舱 / 全站暗色星景 + 青色发丝线 + 切角按钮；标题用 UI 字体，标签 / 代码 / 状态用等宽字体。`docs/cabin-design/desktop-setup-v1.html` 可直接打开，自包含 CSS/JS，使用 `packages/desktop/build/icon.png` 品牌图标。
- **布局**：桌面端居中向导窗（1120×730 上限，1440×900 视口下）；左侧 272px 步骤轨 + 品牌 / 本地运行安全声明，右侧主内容区 + 固定底栏。小屏（≤860px）折为单列、步骤横排；≤640px 卡片单列。
- **步骤轨**：4 步编号 chip（01–04），active 青色描边 + 光晕，done 绿色；底部安全说明「本地运行 · 数据只在本机」。
- **检测卡**：Pi（主推）在左 / Claude（备选）在右；状态 pill 用颜色 + 圆点 + 文案（不只靠颜色）；每卡含 `检测方式` / `配置来源` / `密钥变量` 行；Pi 卡常驻「主推」角标。
- **复制区**：等宽代码块 + tab 切换 + 复制按钮（复制后 1.7s 显示「✓ 已复制」）；上方可选输入实时更新文案；下方常驻安全提示；文案可选中复制。
- **底栏**：左侧上下文提示，右侧动作按钮（ghost 次按钮 + primary 主按钮）；Step 3 未 ready 时提供「我配好了，重新检测」；Step 4 主按钮「进入 Octopus」。
- **原型演示控件**：右上角「原型演示 · 检测场景」下拉（未安装 Claude / Claude 已自动检测 / Pi 已配置可用 / 两者都可用 / Pi 缺少环境变量），仅用于评审不同分支，正式实现删除。
- **无障碍**：按钮可聚焦、`aria-live` 通知步骤变化、`role="radiogroup"` + `aria-checked`；`prefers-reduced-motion` 关闭动画。
- **键盘**：Tab 可遍历全部按钮/输入；Esc 是否关闭向导可在实现时定为「等同稍后配置」或禁用（首次启动建议不响应 Esc 直接进入，防止误触；原型未绑定 Esc）。

## 9. 文件落点与实现（2026-12-17 已落地）

### 9.1 后端（server）

| 文件（建议） | 内容 |
|---|---|
| `packages/server/src/services/setup/detection.ts` | Claude / Pi 检测纯函数 + 依赖注入（env / home / execFile / fs）便于单测 |
| `packages/server/src/services/setup/store.ts` | `~/.octopus/desktop-setup.json` 读写（原子写、默认值、reset） |
| `packages/server/src/routes/setup.ts` | `GET /api/setup/status`、`POST /api/setup/complete`、`GET /api/setup/state`、`POST /api/setup/reset` |
| `packages/server/src/index.ts` | 挂载 `/api/setup` 路由 |
| `packages/server/src/services/__tests__/setup-detection.test.ts` | 用临时 home / 假 env 测各种状态；断言响应不含密钥值 |
| `packages/server/src/routes/__tests__/setup-routes.test.ts` | 路由契约 / 持久化 / 幂等 |

实现注意：
- 尽量复用 `@octopus/shared` 的 `ModelAliasConfigSchema` 与 `loadModelAliasConfig` 的路径选择逻辑，不要把 YAML schema 写第二份；可能需要给 loader 增加「返回验证错误」的辅助函数，或在 detection 里用同一 schema 解析。
- 保留 sidecar 启动时的环境快照；`needs_env` 可以附带 `requiresRestart: true`（或前端根据状态显示文案）。

### 9.2 前端（web-app）

| 文件（建议） | 内容 |
|---|---|
| `packages/web-app/components/setup/DesktopSetupWizard.tsx` | 向导容器 / 步骤状态 |
| `packages/web-app/components/setup/StepDetect.tsx` 等 | 分步组件（或单文件内分块，视规模） |
| `packages/web-app/components/setup/setup-prompts.ts` | 纯函数：生成 Claude / Pi / YAML 文案；单测确保不含真实密钥 |
| `packages/web-app/lib/setup-api.ts` | 调 `/api/setup/*`，带超时与错误兜底 |
| `packages/web-app/app/setup/setup.css` | 样式（或复用现有 token） |
| `packages/web-app/components/providers/app-shell.tsx`（或 Desktop 入口） | 首次启动 gate：拉取状态，未完成则渲染向导；`/cabin/*` 深链与 dev 环境可豁免 |
| 设置页 / 模型管理页 | 增加「重新打开启动向导」入口，调用 reset 或直接强制打开向导 |
| 单测 + Playwright | 组件状态机、复制文案、场景分支、E2E 截图回归 |

实现注意：
- 向导不应阻塞桌面端冷启动（主窗口先显示 loading HTML）；进入 SPA 后再拉 `/api/setup/status`，检测慢时给骨架/重试，不让首屏白屏。
- 「打开配置文件位置」可调用现有 `window.octopusDesktop.revealPath(modelsYaml)`；web 环境则退化显示路径文本。
- 正式实现需在设置入口提供重开向导；否则 skipped 后用户找不到。

### 9.3 桌面端 / 打包

- `packages/desktop/src/main.ts` 无需改端口或 sidecar 协议；向导在 Web 层完成。
- 如需强制/禁用首次向导（测试），可通过 server env 或 `desktop-setup` 文件控制。
- **打包形态（Q4 已选 A）**：本轮保持现有 `electron-builder target: dir` + CI zip；**不做** NSIS / dmg / 签名 / 公证，安装器另列后续任务。
- 后续安装器（不在本轮）：`electron-builder.yml` 增加 `win.target: nsis`（或 portable + nsis）、`mac.target: dmg`（需 Developer ID 签名 / notarization），CI artifact 改为安装包；与向导独立。

### 9.4 实现记录（2026-12-17）

- **后端**：
  - `packages/server/src/services/setup/detection.ts`：`detectSetup()` 检测 Pi / Claude（只读、不返回密钥值）；`resolveSetupHomeDir` 支持 `OCTOPUS_SETUP_HOME` 联调隔离。
  - `packages/server/src/services/setup/store.ts`：`~/.octopus/desktop-setup.json` 原子读写 / reset。
  - `packages/server/src/routes/setup.ts`：`GET /api/setup/status`、`GET /api/setup/state`、`POST /api/setup/complete`、`POST /api/setup/reset`；路由已在 `packages/server/src/index.ts` 挂到 `/api/setup`。
  - 启用开关：`OCTOPUS_BRANCH=desktop`（桌面 sidecar 自动设置）或联调 `OCTOPUS_DESKTOP_SETUP=1`。
- **前端**：
  - `packages/web-app/components/setup/DesktopSetupGate.tsx`：在 `AppShell` 内包裹主壳；启动先读 `/api/setup/state`，只有 `active && !completed` 才调用 `/api/setup/status` 做检测并用向导替换主界面；已完成/跳过每次启动零检测；完成时同步 `writeComposerProvider(preferredAgent)` 让新会话默认引擎跟随选择（跳过不覆盖）。
  - `packages/server/src/services/setup/store.ts`：状态新增 `wizardVersion`（当前 1，缺省自动补）。
  - 2026-12-17 修订：`GET /api/setup/status` 不再被启动路径调用；`DesktopSetupGate` 单测新增「已完成/未激活不调用 /status」「/status 失败不阻塞进入」等用例。
  - `packages/web-app/components/setup/DesktopSetupWizard.tsx` + `desktop-setup.css`：四步生产界面（无原型演示场景切换）；检测动画、主推 Pi 卡片、复制 tabs（发给 Claude Code / 发给 Pi / 完整 YAML 样例）、可选输入实时更新文案、复制反馈、重新检测、打开文件位置（`octopusDesktop.revealPath`）、手动编辑跳 `/system/models`（记 skipped）。
  - `packages/web-app/components/setup/setup-prompts.ts`：纯函数生成完整 `models.yaml` 样例（含 `moa`、无 `cost`）与 prompt。
  - `packages/web-app/lib/setup-api.ts`：`/api/setup/*` 客户端。
  - `packages/web-app/components/system/model-config-page.tsx`：工具栏新增「启动向导」按钮（`POST /api/setup/reset`，桌面端回到 `/` 自动弹出）。
- **测试**：
  - `packages/server/src/services/__tests__/setup-detection.test.ts`（14 项）+ `packages/server/src/routes/__tests__/setup-routes.test.ts`（7 项）。
  - `packages/web-app/components/setup/__tests__/{setup-prompts.test.ts,DesktopSetupWizard.test.tsx,DesktopSetupGate.test.tsx}` + `components/providers/__tests__/app-shell.test.tsx`（17 项，含 Gate 的 state-first 用例）。
  - 真机 Playwright E2E（`OCTOPUS_DESKTOP_SETUP=1` + 隔离 `OCTOPUS_SETUP_HOME`）：新机 → 主推 Pi → 复制含 MoA 样例 → 写 `models.yaml` → 重新检测 ready → 完成 → 写 `desktop-setup.json` + localStorage provider=pi → 刷新不再弹 → `/system/models`「启动向导」可重开；console errors = 0。

## 10. 测试与验收标准

### 10.1 单测 / 接口

- Claude：env key / `~/.claude/settings.json` env / `~/.claude.json` 登录态 / 无凭据 + 无 CLI / 仅有 CLI 无凭据 → 状态和 `source` 正确；响应 JSON 不含 key 值。
- Pi：无文件 → `not_configured`；合法 `custom_providers` + env 存在 → `ready`；合法配置 + env 缺失 → `needs_env` + 变量名；非法 YAML / schema 失败 → `invalid`；只有 `~/.pi/agent` → 不判定 ready。
- 推荐规则：任意组合下 `recommended` 均为 `pi`；Claude ready 只作为可选项。
- 样例校验：§7.2 的完整 YAML 样例能被 `ModelAliasConfigSchema` 通过（含 `moa`），且不包含 `cost` 字段。
- 落盘：`complete` 写文件、幂等；`reset` 清除；`skipped` 后被 gate 识别。
- 所有测试 fixture 使用临时 HOME，不读真实 `~/.claude` / `~/.octopus`。

### 10.2 前端 / E2E 验收

1. 新环境（无 Claude、无 Pi）：进入向导 → 自动扫描 → 主推 Pi → Step 3 展示含完整 `models.yaml` 样例（含 MoA）的复制文案 → 复制成功提示 → 「我配好了，重新检测」在模拟环境下变 ready → 完成。
2. Claude 已就绪、Pi 未配置：Step 1 显示 Claude「已自动检测」+ Pi「主推」；默认仍选 Pi，Step 3 给 Pi 配置文案；用户可改选 Claude 直接完成。
3. Pi 已就绪：推荐 Pi；选择 Pi 后可直接完成。
4. Claude + Pi 都可用：默认仍为 Pi（主推），可一键切 Claude。
5. Pi 缺 env：显示缺失变量名、重启提示；仍可复制修复文案。
6. 跳过：写入 skipped；刷新不自动弹出；设置里可重开。
7. 无控制台报错、无横向溢出（1440×900 / 1024×768 / 760 宽）。
8. 原型 HTML 验证：Playwright 走通上述交互（含默认 Pi、Claude 场景仍选 Pi、完整样例含 moa、表单联动文案、tabs、复制按钮、重新检测、完成遮罩、窄屏无溢出，console errors = 0）。

### 10.3 手工真机验收（实现后）

- Windows 新用户配置（无 `~/.claude`）→ 按复制文案让 coding agent 配好 `~/.octopus/models.yaml` + 环境变量 → **重启 Octopus** → 重新检测通过 → 对话选 Pi 模型可正常发消息。
- 现有开发机（Claude 已登录 + Pi models.yaml）→ 自动检测 Claude 为 ready。
- macOS：验证 `_API_KEY` 白名单变量能通过登录 shell 进入 sidecar；不匹配的变量给出提示。

## 11. 待确认问题（需要麻子哥拍板）

### 11.1 已确认

| # | 决定 | 状态 |
|---|---|---|
| Q1 | Claude 自动检测以「本机 Claude 登录态 / 凭据可用」为准，不强制 PATH 有 `claude` CLI；CLI 仅作辅助显示 | ✅ 已确认（2026-12-16） |
| Q2 | Pi 配置 = `~/.octopus/models.yaml` + `env_key` 环境变量；复制文案必须内嵌**完整 `models.yaml` 完成样例（含 MoA）**；样例 / prompt **不写 `cost`**（计价在设置里） | ✅ 已确认（2026-12-16 / 2026-12-17） |
| Q3 | v1 只生成可复制信息与样例；由用户自己的 coding agent 去收集/确认信息并写文件；向导不直接收 Key、不代写 | ✅ 已确认 |
| Q4 | 本轮选 **A**：先做现有 zip 桌面端内嵌首次启动向导；NSIS / dmg 系统安装包另列后续任务 | ✅ 已确认（2026-12-17） |
| Q5 | **强烈推荐 Pi、主推 Pi**：无论 Claude 是否可用，`recommended` 恒为 Pi、默认选中 Pi；Claude 作为自动检测到的备选 | ✅ 已确认（已更新原型 / 本文档） |
| Q6 | v1 不在向导里直接粘贴 / 保存 API Key；沿用环境变量，由用户自己的 coding agent 收集并写入（与 Q3 一致） | ✅ 按 Q3 口径落文档；如另有需要再调整 |
| Q7 | v1 只支持 **Pi（主推）+ Claude（备选）**；Codex / Gemini 等没有 SDK，暂不考虑 | ✅ 已确认（2026-12-17） |

### 11.2 待确认

目前无阻塞项；如对原型视觉、文案或实现顺序有调整，随时提出。

### 11.3 Q4 解释：现有 zip 桌面端 vs 系统安装包（已选 A）

- **现状**：`pnpm desktop:pack` / CI 产出的是解压即用的 zip（`win-unpacked`）。别人拿到后需要**解压 → 双击 `Octopus.exe`**，没有「下一步 → 选择安装目录 → 创建开始菜单/桌面快捷方式 → 控制面板卸载」。
- **系统安装包**：Windows 上是一个 `.exe` 安装向导（electron-builder 用 NSIS 等），macOS 上是 `.dmg` / `.pkg`；用户双击安装包走安装流程。需要改 `electron-builder.yml` 的 target、CI artifact、并通常需要代码签名 / 公证（否则 SmartScreen / Gatekeeper 会拦）。
- **两个选项**：
  - **A（✅ 2026-12-17 已选）**：这一轮只做「现有 zip 桌面端内嵌首次启动向导」。用户解压后第一次打开 Octopus 就看到向导；改动集中在 app 内，不引入签名/安装器风险。
  - **B**：这一轮同时把打包改成生成系统安装包（NSIS / dmg + 签名 / 公证 + CI 出安装程序 artifacts）。工作量和风险更大，建议单列任务。
- 无论 A 还是 B，**向导本身都长一样**（应用内首次启动向导），不受影响。

## 12. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| Claude 登录态过期但文件存在 → 误判 ready | 用户进入后调用失败 | 检测只作为引导；对话侧保留真实错误提示；提供重新检测 / 备用配置路径 |
| 用户新设环境变量，sidecar 未重启读不到 | 反复显示 `needs_env` | UI 明确「设置后重启 Octopus」；检测提示变量名；文档/复制文案都写明 |
| macOS GUI 不继承 shell 非白名单变量 | 配了 key 仍无法识别 | 文案建议 `*_API_KEY` 命名；检测对未设置变量给出指引；必要时报错提示 |
| 复制文案含用户误粘的密钥 | 密钥进入剪贴板/对话 | 占位字段只接受网关/模型/变量名，不接受 Key；提示不在文本中填 Key；默认不含密钥 |
| YAML 结构复杂 / 用户已有配置 | 覆盖风险 | 复制文案要求先备份、保留已有内容、校验后保存；提供手动 `/system/models` 编辑入口 |
| 用户把 Pi 配置写到 `~/.pi/agent` | Octopus 仍不可用 | 文案和 UI 明确 Octopus 读 `~/.octopus/models.yaml`；`~/.pi/agent` 仅作提示 |
| 首次向导阻塞冷启动 | 启动体验差 | 仅主界面加载后触发，接口超时兜底 + 「稍后配置」 |
| `completed` 后用户换机器 / 新环境 | 不弹向导但未配置 | 设置入口可重开；检测到首选 agent 不可用时可在对话/设置提示（后续增强） |

## 13. 原型自检记录

- 文件：`docs/cabin-design/desktop-setup-v1.html`
- 自检（Playwright，1440×900 / 1024×768 / 760×900）：
  - 2026-12-16 更新：主推 Pi —— 所有场景默认选中 Pi、Pi 卡常驻「主推」角标；即使场景 `claude` / `both`，默认仍选 Pi，可点选 Claude 作为备选；
  - 2026-12-17 更新：样例 / prompt 去掉 `cost` 字段（计价走设置）；样例仍通过 `ModelAliasConfigSchema` 校验；
  - Step 3 复制文案内嵌完整 `models.yaml` 样例（含 `custom_providers`、`providers.pi`、`providers.claude`、`moa.models`、`moa.presets`）；「完整 YAML 样例」tab 与表单输入实时联动；
  - 场景 `no-claude` 显示主推 Pi 的推荐文案；可选字段实时更新；复制按钮给出「✓ 已复制」；「我配好了，重新检测」切到 Pi ready；Step 4 正常；「进入 Octopus」显示结束遮罩；
  - 窄屏 760px 横向溢出 `0`；全流程 console errors `[]`；
  - 所有步骤在 1440×900 与 1024×768 下向导窗不溢出、底栏按钮不被裁切。
