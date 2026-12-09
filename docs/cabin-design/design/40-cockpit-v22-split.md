# 40 · 会话分屏坞（v22-split）—— 生产落地

> 状态：**已落地**（2026-12-09）· 两个提交：
> `c72c460f feat(cockpit): 会话分屏坞落地 —— 2/3/4 格并排 / 单格放映回位 / 点 WINDOWS 条进坞`
> `a2d4db9c feat(cockpit): 分屏坞拖拽 —— 格线改比例 / 拖窗头换格位`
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
- **时空隧道通道窗**（`gate/`）不进坞：跨舱身份，仍是独立浮窗。
- **4 格满员**在 fixture 舱验不到（只有 2 个会话入口 + 1 个草稿窗 = 3 扇）；4 格几何由单测覆盖，
  真机 4g/4v 验的是「3 扇 + 1 空格」的布局。真实舱会话多时自然满 4 格。
- 格位顺序不持久化（刷新回浮窗）；要不要存进本地偏好待定。
- 「v25」那套：全仓 grep 未找到任何 v25 分屏实现 / 原型（只有 db schema v25），
  所以这次是**新增**而非「删除旧实现」；若 v25 在别的分支，需要指路再清理。
