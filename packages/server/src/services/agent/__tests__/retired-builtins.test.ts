// packages/server/src/services/agent/__tests__/retired-builtins.test.ts
//
// 内置分身退役（2026-12-08）—— `RETIRED_BUILTIN_CLONES` 白名单清理。
//
// 钉住三件事（都是「删了分身不炸」的必要条件）：
//   1. 磁盘目录搬到 `<built-in>/.retired/`（**memory 保留**，不是 rm -rf）
//   2. DB `clones` 行删除
//   3. 引用它的历史会话改挂 workspace ——
//      不改的话这些会话点开会 404：打开时按 clone_name 去磁盘解析定义，解析不到就报错
//
// 还钉住「不该动的不动」：没有该退役的分身时，不写 .retired/ 也不碰任何会话。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import fs from "fs"
import path from "path"

const MOCK_HOME = vi.hoisted(() => {
  const p = require("path") as typeof import("path")
  const o = require("os") as typeof import("os")
  return p.join(o.tmpdir(), `octopus-test-retired-builtins-${process.pid}`)
})

vi.mock("../paths", async () => {
  const p = require("path") as typeof import("path")
  const actual = await vi.importActual<typeof import("../paths")>("../paths")
  const builtInRoot = p.join(MOCK_HOME, "agent", "built-in")
  return {
    ...actual,
    getOctopusHome: () => MOCK_HOME,
    getAgentDir: () => p.join(MOCK_HOME, "agent"),
    getBuiltInClonesDir: () => builtInRoot,
    getBuiltInCloneDir: (name: string) => p.join(builtInRoot, name),
    getBuiltInCloneMemoryDir: (name: string) => p.join(builtInRoot, name, "memory"),
  }
})

import { CloneInitService, RETIRED_BUILTIN_CLONES } from "../clone-init-service"

const builtInRoot = path.join(MOCK_HOME, "agent", "built-in")

/** 记录调用的假 DAO —— 只需要 retire 路径用到的那三个方法。 */
function fakeDAO(existing: string[] = []) {
  const rows = new Set(existing)
  const calls = { deleted: [] as string[], remapped: [] as Array<[string, string]> }
  return {
    dao: {
      findByName: (name: string) => (rows.has(name) ? { name } : null),
      insert: (row: { name: string }) => {
        rows.add(row.name)
        return {}
      },
      deleteByName: (name: string) => {
        rows.delete(name)
        calls.deleted.push(name)
        return { changes: 1 }
      },
      retireReferences: (name: string, fallback: string) => {
        calls.remapped.push([name, fallback])
        return 3
      },
    } as never,
    rows,
    calls,
  }
}

describe("内置分身退役（retireBuiltins）", () => {
  beforeEach(() => {
    fs.rmSync(MOCK_HOME, { recursive: true, force: true })
  })
  afterEach(() => {
    fs.rmSync(MOCK_HOME, { recursive: true, force: true })
  })

  it("白名单：archive 与 resource 都在（2026-12-08 用户拍板删除）", () => {
    expect([...RETIRED_BUILTIN_CLONES]).toContain("archive")
    // resource（资源操作专家）：零硬绑定、零会话，包装的能力是自包含的共享技能
    expect([...RETIRED_BUILTIN_CLONES]).toContain("resource")
  })

  it("目录搬进 .retired/ 且 memory 原样保留；DB 行删除；会话改挂 workspace", () => {
    // 造一个「装过 archive」的现场
    const archiveDir = path.join(builtInRoot, "archive")
    fs.mkdirSync(path.join(archiveDir, "memory", "daily"), { recursive: true })
    fs.writeFileSync(path.join(archiveDir, "persona.md"), "# Archive 分身\n")
    fs.writeFileSync(path.join(archiveDir, "memory", "long-term.md"), "旧经验\n")

    const { dao, calls } = fakeDAO(["archive"])
    const result = new CloneInitService().initBuiltInClones("org", dao)

    // 1. 目录搬走，不是删掉
    expect(fs.existsSync(path.join(archiveDir, "persona.md"))).toBe(false)
    const retiredArchive = path.join(builtInRoot, ".retired", "archive")
    expect(fs.existsSync(path.join(retiredArchive, "persona.md"))).toBe(true)
    expect(fs.readFileSync(path.join(retiredArchive, "memory", "long-term.md"), "utf-8")).toBe("旧经验\n")

    // 2. DB 行删除
    expect(calls.deleted).toContain("archive")

    // 3. 历史会话改挂 workspace（否则点开 404）
    expect(calls.remapped).toEqual([["archive", "workspace"]])

    // 4. 结果里留痕
    expect(result.retired).toContain("archive")
  })

  it("幂等：跑第二遍不再搬、不再删、不再迁会话", () => {
    fs.mkdirSync(path.join(builtInRoot, "archive"), { recursive: true })
    fs.writeFileSync(path.join(builtInRoot, "archive", "persona.md"), "x")

    const first = fakeDAO(["archive"])
    new CloneInitService().initBuiltInClones("org", first.dao)
    expect(first.calls.remapped).toHaveLength(1)

    const second = fakeDAO([])
    const result = new CloneInitService().initBuiltInClones("org", second.dao)
    expect(second.calls.remapped).toHaveLength(0)
    expect(second.calls.deleted).toHaveLength(0)
    expect(result.retired).toEqual([])
  })

  it("没有该退役的分身时：不建 .retired/，也不碰任何会话", () => {
    const { dao, calls } = fakeDAO([])
    new CloneInitService().initBuiltInClones("org", dao)

    expect(fs.existsSync(path.join(builtInRoot, ".retired"))).toBe(false)
    expect(calls.remapped).toHaveLength(0)
    expect(calls.deleted).toHaveLength(0)
  })
})
