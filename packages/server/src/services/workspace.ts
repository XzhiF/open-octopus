import { randomUUID } from "crypto"
import fs from "fs"
import path from "path"
import os from "os"
import { WorkspaceDAO } from "../db/dao"
import type { WorkspaceRow } from "../db/types"
import { WORKSPACE_NAME_PATTERN } from "@octopus/shared"
import { logError } from "../file-logger"
import { getArchiveService } from "./archive/archive-service"
import { WorkspaceScaffold, DEFAULT_PIPELINE_YAML } from "./workspace-scaffold"
import { WorkspaceGit, type SpecWorktreeEntry } from "./workspace-git"
import { getAgentDir } from "./agent/paths"
import { resolveSelectableDirectory } from "./path-policy"
import {
  pipelineConfigPath,
  pipelineGuidePath,
  readWorkspaceConfig,
  writeWorkspaceConfig,
} from "./workspace-paths"

/**
 * Pipeline Guide — detailed reference for pipeline.yaml configuration.
 * Auto-generated as .octopus/pipeline-guide.md in the workspace.
 */
const PIPELINE_GUIDE_MD = `# Pipeline v2 配置指南

## 快速开始

\`pipeline.yaml\` 位于工作空间根目录的 \`.octopus/\` 下，控制工作流的执行行为。
没有此文件时，引擎使用 **fail_fast + 无重试** 的默认行为。

修改后下次执行自动生效，**无需重启服务**。

## 五大功能模块

### 1. Prompt 注入（prompts）

为 agent 节点注入额外的系统级指令。

| 配置 | 说明 |
|------|------|
| \`global\` | 字符串数组，注入到所有 agent 节点 |
| \`targeted\` | 按 workflow + node 精确匹配注入 |

\`\`\`yaml
prompts:
  global:
    - "所有代码修改必须通过 code-reviewer 审查"
  targeted:
    - workflow: "hermes-dev-flow"
      node: "e2e-test"
      prompt: "使用 Playwright 执行 E2E 测试"
    - workflow: "*"
      node: "*"
      prompt: "禁止执行 pkill 或 killall 命令"
\`\`\`

总长度限制 5000 字符，超出时按优先级截断。

### 2. 全局 Hook（hooks）

在 workflow 级别未定义 hook 时，pipeline 级 hook 作为 fallback。

**优先级规则**：按事件类型独立判断（非整体替换）
- workflow 定义了该事件（包括 \`[]\`）→ 使用 workflow hooks
- workflow 未定义该事件 → 使用 pipeline hooks

支持事件：\`on_node_success\`、\`on_node_failure\`、\`on_workflow_failure\`、\`on_cancel\`、\`on_interrupt\`、\`on_retry\`、\`on_success\`、\`on_complete\`

\`\`\`yaml
hooks:
  on_workflow_failure:
    - id: notify-fail
      type: bash
      bash: hermes send -t "$vars.notify_target" "❌ 失败"
  on_node_success:
    - id: log-success
      type: bash
      bash: echo "✅ $hook.node_id 完成 ($hook.duration_ms ms)"
\`\`\`

### 3. 失败策略（execution.failure_strategy）

| 策略 | 行为 | 适用场景 |
|------|------|---------|
| \`fail_fast\` | 任一节点失败，立即中止 | 关键路径、部署流程 |
| \`continue\` | 标记失败节点，继续后续 | 非关键节点可容忍失败 |
| \`skip\` | 失败节点 + 级联跳过下游 | 下游依赖失败节点无意义 |

**终态说明：**
- \`completed\` — 所有节点成功
- \`completed_with_failures\` — 部分失败但执行完毕
- \`failed\` — 因失败中止

### 4. 自动重试（retry）

#### 退避策略

| 类型 | 公式 | 示例（initial=5s） |
|------|------|-------------------|
| \`fixed\` | 恒定 | 5s, 5s, 5s, ... |
| \`exponential\` | initial × multiplier^(n-1) | 5s, 10s, 20s, 40s, ... |
| \`linear\` | initial + increment × (n-1) | 5s, 10s, 15s, 20s, ... |

#### 错误分类

| 条件 | 默认重试？ |
|------|-----------|
| \`exit_code_nonzero\` | ✅ |
| \`timeout\` | ✅ |
| \`agent_stream_error\` | ✅ |
| \`transient_error\` | ✅ |
| \`approval_rejected\` | ❌ |
| \`user_cancelled\` | ❌ |
| \`config_error\` | ❌ |

#### 节点级覆盖

\`\`\`yaml
retry:
  overrides:
    deploy-prod:
      max_attempts: 1        # 部署不重试
    "test-*":
      max_attempts: 5        # glob 匹配
\`\`\`

### 5. Checkpoint 中断恢复（checkpoint）

**存储位置：** \`.octopus/checkpoints/{executionId}/\`

| 配置 | 默认值 | 说明 |
|------|--------|------|
| \`enabled\` | \`true\` | 是否启用 |
| \`save_on\` | \`per-node\` | 保存时机 |
| \`max_checkpoints\` | \`10\` | 最多保留数 |
| \`ttl\` | \`86400\` | 有效期（秒） |
| \`max_size_bytes\` | \`1048576\` | 大小上限（1MB） |

**中断恢复流程：**
1. 服务重启 → 检测 \`running\` 状态的执行
2. 设置 \`pending_resume\`（\`resume_on_interrupt: auto\` 时）
3. 从最近 checkpoint 恢复
4. 最多恢复 \`auto_resume_max_attempts\` 次

## 完整示例

\`\`\`yaml
apiVersion: octopus/v2
kind: Pipeline

prompts:
  global:
    - "所有代码修改必须通过审查"
  targeted:
    - workflow: "hermes-dev-flow"
      node: "e2e-test"
      prompt: "使用 Playwright"

hooks:
  on_workflow_failure:
    - id: notify-fail
      type: bash
      bash: hermes send -t "$vars.notify_target" "❌ 失败"

execution:
  failure_strategy: continue
  resume_on_interrupt: auto
  auto_resume_max_attempts: 3
  auto_resume_delay: 10

retry:
  default:
    max_attempts: 3
    backoff:
      type: exponential
      initial_delay: 10
      max_delay: 120
  overrides:
    deploy:
      max_attempts: 1

checkpoint:
  enabled: true
  save_on: per-node
\`\`\`

## 向后兼容

- 无 \`pipeline.yaml\` → 行为与旧版本完全一致
- \`failure_strategy\` 未指定 → 默认 \`fail_fast\`
- \`retry.default.max_attempts\` 未指定 → 默认 \`3\`
- \`checkpoint.enabled\` 未指定 → 默认 \`true\`
- v1 格式自动升级到 v2
`

export class WorkspaceService {
  private dao: WorkspaceDAO
  private scaffold = new WorkspaceScaffold()
  private git = new WorkspaceGit()

  constructor(dao?: WorkspaceDAO) {
    this.dao = dao!
  }

  /**
   * The persistent main-agent workspace (cwd = ~/.octopus/agent). It is a real
   * workspace row so the Yjs file tree / file APIs work, but it is not
   * scaffolded with projects/workflows/logs/state (the agent dir is shared).
   */
  ensureMainWorkspace(): WorkspaceRow {
    const existing = this.dao.findAll(undefined, "main").find((w) => w.name === "main-agent")
    if (existing) return existing
    const id = randomUUID()
    const now = new Date().toISOString()
    this.dao.insert({
      id,
      name: "main-agent",
      repo_group: null,
      description: "Main Agent 工作区（默认 cwd）",
      status: "active",
      path: getAgentDir(),
      source: "main",
      archive_status: null,
      created_at: now,
      updated_at: now,
    })
    return this.dao.findById(id)!
  }

  /**
   * Register an existing directory as a workspace WITHOUT scaffolding subdirs.
   * Used by the chat cwd picker when the user selects an arbitrary directory;
   * the Yjs tree / file APIs only need the path + a stable workspace id.
   */
  attachDirectory(input: { name?: string; path: string; source?: string; repo_group?: string | null }): WorkspaceRow {
    // 允许 home 之外的项目目录（如 C:\MiYuan\ai\kpi-10），只挡系统敏感目录。
    // 策略在 path-policy 里按 Windows / macOS / Linux 分别维护。
    const resolved = resolveSelectableDirectory(input.path)
    const existing = this.dao.findByPath(resolved)
    if (existing) return existing
    const id = randomUUID()
    const now = new Date().toISOString()
    const base = path.basename(resolved).replace(/[^a-zA-Z0-9_-]/g, "-") || "workspace"
    this.dao.insert({
      id,
      name: `${base}-${id.slice(0, 6)}`,
      repo_group: input.repo_group ?? null,
      description: "Chat cwd",
      status: "active",
      path: resolved,
      source: input.source ?? "user",
      archive_status: null,
      created_at: now,
      updated_at: now,
    })
    return this.dao.findById(id)!
  }

  create(input: { name: string; repo_group?: string | null; description?: string; path: string; repos?: string[]; branch?: string }): WorkspaceRow & { worktreeStatus?: { created: number; failed: string[] } } {
    // 禁中文命名 (2026-09-20)：name 直接进目录名 + git 分支名（branchName 兜底），
    // route 层已 400，这里挡住内部新调用方漏网。
    if (!WORKSPACE_NAME_PATTERN.test(input.name)) {
      throw new Error(`workspace 名称非法: "${input.name}" — 仅允许英文字母、数字、下划线、连字符`)
    }
    const id = randomUUID()
    const now = new Date().toISOString()
    const resolvedPath = input.path.replace(/^~/, os.homedir())
    const branchName = input.branch || input.name
    if (!fs.existsSync(resolvedPath)) {
      fs.mkdirSync(resolvedPath, { recursive: true })
    }

    const subdirs = ["projects", "workflows", "logs", "state"]
    for (const dir of subdirs) {
      const dirPath = path.join(resolvedPath, dir)
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true })
      }
    }

    // Create .octopus directory structure (checkpoints, rules, etc.)
    const octopusDir = path.join(resolvedPath, ".octopus")
    if (!fs.existsSync(octopusDir)) {
      fs.mkdirSync(octopusDir, { recursive: true })
    }
    const checkpointsDir = path.join(octopusDir, "checkpoints")
    if (!fs.existsSync(checkpointsDir)) {
      fs.mkdirSync(checkpointsDir, { recursive: true })
    }

    // Auto-generate pipeline.yaml (under .octopus/, never at the repo root)
    const pipelinePath = pipelineConfigPath(resolvedPath)
    if (!fs.existsSync(pipelinePath)) {
      fs.mkdirSync(path.dirname(pipelinePath), { recursive: true })
      fs.writeFileSync(pipelinePath, DEFAULT_PIPELINE_YAML, "utf-8")
    }

    // Auto-generate pipeline-guide.md — detailed reference for pipeline.yaml
    const guidePath = pipelineGuidePath(resolvedPath)
    if (!fs.existsSync(guidePath)) {
      fs.mkdirSync(path.dirname(guidePath), { recursive: true })
      fs.writeFileSync(guidePath, PIPELINE_GUIDE_MD, "utf-8")
    }

    // Create .octopus/code-dev-copilot-rules directory and copy template rules
    const rulesDir = path.join(resolvedPath, ".octopus", "code-dev-copilot-rules")
    if (!fs.existsSync(rulesDir)) {
      fs.mkdirSync(rulesDir, { recursive: true })
    }
    this.scaffold.copyRulesTemplate(rulesDir, input.repo_group ?? "")

    // Write config.json (bridge to CLI workspace system)
    this.scaffold.writeConfigJson(resolvedPath, input.name, input.repos ?? [], branchName)
    // Copy octo-dev-copilot skill to workspace for Claude Code
    this.scaffold.copySkill(resolvedPath)
    // Copy core agents (devil-advocate, architecture-explorer) to workspace
    this.scaffold.copyAgents(resolvedPath)

    this.dao.insert({
      id, name: input.name, repo_group: input.repo_group ?? null,
      description: input.description ?? null,
      status: "active", path: input.path,
      archive_status: null,
      created_at: now, updated_at: now,
    })

    // Full instructions → .octopus/CLAUDE.md; root CLAUDE.md gets a pointer line.
    this.scaffold.writeWorkspaceClaudeMd(resolvedPath, input.name)

    // Init worktrees - will overwrite CLAUDE.md with full version on success
    let worktreeStatus: { created: number; failed: string[] } | undefined
    if (input.repos && input.repos.length > 0) {
      worktreeStatus = this.git.initWorktreesSync(resolvedPath, input.repos, input.repo_group ?? "", input.name, branchName)
    }

    const workspace = this.getById(id)!
    return { ...workspace, worktreeStatus }
  }

  /**
   * Create a workspace from a scheduler spec.
   * Each scheduler execution creates a fresh workspace with new worktrees.
   */
  createFromSpec(input: {
    repo_group?: string | null
    name: string
    /** task-board-title 改版: task 触发起工作区时把任务标题写进描述字段。 */
    description?: string | null
    projects: Array<{ name: string; source_path: string; group?: string }>
    branch_prefix: string
    branch_suffix: string
    /** 分支计划（2026-11-24）：每仓 fork 点 / PR 落点；缺省走仓库默认分支。 */
    branch_plan?: Record<string, { base?: string; target?: string }>
    // ADR-0021 票03: a task workspace is built by the built-in task-lifecycle job and
    // belongs to a TASK (`workspaces.task_id`). `source_schedule_id` stays for job
    // workspaces, which are still created by the pump. Task rows never carry a schedule
    // id — that indirection is exactly what this refactor removed.
    source: 'scheduler' | 'task'
    source_schedule_id?: string | null
    task_id?: string | null
    workflow_chain: Array<{ workflow_ref: string; input_values: Record<string, string> }>
  }): WorkspaceRow {
    const id = randomUUID()
    const now = new Date().toISOString()

    // Resolve workspace path: ~/.octopus/workspaces/{name}
    // Windows-safe dir (task-ws-name 冒号缺陷修复 2026-09-05): the DISPLAY name
    // (`task:{标题}-MMDD-HHmmss`) legally contains `:` for DB/UI purposes, but
    // it was also used verbatim as the directory name → `mkdir 'task:foo'`
    // throws ENOENT on Windows and killed every v4 first-trigger. The directory
    // is now the filesystem-sanitized form; `workspaces.name` / config.json
    // keep the display name (downstream all consume the row's `path`, and
    // /importable reconstructs paths from actual dir entries — both stay
    // consistent).
    // 禁中文命名 (2026-09-20)：sanitize 从「剥 8 个保留字符（中文存活进目录名）」
    // 升级为「只留 [A-Za-z0-9_-]」。上游 task-ws-name 已产出纯 ASCII 名，这里是
    // 防御层（老数据/旁路调用兜底）；剥空 → ws-{ts} 保证目录名永远合法非空。
    const dirName = input.name.replace(/[^a-zA-Z0-9_-]/g, "") || `ws-${Date.now()}`
    const octopusHome = process.env.OCTOPUS_HOME ?? path.join(os.homedir(), ".octopus")
    const wsDir = path.join(octopusHome, "workspaces", dirName)
    // task-phase-redesign (ticket 05, K12 / 票03暗雷#3): the old behavior was
    // `rmSync(wsDir, recursive)` + rebuild. With the v4 model a workspace is no
    // longer disposable — it is the ONE bound task home (tasks.workspace_id)
    // carrying un-collected round evidence (fix-feedback-rN.md, in-flight
    // worktrees). A same-name collision now means "someone is trying to rebuild
    // a live workspace": refuse LOUDLY instead of destroying it. The caller
    // (WorkflowExecutor.execute) already funnels throws into
    // schedule_executions.error_summary — no silent data loss on any path.
    if (fs.existsSync(wsDir)) {
      throw new Error(
        `Workspace directory already exists, refusing to overwrite: ${wsDir} ` +
          `(a reused task workspace must BIND to the existing one, not rebuild it)`,
      )
    }
    fs.mkdirSync(wsDir, { recursive: true })

    // Create subdirectories
    for (const dir of ["projects", "workflows", "logs", "state"]) {
      fs.mkdirSync(path.join(wsDir, dir), { recursive: true })
    }

    // Create .octopus directory structure
    fs.mkdirSync(path.join(wsDir, ".octopus", "checkpoints"), { recursive: true })

    // Auto-generate pipeline.yaml (under .octopus/)
    const pipelinePath = pipelineConfigPath(wsDir)
    fs.mkdirSync(path.dirname(pipelinePath), { recursive: true })
    fs.writeFileSync(pipelinePath, DEFAULT_PIPELINE_YAML, "utf-8")

    // Copy rules templates
    const rulesDir = path.join(wsDir, ".octopus", "code-dev-copilot-rules")
    fs.mkdirSync(rulesDir, { recursive: true })
    this.scaffold.copyRulesTemplate(rulesDir, input.repo_group ?? "")

    // Copy skills & agents
    this.scaffold.copySkill(wsDir)
    this.scaffold.copyAgents(wsDir)

    // Copy built-in workflows from ~/.octopus/resources/installed/workflows/
    this.scaffold.copyBuiltInWorkflows(wsDir)

    // Write workspace config under .octopus/ with scheduler-specific fields
    const configData: Record<string, unknown> = {
      name: input.name,
      repo_group: input.repo_group ?? null,
      source: input.source,
      // ensureWorktreesForReuse reads config.repos back for the self-heal; the two
      // provenance keys stay here so a workspace directory alone can still be traced.
      source_schedule_id: input.source_schedule_id ?? null,
      task_id: input.task_id ?? null,
      workflow_chain: input.workflow_chain.slice(1), // remaining chain (root is triggered immediately)
      repos: [],
      created: now,
    }
    writeWorkspaceConfig(wsDir, configData)

    // Write workspace instructions (.octopus/CLAUDE.md) + root pointer line
    this.scaffold.writeWorkspaceClaudeMd(wsDir, input.name)

    // Initialize worktrees from ProjectSpec — BEFORE the DB row exists, and with
    // a best-effort directory rollback (trigger-prebuild 2026-09-08). The old
    // order (insert → worktrees) let a mid-loop initWorktreesFromSpec throw
    // leave a half-built workspace: live DB row + scaffold dir but NO worktrees
    // — exactly the "workspace 里 projects 没建 worktree" user symptom. Now a
    // throw means: nothing was persisted, the dir is gone, the caller (trigger
    // 409 / executor error_summary) sees a clean failure.
    // Empty source_path is resolved from repo registry (DB) via resolveRepoPath;
    // resolution failures THROW (G3 fix: no silent skip).
    try {
      this.git.initWorktreesFromSpec(wsDir, input.projects, input.branch_prefix, input.branch_suffix, input.name, input.repo_group ?? "", input.branch_plan ?? {})
    } catch (err: unknown) {
      try {
        fs.rmSync(wsDir, { recursive: true, force: true })
      } catch {
        // rm 自身失败（占用/权限）→ 目录残留但无 DB 行；下次触发时间戳不同名
        // 不撞 refuse-overwrite，stale worktree 注册由 worktree prune 回收。
        console.error(`[WorkspaceService] worktree rollback failed for ${wsDir} (dir may linger, non-fatal):`, err instanceof Error ? err.message : String(err))
      }
      throw err
    }

    // DB INSERT with source tracking (after worktrees — see rollback note above)
    this.dao.insert({
      id, name: input.name, repo_group: input.repo_group ?? null,
      description: input.description ?? null,
      status: "active", path: wsDir,
      source: input.source, source_schedule_id: input.source_schedule_id ?? null,
      task_id: input.task_id ?? null,
      archive_status: null,
      created_at: now, updated_at: now,
    })

    return this.getById(id)!
  }

  /**
   * 复用已绑定 workspace 时的 worktree 自愈（trigger-prebuild 2026-09-08）。
   *
   * v4 任务一 task 一 ws（K4）：trigger 预建 / executor 复用都会跳过
   * createFromSpec —— 若 worktree 目录被带外删除（手动 rm、磁盘清理、
   * 半建事故前的旧数据），复用路径过去会静默带着空 projects/ 起跑。本方法
   * 逐 config.repos 项 `worktreeAlive` 校验，缺失项按**原分支**经
   * initWorktreeOne 重建（branch 已存在于主仓 → checkout 回退路径），并回写
   * 元数据。user-workspace（initWorktreesSync 产物，无 branch 字段）项跳过 —
   * 它们不在 v4 复用路径上。throw 语义与 createFromSpec 一致（loud，交调用方
   * 的 catch 归入 error_summary / 409）。
   */
  ensureWorktreesForReuse(ws: WorkspaceRow): { rebuilt: string[] } {
    const raw = readWorkspaceConfig(ws.path)
    if (!raw) {
      return { rebuilt: [] } // 无可用 workspace 配置：无从核对，留给既有失败通道
    }
    const entries = Array.isArray(raw.repos) ? (raw.repos as Array<{ name: string; main_path?: string; worktree_path?: string; branch?: string; group?: string; base_branch?: string; target_branch?: string }>) : []

    const resolved: SpecWorktreeEntry[] = []
    const rebuilt: string[] = []
    for (const e of entries) {
      if (!e.branch || !e.worktree_path) {
        continue // user-ws 形态（无 branch）— v4 复用路径不触碰
      }
      if (this.git.worktreeAlive(e.worktree_path)) {
        resolved.push({
          name: e.name, main_path: e.main_path ?? "", worktree_path: e.worktree_path, branch: e.branch,
          ...(e.group ? { group: e.group } : {}),
          ...(e.base_branch ? { base_branch: e.base_branch } : {}),
          ...(e.target_branch ? { target_branch: e.target_branch } : {}),
        })
        continue
      }
      const fresh = this.git.initWorktreeOne(
        ws.path,
        { name: e.name, source_path: e.main_path ?? "", group: e.group },
        e.branch,
        ws.repo_group ?? "",
        {
          ...(e.base_branch ? { baseRef: e.base_branch } : {}),
          ...(e.target_branch ? { targetBranch: e.target_branch } : {}),
        },
      )
      rebuilt.push(e.name)
      resolved.push(fresh)
      console.log(`[WorkspaceService] worktree self-healed for reused ws ${ws.id}: ${e.name} → ${fresh.worktree_path}`)
    }

    if (rebuilt.length > 0) {
      this.git.writeSpecWorktreeMeta(ws.path, resolved, ws.name)
    }
    return { rebuilt }
  }

  ensureWorktreesForProjects(
    ws: WorkspaceRow,
    projects: Array<{ name: string; source_path: string; group?: string }>,
    branchPrefix: string,
    branchSuffix: string,
    plans: Record<string, { base?: string; target?: string }> = {},
  ): { created: string[] } {
    const wanted = projects.filter((p) => p.name && p.name !== "default")
    if (wanted.length === 0) return { created: [] }

    const raw = readWorkspaceConfig(ws.path)
    const entries: Array<{ name: string; main_path?: string; worktree_path?: string; branch?: string; group?: string; base_branch?: string; target_branch?: string }> =
      raw && Array.isArray(raw.repos) ? (raw.repos as Array<{ name: string; main_path?: string; worktree_path?: string; branch?: string; group?: string; base_branch?: string; target_branch?: string }>) : []

    const branchName = `${branchPrefix}-${branchSuffix}`
    const resolved: SpecWorktreeEntry[] = []
    const created: string[] = []
    for (const project of wanted) {
      const existing = entries.find((entry) => entry.name === project.name)
      const plan = plans[project.name]
      if (
        existing?.worktree_path &&
        existing.branch &&
        this.git.worktreeAlive(existing.worktree_path)
      ) {
        // 复用已有 worktree：分支不重建。落点（target）按「已有记录 > 本次解析」
        // 补齐 —— 老 workspace 的 config 没有它，归档 PR 需要；base 不补：
        // 既有分支的真实 fork 点已不可变，写一个没发生过的 base 只会误导下游。
        resolved.push({
          name: existing.name,
          main_path: existing.main_path ?? "",
          worktree_path: existing.worktree_path,
          branch: existing.branch,
          ...(existing.group ? { group: existing.group } : {}),
          ...(existing.base_branch ? { base_branch: existing.base_branch } : {}),
          ...(existing.target_branch || plan?.target
            ? { target_branch: existing.target_branch ?? plan?.target }
            : {}),
        })
        continue
      }
      const fresh = this.git.initWorktreeOne(ws.path, project, branchName, ws.repo_group ?? "", {
        ...(plan?.base ? { baseRef: plan.base } : {}),
        ...(plan?.target ? { targetBranch: plan.target } : {}),
      })
      created.push(project.name)
      resolved.push(fresh)
    }

    if (resolved.length > 0) {
      this.git.writeSpecWorktreeMeta(ws.path, resolved, ws.name)
    }
    return { created }
  }

  /** Remove a shell workspace (draft deletion): no archive, no history. */
  deleteShell(id: string): boolean {
    const ws = this.getById(id)
    if (!ws) return false
    try {
      fs.rmSync(ws.path.replace(/^~/, os.homedir()), { recursive: true, force: true })
    } catch (err: unknown) {
      console.error(`[workspace] deleteShell rm failed for ${ws.path}:`, err instanceof Error ? err.message : String(err))
    }
    this.dao.deleteById(id)
    return true
  }

  list(repoGroup?: string, source?: 'user' | 'scheduler' | 'all'): WorkspaceRow[] {
    return this.dao.findAll(repoGroup, source)
  }

  getById(id: string): WorkspaceRow | undefined {
    return this.dao.findById(id) ?? undefined
  }

  update(id: string, input: { name?: string; repo_group?: string | null; description?: string; status?: string }): WorkspaceRow | undefined {
    const existing = this.getById(id)
    if (!existing) return undefined

    const fields: Record<string, unknown> = {}
    if (input.name !== undefined) fields.name = input.name
    if (input.repo_group !== undefined) fields.repo_group = input.repo_group
    if (input.description !== undefined) fields.description = input.description
    if (input.status !== undefined) fields.status = input.status

    if (Object.keys(fields).length === 0) return existing

    this.dao.update(id, fields)
    return this.getById(id)!
  }

  async delete(id: string): Promise<boolean> {
    const ws = this.getById(id)
    if (!ws) return false

    // Two-phase archive before cascade delete
    const archiveSvc = getArchiveService()
    if (archiveSvc) {
      try {
        await archiveSvc.archiveWorkspaceRecords(id, this.dao)
      } catch (err) {
        logError("workspace archive during delete failed", err, { workspaceId: id })
        // Don't cascade delete if archive failed — data preservation
        throw err
      }
    }

    // Cascade delete: workspace + all related records (executions, chat, etc.)
    this.dao.cascadeDeleteByWorkspace(id)

    // ── 文件系统异步删除（不阻塞事件循环） ──
    const resolvedPath = ws.path.replace(/^~/, os.homedir())
    if (fs.existsSync(resolvedPath)) {
      fs.promises
        .rm(resolvedPath, { recursive: true, force: true })
        .catch((err) => {
          // 后台删除失败不影响 API 响应，仅记录日志
          console.error(`[workspace] Failed to delete directory ${resolvedPath}:`, err)
        })
    }

    return true
  }
}
