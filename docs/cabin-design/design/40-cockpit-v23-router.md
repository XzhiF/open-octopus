# 40 · 主会话只创建 · 路由会话专接反馈（cockpit v23）

> 状态：**设计定稿待用户拍板**（2026-12-09）· 原型：`../cockpit-v23.html`（基于 `cockpit-v22.html`）
> 触发：全舱模式实测——主会话（汐音舰长）在干活时，任意子会话/任务的回报**立刻**灌进它，
> 上下文串了、当轮直接出错。用户要「开关 / 注册制，默认关」，并把职责拆成两个角色。
> 一句话：**新增每舱一条、置顶、分身锁定、默认不接任何注入的「路由」会话；主会话只保留创建能力，
> 一切旁路反馈的投递目标从 `main_session_id` 改成 `router_session_id`，舱级三态开关默认 `off`。**

---

## 0. 结论摘要

| 问题 | 现状根因（代码锚点） | 结论 |
|---|---|---|
| 主会话被反馈串了 | `chat-event-bridge.ts` 把「舱主会话」当唯一汇聚点：`cabinMainSession()` 查 `cabins.main_session_id`，三处消费它——`cardSessionId` 兜底、`mirrorCardToCabinMain()`（任务卡镜像）、`wakeSessionId`（**唤醒一轮**） | 新增 `cabinFeedSession(cabinId)`（= 路由会话），把这三处**入站**用途全换掉；`cabinMainSession()` 只留作身份/UI（左栏行、舱头） |
| 没有准入控制 | 投递是硬编码单点，没有开关、没有闸门 | 舱级 `inject_mode` 三态：`off`（默认，只进右栏收件箱）/ `router` / `router+echo` |
| 反馈无处可去 | 拆了主会话的接收能力后，反馈会掉地上 | 每舱一条 `session_type='router'` 的固定会话，置顶带徽标，分身锁定 `cabin-orchestrator` |
| 注册制太重 | 三位专家给了 3 张登记表（bindings / registrations / inject_routes） | **不做注册表**。投递目标由「会话种类」唯一决定（见 §4），只保留一张**日志表**（不是决策表） |

**推荐方案：B —— 硬开关 + 固定汇聚点，不引入登记表。**
理由：舱内所有旁路反馈本来就只有一个语义归属（「这条编队的进度」），按来源逐个登记是给不存在的
多对多关系建表；用户还明确说了「我会临时开一个自己的会话、用完就抛弃」——给抛弃型会话做登记，
等于给自己挖一个必须清理的垃圾表（这正是他要放到第 2 期「归档」里做的事）。

---

## 1. 现状链路（为什么一点就串）

```
doer / 任务 / 子会话
        │  task.status / report / attention
        ▼
chat-event-bridge.ts  ── cabinMainSession(cabinId) ──► cabinets.main_session_id
        │                                              （唯一汇聚点，硬编码）
        ├─ appendTaskCard(main, …)          ← 任务卡直接落进主会话转录
        ├─ mirrorCardToCabinMain(…)         ← 里程碑/验收/归档卡再镜像一份
        ├─ notifySession(main)              ← 前端未读红点
        └─ wake({sessionId: main})          ← ★ 直接开一轮 LLM，跑在正在干活的主会话上
```

四条里最致命的是 `wake`：它不是「显示一张卡」，而是**让主会话的模型再跑一轮**。
主会话正在自己的一轮里，于是「用户这轮的指令」和「别人的回报」在同一份上下文里打架——
这就是「串了」和「当轮出错」的机制级原因，不是观感问题。

另外 `mirrorCardToCabinMain` 会在主会话转录里堆出 N 条别人的状态卡（`contentPrefix: "任务动态"`），
长期看是把主会话上下文当公共邮箱用。

---

## 2. 两个角色

| | 主会话（舰长 · 汐音） | 路由会话（Router） |
|---|---|---|
| 身份证 | `sessions.id = cabins.main_session_id`，`session_type='main'` | `sessions.id = cabins.router_session_id`，`session_type='router'`（新增） |
| 位置 | 编队正常排序 | **编队最上方固定**，不可拖动、不可归档、不可删除 |
| 标识 | 行尾 `舰长 · 只创建` 灰徽标 | 行首 `⬢` + `ROUTER` 亮徽标 + 状态点 |
| 分身 | 可切换（现状） | **锁定** `clone_name='cabin-orchestrator'`，`clone_locked=1`，不可切换 |
| 能创建 | ✅ 会话 / 任务 / 工作流 / 编队（保留） | ✅ 同左（保留） |
| 收反馈 | ❌ 默认零注入（`router+echo` 时只收**一行只读徽标**，不入上下文、不产生 turn） | ✅ 唯一汇聚点：子会话回报、任务回执、阻塞/验收/归档通知、编队 attention |
| 回复子会话 | — | ✅ 可以直接在路由会话里回某条反馈（回复落到来源会话） |
| 上下文 | 只装「你 ↔ 舰长」的编排对话 | 装编队流水；**允许定期压缩摘要**（它是邮箱，不是工作记忆） |

**范围收窄（用户 2026-12-09 原话「他的范围要收窄，可以使用指定不能切换的分身限定」）**
路由会话的工具面比通用会话窄一档：
- 保留：派发/催办/转达/查询编队、创建会话与任务、回复来源会话、仓内只读查询。
- 不保留：直接改业务代码、跑长测试、写 wiki（这些交给被派出去的 doer）。
- 落地方式：分身 `cabin-orchestrator` 的岗位包 + 一份 `router` 专用工具白名单（MCP 层过滤），
  并在会话行上锁死 `clone_name`，UI 不提供切换入口。

---

## 3. 数据模型

### 3.1 改字段（都不破坏现有语义）

```sql
-- cabins：多一个第二指针 + 一个闸门
ALTER TABLE cabins ADD COLUMN router_session_id TEXT;              -- 可空，惰性补建
ALTER TABLE cabins ADD COLUMN inject_mode TEXT NOT NULL DEFAULT 'off';
--   'off'         只进右栏收件箱（默认；= 今天「什么都不注入」的最安全形态）
--   'router'      进路由会话（推荐开启档）
--   'router+echo' 进路由 + 主会话只收一行只读徽标
--   'legacy-main' 老行为（注入主会话）—— 只保留一个版本用于回滚，下一版删除

-- sessions：类型与锁
ALTER TABLE sessions ADD COLUMN session_type TEXT NOT NULL DEFAULT 'main';
--   'main' | 'thread' | 'router'（新增） | 'scratch'（新增，临时会话，P4）
ALTER TABLE sessions ADD COLUMN clone_locked INTEGER NOT NULL DEFAULT 0;
```

`main_session_id` **一行不改**。左栏「汐音舰长」叶子、舱头身份、`/cabin/:id` 默认入口继续读它。

### 3.2 新增一张**日志**表（不是注册表）

```sql
CREATE TABLE cabin_feed_events (
  id TEXT PRIMARY KEY,
  cabin_id TEXT NOT NULL,
  source_session_id TEXT,          -- 谁产生的（任务线程 / 子会话 / 外部 agent）
  source_job_id TEXT,              -- task / delegation / 编队作业句柄
  target_session_id TEXT,          -- 实际投递到哪（off 时为空 = 只进收件箱）
  kind TEXT NOT NULL,              -- 'report' | 'attention' | 'gate' | 'handback' | 'archive'
  mode_snapshot TEXT NOT NULL,     -- 投递当时的 inject_mode，便于事后解释「为什么没进会话」
  status TEXT NOT NULL,            -- 'queued' | 'delivered' | 'read' | 'replied' | 'dropped'
  payload TEXT NOT NULL,           -- 卡片正文 / actions / handle
  created_at TEXT NOT NULL
);
```

它只做两件事：**留痕**（谁在什么时候被投到哪、为什么没投）+ **重放**（开着开关补收历史）。
路由决策**不查这张表**——这是与三位专家方案的最大差别，也是简化的核心。

---

## 4. 投递规则（简化后的「注册制」）

### 4.1 一条规则，不需要登记

> **投递目标 = 会话种类决定的固定值。**

| 来源 | 目标 | 说明 |
|---|---|---|
| 舱内作业（任务 / 工作流 / 编队委派 / 子会话）的旁路反馈 | `cabins.router_session_id` | 舱内唯一汇聚点 |
| 用户临时开的会话（`scratch`）自己的问答 | 它自己 | 用完即弃，不登记、不投给任何别人 |
| 外部 agent 回报、定时作业回报 | 路由会话 | 同上 |
| 主会话自己的一轮 | 主会话 | 你问它答，正常前台对话 |

「注册」这个动作被压成了**一行字段**：`cabins.inject_mode`。
你以为需要一张表，实际上需要的是一次**闸门判断**——
`inject_mode === 'off' ? 只进收件箱 : 投给 router`。

### 4.2 三态开关的语义

| 档位 | 子会话反馈 | 主会话 | 右栏「要我处理」 |
|---|---|---|---|
| `off`（默认） | 只写 `cabin_feed_events`（`status='queued'`）+ 右栏未读 | 零打扰 | ✅ 全部可见、可处理 |
| `router` | 追加进路由会话（转录卡 + 未读 + 可选唤醒路由一轮） | 零打扰 | ✅ |
| `router+echo` | 同 `router` | 只收一行 `⊘ 已由路由接管`（`displayType='badge'`，**不入上下文、不计轮次、不唤醒**） | ✅ |

**关键：`off` 不等于丢消息。** 今天所有反馈本来就会落到右栏收件箱（事件流），
`off` 只是「不送进任何 LLM 会话」。所以「关掉」不会让你漏事，只会让它安静地待在右栏。

### 4.3 唤醒策略（治「串」的真正开关）

即使 `router` 档，也**不给主会话发 wake**。给路由会话的 wake 也要加三条约束：

1. **合并**：同一舱 90 秒内的多条反馈合并成一轮（避免每条都烧一次 token）。
2. **只在空闲**：路由会话正在跑就不排队开新一轮，落转录、等它本轮结束再合一次。
3. **不入上下文**：卡片本身写转录（`displayType:'event'`），wake 轮用 `ephemeral: true`，
   与今天任务线程那条注释里同一个口径——避免同一条回报既显示又被模型复述一遍。

---

## 5. 链路改道清单

| # | 位置 | 现状 | 改成 |
|---|---|---|---|
| 1 | `chat-event-bridge.ts` `cabinMainSession()` 的**入站**三处用法 | 卡片兜底 / 镜像 / wake 全指向 main | 新增 `cabinFeedSession(cabinId)`：查 `router_session_id`，`inject_mode='off'` 返回 `null`（走收件箱）。三处调用点只换函数名，逻辑不动 |
| 2 | `mirrorCardToCabinMain()` | 无条件镜像到 main | 镜像到 `cabinFeedSession()`；`off` 时不镜像（只留 feed 日志 + 右栏） |
| 3 | `wake({sessionId: main})` | 主会话被 wake | `wake({sessionId: feed})` + 合并/空闲/ephemeral 三约束 |
| 4 | 验收 / 归档引导卡（`requestArchiveConsentGuide`、gate 卡） | 落主会话 | 落路由会话；路由给建议、人拍板仍在主对话/右栏（**裁决权不搬家**） |
| 5 | 编队 attention / doer 回报 | 主会话 + 右栏 | 路由会话 + 右栏（右栏读取源不动） |
| 6 | 右栏「要我处理」inbox / fleet | 现状 | **完全不动**；只加一行来源标签（`路由` / `我`）与 `queued` 状态展示 |
| 7 | `notifySession(main)` 未读红点 | main | feed 会话；`off` 时红点挂在路由会话行 + 右栏 |

> 裁决权与通知对象分离：**通知搬到路由，拍板仍在你**。这一条是三位专家的共识里最稳的一条，
> 也是验收 gate 不能跟着搬的理由——gate 跟着搬会让人找不到它。

---

## 6. UI（见原型 `cockpit-v23.html`）

1. **编队最上方固定一行路由**：
   `⬢ ROUTER · 路由` + 副行「反馈接入 · 关 / 开」+ 右侧 💬。
   无 `%`、无秒表、无「改」、无「▦ 详情」——它不是作业，是收件口。
2. **开关**：编队段头右侧一枚三态 chip `反馈接入 · 关 ▾`（点一下循环 关 → 路由 → 路由+回显），
   舱设置与路由会话头部提供同一枚（同一字段）。
3. **路由会话头部**：标题 `路由 · 反馈接入`，副行 `分身锁定 cabin-orchestrator · 不可切换`；
   MODEL / CTX / TOKEN 里 MODEL 显示锁定态（不可点），CTX/TOKEN 照常只读。
4. **反馈卡**：每条卡 = 来源（`M2 结算对账 · ledger-2`）+ 类型（回执/阻塞/验收）+ 一行正文 + 两个动作
   （`回复来源` / `转给舰长`）+ 状态（`已回复` / 待处理）。
5. **主会话**：通讯台标题行加灰徽标 `舰长 · 只创建`；`router+echo` 时转录里出现一行
   `⊘ 已由路由接管 · 3 条`（灰色、不可点、不计入轮次）。
6. **右栏 inbox / fleet**：像素级不变，只在每张卡右上加来源标签。

---

## 7. 迁移与回滚

| 场景 | 做法 |
|---|---|
| 老舱没有 router | 惰性补建：打开该舱 / 第一次需要投递时 `ensureRouter(cabinId)`——建会话（锁定分身）+ 写回 `router_session_id`。补建失败不阻塞，`inject_mode` 视作 `off` |
| 老行为回滚 | `inject_mode='legacy-main'` 一个版本内保留，出问题一条 SQL 切回 |
| 已存在同名「路由」会话 | 一舱只允许一条：唯一索引 `(cabin_id) WHERE session_type='router'`；重名不重号 |
| 存量迁移默认值 | 全部 `off`。**升级即静音**——这是用户要的默认态，但要在升级说明里写明「右栏照旧收全部」 |
| 用户临时会话 | P4 前不存在 `scratch`，先按普通会话跑（反馈走路由，不收自己的回执） |

---

## 8. 失败与降级

| 失败 | 兜底 |
|---|---|
| 路由会话被删 / 归档 | `router_session_id` 置空 → 等价 `off`（只进右栏）；左栏行显示 `路由 · 已停用`，点一下重建 |
| 路由会话爆上下文 | 定期压缩为摘要（它是邮箱）：保留最近 N 条原文 + 更早的滚动摘要；超限自动压缩并在头部提示 |
| 路由会话正在跑一轮 | 新反馈排队落转录不唤醒；本轮结束后合并一次 |
| 路由连续失败（模型错 / 超时） | 熔断：连续 3 次失败 → 自动降 `off` + 右栏提示「路由已静音，反馈仍在右栏」 |
| 用户不在场 | 反馈不丢（feed 日志 + 右栏）；`off` 档完全不消耗 token |
| `inject_mode='router'` 但 router 缺失 | 同第一行：降级 `off`，不抛错 |

---

## 9. 分期落地

| 期 | 内容 | 可独立合入 | 验收 |
|---|---|---|---|
| P0 | 字段 + `session_type='router'` + `ensureRouter` + `cabinFeedSession` 骨架；**所有调用点仍走旧路径**（只加不切） | ✅ | 老舱补建出路由会话，行为零变化；单测：`ensureRouter` 幂等 |
| P1 | 三态开关 + 改道 1/2/7（镜像 + 未读红点 + feed 日志） | ✅ | `off` 老行为=零注入；`router` 卡进路由；`legacy-main` 可回滚 |
| P2 | 左栏置顶路由行 + 徽标 + 开关 chip + 主会话「只创建」徽标 | ✅ | 原型逐项对照；截图回归 |
| P3 | wake 改道 + 合并/空闲/ephemeral 三约束；验收 gate 卡落路由（裁决权不动） | ✅ | 主会话在跑时收到反馈不再串（构造用例：主会话 generating 中触发 3 条回报） |
| P4（第 2 期） | `scratch` 临时会话 + 会话/任务归档 | ✅ | 归档后不再进编队与路由流水 |

---

## 10. 风险与被否决的方案

**风险**
1. 主会话失去支线上下文 → 编排失真。缓解：主会话给一个 `fleet_query`（只读拉编队现状）+
   路由会话对「需要舰长知道的」有一条**手动的**转达按钮（人按，不自动）。
2. 路由成为新单点 → 背压 / 爆上下文 / 成本。缓解：合并、空闲才跑、滚筒摘要、熔断降级。
3. token 成本：路由单独一份上下文。量级评估 ≈ 每舱多一份常驻 system + 反馈摘要，可接受；
   `off` 档零成本。
4. 双写期 bug：`legacy-main` 与 `router` 同时投递。缓解：`inject_mode` 单值互斥 + 单测锁死。
5. 存量漏改：仍有直连 `main_session_id` 的注入点。缓解：`cabinMainSession()` 只允许在
   身份/UI 用途调用，加 lint 规则 + 埋点（`inject.target` 必填 `mode_snapshot`）。

**被否决**
- **注册表（bindings / registrations / inject_routes）**：本需求里不存在多对多，按来源登记是把复杂度
  提前买单；用户还会做「抛弃型临时会话」，等于给自己造垃圾。→ 用会话种类 + 一个闸门字段替代。
- **按「创建者」路由**：主会话创建的东西要送别人收，这个映射本身违反直觉，且一旦引入就得维护。
- **只做开关不拆角色**：能降噪，但反馈仍然只在主会话里有归属，`off` 之后它就变成纯噪音源。
- **让路由会话也收「你自己的临时会话」回执**：会把路由变成第二个串台点，且临时会话用完即弃，
  登记成本 > 收益。→ `scratch` 只回自己。
- **验收 gate 完全搬走**：人找不到 gate。→ 通知搬、裁决不搬。

---

## 11. 实现验收断言（给后续开发用）

1. `inject_mode='off'`：主会话转录在 30 分钟内零新增外来卡；右栏仍有全部条目。
2. `inject_mode='router'`：同一批回报只出现在路由会话；主会话 `≡ N 轮` 不变。
3. `inject_mode='router+echo'`：主会话多出 `⊘ 已由路由接管 · N 条`，`≡ N 轮` **仍不变**。
4. 主会话 generating 期间触发 3 条回报 → 主会话当前轮输出不受影响（构造 E2E）。
5. `ensureRouter` 幂等：并发调用只建一条（唯一索引兜底）。
6. 删掉路由会话 → `off`；左栏行可一键重建。
7. 路由会话连续 3 次模型失败 → 自动 `off` + 右栏提示。
8. `legacy-main` 切回：行为与升级前完全一致（回归单测）。
