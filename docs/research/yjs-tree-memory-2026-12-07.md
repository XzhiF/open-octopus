# Yjs 文件树内存占用分析（2026-12-07）

目录统一之后，文件树只剩一条链路：**Yjs（chokidar 增量）+ 只读回落 REST**。
本文回答一个问题：**开多个目录会不会把内存吃爆。**

结论先说：**常规使用不会；唯一能顶爆的是「full 模式 × 大目录」这一种组合，
而它目前只有一个入口（舱 cwd / 舱内工作树）。**

---

## 1. 内存模型（实测，不是估算）

用 `yjs` 直接复刻 `services/yjs.ts` 的结构
（`fileTree: Y.Map → 目录 Y.Map → 文件 Y.Map{size, extension, content: Y.Text}`），
读真实文件内容插入，`--expose-gc` 前后取 `heapUsed` 差值。

| 场景 | 节点 | 原文 | heap 增量 | 折算 |
|---|---|---|---|---|
| structure · 2k 节点 | 2 050 | — | +2.48 MB | 1.27 KB/节点 |
| structure · 10k 节点 | 10 200 | — | +11.24 MB | 1.16 KB/节点 |
| structure · 50k 节点 | 50 500 | — | +58.21 MB | 1.21 KB/节点 |
| structure · 真实 3000 文件仓 | 3 675 | — | +4.09 MB | 1.17 KB/节点 |
| full · 10k 节点 + 4KB/文件 | 10 200 | 39 MB | +26 MB | 节点开销 + 内容 |

**取常数：≈ 1.2 KB / 节点。**

- `structure`（只读根，如项目 main_path）**只装结构，不装内容** → 内存 = 节点数 × 1.2 KB。
- `full`（可写根：舱 cwd、舱内工作树）**内容也进 doc** → 内存 = 节点开销 + 文件内容总量，
  单文件上限 512 KB、二进制与构建产物跳过。

### 首同步 payload（决定「打开卡不卡」）

`Y.encodeStateAsUpdate` 的大小，即 WS 首连要推的量：

| 场景 | payload |
|---|---|
| 3.5k 节点 structure（项目级） | **0.20 MB** |
| 45k 节点 structure（大仓） | **2.73 MB** |
| 10k 节点 + 4KB/文件 full | **39.2 MB** ← 逼近 `maxPayload: 100MB` |

---

## 2. 生命周期：不是「越开越多」，而是「关窗就没」

这是最关键的一点，两条链都做了回收：

**服务端**（`routes/yjs-ws.ts`）

- room 以 `rootKey` 为键，**同一根只有一份 doc、一个 chokidar watcher**
  （`watchers.has(key)` 幂等）；classic 与全舱同根时共用。
- `ws.on("close")` → 最后一个连接断开时：
  `clearInterval(resyncTimer)` → `closeWorkspace(rootKey)`（关 watcher）
  → `room.doc.destroy()` → `docs.delete(rootKey)`。
- `/api/tree/refresh` 用 `peekYDoc`（不存在返回 null），不会造出「0 连接的空房间」。

**前端**（`lib/yjs-registry.ts`）

- 按 `rootKey` 引用计数共享 doc + provider；最后一个使用者离开后 **5s 宽限**再
  `provider.destroy() + doc.destroy()`（扛 StrictMode 双挂载 / 快速切窗）。

### 端到端实测（你的真实舱，8 个 scope）

```
基线             heap 50.09 MB  rss 136.79 MB  rooms 0  watchers 0
连上 8 个 room   heap 47.46 MB  rss 142.43 MB  rooms 7  watchers 7
全部断开 8s 后   heap 48.49 MB  rss 140.41 MB  rooms 0  watchers 0
```

- 8 个 scope 合并成 **7 个 room**（其中两个解析到同一根，验证了去重）；
- 增量只有 **rss +5.6 MB**；
- 断开后 `rooms / watchers` 归零、heap 回落 —— **没有残留**。

---

## 3. 你现在这些目录有多大

按 `tree-prune.ts` 的口径（重目录整棵跳过、dot 目录只放行 4 个、二进制跳过）实测：

| 根 | 节点 | structure 内存 | 模式 |
|---|---|---|---|
| 舱 cwd | 41 | 0.05 MB（+0.24 MB 内容） | full |
| octopus-demo-api-admin | 21 | 0.02 MB | structure |
| octopus-demo-service-user | 78 | 0.09 MB | structure |
| octopus-demo-web-admin | 76 | 0.08 MB | structure |
| octopus-demo-java-common | 133 | 0.15 MB | structure |
| octopus-demo-service-admin | 164 | 0.18 MB | structure |
| octopus-demo-…/open-octopus（项目） | 3 463 | 3.85 MB | structure |
| `C:/xzf/ai/open-octopus`（开发主仓，对照） | 44 844 | **49.9 MB** | structure |

**结论：把你现在所有目录全开一遍，也就 5 MB 量级。** 关窗即释放。

---

## 4. 风险分级

### 🟢 低（会占，但不至于溢出）

- 常规项目（几百~几千节点）随便开：每根 0.1~4 MB，10 个根也就几十 MB。
- 同根多入口（classic 目录窗 + 全舱目录窗 + 项目面 + 右栏面板）**只算一份**。

### 🟡 中（需要留意，但可恢复）

- **单根 2~5 万节点的大仓**：25~60 MB/根。开 3 个大仓 ≈ 180 MB。
  服务端 Node 默认 old-space 是 GB 级，吃得下；真正难受的是前端 —— 每个客户端
  还要同步一份，且 `flattenTreeMap` 在**每次 Y.Map 变更时全量重建 entries 并排序**
  （5 万节点 × 每次 chokidar 事件 = 几十 ms + 大量临时对象，会看到 GC 抖动）。
- `RESYNC_EVERY_MS = 5 分钟` 的对账：只在「房间里恰好 1 个连接 + 节点数与磁盘不一致」
  时整树重建，重建瞬间有约 2× 峰值。实测连续重建 4 次无线性增长（Yjs GC 在回收）。

### 🔴 高（唯一能顶爆的组合）：**full 模式 × 大目录**

`full` 只给可写根：**舱 cwd（`cabin:<id>`）与舱内工作树（`cabin:<id>:repo:<name>` 里
`worktree_path` 命中 `projects/**`）**。此时文件内容全部进 doc，且没有总量上限 ——
代码里只有一个 `MAX_FILE_SIZE = 512 KB` 的单文件上限，**没有「这个根最多装多少 MB」**。

- 若某个舱的 cwd 就是一个大仓库（比如建舱时指向了一个 900 MB 源码仓），
  这一根会把 900 MB 内容灌进 doc → 服务端堆 + 每个客户端各一份 → 直接顶爆。
- 中等情形（100 MB 内容）不炸，但首同步 payload 已经到 39 MB 量级，打开明显卡顿，
  并且逼近 `maxPayload: 100MB`，再大一点就是连不上。

---

## 5. 护栏（已落地 2026-12-07）

上面前两条建议已经实现（用户选 **32MB / 5 万节点**，宽松档）：

| 闸 | 默认值 | 环境变量 | 语义 |
|---|---|---|---|
| 节点数上限 | 50 000 | `OCTOPUS_YJS_MAX_NODES` | 达上限**停止新增节点**（结构不全，`nodesTruncated`） |
| 内容总预算 | 32 MB | `OCTOPUS_YJS_CONTENT_BUDGET_MB` | 结构照装全，**后续文件不装 content**（`contentTruncated`） |

实现要点：

- 两道闸都在 `services/yjs.ts::populateInto`，**互不干扰**：预算超了不该少节点，节点满了自然也不装内容；
  二进制/超大文件（>512KB）以及剪枝掉的重目录**不计入预算**。
- 截断状态写进 doc 自己的 `treeMeta`（`doc.getMap('treeMeta')`：`nodes / contentBytes /
  nodesTruncated / contentTruncated`），前端随 doc 同步自然拿到，**不另开诊断接口**。
  定期对账（`maybeResyncRoom`）与 `POST /api/tree/refresh` 重建后都会刷新它。
- 面板文案统一走 `use-yjs-tree.ts::truncNote()`：
  · 节点触顶 → 「节点数超出上限（已同步 N 个）· 大仓建议在项目里按目录查看」；
  · 内容超预算 → 「内容超出同步预算（已同步 X）· 部分文件未预载内容，点开时按需读取」。
- **降级不丢功能**：没预载内容的文件点开时回落 REST 单文件读取；保存走 `POST /api/tree/file`
  也不依赖 doc（只依赖 `writable`）。

### 实测（临时把闸调到极小值验证启用）

```
OCTOPUS_YJS_MAX_NODES=10            → 本舱 · 5 文件 · 已截断（节点数超出上限（已同步 10 个）…）
OCTOPUS_YJS_CONTENT_BUDGET_MB=0.05  → 本舱 · 22 文件 · 已截断（内容超出同步预算（已同步 50KB）…）
                                      点开 .md 仍能读到内容（回落 REST）✔ 结构一条不少 ✔
```

### 还没做的

3. 大仓场景把「舱 cwd」默认按 structure 处理（现在只要可写就是 full）。
4. 前端 `flattenTreeMap` 大仓时增量/节流（当前每次 Y.Map 变更全量重建 + 排序）。
5. 监控：`GET /api/actuator/system` 的 `tree: {rooms, connections, watchers}` + `process.memory.*`
   已经能用；三条数应当同向变化，**watchers 远多于 rooms、或 rooms 只增不减 = 泄漏信号**。

---

## 6. 复现脚本

分析用的一次性脚本（未入库）：

- `%TEMP%\yjs-mem-probe3.cjs` — 真实文件灌进 doc，测 B/节点 + 重建是否泄漏
- `%TEMP%\yjs-payload.cjs` — 首同步 payload 大小
- `%TEMP%\yjs-real-roots.cjs` — 按剪枝口径统计真实目录的节点数/内容量
- `%TEMP%\yjs-room-e2e.cjs` — 裸 WS 连 N 个 room，读 actuator 看 heap / rooms / watchers 与释放
