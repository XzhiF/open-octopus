import * as Y from "yjs"
import fs from "fs"
import path from "path"
import crypto from "crypto"
import { watch, FSWatcher } from "chokidar"
import { BINARY_EXTENSIONS } from "./file-service"
import { isPrunedForYjs, YJS_IGNORE_RE } from "./tree-prune"

const watchers = new Map<string, FSWatcher>()

function createBatchHandler(
  ms: number,
  handler: (paths: string[]) => void
): (filePath: string) => void {
  const pending = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  return (filePath: string) => {
    pending.add(filePath)
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      const paths = Array.from(pending)
      pending.clear()
      timer = null
      if (paths.length > 0) handler(paths)
    }, ms)
  }
}

export function getNestedYMap(root: Y.Map<unknown>, segments: string[]): Y.Map<unknown> {
  let current = root
  for (const seg of segments) {
    if (!current.has(seg)) {
      current.set(seg, new Y.Map())
    }
    current = current.get(seg) as Y.Map<unknown>
  }
  return current
}

/** 进屋的内容上限：超过就只留 size/extension（与大文件编辑策略一致）。 */
export const MAX_FILE_SIZE = 512 * 1024 // 512KB — skip large files from YDoc

// ── 总量护栏（2026-12-07 内存分析后）──────────────────────────────
//
// 统一到 Yjs 后，旧的「depth≤14 / 20000 文件」扫描护栏没了 —— 一个超大目录会被
// 完整装进 doc（实测 45k 节点 ≈ 58MB 堆，每客户端再一份）。这里补回两道闸：
//
//   · 节点数上限（默认 5 万）：超了就**停止新增节点**（结构截断），
//     否则窗口开得越多线性叠加得越狠；
//   · 内容总预算（默认 32MB，只对可写根 full 模式）：结构仍然全量装，
//     内容边装边累计，超预算就**不再装后续文件的内容**（小文件照样能编辑，
//     没装内容的文件自动回落 REST 只读）。
//
// 两个值都可用环境变量覆盖，不写死在业务代码里：
//   OCTOPUS_YJS_MAX_NODES=50000
//   OCTOPUS_YJS_CONTENT_BUDGET_MB=32
function envNumber(name: string, fallback: number): number {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

export const YJS_MAX_NODES = envNumber("OCTOPUS_YJS_MAX_NODES", 50_000)
export const YJS_CONTENT_BUDGET = envNumber("OCTOPUS_YJS_CONTENT_BUDGET_MB", 32) * 1024 * 1024

export interface PopulateStats {
  nodes: number
  contentBytes: number
  /** 节点数触顶 → 结构不完整。 */
  nodesTruncated: boolean
  /** 内容超预算 → 部分文件没有 content（只看结构，内容回 REST）。 */
  contentTruncated: boolean
}

interface PopulateCtx extends PopulateStats {
  includeContent: boolean
  contentBudget: number
  maxNodes: number
}

export interface PopulateOptions {
  /** false = structure 模式：只同步结构，不搬文件内容（只读根 / 大仓）。 */
  includeContent?: boolean
  /** 总内容预算（字节），默认 YJS_CONTENT_BUDGET；测试里可调小。 */
  contentBudget?: number
  /** 节点数上限，默认 YJS_MAX_NODES。 */
  maxNodes?: number
}

/**
 * 把磁盘灌进 doc，并返回「装了多少 / 到哪里被截断」。
 *
 * 截断语义：
 *   · 节点达上限 → 停止新增节点（返回 nodesTruncated）；
 *   · 内容超预算 → 节点照装，后续文件不装 content（返回 contentTruncated）。
 */
export function populateFromDisk(
  dirPath: string,
  tree: Y.Map<unknown>,
  opts: PopulateOptions = {},
): PopulateStats {
  tree.clear()
  const ctx: PopulateCtx = {
    includeContent: opts.includeContent !== false,
    contentBudget: opts.contentBudget ?? YJS_CONTENT_BUDGET,
    maxNodes: opts.maxNodes ?? YJS_MAX_NODES,
    nodes: 0,
    contentBytes: 0,
    nodesTruncated: false,
    contentTruncated: false,
  }
  if (!fs.existsSync(dirPath)) return statsOf(ctx)
  populateInto(dirPath, tree, ctx)
  return statsOf(ctx)
}

function statsOf(ctx: PopulateCtx): PopulateStats {
  return {
    nodes: ctx.nodes,
    contentBytes: ctx.contentBytes,
    nodesTruncated: ctx.nodesTruncated,
    contentTruncated: ctx.contentTruncated,
  }
}

function populateInto(dirPath: string, tree: Y.Map<unknown>, ctx: PopulateCtx): void {
  if (ctx.nodes >= ctx.maxNodes) {
    ctx.nodesTruncated = true
    return
  }
  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
  const dirs: fs.Dirent[] = []
  const files: fs.Dirent[] = []

  for (const entry of entries) {
    // dot 规则 + 重目录：与 watcher 的 ignored 同一口径（services/tree-prune.ts）。
    if (isPrunedForYjs(entry.name)) continue
    if (entry.isDirectory()) dirs.push(entry)
    else files.push(entry)
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name))
  files.sort((a, b) => a.name.localeCompare(b.name))

  for (const dir of dirs) {
    if (ctx.nodes >= ctx.maxNodes) {
      ctx.nodesTruncated = true
      return
    }
    ctx.nodes += 1
    const childMap = new Y.Map()
    tree.set(dir.name, childMap)
    populateInto(path.join(dirPath, dir.name), childMap, ctx)
  }

  for (const file of files) {
    if (ctx.nodes >= ctx.maxNodes) {
      ctx.nodesTruncated = true
      return
    }
    ctx.nodes += 1
    const fullPath = path.join(dirPath, file.name)
    const stat = fs.statSync(fullPath)
    const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : undefined
    const meta = new Y.Map()
    const isBinary = ext ? BINARY_EXTENSIONS.has(ext) : false
    // 内容预算：装得下才装（结构不受预算影响，只受节点上限约束）。
    const withinBudget = ctx.contentBytes + stat.size <= ctx.contentBudget
    if (ctx.includeContent && !isBinary && stat.size <= MAX_FILE_SIZE && withinBudget) {
      const ytext = new Y.Text()
      let content = ""
      try {
        content = fs.readFileSync(fullPath, "utf-8")
        ytext.insert(0, content)
      } catch {
        // truly unreadable file — skip content
      }
      // 注意：不能用 ytext.length 判断 —— Y.Text 未接入 doc 前读它会报
      // “Add Yjs type to a document”（实测踩过），只能看源字符串长度。
      if (content.length > 0) {
        ctx.contentBytes += content.length
        meta.set("content", ytext)
      }
    } else if (ctx.includeContent && !isBinary && stat.size <= MAX_FILE_SIZE) {
      // 预算不够了：不再往里装内容，但记一笔，让上层知道「这棵树不全」。
      ctx.contentTruncated = true
    }
    meta.set("size", stat.size)
    if (ext) meta.set("extension", ext)
    tree.set(file.name, meta)
  }
}

// ── 自写抑制 ────────────────────────────────────────────────────────
// 保存链路：Y.Text → HTTP PUT → 磁盘 → chokidar → 回灌 doc。
// 回灌前若发现「这份内容就是刚刚自己写下去的」，跳过整篇替换 —— 否则用户（或别人）
// 在这 1~2 秒里继续输入的内容会被磁盘快照覆盖掉。
const SELF_WRITE_TTL_MS = 2_000
const selfWrites = new Map<string, { hash: string; at: number }>()

function contentHash(content: string): string {
  return crypto.createHash("sha1").update(content).digest("hex")
}

/** 保存成功后登记（由写接口调用），供 watcher 判定「这是我自己写的」。 */
export function markSelfWrite(absPath: string, content: string): void {
  selfWrites.set(path.resolve(absPath), { hash: contentHash(content), at: Date.now() })
  if (selfWrites.size > 200) {
    const cutoff = Date.now() - SELF_WRITE_TTL_MS * 5
    for (const [key, value] of selfWrites) {
      if (value.at < cutoff) selfWrites.delete(key)
    }
  }
}

function isSelfWrite(absPath: string, content: string): boolean {
  const hit = selfWrites.get(path.resolve(absPath))
  if (!hit) return false
  if (Date.now() - hit.at > SELF_WRITE_TTL_MS) {
    selfWrites.delete(path.resolve(absPath))
    return false
  }
  return hit.hash === contentHash(content)
}

/** 只替换变化区间（前后缀 diff），避免整篇 delete+insert 打散远端编辑位置。 */
function applyText(doc: Y.Doc, ytext: Y.Text, content: string): void {
  const previous = ytext.toString()
  if (previous === content) return
  let start = 0
  const min = Math.min(previous.length, content.length)
  while (start < min && previous[start] === content[start]) start += 1
  let endOld = previous.length
  let endNew = content.length
  while (endOld > start && endNew > start && previous[endOld - 1] === content[endNew - 1]) {
    endOld -= 1
    endNew -= 1
  }
  const insert = content.slice(start, endNew)
  doc.transact(() => {
    if (endOld > start) ytext.delete(start, endOld - start)
    if (insert) ytext.insert(start, insert)
  })
}

export interface WatchOptions extends PopulateOptions {
  /** 初始已用内容字节（来自 populateFromDisk 的 stats）；watch 期间累加。 */
  initialContentBytes?: number
}

/**
 * 监听一个根并把变化灌进 doc。
 * `key` 是 doc 的主键（rootKey），同一个根只挂一个 watcher。
 */
export function startWatch(
  key: string,
  workspacePath: string,
  doc: Y.Doc,
  opts: WatchOptions = {},
): void {
  if (watchers.has(key)) return

  const includeContent = opts.includeContent !== false
  // 内容预算在 watch 期间继续生效：初始 populate 用掉多少，就从剩下多少里扣。
  // 节点上限只在初始 populate 里严格卡（增量新增很少能突破 5 万，且突破也不会
  // 一次涨几十 MB）；这里只保证「新写进来的文件不会把内容预算撑破」。
  const contentBudget = opts.contentBudget ?? YJS_CONTENT_BUDGET
  let usedContent = opts.initialContentBytes ?? 0
  const tree = doc.getMap("fileTree")

  const handleAdd = createBatchHandler(50, (paths: string[]) => {
    doc.transact(() => {
      for (const filePath of paths) {
        const rel = path.relative(workspacePath, filePath)
        if (!rel) continue
        const segs = rel.split(path.sep)
        // 与扫描同一口径：任何一段被剪枝就不进屋。
        if (segs.some((s) => isPrunedForYjs(s))) continue
        const baseName = segs[segs.length - 1]
        const stat = safeStat(filePath)
        if (!stat) continue

        const parentMap = createDirPath(tree, segs.slice(0, -1))
        if (parentMap.has(baseName)) continue

        if (stat.isDirectory()) {
          const childMap = new Y.Map()
          parentMap.set(baseName, childMap)
          populateInto(filePath, childMap, {
            includeContent,
            contentBudget,
            maxNodes: Number.POSITIVE_INFINITY,
            nodes: 0,
            contentBytes: usedContent,
            nodesTruncated: false,
            contentTruncated: false,
          })
        } else {
          const ext = baseName.includes(".") ? baseName.split(".").pop()!.toLowerCase() : undefined
          const isBinary = ext ? BINARY_EXTENSIONS.has(ext) : false
          const meta = new Y.Map()
          if (includeContent && !isBinary && stat.size <= MAX_FILE_SIZE && usedContent + stat.size <= contentBudget) {
            const ytext = new Y.Text()
            let content = ""
            try {
              content = fs.readFileSync(filePath, "utf-8")
              ytext.insert(0, content)
            } catch {
              // truly unreadable file — skip content
            }
            // 同上：未接入 doc 的 Y.Text 读 length 会报错，只能看源字符串。
            if (content.length > 0) {
              usedContent += content.length
              meta.set("content", ytext)
            }
          }
          meta.set("size", stat.size)
          if (ext) meta.set("extension", ext)
          parentMap.set(baseName, meta)
        }
      }
    })
  })

  const handleChange = (filePath: string) => {
    const rel = path.relative(workspacePath, filePath)
    if (!rel) return
    const segs = rel.split(path.sep)
    if (segs.some((s) => isPrunedForYjs(s))) return
    const dirSegs = segs.slice(0, -1)
    const baseName = segs[segs.length - 1]
    const ext = baseName.includes(".") ? baseName.split(".").pop()!.toLowerCase() : undefined
    const isBinary = ext ? BINARY_EXTENSIONS.has(ext) : false
    const parentMap = dirSegs.length > 0 ? findNestedMap(tree, dirSegs) : tree
    const stat = safeStat(filePath)
    if (!stat) return
    if (parentMap && parentMap.has(baseName)) {
      const node = parentMap.get(baseName) as Y.Map<unknown>
      node.set("size", stat.size)
      // Skip content updates for binary files / structure 模式。
      if (isBinary || !includeContent) return
      const ytext = node.get("content") as Y.Text
      if (ytext instanceof Y.Text && stat.size <= MAX_FILE_SIZE) {
        try {
          const content = fs.readFileSync(filePath, "utf-8")
          // 自己刚写下去的内容：不回灌（避免覆盖保存后仍在进行的编辑）。
          if (isSelfWrite(filePath, content)) return
          // 预算跟踪：已有内容时按差额调整（文件变大不能把总量悄悄撑破）。
          const grew = content.length - ytext.length
          if (grew > 0 && usedContent + grew > contentBudget) return
          usedContent += grew
          applyText(doc, ytext, content)
        } catch {
          // truly unreadable file — remove content from YDoc
          usedContent -= ytext.length
          doc.transact(() => {
            if (node.get("content")) node.delete("content")
          })
        }
      } else if (stat.size > MAX_FILE_SIZE && ytext instanceof Y.Text) {
        // File grew too large — remove content from YDoc
        usedContent -= ytext.length
        doc.transact(() => {
          ytext.delete(0, ytext.length)
          node.delete("content")
        })
      }
    } else {
      handleAdd(filePath)
    }
  }

  const handleRemove = createBatchHandler(100, (paths: string[]) => {
    doc.transact(() => {
      for (const filePath of paths) {
        const rel = path.relative(workspacePath, filePath)
        if (!rel) continue
        const segs = rel.split(path.sep)
        const baseName = segs[segs.length - 1]
        const parentMap = segs.length > 1 ? findNestedMap(tree, segs.slice(0, -1)) : tree
        if (parentMap) {
          parentMap.delete(baseName)
        }
      }
    })
  })

  const watcher = watch(workspacePath, {
    ignored: YJS_IGNORE_RE,
    persistent: true,
    ignoreInitial: true,
    depth: 22,
  })

  watcher.on("add", handleAdd)
  watcher.on("change", handleChange)
  watcher.on("unlink", handleRemove)
  watcher.on("addDir", handleAdd)
  watcher.on("unlinkDir", handleRemove)

  watchers.set(key, watcher)
}

function findNestedMap(root: Y.Map<unknown>, segs: string[]): Y.Map<unknown> | null {
  let current = root
  for (const seg of segs) {
    const next = current.get(seg)
    if (!next || !(next instanceof Y.Map)) return null
    current = next as Y.Map<unknown>
  }
  return current
}

function createDirPath(root: Y.Map<unknown>, segs: string[]): Y.Map<unknown> {
  let current = root
  for (const seg of segs) {
    let next = current.get(seg)
    if (!next || !(next instanceof Y.Map)) {
      next = new Y.Map()
      current.set(seg, next)
    }
    current = next as Y.Map<unknown>
  }
  return current
}

function safeStat(filePath: string): fs.Stats | null {
  try { return fs.statSync(filePath) } catch { return null }
}

export async function initWorkspace(workspaceId: string, workspaceDbPath: string): Promise<Y.Doc> {
  const { getOrCreateYDoc } = await import("../routes/yjs-ws")
  // room 自身在 getOrCreateYDoc 里完成首次 populate + watch（含 mode 结算），
  // 这里只负责把 scope 交给它 —— 与 WS 首连走同一条路，避免两套初始化口径。
  void workspaceDbPath
  return getOrCreateYDoc(`workspace:${workspaceId}`)
}

export function closeWorkspace(key: string): void {
  const watcher = watchers.get(key)
  if (watcher) {
    watcher.close()
    watchers.delete(key)
  }
}

/** 是否还有 watcher（诊断 / 单例断言用）。 */
export function watchedRoots(): string[] {
  return [...watchers.keys()]
}

// ── 房间统计（actuator /system 诊断，2026-12-04）────────────────────────
// 房间注册表在 routes/yjs-ws.ts（本文件被它 import，不能反向依赖），
// 所以用 provider 注入 —— 和 setTreeScopeResolver 同一套写法。
export interface TreeRoomStats {
  rooms: number
  connections: number
  watchers: number
}

let _treeRoomStatsProvider: (() => TreeRoomStats) | null = null

export function setTreeRoomStatsProvider(fn: (() => TreeRoomStats) | null): void {
  _treeRoomStatsProvider = fn
}

/** 未装配（启动早期 / 单测）返回 null —— 调用方如实除字段，不造假数据。 */
export function getTreeRoomStats(): TreeRoomStats | null {
  return _treeRoomStatsProvider?.() ?? null
}
