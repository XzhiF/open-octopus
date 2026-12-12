# Octopus — AI 开发平台

> TypeScript monorepo · 对话桌面 + 作战舱 + 多阶段任务 · v1.0.0
> https://github.com/XzhiF/open-octopus

## 产品形态（先读这一节）

Octopus 已经不是「工作流编辑器」。当前产品：

- **对话桌面** —— 对话是底层；9 个应用以单实例浮动窗口打开（`lib/desktop-windows.tsx`）。
- **作战舱 (Cabin)** —— 一个目录一个舱，长期存活。舱内只有三样：任务、会话、待你决定。
- **任务 (Task)** —— 唯一的工作单位。v4 是多 phase 制：谈规格 → 逐 phase 执行 → 逐轮验收 → 归档。
- **工作流是内部执行引擎**，不是用户主界面。每个 phase 通过 `workflow_ref` 绑定一条工作流；
  用户不手写 YAML，也不以工作流为入口看系统。

代码改动前先判断它属于哪一层：桌面壳 / 舱 / 任务域 / 引擎。不要把引擎能力重新抬成产品入口。

## 源码结构

```
octopus/
├── packages/
│   ├── shared/     ← @octopus/shared (Zod 协议 · 任务/舱/工作流 Schema · VarPool)
│   ├── providers/  ← @octopus/providers (Claude SDK + Pi SDK · token/成本追踪)
│   ├── engine/     ← @octopus/engine (工作流引擎 · 11 执行器 · Swarm · 模拟器)
│   ├── server/     ← @octopus/server (Hono REST + SSE/WS · 任务/舱/知识/调度服务)
│   ├── web-app/    ← @octopus/web-app (Vite SPA · 对话桌面 + 作战舱 + 指挥舱)
│   ├── desktop/    ← @octopus/desktop (Electron 宿主 · Node sidecar)
│   ├── mobile/     ← Flutter 手机端（Android · 设备 / 舱 / chat）
│   └── core-pack/  ← skills / agents / clones / workflows / presets
├── scripts/        ← dev.mjs · prod.mjs · branch-port.mjs
└── docs/           ← 设计稿 · 原型 · 研究报告
```

包依赖：

```
shared ← providers ← engine ← server
shared ← web-app
core-pack ← server
```

## Org 与仓库注册表（DB）

- **org** 是 `orgs` 表的一行（name / path / prefix / description / platform / groups_json /
  clone_base）；`~/.octopus/orgs/{org}/config.yaml` 只在启动时做一次性 seed，
  之后 DB 为唯一真相。API：`GET/POST /api/orgs`、`PUT /api/orgs/:name`。
- **仓库注册表** 是 `repos` 表（org / name / group_name / git_url / branch / manual_tags /
  local_path / description / knowledge_line）。旧的 `repos/manifest.{json,md}` +
  `repos/index.{json,md}` 只在首次读某个 org 时导入一次，之后不再写文件。
  Git 克隆仍在 `~/.octopus/orgs/{org}/repos/projects/<group>/<name>`。
  API：`/api/repos`；任务/工作区分辨「项目名 → 本地路径」一律走 DB（`repo-registry`）。
- **env / mcp 目录已退役**：环境与项目知识统一进知识中心 `~/.octopus/knowledge/wiki`。
  技能里不得再引用 `~/.octopus/{org}/{env,mcp}/` 或 `octopus-mcp-cli`（validator 会报）。

## Web 桌面前端

- 对话是桌面底层；9 个应用（今日 / 任务看板 / Agent / 分身 / 知识中心 / 资源 / 系统调度 /
  系统管理 / 设置）以浮动窗口打开，详情在所属窗口内钻取。
- 全局 URL = 焦点目标的完整路由；切焦点 `replace`，窗口内导航 `push`；深链打开归属窗口。
- 每个窗口 / 桌面层有独立导航作用域；全局快捷键先过 `useIsActiveRoute`，隐藏窗口由 capture 门禁兜底。
- 窗口几何 / 顺序 / 最小化持久化在 `localStorage['octopus.desktop.v1']`；窗口总览实时缩放已挂载窗口 DOM。
- 运行中 agent = `GET /api/agent/sessions/running`（服务端内存流），header 从右往左排列。
- 路由表在 `web-app/lib/routes.tsx`；应用目录在 `web-app/lib/app-catalog.tsx`。

## 舱 UI 层级与聚焦（硬约束 · 用户 2026-12-09 定）

**原则：谁最后被点击，谁就在最上层。** 改任何舱内 UI（窗户、面板、浮层、坞、分屏）都必须保证它不被破坏。

- **分两个号段，各自守序，永不混用**（`web-app/components/cabin/z-order.ts`）：
  - **窗层** `nextWinZ()`：110–155 环形递增 —— 主通讯台、独立会话窗、坞内格用它。
  - **面板层** `nextZAbove(200+)`：右栏 160 / 浮动面板 159–160 / 作战详情 200–203 / HUD 210
    这些固定层**永远在窗层之上**，treewin 一族用 `useFloatingZ`（≥202）。
  - **禁止**用 `nextZAbove` 给窗层取号：计数器一被抬到 203+，主通讯台就会永久压住所有固定面板
    （表现为「点消耗面板出不来」「点编队对话窗顶不上去」—— 2026-12-06 与 2026-12-09 两次踩到）。
- **点击即抬层**：独立窗 `onPointerDownCapture` / 主通讯台 `pointerdown` 都要 bump；
  新建窗挂载时就取号（`useState(() => nextWinZ())`），别等 focus 事件（listener 还没挂上会漏）。
- **窗口条（`.ck12-winbar`）与分屏坞是两条独立通道**：点 chip 只「放出 / 定位」那扇窗，
  **不得顺手切换分屏**；分屏只能由 WINDOWS 按钮或版式选择器改变。
- 分屏几何一律现算（`splitRects`），**绝不写回 `CockpitPopWin.rect`** —— 退出分屏即回原浮窗位置。

## 任务域（tasks）

- **状态**：`draft → ready → running → awaiting_review → awaiting_archive → archiving → done`；
  `paused` 是派生值（真相在 `executions.status`）。
- **人工闸门只有三处**：入列（draft → ready）、验收（awaiting_review）、归档（awaiting_archive → start_archive）。
  启动 / 触发可自动，不需要人工确认。
- **v4 task_spec**：`format=v4` + `phases[]`。每个 phase 含 `name` / `slug` / `specPath` /
  `workflowRef` / `inputValues` / `experts`。
- **spec 写入**：`POST /api/tasks/:id/spec-field` 逐字段写 + 乐观锁 PUT；`spec_field_update` SSE 同步面板。
- **触发**：`manual` / `once` / `cron` 是任务自己的字段，走 `/api/tasks/:id/trigger`，不经过 scheduler。
- **task home**：`~/.octopus/tasks/{id}/` —— `manifest.json` / `context.md` / `skills/` /
  `artifacts/` / `workflows/` / `.scratch/<date>/<slug>/`（spec + issues + 报告）。
- **每轮证据**：每轮落 diff / 测试 / 报告；变更窗 = commit 区间。脏树会导致空变更，收尾必须落盘。
- **验收**：两层——1–3 条人验收场景（`acceptance-plan-rN.json`）+ 机器证据表；不逐项签。
- **归档**：验收 ≠ 归档。末 phase 通过后停在 `awaiting_archive`（持久态仍是 ready），
  人说「归档」才启动 git / PR / 知识沉淀。`done` 之后不再开写。

## 作战舱与指挥舱

- 一个目录一个舱；任务 / 会话 / 执行只记单一 `cabin_id`，写一次，不跨舱引用。
- 数据表：`cabins` / `cabin_jobs` / `cabin_job_events` / `cabin_delegations`；attention 与 health
  由 `deriveCabinView` 纯派生，不落库。
- attention 的 `stage`：`answer`（待你定）/ `start`（入列 / 触发 / 恢复）/ `review`（待验收）/
  `adjudicate`（待裁决）/ `approval`（待审批）/ `blocked`（受阻）。
- 汐音 = orchestrator 的拟人面，不是独立 agent；她的发言要能回答「谁说的 / 根据什么」。
- 两种壳：`/cabin/:cabinId`（classic 作战舱）与 `/cabin/:cabinId/cockpit`（全域指挥舱），
  共享同一套任务 / 舱 API。
- chat 内容按终端 TUI 语法渲染（`❯ 你` / `✦ 汐音 + meta` / `▸ tool` / 系统行）；
  换皮肤不换内容，所有皮肤同一份消息。

## Workflow Engine（内部）

- **11 种执行器**：bash / python / agent / condition / approval / loop / swarm / interaction /
  sub_workflow / dynamic_sub_workflow / octopus_agent。
- **Swarm 5 模式**：review / debate / dispatch / swarm / moa。
- 变量：`$vars.xxx` / `$node-id.output.xxx` / `$last_output` / `$iteration`。
- 依赖自动推导为 DAG 并行；检查点恢复、Token / 成本预算、生命周期钩子、Harness 三层守护。
- YAML 来源：`core-pack/workflows/` 与 task home 的 `workflows/`。

## Workspace 隔离

| 模式 | Server | Web | DB |
|------|--------|-----|-----|
| dev（主仓库） | 3001 | 3000 | `~/.octopus/db/octopus.db` |
| dev（worktree） | 3100–3598 | +1 | `octopus-{branch}.db` |
| prod | 3000（与 dev 的 Web 同端口，不可同时开） | 3000（同源托管 SPA） | `octopus-prod.db` |

## 开发与测试

```bash
pnpm install          # 安装依赖
pnpm build            # 构建所有包 + 同步内置资源
pnpm dev              # 主仓库开发 (web:3000 server:3001)
pnpm dev --isolated   # 隔离模式
pnpm dev --port 3101,3100    # 指定端口 (web 在前, server 在后)
pnpm prod             # 生产模式（同源，直接跑仓库 dist）
pnpm desktop:dev      # Electron 桌面壳（需先 pnpm dev）
pnpm test             # Vitest
pnpm lint             # eslint（web-app）
pnpm kill:port <n>    # 杀占用端口的进程
```

- worktree 里跑测试同样先 `pnpm build`。Git Bash 陷阱见 `docs/agents/windows-bash.md`。
- 用户级运行数据都在 `~/.octopus/`（db / tasks / workspaces / knowledge / orgs）。

## 命名规范

- Skill 前缀 `octo-`；Agent 用描述性名称；包名 `@octopus/{name}`。
- 单一版本来源：root `package.json` → `shared/src/version.ts`。

## 领域知识与产物

- 任务产物：task home 下 `.scratch/<date>/<slug>/` 的 markdown（spec / issues / 报告）。
- 领域知识以 `~/.octopus/knowledge/wiki` 为准；查阅协议见 `octo-wiki` skill。
- Triage labels：needs-triage / needs-info / ready-for-agent / ready-for-human / wontfix。
- 仓库内不再维护 GLOSSARY / ADR / feature 档案。

## 汇报约定（用户偏好 · 记忆）

- **原型类 / 文档类 / 产物类输出，面向用户汇报时给「用户要打开文件的那台机器」上的绝对全路径**。
  用户会同时在 Windows 与 macOS 上开发；当前 Claude 会话可能跑在 cloud / 远程沙箱，**不要用会话所在系统去推断用户机器**。
  - Windows 例：`C:\xzf\ai\open-octopus\docs\cabin-design\cockpit-v22.html`
  - macOS 例：`/Users/xzf/Projects/ai/XzhiF/open-octopus/docs/cabin-design/cockpit-v22.html`
  - 不确定用户在哪边时：**两种路径都给**，或先问一句，不要只给一边。
- 需要打开时直接用全路径打开（浏览器 / 资源管理器），并在回复里复述该全路径。
- 此约定只约束面向用户的汇报文本；代码内部引用与 git 操作仍可用相对路径。
- 舱系原型（cockpit / cabin / classic）为暗色舰桥科幻风，沿用 `docs/cabin-design/` 既有 token 与
  立绘 `crew/`；用户级 memory 中「白色系原型」一条仅适用于 report-web 后台类方案，不适用于舱系原型。

## 推送代码：走 VPN 代理（实测 2026-12-11）

origin 是 SSH（`git@github.com:XzhiF/open-octopus.git`），但**直连 SSH 极慢**（64–123 KiB/s，
113MB 素材包要 40 分钟以上）。推代码统一走本机 VPN 的 HTTP 代理：

```bash
git -c http.proxy=http://127.0.0.1:15732 -c http.postBuffer=524288000 \
  push https://github.com/XzhiF/open-octopus.git <branch>:<branch>
```

- 实测 **185 MiB/s**（146MB 十几秒传完）。凭据在 `~/.git-credentials`（helper=store）。
- **必须给 `https://` URL，不能写 `origin`** —— `http.proxy` 只对 HTTPS 生效，SSH 不吃。
- `127.0.0.1:15721` 端口开着但**不是** HTTP 代理（当代理访问 github 返回 000），**15732** 才是。
  换端口先探：`curl -x http://127.0.0.1:<port> -s -o /dev/null -w '%{http_code}' https://github.com/`
- 大包推送用 Python `subprocess.Popen(..., creationflags=0x8|0x200)`（DETACHED_PROCESS）脱离会话，
  否则会话一关就把 push 杀掉、前功尽弃。
