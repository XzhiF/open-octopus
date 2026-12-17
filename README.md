# Open Octopus

[English](README_EN.md) | **中文**

> 本地优先的 AI 开发平台：作战舱管住多会话与任务，工作流引擎在背后执行，手机在外面随时推进。

把需求说出来，它自己谈规格、拆阶段、派活、跑测试、留证据；到了该你拍板的时候才来找你。
人只出现在三处：**入列、验收、归档**。

## 先看一眼

<img src="docs/imgs/cockpit-crew-split.webp" alt="全域指挥舱 · 分屏三格：汐音 / 青柠 / 紫苑 各自守一格，每位船员单独跟进一条会话" />

<p align="center">
  <img src="docs/imgs/crew-xiyin.webp" width="230" alt="全舱 · 左舷汐音：主通讯台上她守着你，模型 / ctx / tok 就在她头顶那一行" />
  <img src="docs/imgs/crew-qingning.webp" width="230" alt="全舱 · 左舷青柠：激活第 1 扇浮窗，她换上来跟进那条会话" />
  <img src="docs/imgs/crew-ziyuan.webp" width="230" alt="全舱 · 左舷紫苑：激活第 2 扇浮窗，她接手第三路" />
</p>

三位船员按**激活的窗口**轮值站左舷：主通讯台是汐音，第 1 扇浮窗是青柠，第 2 扇是紫苑 ——
你切到哪条会话，左边就是谁在看着它。进分屏时三人各守一格，谁都不缺席。

<p align="center">
  <img src="docs/imgs/mobile-devices.webp" width="230" alt="手机 · 终端列表：一台 Tailnet 设备，运行中" />
  <img src="docs/imgs/mobile-cabins.webp" width="230" alt="手机 · 舱列表：每个舱带着待你定的条数" />
  <img src="docs/imgs/mobile-cabin.webp" width="230" alt="手机 · 舱内 chat：同一份 TUI 转录，带模型 / ctx / tok 遥测" />
</p>

## 作战舱（核心）

**一个目录一个舱**，长期存活。舱里只有三样东西：**任务**、**会话**、**待你决定**。

- **编队** —— 舱里所有会话与任务的汇总；点任意一条回主对话接着说话，不用另开界面找。
- **要我处理** —— 待你定 / 待放行 / 待验收 / 受阻 / 待裁决，统一收口在一个列表里，原地选、填、提交。
- **两种壳** —— 经典作战舱（左编队 / 中主对话 / 右待办）与全域指挥舱（所有舱汇总成一支编队）。

Agent 需要你回答时，问题直接出现在对话里——选完就地提交：

<img src="docs/imgs/ask-card.webp" alt="经典作战舱 · AI 提问卡：选项就地提交" />

## 任务：一个任务的一生

```text
你说需求
   ↓
task-author 分身和你谈规格
   目标 / 验收标准 / phase 拆分 / 绑定工作流
   ↓                      ← 人拍板：入列
逐 phase 执行
   每个 phase 一轮 · 独立 worktree + 分支 · 跑测试 · 落 diff / 报告 / 证据
   ↓
待验收
   人看 1–3 条验收场景 + 机器证据，不读红绿灯流水账
   ↓                      ← 人拍板：通过
待归档
   PR / 合并 + 知识沉淀
   ↓                      ← 人说：归档
完成
```

启动、重试、守护交给平台与 Agent；失败不是「红死」状态，而是回到「待处理」，可以暂停、接管、重跑。

| 状态 | 含义 |
|---|---|
| 草稿 | 还在和作者谈规格 |
| 待执行 | 已入列，等待触发 |
| 执行中 | 某个 phase 的某一轮在跑（可暂停） |
| 待验收 | 本轮到达终态，等人看证据 |
| 待归档 | 已验收，等人说「归档」 |
| 完成 | 归档结束（失败 / 中止也归入此列） |

## 工作流引擎（内部执行）

工作流不面向用户，而是藏在任务背后——每个 phase 通过 `workflow_ref` 绑定一条工作流：

- **11 种执行器**：bash / python / agent / condition / approval / loop / swarm / interaction /
  sub_workflow / dynamic_sub_workflow / octopus_agent
- **Swarm 5 模式**：review / debate / dispatch / swarm / moa
- **变量池**：`$vars.xxx` · `$node-id.output.xxx` · `$last_output` · `$iteration`
- **执行保障**：DAG 自动并行 · 检查点恢复 · Token / 成本预算 · 生命周期钩子 · Harness 安全守护

## 手机端：远程操控

桌面是主机，手机是遥控器：同一套舱、同一份对话，人在外面也能回一句、做一个决定。

- **连得上** —— 手机经 Tailscale 访问你这台电脑，用一次性 6 位配对码换一条长期设备令牌；
  令牌只存在手机的系统安全存储里，服务端只留 sha256。
- **没开机也能进** —— 装了「远程拉起」后，电脑上 Octopus 没开时手机显示「在线 · 未启动」，
  点「启动」最多 90 秒进舱（那把小钥匙只能跑 `status` / `start`，开不了别的）。
- **舱内是同一份 chat** —— 待你定、引用回复、运行态、模型 / ctx / tok 遥测，与桌面一致。
- **后台看得见、不耽误说话** —— agent 在后台跑命令或派子代理时，工作行变琥珀「后台运行中 · 可直接说」，
  输入不锁；顶栏 `▣` 打开活动抽屉，看后台作业 / 子代理 / 实时日志，也能单条停掉。

手机添加设备时，先在电脑上「设置 → 手机配对」生成配对码：

<img src="docs/imgs/mobile-pairing.webp" alt="电脑 · 设置 → 手机配对：配对码、远程拉起、已配对设备" />

手机端在 `packages/mobile`（Flutter · Android，最低 Android 7.0 / API 24），出包：

```bash
cd packages/mobile
flutter build apk --release --split-per-abi
```

## 桌面：对话 + 9 个应用

对话是桌面底层，应用以浮动窗口打开：今日 · 任务看板 · Agent · 分身 · 知识中心 · 资源 ·
系统调度 · 系统管理 · 设置。窗口几何、顺序、最小化状态会持久化，深链直接打开归属窗口。

## 资产

- **分身** —— 有长期记忆与专属 worktree 的角色（task-author / workflow-author / archive …）
- **技能** —— core-pack 内置 + 资源库安装，按任务装载
- **知识 wiki** —— `~/.octopus/knowledge/wiki` 的编译型知识库：执行前查，归档后写
- **资源** —— Skill / Agent / Workflow 的统一安装与版本管理

## 技术栈

TypeScript 5.9 · Node.js · pnpm workspaces · Hono 4（REST + SSE + WebSocket）·
Vite 8 + React 19 + React Router 7 · Electron 38 · better-sqlite3 · Monaco · XYFlow ·
Yjs · Zod · Vitest + Playwright · Flutter 3.50（Android 手机端）

## 快速开始

环境：Node.js ≥ 20 · pnpm ≥ 9 · Git；执行任务时需要 Claude Code 或 Pi。

```bash
git clone git@github.com:XzhiF/open-octopus.git
cd open-octopus
pnpm install
pnpm build
pnpm dev            # UI http://localhost:3000 · API http://localhost:3001
```

桌面壳与生产模式：

```bash
pnpm desktop:dev    # Electron 桌面壳（需先 pnpm dev）
pnpm desktop:pack   # 打包 macOS arm64（未签名）
pnpm prod           # 构建产物同源托管，端口 3000
pnpm dev --isolated # worktree 隔离模式（独立端口 + 独立数据库）
pnpm dev --port 3101,3100   # 指定 web / server 端口
pnpm port           # 查看当前端口分配
```

发版走 GitHub Actions：推送 `v*` tag（或 Actions → **Release** → Run workflow）会出三端安装包，
挂进 GitHub Release：

```bash
git tag v1.0.0 && git push https://github.com/XzhiF/open-octopus.git v1.0.0
```

资产：`Octopus-<ver>-windows-x64.zip`、`Octopus-<ver>-macos-arm64.zip`、
`Octopus-<ver>-android-<abi>.apk`（三个 ABI，release 签名，密钥在 repo Secrets）和 `SHA256SUMS.txt`。
只想看中间产物可单跑 **Package Desktop** / **Package Android APK**，产物在同一次运行的 Artifacts 里
（14 天过期）。macOS 包未签名：首次打开右键 → 打开，或 `xattr -dr com.apple.quarantine Octopus.app`；
Windows 包未签名，SmartScreen 提示时选「更多信息 → 仍要运行」。

## 项目结构

```text
octopus/
├── packages/
│   ├── shared/     ← Zod 协议 · 任务 / 舱 / 工作流 Schema · VarPool
│   ├── providers/  ← Claude SDK + Pi SDK · Token / 成本追踪
│   ├── engine/     ← 工作流引擎 · 11 执行器 · Swarm · 模拟器
│   ├── server/     ← Hono API · SSE / WS · 任务 / 舱 / 知识 / 调度服务
│   ├── web-app/    ← React SPA · 对话桌面 + 作战舱 + 指挥舱
│   ├── desktop/    ← Electron 宿主 + Node sidecar
│   ├── mobile/     ← Flutter 手机端 · 设备 / 舱 / chat 内场
│   └── core-pack/  ← skills / agents / clones / workflows 模板
├── scripts/        ← dev / prod / 端口分配
└── docs/           ← 设计稿 · 原型 · 研究报告
```

## 致谢

Octopus 借鉴了这些优秀项目的思路：

- **[Archon](https://github.com/coleam00/Archon)** — 工作流编排的起点。
- **[superpowers-zh](https://github.com/jnMetaCode/superpowers-zh)** — 中文技能框架。
- **[agency-agents-zh](https://github.com/jnMetaCode/agency-agents-zh)** — 中文角色库。
- **[Matt Pocock's skills](https://github.com/mattpocock/skills)** — 从需求澄清到交付的工程流程。

## 许可证

MIT License — 详见 [LICENSE](LICENSE)。
