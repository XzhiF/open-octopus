// 文件树剪枝口径（唯一实现 · 2026-12-03 目录统一）
//
// 背景：classic 的 Yjs 文件树（services/yjs.ts）与 cockpit 的只读扫描
// （services/local-tree.ts）各维护了一份跳过名单，两边不一致 —— 切数据源后
// 用户会看到同一目录里「多了/少了东西」。剪枝口径收到这里，两边共用。
//
// 注意两类规则不要混：
//   · TREE_PRUNE_DIRS —— 任何目录名命中就不进屋（node_modules 这类重目录）；
//   · YJS_ALLOWED_DOT_DIRS —— Yjs 侧的额外规则：**除白名单外所有 dot 目录**都不进屋。
//     （local-tree 不做这条：它只在扫描时按 TREE_PRUNE_DIRS 剪枝，dot 目录照常列。）

/** 重目录：名字命中即整棵子树跳过（构建产物 / 依赖 / 缓存 / 并行工作树）。 */
export const TREE_PRUNE_DIRS: ReadonlySet<string> = new Set([
  // 版本库与依赖
  ".git",
  "node_modules",
  "bower_components",
  "vendor",
  ".venv",
  "venv",
  // 构建产物
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".cache",
  // 质量与缓存
  "coverage",
  "__pycache__",
  // Octopus 自己的并行工作树（不是业务目录）
  ".worktrees",
])

/** Yjs 侧放行的 dot 目录（其余 dot 目录一并不进屋，与旧行为一致）。 */
export const YJS_ALLOWED_DOT_DIRS: ReadonlySet<string> = new Set([
  ".claude",
  ".octopus",
  ".scratch",
  ".task",
])

/** 目录名是否不该进屋（不区分 dot 规则）。 */
export function isPrunedDirName(name: string): boolean {
  return TREE_PRUNE_DIRS.has(name)
}

/** Yjs 侧：这个目录名是否整棵跳过（dot 规则 + 重目录）。 */
export function isPrunedForYjs(name: string): boolean {
  if (TREE_PRUNE_DIRS.has(name)) return true
  if (name.startsWith(".") && !YJS_ALLOWED_DOT_DIRS.has(name)) return true
  return false
}

/** 相对路径里是否有任何一段被剪枝（watcher 事件过滤；兼容 / 与 \ 分隔符）。 */
export function hasPrunedSegment(relPath: string): boolean {
  if (!relPath) return false
  for (const seg of relPath.split(/[\\/]+/)) {
    if (seg && TREE_PRUNE_DIRS.has(seg)) return true
  }
  return false
}

/** chokidar ignored 正则片段：目录名清单（转义后 join）。 */
export function pruneDirPattern(): string {
  return [...TREE_PRUNE_DIRS]
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")
}

/**
 * Yjs watcher 的 ignored 正则：
 *   · 重目录（按 Linux / Windows 分隔符匹配）；
 *   · Yjs 的白名单之外的 dot 目录；
 *   · 二进制/编译产物扩展名（classic 旧口径，避免把 .class/.jar 塞进 doc）。
 *
 * 语义与 populateFromDisk 的剪枝一致 —— 否则会出现「扫描不进屋、watcher 却把
 * 新文件塞进来」的不一致。
 */
export const YJS_IGNORE_RE = new RegExp(
  [
    `(^|[\\\\/])(?:${pruneDirPattern()})([\\\\/]|$)`,
    `(^|[\\\\/])\\.(?!claude($|[\\\\/])|octopus($|[\\\\/])|scratch($|[\\\\/])|task($|[\\\\/]))`,
    `\\.(class|jar|war|ear|o|so|dll|exe|pyc|rbc|beam|node|wasm)$`,
  ].join("|"),
)
