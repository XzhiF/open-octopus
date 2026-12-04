import { describe, it, expect, beforeEach, afterEach } from "vitest"
import * as Y from "yjs"
import fs from "fs"
import path from "path"
import os from "os"
import { populateFromDisk, getNestedYMap } from "../services/yjs"
import { isPrunedForYjs, YJS_IGNORE_RE } from "../services/tree-prune"

let testDir: string

beforeEach(() => {
  testDir = path.join(os.tmpdir(), `yjs-test-${Date.now()}`)
  fs.mkdirSync(testDir, { recursive: true })
})

afterEach(() => {
  fs.rmSync(testDir, { recursive: true, force: true })
})

describe("populateFromDisk", () => {
  it("populates Y.Map with files and directories", () => {
    fs.writeFileSync(path.join(testDir, "README.md"), "# Hello")
    fs.mkdirSync(path.join(testDir, "src"))
    fs.writeFileSync(path.join(testDir, "src", "index.ts"), "export {}")

    const doc = new Y.Doc()
    const tree = doc.getMap("fileTree")
    populateFromDisk(testDir, tree)

    expect(tree.has("README.md")).toBe(true)
    expect(tree.has("src")).toBe(true)

    const src = tree.get("src") as Y.Map<unknown>
    expect(src).toBeInstanceOf(Y.Map)
    expect(src.has("index.ts")).toBe(true)

    const readme = tree.get("README.md") as Y.Map<unknown>
    expect(readme.get("content").toString()).toBe("# Hello")
  })

  it("skips hidden files except .claude", () => {
    fs.writeFileSync(path.join(testDir, ".hidden"), "secret")
    fs.mkdirSync(path.join(testDir, ".claude"))
    fs.writeFileSync(path.join(testDir, ".claude", "config.json"), "{}")

    const doc = new Y.Doc()
    const tree = doc.getMap("fileTree")
    populateFromDisk(testDir, tree)

    expect(tree.has(".hidden")).toBe(false)
    expect(tree.has(".claude")).toBe(true)
  })

  it("clears existing entries before populating", () => {
    fs.writeFileSync(path.join(testDir, "old.md"), "old")
    const doc = new Y.Doc()
    const tree = doc.getMap("fileTree")
    populateFromDisk(testDir, tree)
    expect(tree.has("old.md")).toBe(true)

    fs.unlinkSync(path.join(testDir, "old.md"))
    fs.writeFileSync(path.join(testDir, "new.md"), "new")
    populateFromDisk(testDir, tree)
    expect(tree.has("old.md")).toBe(false)
    expect(tree.has("new.md")).toBe(true)
  })
})

describe("getNestedYMap", () => {
  it("creates nested maps for a path", () => {
    const doc = new Y.Doc()
    const root = doc.getMap("root")
    const deep = getNestedYMap(root, ["a", "b", "c"])
    expect(deep).toBeInstanceOf(Y.Map)
    const a = root.get("a") as Y.Map<unknown>
    const b = a.get("b") as Y.Map<unknown>
    expect(b.get("c")).toBe(deep)
  })

  it("reuses existing intermediate maps", () => {
    const doc = new Y.Doc()
    const root = doc.getMap("root")
    const first = getNestedYMap(root, ["x", "y"])
    const second = getNestedYMap(root, ["x", "y"])
    expect(first).toBe(second)
  })
})
// ── 2026-12-03 目录统一：structure 模式 + 剪枝口径 ──────────────────
describe("populateFromDisk · mode 与剪枝", () => {
  it("includeContent:false → 只搬结构，不带文件内容（只读根用）", () => {
    fs.writeFileSync(path.join(testDir, "a.ts"), "export const a = 1")
    const doc = new Y.Doc()
    const tree = doc.getMap("fileTree")
    populateFromDisk(testDir, tree, { includeContent: false })

    const node = tree.get("a.ts") as Y.Map<unknown>
    expect(node).toBeInstanceOf(Y.Map)
    expect(node.has("content")).toBe(false)
    expect(typeof node.get("size")).toBe("number")
    expect(node.get("extension")).toBe("ts")
  })

  it("重目录（node_modules / target / .venv）整棵不进屋，dot 白名单仍放行", () => {
    fs.mkdirSync(path.join(testDir, "node_modules", "pkg"), { recursive: true })
    fs.writeFileSync(path.join(testDir, "node_modules", "pkg", "index.js"), "x")
    fs.mkdirSync(path.join(testDir, "target"), { recursive: true })
    fs.writeFileSync(path.join(testDir, "target", "App.class"), "x")
    fs.mkdirSync(path.join(testDir, ".venv"), { recursive: true })
    fs.mkdirSync(path.join(testDir, ".scratch"), { recursive: true })
    fs.writeFileSync(path.join(testDir, ".scratch", "note.md"), "n")
    fs.mkdirSync(path.join(testDir, "src"), { recursive: true })
    fs.writeFileSync(path.join(testDir, "src", "main.ts"), "export {}")

    const doc = new Y.Doc()
    const tree = doc.getMap("fileTree")
    populateFromDisk(testDir, tree)

    expect(tree.has("node_modules")).toBe(false)
    expect(tree.has("target")).toBe(false)
    expect(tree.has(".venv")).toBe(false)
    // dot 白名单目录照旧进屋
    expect(tree.has(".scratch")).toBe(true)
    // 正常目录不受影响
    const src = tree.get("src") as Y.Map<unknown>
    expect(src.has("main.ts")).toBe(true)
  })

  it("剪枝口径与 watcher 正则同源（TREE_PRUNE_DIRS 命中即跳过）", () => {
    expect(isPrunedForYjs("node_modules")).toBe(true)
    expect(isPrunedForYjs(".git")).toBe(true)
    expect(isPrunedForYjs(".worktrees")).toBe(true)
    expect(isPrunedForYjs(".claude")).toBe(false)
    expect(isPrunedForYjs("src")).toBe(false)
    // chokidar ignored：同一份名单
    expect(YJS_IGNORE_RE.test("/repo/node_modules/pkg/index.js")).toBe(true)
    expect(YJS_IGNORE_RE.test("C:\\repo\\target\\App.class")).toBe(true)
    expect(YJS_IGNORE_RE.test("/repo/.claude/settings.json")).toBe(false)
    expect(YJS_IGNORE_RE.test("/repo/src/main.ts")).toBe(false)
  })
})
