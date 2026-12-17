# 45 · Agent 配置 model：初始化选对 + 缺失自愈（纯 Pi 优先）

> 2026-12-17 · 麻子哥确认 A 方案：
> - Agent 配置 `model` **优先存 `engine/<tier alias>`**（如 `pi/pro-max`），同时放宽 schema，
>   也接受 `pi/gzmiyuan/deepseek-v4-flash` 这种完整引用（找不到 alias 时展示/保存真实模型）；
> - 初始化时不再写死 Claude 的 `opus[1m]`；原文件缺失/非法时在调用点自动补一个可用默认值，
>   **已有合法值绝不覆盖**，以支持纯 Pi（无 Claude）环境。

## 1. 存储形态与校验

`packages/server/src/services/agent/config-schema.ts`

- `model` 允许空字符串（未配置），不再用 `.default('pro-max')` 掩盖缺失；
- `isValidModel` 接受：
  - 旧裸模型标识（`ALLOWED_MODELS`：`pro-max/pro/se` + 旧 claude 完整 id）；
  - `engine/alias`（`claude/pro`、`pi/pro-max`）；
  - **多段完整引用** `engine/provider/model`（`pi/gzmiyuan/deepseek-v4-flash`，
    含模型 id 自带斜杠的 `ZHIPU/GLM-5.3-Flash`）；
- 旧版 `opus[1m]` 仍视为非法（会被自愈替换）。

## 2. 默认 model 解析（`resolveAgentModelRef`）

`packages/shared/src/config/model-alias.ts`

```ts
resolveAgentModelRef(config, {
  piConfigured, claudeConfigured, preferredProvider?
})
```

- 候选 provider 只取当前**已配置**的引擎；未显式指定时 **Pi 优先**（纯 Pi 不会落到 Claude）；
- 优先级：
  1. `models.yaml` 的 `default_model`（字符串或按 provider 映射）
  2. 既有 `default` tier
- 返回值把解析到的真实模型反查成 `engine/alias`：
  - 如本地 `default_model: pi/gzmiyuan/deepseek-v4-flash`，而 `providers.pi.pro-max`
    也指向它 → 返回 `pi/pro-max`；
  - 找不到 alias 时返回完整引用 `engine/provider/model`。
- 两个引擎都未配置 → 返回 `undefined`（不写假值）。

`packages/server/src/services/agent/default-model.ts`

- `detectConfiguredProviders()`：复用 setup detection（`hasCli: false`，不 spawn CLI）：
  - Pi：`ready` 或 `needs_env` 都算「已配置」（models.yaml 有可解析 Pi 模型；
    env_key 尚未设置时也不回落 Claude）；
  - Claude：`ready`（登录态 / API Key）。
- `resolveAgentDefaultModel({ preferredProvider?, ...})`：组合上面两步。

## 3. 触发时机（初始化 + 调用时缺失自愈）

1. **首次初始化**：`InitService.initAgent()` 新建 `~/.octopus/agent/config.yaml` 时，
   用 `resolveAgentDefaultModel()` 写入默认 model（优先 `pi/pro-max`）；
   若当前没有任何已配置引擎则不写 `model` 字段。去掉硬编码 `opus[1m]`。
2. **服务启动**：`index.ts` 在 `initAgent()` 之后调用 `ConfigManager.ensureModel('default')`
   （修复旧文件缺失 model / 旧 `opus[1m]` 的机器）。
3. **读取 Agent 配置**：`GET /api/agent/config` 先 `ensureModel(org)` 再返回。
4. **首次启动向导完成**：`POST /api/setup/complete` 写入 `preferredAgent` 后调用
   `ensureModel('', { preferredProvider })`（向导刚配好 models.yaml 时立即补齐）。

`ConfigManager.ensureModel(org, opts?)` 规则：

- 读取原始 YAML；`model` 缺失、空串、或 `isValidModel` 不通过才考虑补值；
- 已有合法值 → 直接返回 `false`，不改文件；
- 解析不到默认值 → 不改文件；
- 只替换/追加顶层 `model:` 一行（保留其余字段与注释），原子写（tmp + rename）；
- 写后清空 ConfigManager 缓存（config.yaml 为所有 org 共用的同一份文件）；
- 损坏 YAML 不强行覆盖，保留现场。

## 4. 前后端配套

- `ConfigPane`（`packages/web-app/components/agent/config/ConfigPane.tsx`）：
  - `agent-model-catalog.ts` 解析 models.yaml：选项以 `engine/alias` 为主；
    若当前值 / `default_model` 是完整引用且有对应 alias，则归一化为 alias 展示并保存；
    找不到 alias 时展示/保存真实引用；
  - 去掉 `claude/pro` 兜底；空值显示「未配置模型」。
- `actuator/config-resolver.ts`：去掉 `claude-sonnet-4-20250514` 兜底，未配置时返回空串。

## 5. 测试

- `packages/shared/src/__tests__/model-alias.test.ts`：`resolveAgentModelRef` 别名优先 /
  provider 映射 / preferredProvider / 未配置返回 undefined / 无 alias 保留完整引用。
- `packages/server/src/services/agent/__tests__/default-model.test.ts`：默认解析 + 纯 Pi 检测。
- `packages/server/src/services/agent/__tests__/config-manager.test.ts`：schema 放宽；
  `ensureModel` 补缺失、修 `opus[1m]`、不覆盖合法值、损坏 YAML 不碰。
- `packages/server/src/services/agent/__tests__/init-service.test.ts`：新建 config 写 `pi/pro-max`；
  无可用引擎不写 model。
- `packages/server/src/routes/__tests__/setup-routes.test.ts`：向导完成补齐 agent config model（纯 Pi）。
- `packages/web-app/lib/agent/__tests__/agent-model-catalog.test.ts`：选项 / alias 归一化。

## 6. 仍未绑定

- 任务执行的 phase workflow（`matt-spec-dev` 等顶层 `engine/model`）是否跟随当前 chat 模型；
- Agent 配置 model 在运行时还有哪些入口应该绑定（本轮只完成默认值初始化与自愈）。
