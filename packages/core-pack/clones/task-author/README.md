# task-author clone assets（fork — 故意不同步上游）

这个目录是 **task-author 分身的专属资产源**，由 `CloneInitService` seed 到
`~/.octopus/agent/built-in/task-author/`（`persona.md` + `skills/`）。

## 为什么是 fork 而不是引用共用源

这些技能原本从仓库 `.claude/skills/` 拷贝——那是**开发会话**的技能树，面向的是
「澄清需求 → 直接开发 → 交付」的一条龙流程。task-author 只做前半段：**产规格、
不执行**。两者需要的技能是有实质差异的，共享一份就会让 task-author 会话加载到
「Next Steps：跑执行侧流水线」这类出口。

本目录的 6 个技能相对 `.claude/skills/` 同名技能**有意分叉**，主要差异：

| 技能 | 改动 |
|------|------|
| `author-verified-requirement` | 删 `Execution Decisions Gate` 三问（只保留 Story Walk-Through，且默认跳过）；删下游产物表；`Next Steps` 改为「交还用户等 [入队]」并**明文禁止**提议执行流水线；**精简为 ≤6 轮澄清（简单 0–2 轮直接出稿）**，取消对抗式盘问与反复确认；有 UI 时强制产自包含静态 HTML 原型并让 spec 关联；frontmatter description 去掉 execution-options 措辞 |
| `author-verified-tickets` | 删对执行侧流水线与单票实现者的引用；验证类型阶梯原样保留（现折叠进 ③「端到端走查的唯一归属」）；**走查票改为进 DAG 作为末节点执行**（不再有独立 e2e-verify），有 UI 时补「对照 prototype.html 验高保真」步骤；补票面精准纪律 |
| `author-verified-spec` | 删 `matt-sql-executor` 技能名引用；新增 `## Design Specs / Prototype` 节（有 UI 时必须链接静态原型 + 保真度/状态清单）；补精准写作纪律与 runbook 引用 |
| `domain-modeling` / `grilling` / `wayfinder` | **无改动**（本就零执行耦合，原样拷贝） |

**命名**：真正分叉的三个技能冠 `author-` 前缀（原名 `matt-verified-*`），与
`.claude/skills/` 里的上游技能**刻意不同名**——SDK 按 frontmatter `name` 发现技能，
同名会让分身会话加载到哪一份变成歧义。三个零改动拷贝保留原名：内容一致时同名无害。

## ⚠️ 上游更新不会自动流入

这是**刻意的**——不要把本目录改回软链或同步。`.claude/skills/` 里同名技能的更新
**不会**传播到这里；反过来这里也不会影响 `.claude/skills/`。

判断某处改动该落哪边：

- 是**作者视角**的纪律（怎么写 spec/票、怎么拆 phase、出口是什么）→ 改**这里**
- 是**执行视角**的纪律（怎么实现、怎么跑测试、怎么交付）→ 改 `.claude/skills/`

两边都需要的（如「末张验收票」契约）→ 两边都改，并在 commit message 里点明。

## seed 与刷新

`CloneInitService.seedTaskAuthorAssets()` 按 `.seed-manifest.json` 逐文件 sha256
比对：与 manifest 记录一致的 → 用本目录覆盖（升级生效）；被用户手改过的 → 保留并
warn；manifest 缺失（老安装首次迁移）→ 备份现有 `persona.md` + `skills/` 到
`seed.bak-<ts>/` 后全量接管。**孤儿清理**：本目录里删掉/改名的技能，其已安装的
旧副本若在 seed 之后未被手改 → 下次启动自动删除（连带剪空目录），确保退役的旧名
不再被 SDK 发现；手改过的旧副本属于用户，保留并 warn。详见
`packages/server/src/services/agent/clone-init-service.ts`。

**手改 clone 里的技能前请注意**：改了就会被记为用户修改，此后上游更新不再覆盖它
（这是保护，不是 bug）。想重新接收更新，删掉该文件让 seed 重新写入。

## persona.md 与 builtin-clones.ts 的一致性

`persona.md` 必须与 `packages/server/src/services/agent/builtin-clones.ts` 的
`TASK_AUTHOR_PERSONA` **逐字一致**——前者是权威（`loadPersona()` 优先读文件），
后者是文件缺失时的 fallback。有测试钉死这条；改动其一必须同步另一个。