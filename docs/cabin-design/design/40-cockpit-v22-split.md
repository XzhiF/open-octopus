# 40 · 会话分屏坞（v22-split）—— 生产落地

> 状态：**已落地**（2026-12-09）· 两个提交：
> `c72c460f feat(cockpit): 会话分屏坞落地 —— 2/3/4 格并排 / 单格放映回位 / 点 WINDOWS 条进坞`
> `a2d4db9c feat(cockpit): 分屏坞拖拽 —— 格线改比例 / 拖窗头换格位`
> 追加（2026-12-11 · IT-6）：`v23-headfit` 窗头实测收纳（⋯ 菜单）+ 时空隧道窗进坞，见 §8。
> 原型真源（另一仓 `open-octopus` 草稿）：`docs/cabin-design/cockpit-v22-split.html`，
> 设计稿 `design/40-cockpit-v22-split.md`；本文件是**生产口径**（几何 / 档位 / 落点 / 交互变更）。

---

## 0. 用户口径（2026-12-09）

> 全仓模式下会开多个会话窗口，现在新窗口直接叠加（级联错开）。想要**分屏看多个会话**，最多看 **4 个**；
> 分别设计 **2 / 3 / 4 个**的版式，能操作好、每格看到足够信息，并支持**单格全屏**、**还原回自己原来的位置**。
> （第二轮）**最下面不用加分屏按钮，直接点左边的 WINDOWS 替代**，取消原来收缩展开的操作。

四条硬要求 + 一条交互修正，全部落到代码：

| # | 要求 | 落地 |
|---|---|---|
| 1 | 最多 4 个 | 坞上限 `SPLIT_MAX = 4`；第 5 扇进坞换下最久没碰的那格（收进 WINDOWS 条，不关窗） |
| 2 | 2 / 3 / 4 各自版式 | 七种：`2v` `2h` `3l` `3t` `3c` `4g` `4v`；按坞实测尺寸判可用，放不下的置灰并给原因 |
| 3 | 能操作好 | 拖格线改比例、拖窗头换格位、点格即焦点、⌥S / ⌥⇧1–4 / Esc、坞满自动让位 |
| 4 | 每格看得清 | 窗头按格宽三档、正文按格高两档、遥测读该窗自己的会话账、每格独立滚动与草稿 |
| 5 | 单格全屏 + 回原位 | 放映吃满坞、其余收成坞条 chip；`⤡`/Esc **回到自己那一格**；退出分屏**回原浮窗位置** |
| 6 | 不加分屏按钮 | **WINDOWS 条就是入口**：点窗口 chip = 放进坞 / 换到某格；原「收起 / 展开」语义作废 |

---

## 1. 三条不变量（改代码时不许破）

1. **格位是算出来的，绝不写回 `CockpitPopWin.rect`。** 坞内几何 = `splitRects(版式, 坞区, rx, ry)[格位下标]`。
   → 「放映 → 还原」「退出分屏 → 回原浮窗位置」都是同一个算式的结果，不靠快照，也不会记错。
2. **坞只吃作战面**：左编队右沿 → 右栏左沿，上贴 HUD（72），下让 WINDOWS 条（条顶 − 10），顶部给坞条留 42。
   左右栏永远可点（不看右栏的 `RIGHT_RAIL_BEHIND_MAX_Z` 那套，坞内窗 z 固定 131–134）。
3. **坞内窗不卸载、不丢状态**：放映时其余格 `display:none`（DOM 留着，ChatPane 不重挂）。

---

## 2. 文件与落点

| 文件 | 作用 |
|---|---|
| `components/cockpit/chat/split-layout.ts` | 七种版式表 + `splitRects` / `splitAvail` / `splitWhy` / `splitDefaultLayout` / `splitTier` / `readSplitFrame`（纯函数，可单测） |
| `components/cockpit/chat/split-frame.ts` | 坞区尺寸共享订阅（ResizeObserver 盯 `.ck12-rail` / `.ck12-rightrail` / `.ck12-winbar`） |
| `components/cockpit/chat/use-split-slot.ts` | 一扇窗的坞内视图：`inDock / reel / hidden / slotNo / rect / tier` |
| `components/cockpit/chat/split-drag.ts` | 瞬态拖拽 store（谁在拖、落到第几格）——不进全局状态机 |
| `components/cockpit/chat/use-dock-drag.ts` | 坞内拖窗头换格位（坐标数学判落点，4px 内不算拖） |
| `components/cockpit/chat/CockpitSplitDock.tsx` | 坞条（版式选择 / 格位 chip / 坞外计数 / ✦ 汐音在场灯 / 回主通讯 / 退出）+ 格线 + 落点高亮 |
| `components/cockpit/chat/CockpitPopWindows.tsx` | 窗：坞内几何 / ①–④ 角标 / ⛶ 放映 / ⤡ 回分屏 / 档位 class / 拖换位 |
| `components/cockpit/chat/CockpitWinBar.tsx` | 点窗口 chip = `split.place(id)`；chip 显示格号；主通讯 chip 在坞开时先退坞 |
| `components/cockpit/state/cockpit-state.ts` | `CockpitSplitState` / `CockpitSplitApi` 契约 |
| `components/cockpit/state/CockpitStateProvider.tsx` | 坞状态机：enter / exit / toggle / setLayout / place / park / setFull / swap / setRatio；开窗 / 关窗联动 |
| `components/cockpit/entry/CockpitShortcuts.tsx` | ⌥S 进出坞，⌥⇧1–4 切 2 / 3 / 4 格 |
| `app/cockpit/v22-split.css` | 坞条 / 版式小网格 / 格位 chip / 格线 / 落点 / 档位降级 / 窄屏 |
| `components/cockpit/shell/CockpitShell.tsx` | 挂 `<CockpitSplitDock />`（WINDOWS 条前一个） |

---

## 3. 版式与可用性

| id | 格 | 版式 | 默认比例 | 最小坞 | 可拖格线 |
|---|---|---|---|---|---|
| `2v` | 2 | 左右 | 0.58 | 620×320 | 竖（rx） |
| `2h` | 2 | 上下 | 0.56 | 400×400 | 横（ry） |
| `3l` | 3 | 左主右二 | rx .58 + ry .56 | 840×440 | 竖 + 右列横 |
| `3t` | 3 | 上主下二 | ry .56 | 840×440 | 横（ry） |
| `3c` | 3 | 三列 | 等分 | 1010×320 | — |
| `4g` | 4 | 田字 | rx .58 + ry .56 | 760×600 | 竖 + 横 |
| `4v` | 4 | 四列 | 等分 | 1220×320 | — |

实测（vite dev + 真舱，1600×1000）：坞区 `1280×777`，七种全开；1280×800 时 `3c`/`4v` 置灰、`3l` 仍可用。
比例夹取：`rx ∈ [0.2, 0.8]`、`ry ∈ [0.18, 0.82]`。

---

## 4. 信息密度分级（生产窗头元素比原型多，阈值不同）

| 档 | 格宽 | 窗头 |
|---|---|---|
| `full` | ≥ 740 | 全遥测（MODEL/CTX/TOKEN）+ 身份 + ✎ 改名 + ▦ 详情 + ⛶ 放映 + ⌄ 收起 |
| `mid` | 480–739 | 标题 + ▦ 详情 + ⛶ + ⌄（**去掉** 遥测 / 身份 / 星核 / 改名） |
| `slim` | < 480 | ✕ 标题 ⛶ ⌄（再**去掉** 详情 / emo / 运行态字形；点标题看详情） |

| 档 | 格高 | 正文 |
|---|---|---|
| `normal` | ≥ 420 | 原样 |
| `tight` | < 420 | 消息间距收紧 |
| `micro` | < 340 | 再压输入区（隐藏 `ctrlbar`） |

> 为什么 full 是 740 而不是原型的 560：生产窗头多了「身份 / ✎ 改名 / ▦ 详情 / ⛶ 放映」四项，
> 实测 739 宽时这些会被挤出右缘（真机验收抓到的），抬到 740 后 mid 档接管。

---

## 5. 交互清单

| 操作 | 手势 |
|---|---|
| 进坞 | **点 WINDOWS 条的窗口 chip**（≥2 扇会话才出现条）/ `⌥S` |
| 换版式 | 坞条小网格 / `⌥⇧1`=2格 `⌥⇧2`=3格 `⌥⇧3`=4格田字 `⌥⇧4`=四列（放不下自动降级） |
| 单格放映 / 还原 | 窗头 `⛶ 放映` / `⤡ 回分屏`、坞条 chip、`Esc` |
| 换位 | **拖窗头到另一格**（源窗半透明、落点虚线框，松手对调） |
| 改比例 | **拖格线**（6px 热区，hover 亮青线） |
| 出一格 | 窗头 `⌄ 收起`（进 WINDOWS 条，后面的格补位前移；只剩一扇时坞自动关） |
| 回主通讯 | 坞条 `✦ 主通讯` / WINDOWS 条主通讯 chip（两者都先退坞） |
| 退出分屏 | 坞条 `⇱ 退出分屏` / `⌥S` / `Esc`（放映中 Esc 先还原） |

**联动规则**

- 分屏开着时新开窗 → 自动进坞（否则会被坞压住看不见）。
- 关窗 → 格位自动让出（后面的格前移）。
- 坞满再放第 5 扇 → 换下「最久没被碰」的格（按 place / 聚焦时间戳），被换下的进 WINDOWS 条。
- 坞开着时坞外自由窗压到 `z-index: 30`（`body.ck12-split-on`），不再盖住格。

---

## 6. 验收

**单测（`npx vitest run components/cockpit`）**：63 文件 / 553 条全绿，其中新增
`split-layout.test.ts` 17 条（七版式几何 / 不重叠 / 铺满 / 比例夹取 / 可用矩阵 / 档位边界）、
`CockpitSplitDock.test.tsx` 6 条（坞条渲染 / 置灰原因 / 三类按钮 / Esc 两级）、
`CockpitWinBar.test.tsx` 改 2 条（点 chip = 进坞、chip 带格号、坞开时主通讯先退坞）。

**真机验收（headless Chrome + 真 server + 真舱，`vite dev`）**：47 条断言 ALL PASS，0 console 异常：

1. 三扇真窗级联 → 底部 WINDOWS 条上**没有**「分屏」按钮；
2. 点窗口 chip → 坞开，其余窗从 chip / ＋N 逐个进坞；
3. 七种版式逐个切：格数正确、两两不重叠、全在坞内、**不被坞条压住**、**窗头不溢出**；
4. 拖格线：主格 739 → 432（跟着指针）；
5. 拖窗头：`[w3,w1] → [w1,w3]` 对调，拖动中有落点高亮；
6. 放映：吃满坞宽 1280、其余收成 2 枚 chip；还原后**每格坐标与放映前逐像素一致**；
7. 退出分屏：三扇窗回到进坞前的坐标（649,66 / 667,84 / 685,102）；
8. 1280×800：`4v`/`3c` 置灰、`3l`/`2v` 可用。

截图（本地产物）：`C:\Users\EDY\.octopus\workspaces\cabin-1130-184922-cbb294\.scratch\split-accept\`
（`01-float` `02-dock-3` `lay-2v`…`lay-4v` `07-reel` `08-back` `09-exit` `10-1280` `11-grip` `12-swap`）。

---

## 7. 没做 / 后续

- **主通讯台不进坞**（它是常驻台面，且渲染路径与 popWin 完全不同）：坞条上给「✦ 主通讯」按钮回台面。
  若以后要「主通讯也占一格」，得先解决 `chat-slots.ts` 的槽位单例（主通讯台与 chat 窗共用 transcript/composer/index/attach）。
- **时空隧道通道窗**（`gate/`）**2026-12-11 已进坞**（见 §8.4）：坞位 id 用 `gate:g1` 前缀，与本舱窗同一套格位 / 拖动 / 放映 / 出坞。
- 窗头按格宽三档 `split-h-mid/slim` 的「直接隐藏」**已退役**（见 §8.2）：改为实测收纳 + ⋯ 菜单。
- **4 格满员**在 fixture 舱验不到（只有 2 个会话入口 + 1 个草稿窗 = 3 扇）；4 格几何由单测覆盖，
  真机 4g/4v 验的是「3 扇 + 1 空格」的布局。真实舱会话多时自然满 4 格。
- 格位顺序不持久化（刷新回浮窗）；要不要存进本地偏好待定。
- 「v25」那套：全仓 grep 未找到任何 v25 分屏实现 / 原型（只有 db schema v25），
  所以这次是**新增**而非「删除旧实现」；若 v25 在别的分支，需要指路再清理。

---

## 8. v23-headfit（2026-12-11 用户 IT-6）——窗头实测收纳 + 隧道窗进坞

### 8.1 用户口径（原话）

> 「例如 3 排、或者 4 排模式时，像我们当前舱的 chat 窗口，或者时空隧道来的窗口，因为之前横排的信息很多，
> 基本上看不到后面的相关按钮，**直接是消失了**。这种窗口被调小了之后，窗口的 headers 如果溢出
> **出现 … 然后点击开，展开小菜单能看到被挤压看不见的选项**」
> 「这个溢出，**不单单在分屏模式才这样做**。我调整了 chat 窗口宽度也是可以兼容。」
> 「还要修复一下，现在时空隧道来的窗口现在并不能进行分屏。」

### 8.2 旧口径为什么错（已退役）

`v22-split.css` 的 `split-h-mid`（480–739）/ `split-h-slim`（<480）按**格宽断点** `display:none`
一波按钮（身份 / 星核 / ≡ 轮次 / ✎ 改名 / emo / ▦ 详情）。断点量不出真实溢出 ——
标题长度、未读数、字体、图标粗细都会改变需求宽度，结果就是用户看到的「按钮凭空消失」，
而且**只在分屏里**生效，浮窗被拖窄时反而是挤压难受。

### 8.3 新口径：实测 + 收纳（`head-fit.ts` / `CockpitHeadMore.tsx` / `v23-headfit.css`）

| 项 | 做法 |
|---|---|
| 窗头布局 | 单行 `flex` + `nowrap` + `overflow:hidden`（三套窗头统一：`.ck12-comms-head` / `.ck12-cwin-head` / `.ck12-gwin-head`） |
| 标题 | 唯一的弹性项，`min-width:56px` + 省略号 —— **永不进 ⋯** |
| 判定 | 每次渲染 / `ResizeObserver` / `window.resize` 都量一次 `head.scrollWidth > clientWidth + 1`，按 `data-fit-priority` **从小到大**逐项收，直到放得下（没有宽度魔法数） |
| 两种收起态 | 动作按钮 → `is-fit-off`（`display:none`，代理点击仍有效）；自带浮层的宿主（星核 / 遥测 / ≡ 轮次）→ `is-fit-ghost`（零尺寸 + 隐形钉在窗头右上角，**保住浮层锚点**，于是从 ⋯ 点开时面板落在 ⋯ 附近） |
| ⋯ 按钮 | 没有收起项时 `hidden`（不占位，不会为了它多收一项）；有收起项时显示 `⋯ + N` |
| ⋯ 菜单 | portal 到 `body` + `position:fixed`（窗根与窗头都是 `overflow:hidden`，留在里面会被裁）；点外部 / Esc 关；下方放不开向上翻；**行 = 从窗头 DOM 现读的 `data-fit-*`**（不维护第二份条目表）；点一行 = 代理点击原按钮 → 改名 / 详情 / 放映 / 落地一个都不丢 |
| 不分屏 | 同一套：浮窗被拖窄、主通讯台被缩、视口变小，全部走测量 |

收纳优先级（数字小 = 先收，**先收信息、后收动作**）：

```
1 星核 · 2 遥测 · 3 ≡轮次 · 4 STATUS(隧道) · 5 身份 · 6 表情 · 7 未读
8 格号 · 9 ✎改名 · 10 ▦详情/落地 · 11 ⌄出坞 · 12 ⛶放映/最大化 · 13 ⌁隧道标记
```

配套改动：`CockpitConsoleTelemetry` 的下拉**改成 `createPortal` 到窗本体**（窗头变 `overflow:hidden` 后，
内联渲染会被窗头裁掉；几何本来就相对宿主算，portal 后位置不变）。

### 8.4 时空隧道窗进坞（`gate:` 槽位前缀）

以前 `splitEnter` 只从 `windowsRef`（CockpitPopWin）+ `SPLIT_MAIN_ID` 组 `slots`；隧道窗在独立
`gate-store`，id 从不进坞 → 点 WINDOWS 只铺本舱窗，隧道窗浮在上面。

- `split-layout.ts`：`GATE_SLOT_PREFIX = 'gate:'` + `isGateSlot()`；坞位 id 形如 `gate:g1`（与本舱 `w1` 不撞）。
- `CockpitStateProvider`：`splitEnter` 的 `alive` / `open` 也认隧道窗（顺序：本舱窗 → 隧道窗）；
  `splitPlace` 对 `gate:` 走 `setGateMin(id,false)`（不动 `wins`）；`focusSplitWin` 额外派发 `octopus:gate-focus`。
- `CockpitGateWindow`：接 `useSplitSlot(winKey)` / `useDockDrag`，坞内给「⛶ 放映 / ⌄ 出坞」，
  `gate.min || slot.hidden` 才 `display:none`，坞内隐藏缩放把手；收起 / 关闭顺手 `split.park`。
- `CockpitWinBar`：隧道窗 chip 的 `id` 用 `gate:g1`，坞开着点它 = `split.place('gate:g1')`，坞关着仍是 `focusGate`。
- `CockpitSplitStack`：第 4 格卡片堆里也能出现隧道窗（标题取目标舱名 · 汇报标注）。

### 8.5 验收

单测（`head-fit.test.tsx` 9 条 + `head-more.test.tsx` 3 条 + `CockpitWinBar.test.tsx` 新增 1 条）：
优先级收放顺序、标题永不进、ghost 只隐形不消失、不可见不误收、变宽自己回条上、菜单行 = 窗头投影、
代理点击生效、隧道窗 chip 进坞 + 格号。`vitest components/cockpit` 68 文件 / 594 条全绿。

真机（headless Chrome + 真 server + 真舱 `C端的p舱`）：

1. 4 列分屏（每格 ~365px）：**每格窗头 `overflow = 0`**，逐格 ⋯ 计数（2 / 7 / 8 / 3），标题仍完整；
2. 点 ⋯ → 菜单锚在 ⋯ 下方、夹在视口内，行 = 星核 / 遥测 / 对话索引 / 第 N 格 / 线程状态 / 身份 / 详情；
3. 点「详情」行 → 详情面真的打开（代理点击生效）；点「遥测」行 → 下拉真的打开，且 `insideHost = true`；
4. **不分屏**拖窗把手把浮窗缩到 316px：窗头 `overflow = 0`、收 6 项、⋯ 出现；再拖宽 → 项自己回到条上；
5. 时空隧道窗：分屏后落到第 ③ 格（`data-slot=3`、坞条 chip `gate:g1 ③`）、窗头不溢出、⋯ 里能看到 STATUS 等 4 项；
   放映吃满坞（12 → 1500）、出坞进窗口条（`is-min`）、点 chip 回坞 —— 全通。

截图（本地产物）：`C:\Users\EDY\.octopus\workspaces\cabin-1130-184922-cbb294\prototypes\`
（`split-head-overflow.html` 原型 / `live-2-split.png` / `live-3-menu.png` / `live-5-telemetry-from-more.png`
/ `live-6-drag-narrow.png` / `live-7-gate-in-split.png` / `live-8-gate-menu.png` / `live-9-gate-reel.png` /
`live-10-gate-parked.png`）。

### 8.6 第二轮（2026-12-11）：窄窗也要看得见「模型 + CTX」

> 用户原话：「我觉得主会话 chat 省略得有点多，在最小宽度模式，至少能看模型与 ctx，看能不能装下。」

第一版把 MODEL / CTX / TOKEN 当**一整块**收（优先级 2，仅次于星核），于是格子一窄
连模型名和上下文占用都一起进 ⋯ 了 —— 恰恰是最该留着的那两截。改法三条：

1. **拆三块独立收**：`telemetry` 一个 id → `model` / `ctx` / `token` 三个 id
   （`TELEMETRY_FIT`，四套窗头共用）。优先级：`token: 2`（先走）、`model: 14`、`ctx: 15`
   —— **模型先走、CTX 最后**（用户第三轮定稿：上下文占用是「要不要压缩 / 还能聊多久」的决策数字，
   比模型名更该留着）；其余动作（改名/详情/放映）都比它们先让位。
2. **两档压缩（不是隐藏）**：`head-fit.ts` 在测量前先按窗宽打 `data-head-tight`
   （< 430 → `1`，< 350 → `2`），CSS 把三枚芯片压成紧凑形态：
   丢掉 `MODEL / CTX / TOKEN` 抬头小字、模型名截断（96px → 74px）、CTX 只留百分比、
   芯片内边距与窗头 gap 各收一轮（12 个间隙 × 2px ≈ 24px，往往就是「CTX 留/走」的分界）。
   **先压后收**，能压得下就不进 ⋯。
3. **⋯ 占位先算进去**：量宽度时分两轮 —— 先按「没有 ⋯」收一轮，若有项被收再带上 ⋯ 的宽度复核，
   还溢出就再收一项。之前一轮到底会出现「收了 → ⋯ 出现 → 又溢出 → 再收 → ⋯ 缩小」的反复横跳
   （同一个宽度两次测量结果不一致），这才是真 bug。`⋯` 还加了 `min-width: 38px` 固定宽度。
4. 菜单行带真值：被收的模型 / CTX / 用量在 ⋯ 里直接显示 `claude · sonnet · 高` / `146.6K / 1M · 15.0%`
   / `12.0M · ¥1.89`（`data-fit-hint` 按当前状态现写），不用点开也知道。

真机实测（1600×950，真舱）：

| 场景 | 窗头宽 | 结果 |
|---|---|---|
| 4 列分屏 · 主通讯台 | 366 | 模型 + CTX 都在（`claude · sonnet · 高` / `15.0%`），收走 星核/用量/对话索引 |
| 4 列分屏 · 会话窗 | 364 | 模型 + CTX 都在（`5.0%` / `20.0%`），收走 星核/用量/索引/格号/表情/身份/详情/放映/出坞 |
| 浮窗拖窄 · 主通讯台 | 338 / 318 | 模型（83px）+ CTX（35px）都在，`overflow = 0` |
| 拖宽回 871 | — | 抬头小字与 TOKEN 芯片自己回来，⋯ 消失 |

单测：`head-fit.test.tsx` 10 条（新增「模型/CTX 优先级最大」「data-head-tight 两档」两条断言）。

实测补充（用户定稿「模型先走、CTX」后）：

| 场景 | 窗头宽 | 结果 |
|---|---|---|
| 主通讯台（有 318px 下限） | 338 / 318 | 模型 + CTX 都在；收走 星核/用量/索引/档案/放映 |
| 会话窗（可拖更窄） | 426 / 386 | 模型 + CTX 都在（`1` 档） |
| 会话窗 | 336 / 316 | **模型收进 ⋯，CTX 仍在**（`15.0%` / `35px`），`overflow = 0` |

### 8.7 第三轮（2026-12-11）：**已经分屏了再开隧道窗**也要自动进坞

> 用户原话：「我已经分屏了之后，打开一个时空隧道的对话窗，这个新对话框，没有到分屏的模式中。」

根因：本舱会话窗是在 `openWindow` / `openDraftWindow` 里「顺手 `splitPlace`」的
（坞开着 → 新窗直接占一格）；隧道窗在**另一个 store**（`gate-store`），不走那条路径，
所以坞开着时新开的隧道窗只浮在坞上面。`splitEnter` 那次修只覆盖「先开窗、后进坞」。

改法（`CockpitGateWindow`）：窗一挂载就看「坞开着吗 + 我在不在 slots 里」——
坞开着且不在 → `split.place('gate:g1')`（坞满 / 版式装不下时按既有规则换下最久没碰的那格）。

两个刻意的取舍：
- **依赖只放 `splitOn` 与 `winKey`**（API 走 ref 取最新）：`split` 对象每次坞变动都换身份，
  挂进依赖会把「用户手动出坞（park）」也变成「再进坞」，那是更烦人的 bug。
- **只在挂载时判一次**（`joinedSplitRef` 守门）：关窗重开 = 新挂载 → 会再进坞；
  点「⌄ 出坞」= 不重挂 → 保持浮窗。

实测：坞开（主通讯 + 会话窗 = 2 格）→ 开隧道窗 → 落到第 ③ 格（`data-slot=3`，
box 1008,72,492×819，坞区 12–1500 内），坞条 chip 变成 `gate:g1 ③`；
退出分屏 → 隧道窗回到自己的浮窗位置（649,90,875×…）。反序（先开隧道窗后进坞）不变。
单测 `gate-autodock.test.tsx` 3 条（坞开→占位 / 已在坞→不重复 / 坞没开→不动）。
