// packages/server/src/services/agent/__tests__/wiki-curate-clone-tier.test.ts
//
// octo-wiki-curate 的层位断言 —— 2026-12-08 用户拍板删除 archive 分身
// （「我想了一下，还是删除，只留 skill」），写侧技能从分身层迁到共享层。
//
// 为什么这个测试仍然存在（只是结论反转）：
//   旧结论 = curate 必须在 archive 分身层（ADR-0005/0006：共享层被全分身继承
//            ⇒ 写权泄漏）。
//   新结论 = curate 在共享层，且不再有任何分身层副本。
// 反转的理由不是「泄漏无所谓了」，而是：写权的真正闸门是服务端编译队列
// （CompileQueue 全局串行 + wiki 根锁）和 SCHEMA.md 人工确认制，**不在「谁看得见
// 这份技能手册」**。把手册锁在分身层只换来一件事：想记一条 wiki 必须多派一个
// 子代理，代价远大于收益。目录漂移仍须是自觉行为 —— 所以这条断言留着。
//
// Seam: BUILTIN_CLONES / getBuiltinCloneDef / CloneInitService.initBuiltInClones
// （全公共），落盘用 temp home 观察 —— octo-wiki-skill-binding.test.ts 同款 harness。

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import fs from "fs"
import path from "path"

const MOCK_HOME = vi.hoisted(() => {
  const p = require("path") as typeof import("path")
  const o = require("os") as typeof import("os")
  return p.join(o.tmpdir(), `octopus-test-curate-tier-${process.pid}`)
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

import { CloneInitService, WIKI_CURATE_SKILL_NAME } from "../clone-init-service"
import { BUILTIN_CLONES, getBuiltinCloneDef } from "../builtin-clones"

const corePackBase = path.resolve(__dirname, "../../../../../core-pack")
const sharedSkill = path.join(corePackBase, "skills", WIKI_CURATE_SKILL_NAME)

function fakeDAO() {
  const names = new Set<string>()
  return {
    findByName: (name: string) => (names.has(name) ? { name } : null),
    insert: (row: { name: string }) => {
      names.add(row.name)
      return {}
    },
  } as never
}

describe("octo-wiki-curate 共享层（2026-12-08 archive 分身删除后）", () => {
  beforeAll(() => {
    fs.rmSync(MOCK_HOME, { recursive: true, force: true })
    new CloneInitService().initBuiltInClones("curate-tier-org", fakeDAO())
  })

  afterAll(() => {
    fs.rmSync(MOCK_HOME, { recursive: true, force: true })
  })

  it("写侧技能住在共享层，且只有这一份", () => {
    expect(fs.existsSync(path.join(sharedSkill, "SKILL.md"))).toBe(true)

    // 分身层不得再有副本：curate 既不该留在某个 fork 里，也不该被 seed 进任何分身
    const clonesDir = path.join(corePackBase, "clones")
    const offenders: string[] = []
    if (fs.existsSync(clonesDir)) {
      for (const clone of fs.readdirSync(clonesDir)) {
        if (fs.existsSync(path.join(clonesDir, clone, "skills", WIKI_CURATE_SKILL_NAME))) {
          offenders.push(clone)
        }
      }
    }
    expect(offenders, "分身 fork 里不该再有写侧技能副本").toEqual([])
  })

  // 知识中心票05 AC4：curate skill 瘦身形态——纪律正文在 SCHEMA.md，
  // 技能本体只承载「指向 SCHEMA + 编译 API 用法」+ 不变的 git/写权红线。
  // 搬到共享层不改变这条形态约束。
  it("SKILL.md 仍是瘦身形态：指向 SCHEMA + 编译 API 用法 + git/写权红线", () => {
    const text = fs.readFileSync(path.join(sharedSkill, "SKILL.md"), "utf-8")
    for (const anchor of [
      "name: octo-wiki-curate",
      "SCHEMA.md",
      "编译 API 用法",
      "CuratorCompileService.compileRaw",
      "/api/knowledge/wiki/compile",
      "OCTOPUS_WIKI_COMMIT_SOURCE",
      "_retired",
      "永不自动改写",
    ]) {
      expect(text, `SKILL.md 缺「${anchor}」`).toContain(anchor)
    }
    // 反锚点：审批队列时代的编译流水线五步图已随纪律搬家删除
    expect(text).not.toContain("② 候选入队 PendingItem")
  })

  it("archive 分身已删除：CloneDef 与装机目录都不存在", () => {
    expect(getBuiltinCloneDef("archive")).toBeNull()
    expect(BUILTIN_CLONES.some(d => d.name === "archive")).toBe(false)
    expect(fs.existsSync(path.join(MOCK_HOME, "agent", "built-in", "archive"))).toBe(false)
  })

  it("没有任何内置分身把 curate 声明进自己的 skills（共享层无需声明）", () => {
    const offenders = BUILTIN_CLONES.filter(d => (d.skills ?? []).includes(WIKI_CURATE_SKILL_NAME))
    expect(offenders.map(d => d.name)).toEqual([])
  })

  it("现存分身定义里没有指向不存在技能的僵尸引用", () => {
    // octo-archive-analyst 随 archive 分身一起下线；它从来没在磁盘上存在过。
    const zombies = BUILTIN_CLONES.flatMap(d =>
      (d.skills ?? []).filter(s => s === "octo-archive-analyst").map(s => `${d.name}:${s}`),
    )
    expect(zombies).toEqual([])
  })
})
