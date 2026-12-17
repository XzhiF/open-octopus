# 44 · 模型默认解析与调用时传参（TurnModelContext）

> 2026-12-17 · 麻子哥口径：
> 1. **模型不落库**（`sessions` 不加 `model` 列），用户会频繁切模型，需要的是当前状态；
> 2. **用到时传入**：当前 chat 这一轮的 provider / model / effort / maxContext 在调用时
>    传给新建的 task / 委派 / 会话 / 新舱 init；
> 3. **不知道模型选择时**：`models.yaml` 增强 `default_model`；没有配就采用 Agent 配置
>    （`~/.octopus/agent/config.yaml` 的 `model`）；再没有才回落到既有 `default` tier。

## 1. 默认模型解析优先级

按顺序（`@octopus/shared` 的 `resolveDefaultModelFromConfig` + `loadAgentDefaultModel`）：

1. **调用方显式传入的 model**（当前 chat 的 Composer 选择 / 请求 body.model）；
2. `~/.octopus/models.yaml` 的 `default_model`（可选增强，新增 schema 字段）：
   - 字符串：`pi/gzmiyuan/deepseek-v4-flash`、`claude/sonnet`、`pro` 等；
   - 或按 provider 映射：`{ claude: sonnet, pi: gzmiyuan/deepseek-v4-flash }`；
   - 带 engine 前缀且与当前 provider 不一致时：只有前缀后是已知 tier alias 才采用
     （如 `pi/pro-max` 落到 claude 会话 → `opus`），否则跳过，避免把另一引擎的模型 id 传错引擎；
3. **Agent 配置默认模型**：`~/.octopus/agent/config.yaml` 的 `model`（如本机 `pi/pro-max`）；
   `OCTOPUS_HOME` 显式设置时只看它，否则首个真实存在的家目录；
4. 既有 `models.yaml` 的 `default` tier（默认 `pro` → 当前 provider 的映射）；
5. Provider 内部最终兜底（Claude → `sonnet`；Pi → 无）。

Claude 仍按 `maxContext` 拼 `[1m]` 变体；Pi 不拼（窗口由模型自身配置决定）。

## 2. 调用时传参（不落库）

请求级上下文类型：`packages/server/src/services/agent/turn-model.ts`

```ts
interface TurnModelContext {
  provider?: 'claude' | 'pi'
  model?: string
  effort?: string | number
  maxContext?: string
}
```

传递链：

- **前端 UI**
  - 新建对话 / 新建开发任务（`ChatPane`）：创建 session 带当前 `provider`；首条消息固定带上
    `provider + model + effort + maxContext`（避免会话切换瞬间 provider/模型错位）。
  - 新建作战舱（`CabinCreateHero`）：`initCabin(id, { provider, model, effort, maxContext })`
    → `POST /api/cabins/:id/init` → `CabinService.init` → `CabinInitService.runGate`
    → 门禁 7 的 `runOrchestratorTurn` self-POST `/chat` body 带上下文。
- **汐音工具**（`chat-routes` 在 `createCabinToolServer` 注入当前轮上下文）
  - `cabin_dispatch_task` → `comm.dispatch(..., modelContext)`：新建作者会话带 `provider`，
    首次 wake 的 `/chat` body 带 model/effort/maxContext；
  - `cabin_delegate_task` / `cabin_open_session` 同上（新会话出生带 provider，首轮 wake 带模型）；
  - `cabin_send_to_session` / `cabin_note_job(notify)` / `cabin_resume_job` /
    `cabin_relay_decision` → 内部 wake / postTurn body 带模型上下文。
- **已有会话用户消息**：前端本来每轮就带当前 Composer 模型（无需改动）。
- **没有 call-site 上下文的服务器事件唤醒**（任务事件桥、watchdog 兜底等）：
  不落库；走 §1 的默认解析链（请求 model 缺省 → models.yaml default_model → Agent model → default tier）。

## 3. 涉及文件

- `packages/shared/src/config/model-alias.ts`：`default_model` schema、`resolveConfiguredModelRef`、
  `resolveDefaultModelFromConfig`、`loadAgentDefaultModel`；`packages/shared/src/index.ts` 导出。
- `packages/server/src/routes/agent/composer-options.ts`：`resolveChatModel(..., provider)` 接入默认链。
- `packages/server/src/routes/agent/chat-routes.ts`：Claude/Pi 统一按 provider 解析；注入
  `TurnModelContext` 给汐音工具；引擎交接后重新解析。
- `packages/server/src/routes/clone/index.ts`：clone 路由 body model → clone config model → 默认链。
- `packages/providers/src/{claude,pi}/provider.ts`：无 model 时使用默认链，不再硬编码 sonnet / undefined。
- `packages/server/src/services/agent/turn-model.ts`：请求级上下文类型与 body 展开。
- `packages/server/src/services/cabin/{cabin-comm-service,cabin-delegation-service,cabin-decision-service,cabin-init-service,cabin-service}.ts`
- `packages/server/src/services/chat/cabin-tools.ts`
- `packages/server/src/routes/cabins.ts`
- `packages/web-app/components/agent/chat/ChatPane.tsx`
- `packages/web-app/components/cabin/CabinCreateHero.tsx`
- `packages/web-app/lib/cabin-api.ts`
- 模板：`packages/core-pack/config/models.yaml.tpl`、`packages/server/src/routes/system.ts` DEFAULT_TEMPLATE、
  `packages/web-app/components/setup/setup-prompts.ts`（注释示例）。

## 4. 测试与验证

- `packages/shared/src/__tests__/model-alias.test.ts`：`default_model` 字符串/映射、优先级、engine 前缀错配。
- `packages/server/src/__tests__/composer-options.test.ts`：models.yaml default_model > Agent 配置 >
  default tier；Pi 不拼 `[1m]`。
- `packages/server/src/services/cabin/__tests__/cabin-comm-service.test.ts`：dispatch 传 modelContext
  → createSession provider + 首次 wake body。
- `packages/server/src/services/cabin/__tests__/cabin-init-service.test.ts`：gate 7 收到 modelContext。
- `packages/web-app/components/cabin/__tests__/CabinCreateHero.test.tsx`：init 调用带模型上下文。
- `packages/providers/src/__tests__/pi/provider.test.ts`：懒缓存 + 缺模型重读仍通过。

## 5. 仍待后续

- 任务真正执行的 phase workflow（`matt-spec-dev` 等顶层 `engine/model`）是否也跟随当前 chat 模型；
  以及 Agent 配置的默认模型如何和运行时绑定（麻子哥说后面再看）。
- MoA 保持独立模型配置，不受本改动影响。
