// draft 任务删除时的 workspace 护栏（2026-12-14 用户）：
// deleteTask 只允许删「任务自己的 shell」（workspaces.task_id = 本任务）。
// 舱工作区 / 用户已有工作区跟着任务一起被 deleteShell(rm -rf) 是事故。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import Database from "better-sqlite3"
import fs from "fs"
import os from "os"
import path from "path"
import { applySchema } from "../db/schema"
import { SSEService } from "../services/sse"
import { TasksService } from "../services/tasks/tasks-service"
import { TaskHomeService } from "../services/tasks/task-home-service"
import type { WorkspaceRow } from "../db/types"
import type { WorkspaceService } from "../services/workspace"

const NOW = "2026-12-14T02:00:00.000Z"

let db: Database.Database
let tmpDir: string
let service: TasksService
let deleteShell: ReturnType<typeof vi.fn>
const workspaces = new Map<string, Partial<WorkspaceRow>>()

function insertDraftTask(id: string, workspaceId: string): void {
  db.prepare(`
    INSERT INTO tasks (id, repo_group, name, status, task_spec, workspace_id,
      workflow_ref, version, created_at, updated_at)
    VALUES (?, NULL, ?, 'draft', '{"format":"v4"}', ?, NULL, 1, ?, ?)
  `).run(id, `任务 ${id}`, workspaceId, NOW, NOW)
}

beforeAll(() => {
  db = new Database(":memory:")
  applySchema(db)
  tmpDir = path.join(os.tmpdir(), `test-task-del-ws-${Date.now()}`)
  fs.mkdirSync(tmpDir, { recursive: true })
  deleteShell = vi.fn()

  workspaces.set("ws-cabin", { id: "ws-cabin", task_id: null, cabin_id: "cabin-1", path: path.join(tmpDir, "cabin") })
  workspaces.set("ws-own", { id: "ws-own", task_id: "task-own", cabin_id: null, path: path.join(tmpDir, "own") })
  workspaces.set("ws-user", { id: "ws-user", task_id: null, cabin_id: null, path: path.join(tmpDir, "user") })

  const ws = {
    getById: vi.fn((id: string) => workspaces.get(id)),
    deleteShell,
  } as unknown as WorkspaceService

  service = new TasksService(
    db, new SSEService(), undefined,
    new TaskHomeService(path.join(tmpDir, "octopus-home")),
    undefined, null, null, ws,
  )
})

afterAll(() => {
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe("deleteTask — 只删任务自己的 workspace shell", () => {
  it("舱工作区：任务删除不动 workspace", () => {
    insertDraftTask("task-cabin", "ws-cabin")
    expect(service.deleteTask("task-cabin")).toEqual({ ok: true })
    expect(deleteShell).not.toHaveBeenCalled()
    expect(
      (db.prepare("SELECT deleted_at FROM tasks WHERE id = ?").get("task-cabin") as { deleted_at: string | null }).deleted_at,
    ).not.toBeNull()
  })

  it("用户已有工作区（无 task_id）：同样不动", () => {
    insertDraftTask("task-user", "ws-user")
    service.deleteTask("task-user")
    expect(deleteShell).not.toHaveBeenCalled()
  })

  it("任务自己的 shell（task_id = 本任务）：跟着草稿一起删", () => {
    insertDraftTask("task-own", "ws-own")
    service.deleteTask("task-own")
    expect(deleteShell).toHaveBeenCalledWith("ws-own")
  })
})
