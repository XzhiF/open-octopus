// 文件树寻址 —— 把「哪个根」收敛成一个可共享的主键（2026-12-03 目录统一）
//
// 两套 UI 的入口名不同，但落到同一个磁盘根：
//   workspace:<workspaceId>        classic 目录窗（workspace.path）
//   cabin:<cabinId>                全域目录窗 · 本舱 cwd（cabin.path）
//   cabin:<cabinId>:repo:<name>    全域目录窗 · 项目（worktree_path ?? main_path）
//   task:<taskId>                  作业详情「文件」页签（task home）
//
// 因为「建舱时 cabin.path 本身就登记为一条 workspace」，第一种与第二种会解析到
// 同一个 root，于是 rootKey 相同 → 服务端同一个 Y.Doc、同一个 chokidar watcher。
// 这就是「classic 与全舱共用一份 Yjs 实例」的落地方式。
//
// 安全：scope 由前端给，但根只能由服务端查库/查舱籍得出 —— 前端永远不能自造
// 磁盘路径。解析不出来就拒连（不降级成「随便一个空 doc」）。

import crypto from "crypto"
import path from "path"
import type { CabinRepoEntry } from "./cabin/cabin-repos"

export type TreeScopeKind = "workspace" | "cabin" | "cabin-repo" | "task"

/** full = 结构 + 文件内容（可写根）；structure = 只有结构（只读根）。 */
export type TreeMode = "full" | "structure"

export interface TreeScopeTarget {
  /** 原始 scope 字符串（room 名）。 */
  scope: string
  kind: TreeScopeKind
  /** 绝对根目录。 */
  root: string
  /** Y.Doc 主键：同一根的多个入口拿到同一个 key。 */
  rootKey: string
  writable: boolean
  mode: TreeMode
}

export interface TreeScopeResolver {
  findWorkspacePath(id: string): string | null
  findCabinPath(id: string): string | null
  findRepoRoot(cabinId: string, repoName: string): string | null
  /** task home 目录（作业详情「文件」页签）；未知任务 → null。 */
  findTaskHome(taskId: string): string | null
  /** D1=A：舱 cwd / 舱内 projects 工作树 / 带 task 的 workspace 才可写。 */
  isWritableRoot(root: string): boolean
}

let resolver: TreeScopeResolver | null = null

export function setTreeScopeResolver(next: TreeScopeResolver | null): void {
  resolver = next
}

export function getTreeScopeResolver(): TreeScopeResolver | null {
  return resolver
}

/** 根目录归一化（Windows 大小写不敏感 → 同一目录只有一个 key）。 */
export function normalizeRoot(root: string): string {
  const resolved = path.resolve(root)
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

export function rootKeyFor(root: string): string {
  const digest = crypto.createHash("sha1").update(normalizeRoot(root)).digest("hex")
  return `t:${digest.slice(0, 16)}`
}

export interface ParsedScope {
  kind: TreeScopeKind
  workspaceId?: string
  cabinId?: string
  repoName?: string
  taskId?: string
}

/** 解析 scope 语法；语法不对返回 null（不碰磁盘）。 */
export function parseScope(scope: string): ParsedScope | null {
  if (!scope) return null
  const parts = scope.split(":")
  const head = parts[0]
  if (head === "workspace") {
    const id = parts.slice(1).join(":")
    return id ? { kind: "workspace", workspaceId: id } : null
  }
  if (head === "cabin") {
    const cabinId = parts[1]
    if (!cabinId) return null
    if (parts.length === 2) return { kind: "cabin", cabinId }
    if (parts[2] === "repo") {
      const raw = parts.slice(3).join(":")
      // WS 侧整条 pathname 已经 decode 过一次；这里再解一次可能撞上裸 %。
      let repoName = raw
      try {
        repoName = decodeURIComponent(raw)
      } catch {
        repoName = raw
      }
      return repoName ? { kind: "cabin-repo", cabinId, repoName } : null
    }
    return null
  }
  if (head === "task") {
    // taskId 本身是 uuid，带 : 也不会出现；仍用 join 保证与 workspace 同口径。
    const id = parts.slice(1).join(":")
    return id ? { kind: "task", taskId: id } : null
  }
  return null
}

/**
 * scope → { root, rootKey, writable, mode }。
 * resolver 未装配（启动早期 / 单测）或根查不到 → null，调用方必须拒绝连接。
 */
export function resolveTreeScope(scope: string): TreeScopeTarget | null {
  const parsed = parseScope(scope)
  if (!parsed || !resolver) return null

  let root: string | null = null
  if (parsed.kind === "workspace") {
    root = resolver.findWorkspacePath(parsed.workspaceId!)
  } else if (parsed.kind === "cabin") {
    root = resolver.findCabinPath(parsed.cabinId!)
  } else if (parsed.kind === "task") {
    root = resolver.findTaskHome(parsed.taskId!)
  } else {
    root = resolver.findRepoRoot(parsed.cabinId!, parsed.repoName!)
  }
  if (!root) return null

  const abs = path.resolve(root.replace(/^~/, process.env.HOME ?? process.env.USERPROFILE ?? "~"))
  const writable = resolver.isWritableRoot(abs)
  return {
    scope,
    kind: parsed.kind,
    root: abs,
    rootKey: rootKeyFor(abs),
    writable,
    mode: writable ? "full" : "structure",
  }
}

// ── 组合根装配 ──────────────────────────────────────────────────────

export interface TreeScopeDeps {
  workspaceDAO: {
    findPathById(id: string): string | null
    findByPath(p: string): { task_id?: string | null } | null
  }
  cabin: {
    get(id: string): { path: string }
    /** 全量舱列表（含草稿 / 打盹）—— 只用来判「这个根是某舱 cwd 或舱内工作树」。 */
    list(): Array<{ path: string }>
    listRepos(id: string): CabinRepoEntry[]
  }
  /** 项目的绝对主仓路径（舱外/local 条目都走这个）。 */
  resolveRepoMainPath(cabinPath: string, entry: CabinRepoEntry): string | null
  /** task home 的绝对路径（作业详情「文件」页签）；未知任务返回 null。 */
  resolveTaskHome(taskId: string): string | null
}

/**
 * D1=A 的可写判定：
 *   · 某个舱的 cwd（= 该舱 workspace 的 path）；
 *   · 舱内 `projects/**` 下的工作树（worktree / checkout 都在这，主线永远不在这）；
 *   · workspace 行带 task_id（任务隔离区）。
 * 其余（尤其项目 main_path，比如共享主仓）一律只读。
 */
export function createTreeScopeResolver(deps: TreeScopeDeps): TreeScopeResolver {
  const isUnder = (child: string, parent: string): boolean => {
    const c = normalizeRoot(child)
    const p = normalizeRoot(parent)
    return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
  }

  return {
    findWorkspacePath: (id) => deps.workspaceDAO.findPathById(id),
    findCabinPath: (id) => {
      try {
        return deps.cabin.get(id).path || null
      } catch {
        return null
      }
    },
    findRepoRoot: (cabinId, repoName) => {
      try {
        const cabin = deps.cabin.get(cabinId)
        const entry = deps.cabin.listRepos(cabinId).find((r) => r.name === repoName)
        if (!entry) return null
        return entry.worktree_path ?? deps.resolveRepoMainPath(cabin.path, entry)
      } catch {
        return null
      }
    },
    findTaskHome: (taskId) => {
      try {
        return deps.resolveTaskHome(taskId)
      } catch {
        return null
      }
    },
    isWritableRoot: (root) => {
      let cabins: Array<{ path: string }> = []
      try {
        cabins = deps.cabin.list() ?? []
      } catch {
        // 舱列表不可用 → 退化到 workspace 判定
      }
      // 1) 舱 cwd
      if (cabins.some((c) => c.path && normalizeRoot(c.path) === normalizeRoot(root))) return true
      // 2) 舱内 projects/**（工作树）
      if (cabins.some((c) => c.path && isUnder(root, path.join(c.path, "projects")))) return true
      // 3) 绑定了任务的 workspace
      try {
        const row = deps.workspaceDAO.findByPath(root)
        if (row && row.task_id) return true
      } catch {
        // 查不到就是不可写（保守）
      }
      return false
    },
  }
}
