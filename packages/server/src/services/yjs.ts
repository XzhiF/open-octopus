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

export interface PopulateOptions {
  /** false = structure 模式：只同步结构，不搬文件内容（只读根 / 大仓）。 */
  includeContent?: boolean
}

export function populateFromDisk(
  dirPath: string,
  tree: Y.Map<unknown>,
  opts: PopulateOptions = {},
): void {
  tree.clear()
  if (!fs.existsSync(dirPath)) return
  populateInto(dirPath, tree, opts.includeContent !== false)
}

function populateInto(dirPath: string, tree: Y.Map<unknown>, includeContent: boolean): void {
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
    const childMap = new Y.Map()
    tree.set(dir.name, childMap)
    populateInto(path.join(dirPath, dir.name), childMap, includeContent)
  }

  for (const file of files) {
    const fullPath = path.join(dirPath, file.name)
    const stat = fs.statSync(fullPath)
    const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : undefined
    const meta = new Y.Map()
    const isBinary = ext ? BINARY_EXTENSIONS.has(ext) : false
    if (includeContent && !isBinary && stat.size <= MAX_FILE_SIZE) {
      const ytext = new Y.Text()
      try {
        const content = fs.readFileSync(fullPath, "utf-8")
        ytext.insert(0, content)
      } catch {
        // truly unreadable file — skip content
      }
      meta.set("content", ytext)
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

export interface WatchOptions extends PopulateOptions {}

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
          populateInto(filePath, childMap, includeContent)
        } else {
          const ext = baseName.includes(".") ? baseName.split(".").pop()!.toLowerCase() : undefined
          const isBinary = ext ? BINARY_EXTENSIONS.has(ext) : false
          const meta = new Y.Map()
          if (includeContent && !isBinary && stat.size <= MAX_FILE_SIZE) {
            const ytext = new Y.Text()
            try {
              const content = fs.readFileSync(filePath, "utf-8")
              ytext.insert(0, content)
            } catch {
              // truly unreadable file — skip content
            }
            meta.set("content", ytext)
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
          applyText(doc, ytext, content)
        } catch {
          // truly unreadable file — remove content from YDoc
          doc.transact(() => {
            if (node.get("content")) node.delete("content")
          })
        }
      } else if (stat.size > MAX_FILE_SIZE && ytext instanceof Y.Text) {
        // File grew too large — remove content from YDoc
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
