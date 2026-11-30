import { describe, it, expect, beforeEach, afterEach } from "vitest"
import fs from "fs"
import path from "path"
import os from "os"
import {
  ResourceError,
  AtomicJsonStore,
  RegistryStore,
  LockManager,
  parseRef,
  AuditWriter,
  PostInstallVerifier,
  PostUninstallVerifier,
  ResourceManager,
  SAFE_NAME_RE,
  REF_RE,
  RegistryFileSchema,
  LockFileSchema,
  isPathWithinBase,
  ResourceType,
  ResourceEntrySchema,
  ResourceAuditAction,
  UninstallRequestSchema,
  UninstallResponseSchema,
  ActivateRequestSchema,
  ActivateResponseSchema,
  DeactivateRequestSchema,
  DeactivateResponseSchema,
  ResourceCountSchema,
  type ResourceEntry,
} from "../resource"

// ── Test helpers ────────────────────────────────────────────────

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "resource-test-"))
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch { /* ignore */ }
}

function makeEntry(overrides: Partial<ResourceEntry> = {}): ResourceEntry {
  return {
    name: "test-skill",
    type: "skill",
    source: "builtin",
    ref: "builtin:test-skill",
    group: "built-in",
    installed: true,
    verified: true,
    status: "installed",
    installedAt: new Date().toISOString(),
    installPath: "/tmp/test",
    dependsOn: [],
    activated: false,
    ...overrides,
  }
}

// ── SAFE_NAME_RE / REF_RE ──────────────────────────────────────

describe("validation patterns", () => {
  it("SAFE_NAME_RE accepts valid names", () => {
    expect(SAFE_NAME_RE.test("brainstorming")).toBe(true)
    expect(SAFE_NAME_RE.test("octo-skill-creator")).toBe(true)
    expect(SAFE_NAME_RE.test("my.skill_v2")).toBe(true)
    expect(SAFE_NAME_RE.test("A")).toBe(true)
  })

  it("SAFE_NAME_RE rejects invalid names", () => {
    expect(SAFE_NAME_RE.test("")).toBe(false)
    expect(SAFE_NAME_RE.test(".hidden")).toBe(false)
    expect(SAFE_NAME_RE.test("-dash-start")).toBe(false)
    expect(SAFE_NAME_RE.test("has space")).toBe(false)
    expect(SAFE_NAME_RE.test("a".repeat(129))).toBe(false)
  })

  it("REF_RE accepts valid refs", () => {
    expect(REF_RE.test("builtin:brainstorming")).toBe(true)
    expect(REF_RE.test("local:/path/to/skill")).toBe(true)
  })

  it("REF_RE rejects invalid refs", () => {
    expect(REF_RE.test("invalid:name")).toBe(false)
    expect(REF_RE.test("builtin:")).toBe(false)
    expect(REF_RE.test(":name")).toBe(false)
    expect(REF_RE.test("")).toBe(false)
  })
})

// ── ResourceError ───────────────────────────────────────────────

describe("ResourceError", () => {
  it("has correct code, status, suggestion", () => {
    const err = new ResourceError("RESOURCE_NOT_FOUND", "not found")
    expect(err.code).toBe("RESOURCE_NOT_FOUND")
    expect(err.status).toBe(404)
    expect(err.suggestion).toContain("desktop resource panel")
  })

  it("toJSON produces structured response", () => {
    const err = new ResourceError("INVALID_REF", "bad ref")
    const json = err.toJSON()
    expect(json.error.code).toBe("INVALID_REF")
    expect(json.error.message).toBe("bad ref")
    expect(json.error.suggestion).toBeDefined()
  })

  it("custom suggestion overrides default", () => {
    const err = new ResourceError("INTERNAL_ERROR", "oops", { suggestion: "try again" })
    expect(err.suggestion).toBe("try again")
  })
})

// ── AtomicJsonStore ─────────────────────────────────────────────

describe("AtomicJsonStore", () => {
  let tmpDir: string

  beforeEach(() => { tmpDir = createTempDir() })
  afterEach(() => { cleanupDir(tmpDir) })

  it("returns default data when file missing", () => {
    const store = new AtomicJsonStore(
      path.join(tmpDir, "test.json"),
      RegistryFileSchema,
      { version: 1 as const, resources: [] },
    )
    const data = store.read()
    expect(data.version).toBe(1)
    expect(data.resources).toEqual([])
  })

  it("writes and reads data atomically", () => {
    const filePath = path.join(tmpDir, "test.json")
    const store = new AtomicJsonStore(filePath, RegistryFileSchema, { version: 1 as const, resources: [] })

    const entry = makeEntry()
    store.write({ version: 1, resources: [entry] })

    const data = store.read()
    expect(data.resources).toHaveLength(1)
    expect(data.resources[0].name).toBe("test-skill")
  })

  it("creates .bak file on overwrite", () => {
    const filePath = path.join(tmpDir, "test.json")
    const store = new AtomicJsonStore(filePath, RegistryFileSchema, { version: 1 as const, resources: [] })

    store.write({ version: 1, resources: [] })
    store.write({ version: 1, resources: [makeEntry()] })

    expect(fs.existsSync(filePath + ".bak")).toBe(true)
  })

  it("falls back to .bak when main file corrupt", () => {
    const filePath = path.join(tmpDir, "test.json")
    const store = new AtomicJsonStore(filePath, RegistryFileSchema, { version: 1 as const, resources: [] })

    // Write 1: creates file with empty resources
    store.write({ version: 1, resources: [] })
    // Write 2: .bak = write 1 content, file = write 2 content
    store.write({ version: 1, resources: [makeEntry()] })
    // Write 3: .bak = write 2 content (with entry), file = write 3 content
    store.write({ version: 1, resources: [makeEntry({ name: "second" })] })

    // Corrupt main file
    fs.writeFileSync(filePath, "not json{{{", "utf-8")

    // Should fallback to .bak (write 2 content, which has test-skill)
    const data = store.read()
    expect(data.resources).toHaveLength(1)
    expect(data.resources[0].name).toBe("test-skill")
  })

  it("throws REGISTRY_CORRUPT when both main and .bak corrupt (B3 fix)", () => {
    const filePath = path.join(tmpDir, "test.json")
    const store = new AtomicJsonStore(filePath, RegistryFileSchema, { version: 1 as const, resources: [] })

    fs.writeFileSync(filePath, "corrupt", "utf-8")
    fs.writeFileSync(filePath + ".bak", "also corrupt", "utf-8")

    expect(() => store.read()).toThrow(/corrupt/)
  })

  it("returns defaults when neither file exists (fresh install)", () => {
    const filePath = path.join(tmpDir, "nonexistent.json")
    const store = new AtomicJsonStore(filePath, RegistryFileSchema, { version: 1 as const, resources: [] })

    const data = store.read()
    expect(data.resources).toEqual([])
  })
})

// ── RegistryStore ───────────────────────────────────────────────

describe("RegistryStore", () => {
  let tmpDir: string
  let store: RegistryStore

  beforeEach(() => {
    tmpDir = createTempDir()
    store = new RegistryStore(tmpDir)
  })
  afterEach(() => { cleanupDir(tmpDir) })

  it("starts empty", () => {
    expect(store.list()).toEqual([])
    expect(store.count()).toBe(0)
  })

  it("upsert and get", () => {
    const entry = makeEntry()
    store.upsert(entry)

    const found = store.get("skill", "test-skill")
    expect(found?.name).toBe("test-skill")
  })

  it("upsert updates existing entry", () => {
    store.upsert(makeEntry())
    store.upsert(makeEntry({ verified: false, status: "installed_but_unverified" }))

    expect(store.count()).toBe(1)
    expect(store.get("skill", "test-skill")?.verified).toBe(false)
  })

  it("remove entry", () => {
    store.upsert(makeEntry())
    expect(store.remove("skill", "test-skill")).toBe(true)
    expect(store.count()).toBe(0)
  })

  it("remove non-existent returns false", () => {
    expect(store.remove("skill", "nope")).toBe(false)
  })

  it("list with filters", () => {
    store.upsert(makeEntry({ name: "alpha", type: "skill" }))
    store.upsert(makeEntry({ name: "beta", type: "agent" }))
    store.upsert(makeEntry({ name: "gamma", type: "skill", installed: false }))

    expect(store.list({ type: "skill" })).toHaveLength(2)
    expect(store.list({ type: "agent" })).toHaveLength(1)
    expect(store.list({ installed: false })).toHaveLength(1)
    expect(store.list({ query: "alph" })).toHaveLength(1)
  })

  it("findDependents returns resources depending on target", () => {
    store.upsert(makeEntry({ name: "base" }))
    store.upsert(makeEntry({ name: "dependent", dependsOn: ["skill:base"] }))

    const deps = store.findDependents("skill", "base")
    expect(deps).toHaveLength(1)
    expect(deps[0].name).toBe("dependent")
  })

  it("stats returns correct counts", () => {
    store.upsert(makeEntry({ name: "s1", type: "skill" }))
    store.upsert(makeEntry({ name: "a1", type: "agent" }))

    const stats = store.stats()
    expect(stats.total).toBe(2)
    expect(stats.byType.skill).toBe(1)
    expect(stats.byType.agent).toBe(1)
    expect(stats.installed).toBe(2)
  })
})

// ── LockManager ─────────────────────────────────────────────────

describe("LockManager", () => {
  let tmpDir: string
  let lock: LockManager

  beforeEach(() => {
    tmpDir = createTempDir()
    lock = new LockManager(tmpDir)
  })
  afterEach(() => { cleanupDir(tmpDir) })

  it("starts empty", () => {
    expect(lock.list()).toEqual([])
  })

  it("upsert and get", () => {
    lock.upsert({
      name: "test",
      type: "skill",
      hash: "abc123",
      lockedAt: new Date().toISOString(),
      installPath: "/tmp/test",
      fileCount: 1,
    })

    expect(lock.has("skill", "test")).toBe(true)
    expect(lock.get("skill", "test")?.hash).toBe("abc123")
  })

  it("remove entry", () => {
    lock.upsert({
      name: "test",
      type: "skill",
      hash: "abc",
      lockedAt: new Date().toISOString(),
      installPath: "/tmp",
      fileCount: 0,
    })
    expect(lock.remove("skill", "test")).toBe(true)
    expect(lock.has("skill", "test")).toBe(false)
  })
})

// ── parseRef ────────────────────────────────────────────────────

describe("parseRef", () => {
  it("parses builtin ref", () => {
    const result = parseRef("builtin:brainstorming")
    expect(result.source).toBe("builtin")
    expect(result.name).toBe("brainstorming")
  })

  it("parses local ref", () => {
    const result = parseRef("local:/path/to/skill")
    expect(result.source).toBe("local")
    expect(result.name).toBe("/path/to/skill")
  })

  it("throws on invalid ref", () => {
    expect(() => parseRef("invalid")).toThrow(ResourceError)
    expect(() => parseRef("npm:package")).toThrow(ResourceError)
    expect(() => parseRef("")).toThrow(ResourceError)
  })
})

// ── AuditWriter ─────────────────────────────────────────────────

describe("AuditWriter", () => {
  let tmpDir: string
  let audit: AuditWriter

  beforeEach(() => {
    tmpDir = createTempDir()
    audit = new AuditWriter(tmpDir)
  })
  afterEach(() => { cleanupDir(tmpDir) })

  it("starts with empty audit log", () => {
    expect(audit.readAll()).toEqual([])
  })

  it("appends records", () => {
    audit.append("install", { name: "test", type: "skill", source: "builtin" }, "cli")
    audit.append("uninstall", { name: "test", type: "skill", source: "builtin" }, "ui")

    const records = audit.readAll()
    expect(records).toHaveLength(2)
    expect(records[0].action).toBe("install")
    expect(records[0].caller).toBe("cli")
    expect(records[1].action).toBe("uninstall")
    expect(records[1].caller).toBe("ui")
  })

  it("query with action filter", () => {
    audit.append("install", { name: "a", type: "skill", source: "builtin" }, "cli")
    audit.append("uninstall", { name: "a", type: "skill", source: "builtin" }, "cli")
    audit.append("install", { name: "b", type: "agent", source: "builtin" }, "ui")

    const installs = audit.query({ action: "install" })
    expect(installs).toHaveLength(2)
  })

  it("query with last N", () => {
    for (let i = 0; i < 10; i++) {
      audit.append("install", { name: `r${i}`, type: "skill", source: "builtin" }, "cli")
    }

    const last3 = audit.query({ last: 3 })
    expect(last3).toHaveLength(3)
    // Newest first
    expect(last3[0].resource_name).toBe("r9")
  })

  it("audit records have consistent schema (CLI vs UI)", () => {
    audit.append("install", { name: "test", type: "skill", source: "builtin" }, "cli")
    audit.append("install", { name: "test", type: "skill", source: "builtin" }, "ui")

    const records = audit.readAll()
    const [cli, ui] = records

    // Same keys
    expect(Object.keys(cli).sort()).toEqual(Object.keys(ui).sort())

    // Only timestamp and caller differ
    expect(cli.action).toBe(ui.action)
    expect(cli.resource_name).toBe(ui.resource_name)
    expect(cli.resource_type).toBe(ui.resource_type)
    expect(cli.source).toBe(ui.source)
    expect(cli.caller).not.toBe(ui.caller)
  })
})

// ── PostInstallVerifier ─────────────────────────────────────────

describe("PostInstallVerifier", () => {
  let tmpDir: string
  let registry: RegistryStore
  let lock: LockManager
  let verifier: PostInstallVerifier

  beforeEach(() => {
    tmpDir = createTempDir()
    registry = new RegistryStore(tmpDir)
    lock = new LockManager(tmpDir)
    verifier = new PostInstallVerifier()
  })
  afterEach(() => { cleanupDir(tmpDir) })

  it("passes when all three conditions met", () => {
    const installPath = path.join(tmpDir, "installed")
    fs.mkdirSync(installPath, { recursive: true })

    registry.upsert(makeEntry({ installPath }))
    lock.upsert({
      name: "test-skill",
      type: "skill",
      hash: "abc",
      lockedAt: new Date().toISOString(),
      installPath,
      fileCount: 1,
    })

    const result = verifier.verify("skill", "test-skill", installPath, { registry, lock })
    expect(result.passed).toBe(true)
    expect(result.steps).toHaveLength(3)
    expect(result.steps.every((s) => s.passed)).toBe(true)
  })

  it("fails when file missing", () => {
    registry.upsert(makeEntry({ installPath: "/nonexistent" }))
    lock.upsert({
      name: "test-skill",
      type: "skill",
      hash: "abc",
      lockedAt: new Date().toISOString(),
      installPath: "/nonexistent",
      fileCount: 0,
    })

    const result = verifier.verify("skill", "test-skill", "/nonexistent", { registry, lock })
    expect(result.passed).toBe(false)
    expect(result.steps.find((s) => s.step === "fileExists")?.passed).toBe(false)
  })

  it("fails when registry entry missing", () => {
    const installPath = path.join(tmpDir, "installed")
    fs.mkdirSync(installPath)

    const result = verifier.verify("skill", "nonexistent", installPath, { registry, lock })
    expect(result.passed).toBe(false)
  })
})

// ── PostUninstallVerifier ───────────────────────────────────────

describe("PostUninstallVerifier", () => {
  let tmpDir: string
  let registry: RegistryStore
  let lock: LockManager
  let verifier: PostUninstallVerifier

  beforeEach(() => {
    tmpDir = createTempDir()
    registry = new RegistryStore(tmpDir)
    lock = new LockManager(tmpDir)
    verifier = new PostUninstallVerifier()
  })
  afterEach(() => { cleanupDir(tmpDir) })

  it("passes when all cleaned up", () => {
    const installPath = path.join(tmpDir, "already-removed")
    // No registry entry, no lock entry, no file
    const result = verifier.verify("skill", "test", installPath, { registry, lock })
    expect(result.passed).toBe(true)
    expect(result.steps.every((s) => s.passed)).toBe(true)
  })

  it("fails when file still exists", () => {
    const installPath = path.join(tmpDir, "still-here")
    fs.mkdirSync(installPath, { recursive: true })

    const result = verifier.verify("skill", "test", installPath, { registry, lock })
    expect(result.passed).toBe(false)
    expect(result.steps.find((s) => s.step === "fileRemoved")?.passed).toBe(false)
  })
})

// ── ResourceManager (integration) ───────────────────────────────

describe("ResourceManager", () => {
  let tmpDir: string
  let corePackDir: string
  let manager: ResourceManager

  beforeEach(() => {
    tmpDir = createTempDir()
    corePackDir = createTempDir()

    // Create fake core-pack structure
    const skillDir = path.join(corePackDir, "skills", "test-skill")
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# Test Skill\nHello world", "utf-8")

    // Agents are .md files directly in agents/ directory
    const agentsDir = path.join(corePackDir, "agents")
    fs.mkdirSync(agentsDir, { recursive: true })
    fs.writeFileSync(path.join(agentsDir, "test-agent.md"), "# Test Agent", "utf-8")

    // Workflows are .yaml files; `<name>.test.yaml` fixtures must not be catalogued
    const workflowsDir = path.join(corePackDir, "workflows")
    fs.mkdirSync(workflowsDir, { recursive: true })
    fs.writeFileSync(path.join(workflowsDir, "test-flow.yaml"), "apiVersion: octopus/v1\nkind: Workflow\nname: test-flow\nnodes: []", "utf-8")
    fs.writeFileSync(path.join(workflowsDir, "test-flow.test.yaml"), "scenarios: []", "utf-8")

    manager = new ResourceManager({
      basePath: tmpDir,
      corePackBase: corePackDir,
    })
  })

  afterEach(() => {
    cleanupDir(tmpDir)
    cleanupDir(corePackDir)
  })

  it("health check returns ok", () => {
    const h = manager.health()
    expect(h.ok).toBe(true)
    expect(h.registryCount).toBe(0)
  })

  it("listBuiltin returns catalog entries", () => {
    const catalog = manager.listBuiltin()
    expect(catalog.length).toBeGreaterThanOrEqual(2)
    expect(catalog.find((e) => e.name === "test-skill" && e.type === "skill")).toBeDefined()
    expect(catalog.find((e) => e.name === "test-agent" && e.type === "agent")).toBeDefined()
    expect(catalog.find((e) => e.name === "test-flow" && e.type === "workflow")).toBeDefined()
    // Simulator fixtures are not workflows — never installed as resources.
    expect(catalog.find((e) => e.name === "test-flow.test")).toBeUndefined()
  })

  it("install builtin skill", async () => {
    const result = await manager.install({
      ref: "builtin:test-skill",
      caller: "cli",
    })

    expect(result.name).toBe("test-skill")
    expect(result.type).toBe("skill")
    expect(result.source).toBe("builtin")
    expect(result.status).toBe("installed")

    // Verify in registry
    const entry = manager.get("skill", "test-skill")
    expect(entry).toBeDefined()
    expect(entry?.installed).toBe(true)

    // Verify files exist
    expect(fs.existsSync(result.installPath)).toBe(true)
    expect(fs.existsSync(path.join(result.installPath, "SKILL.md"))).toBe(true)

    // Verify audit
    const audit = manager.auditQuery()
    expect(audit.length).toBeGreaterThan(0)
    expect(audit.find((r) => r.action === "install")).toBeDefined()
  })

  it("install duplicate throws RESOURCE_ALREADY_EXISTS", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    await expect(
      manager.install({ ref: "builtin:test-skill", caller: "cli" }),
    ).rejects.toThrow(ResourceError)
  })

  it("install non-existent builtin throws BUILTIN_NOT_FOUND", async () => {
    await expect(
      manager.install({ ref: "builtin:nonexistent-skill", caller: "cli" }),
    ).rejects.toThrow()
  })

  it("uninstall removes resource", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    const result = await manager.uninstall({ name: "test-skill", type: "skill", caller: "cli", keepBackup: false })
    expect(result.status).toBe("uninstalled")
    expect(result.verified).toBe(true)

    // Verify removed from registry
    expect(manager.get("skill", "test-skill")).toBeNull()

    // Verify audit has both install and uninstall
    const audit = manager.auditQuery()
    expect(audit.find((r) => r.action === "install")).toBeDefined()
    expect(audit.find((r) => r.action === "uninstall")).toBeDefined()
  })

  it("uninstall non-existent throws RESOURCE_NOT_FOUND", async () => {
    await expect(
      manager.uninstall({ name: "nope", type: "skill", caller: "cli", keepBackup: false }),
    ).rejects.toThrow(ResourceError)
  })

  it("uninstall blocked by dependency", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    // Manually add dependent entry
    const list = manager.list()
    // We need to add a dependent — access registry store through a second manager on same path
    const manager2 = new ResourceManager({ basePath: tmpDir, corePackBase: corePackDir })
    // Hack: install another skill then modify its dependsOn
    await manager2.install({ ref: "builtin:test-agent", caller: "cli" })

    // Directly modify registry to add dependency
    const registryPath = path.join(tmpDir, "registry.json")
    const regData = JSON.parse(fs.readFileSync(registryPath, "utf-8"))
    const agentEntry = regData.resources.find((r: any) => r.name === "test-agent")
    if (agentEntry) {
      agentEntry.dependsOn = ["skill:test-skill"]
      fs.writeFileSync(registryPath, JSON.stringify(regData, null, 2))
    }

    // Now try uninstalling test-skill — should be blocked
    await expect(
      manager.uninstall({ name: "test-skill", type: "skill", caller: "cli", keepBackup: false }),
    ).rejects.toThrow(ResourceError)
  })

  it("list returns installed resources", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    const result = manager.list()
    expect(result.total).toBe(1)
    expect(result.resources[0].name).toBe("test-skill")
  })

  it("list with type filter", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })
    await manager.install({ ref: "builtin:test-agent", caller: "cli" })

    const skills = manager.list({ type: "skill" })
    expect(skills.total).toBe(1)
  })

  it("verify returns result for installed resource", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    const result = manager.verify("skill", "test-skill")
    expect(result.passed).toBe(true)
  })

  it("stats returns correct counts", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })
    await manager.install({ ref: "builtin:test-agent", caller: "cli" })

    const stats = manager.stats()
    expect(stats.total).toBe(2)
    expect(stats.installed).toBe(2)
  })

  it("listFiles returns installed resource files", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    const files = manager.listFiles("skill", "test-skill")
    expect(files).toContain("SKILL.md")
  })

  it("readFile returns file content", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    const content = manager.readFile("skill", "test-skill", "SKILL.md")
    expect(content).toContain("Test Skill")
  })

  it("readFile blocks path traversal", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    expect(() =>
      manager.readFile("skill", "test-skill", "../../etc/passwd"),
    ).toThrow(ResourceError)
  })
})

// ── P3 票05: installOrUpgrade 显式 sourceDir（skill 授予链的合法升级通道）──
// Seam: 授予服务进程内直调官方 upgrade 原语，把「草案内容目录」同步进运行时预置源。
// 期望值来自票05/spec 故事19（三账+文件同更，registerBuiltins 禁用的根因面），
// 非实现反推。sourceDir 缺省的路径行为逐字不变（既有消费方零回归，末例钉）。

describe("ResourceManager installOrUpgrade — explicit sourceDir (P3 票05 grant chain)", () => {
  let tmpDir: string
  let corePackDir: string
  let srcRoot: string
  let manager: ResourceManager

  beforeEach(() => {
    tmpDir = createTempDir()
    corePackDir = createTempDir()
    srcRoot = createTempDir()
    manager = new ResourceManager({ basePath: tmpDir, corePackBase: corePackDir })
  })

  afterEach(() => {
    cleanupDir(tmpDir)
    cleanupDir(corePackDir)
    cleanupDir(srcRoot)
  })

  function makeSrcSkill(name: string, body: string, extra?: Record<string, string>): string {
    const dir = path.join(srcRoot, name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "SKILL.md"), body, "utf-8")
    for (const [f, c] of Object.entries(extra ?? {})) {
      fs.writeFileSync(path.join(dir, f), c, "utf-8")
    }
    return dir
  }

  it("sourceDir 装整目录进预置源槽：文件+registry+lock+audit+install 事件五面同更", async () => {
    const events: string[] = []
    manager.on("install", (e: ResourceEntry) => events.push(e.name))
    const src = makeSrcSkill("flow-x", "# flow-x\n\n授予正文", { "helper.md": "辅助件" })

    const res = await manager.installOrUpgrade({
      ref: "local:flow-x", type: "skill", group: "built-in", sourceDir: src, caller: "cli",
    })

    expect(res.installPath).toBe(path.join(tmpDir, "installed", "skills", "built-in", "flow-x"))
    expect(fs.readFileSync(path.join(res.installPath, "SKILL.md"), "utf-8")).toBe("# flow-x\n\n授予正文")
    expect(fs.existsSync(path.join(res.installPath, "helper.md"))).toBe(true)
    const entry = manager.get("skill", "flow-x")
    expect(entry).not.toBeNull()
    expect(entry!.installed).toBe(true)
    expect(entry!.source).toBe("local")
    expect(entry!.group).toBe("built-in")
    // 三账 verify 全绿（fileExists+registry+lock——P0/P1「只写文件不登记」的反面）
    const v = manager.verify("skill", "flow-x")
    expect(v.passed).toBe(true)
    const audit = manager.auditQuery({ action: "install_or_upgrade", last: 5 })
    expect(audit.some(r => r.resource_name === "flow-x")).toBe(true)
    expect(events).toEqual(["flow-x"])
  })

  it("sourceDir 重装=整目录替换（旧残留件不存活——copyDirSync 不清多余文件的实锤坑）", async () => {
    await manager.installOrUpgrade({
      ref: "local:flow-y", type: "skill", group: "built-in",
      sourceDir: makeSrcSkill("flow-y", "# flow-y v1", { "stale.txt": "旧辅助件" }), caller: "cli",
    })
    expect(fs.existsSync(path.join(tmpDir, "installed", "skills", "built-in", "flow-y", "stale.txt"))).toBe(true)

    await manager.installOrUpgrade({
      ref: "local:flow-y", type: "skill", group: "built-in",
      sourceDir: makeSrcSkill("flow-y2", "# flow-y v2 改写后"), caller: "cli",
    })

    const slot = path.join(tmpDir, "installed", "skills", "built-in", "flow-y")
    expect(fs.readFileSync(path.join(slot, "SKILL.md"), "utf-8")).toBe("# flow-y v2 改写后")
    expect(fs.existsSync(path.join(slot, "stale.txt"))).toBe(false)
  })

  it("sourceDir 不在盘 ⇒ SOURCE_DIR_INVALID，零槽位写入零行", async () => {
    await expect(manager.installOrUpgrade({
      ref: "local:ghost", type: "skill", group: "built-in",
      sourceDir: path.join(srcRoot, "not-there"), caller: "cli",
    })).rejects.toMatchObject({ code: "SOURCE_DIR_INVALID" })
    expect(manager.get("skill", "ghost")).toBeNull()
    expect(fs.existsSync(path.join(tmpDir, "installed", "skills", "built-in", "ghost"))).toBe(false)
  })

  it("缺省 sourceDir 的行为逐字不变：builtin ref 仍从 core-pack 取文（既有消费方零回归）", async () => {
    const skillDir = path.join(corePackDir, "skills", "cp-skill")
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "core-pack 正文", "utf-8")

    const res = await manager.installOrUpgrade({ ref: "builtin:cp-skill", type: "skill", caller: "cli" })
    expect(res.installPath).toBe(path.join(tmpDir, "installed", "skills", "built-in", "cp-skill"))
    expect(fs.readFileSync(path.join(res.installPath, "SKILL.md"), "utf-8")).toBe("core-pack 正文")
  })
})

// ── T2: ResourceManager Activate/Deactivate + Uninstall Guard ──

describe("ResourceManager activate/deactivate", () => {
  let tmpDir: string
  let corePackDir: string
  let workspaceDir: string
  let manager: ResourceManager

  beforeEach(() => {
    tmpDir = createTempDir()
    corePackDir = createTempDir()
    workspaceDir = createTempDir()

    // Create fake core-pack with rules and commands
    const rulesDir = path.join(corePackDir, "rules")
    fs.mkdirSync(rulesDir, { recursive: true })
    fs.writeFileSync(path.join(rulesDir, "code-style.md"), "# Code Style Rule\nUse TypeScript", "utf-8")

    const commandsDir = path.join(corePackDir, "commands")
    fs.mkdirSync(commandsDir, { recursive: true })
    fs.writeFileSync(path.join(commandsDir, "cmd-review.md"), "# Review Command\n/review the code", "utf-8")

    // Skills for existing functionality
    const skillDir = path.join(corePackDir, "skills", "test-skill")
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# Test Skill", "utf-8")

    manager = new ResourceManager({
      basePath: tmpDir,
      corePackBase: corePackDir,
    })
  })

  afterEach(() => {
    cleanupDir(tmpDir)
    cleanupDir(corePackDir)
    cleanupDir(workspaceDir)
  })

  it("install rule sets activated=false", async () => {
    const result = await manager.install({ ref: "builtin:code-style", type: "rule", caller: "cli" })
    expect(result.type).toBe("rule")

    const entry = manager.get("rule", "code-style")
    expect(entry).toBeDefined()
    expect(entry?.activated).toBe(false)
  })

  it("activate rule copies file to workspace .claude/rules/", async () => {
    await manager.install({ ref: "builtin:code-style", type: "rule", caller: "cli" })

    const result = await manager.activate("code-style", "rule", "cli", workspaceDir)
    expect(result.activatedTo).toContain(path.join(".claude", "rules", "code-style.md"))
    expect(fs.existsSync(result.activatedTo)).toBe(true)

    // Registry updated
    const entry = manager.get("rule", "code-style")
    expect(entry?.activated).toBe(true)
    expect(entry?.activatedAt).toBeDefined()
    expect(entry?.activatedTo).toBe(result.activatedTo)
  })

  it("activate command copies file to workspace .claude/commands/", async () => {
    await manager.install({ ref: "builtin:cmd-review", type: "command", caller: "cli" })

    const result = await manager.activate("cmd-review", "command", "cli", workspaceDir)
    expect(result.activatedTo).toContain(path.join(".claude", "commands", "cmd-review.md"))
    expect(fs.existsSync(result.activatedTo)).toBe(true)
  })

  it("activate clone copies full bundle to ~/.octopus/agent/clones/", async () => {
    // Create a clone source manually
    const cloneSourceDir = path.join(tmpDir, "installed", "clones", "built-in", "test-clone")
    fs.mkdirSync(cloneSourceDir, { recursive: true })
    fs.writeFileSync(path.join(cloneSourceDir, "persona.md"), "# Test Clone Persona", "utf-8")
    fs.writeFileSync(path.join(cloneSourceDir, "config.json"), "{}", "utf-8")

    // Register it in the registry
    const { RegistryStore } = await import("../resource")
    const registry = new RegistryStore(tmpDir)
    registry.upsert({
      name: "test-clone",
      type: "clone",
      source: "builtin",
      ref: "builtin:test-clone",
      group: "built-in",
      installed: true,
      verified: true,
      status: "installed",
      installedAt: new Date().toISOString(),
      installPath: cloneSourceDir,
      dependsOn: [],
      activated: false,
    })

    const result = await manager.activate("test-clone", "clone", "cli")
    expect(result.activatedTo).toContain(path.join(".octopus", "agent", "clones", "test-clone"))
    expect(fs.existsSync(result.activatedTo)).toBe(true)

    // Cleanup the clone activation target
    cleanupDir(result.activatedTo)
  })

  it("activate already-activated resource throws ACTIVATION_BLOCKED", async () => {
    await manager.install({ ref: "builtin:code-style", type: "rule", caller: "cli" })
    await manager.activate("code-style", "rule", "cli", workspaceDir)

    await expect(
      manager.activate("code-style", "rule", "cli", workspaceDir),
    ).rejects.toThrow(ResourceError)

    // Cleanup
    const entry = manager.get("rule", "code-style")
    if (entry?.activatedTo) {
      try { fs.unlinkSync(entry.activatedTo) } catch { /* ignore */ }
    }
  })

  it("activate skill/agent/workflow throws INVALID_TYPE", async () => {
    await manager.install({ ref: "builtin:test-skill", caller: "cli" })

    await expect(
      manager.activate("test-skill", "skill", "cli"),
    ).rejects.toThrow(ResourceError)
  })

  it("activate non-installed resource throws RESOURCE_NOT_FOUND", async () => {
    await expect(
      manager.activate("nonexistent", "rule", "cli"),
    ).rejects.toThrow(ResourceError)
  })

  it("deactivate rule removes file from workspace", async () => {
    await manager.install({ ref: "builtin:code-style", type: "rule", caller: "cli" })
    const actResult = await manager.activate("code-style", "rule", "cli", workspaceDir)
    expect(fs.existsSync(actResult.activatedTo)).toBe(true)

    await manager.deactivate("code-style", "rule", "cli")

    expect(fs.existsSync(actResult.activatedTo)).toBe(false)

    const entry = manager.get("rule", "code-style")
    expect(entry?.activated).toBe(false)
    expect(entry?.activatedAt).toBeUndefined()
    expect(entry?.activatedTo).toBeUndefined()
  })

  it("deactivate non-activated resource throws DEACTIVATION_BLOCKED", async () => {
    await manager.install({ ref: "builtin:code-style", type: "rule", caller: "cli" })

    await expect(
      manager.deactivate("code-style", "rule", "cli"),
    ).rejects.toThrow(ResourceError)
  })

  it("uninstall activated resource throws UNINSTALL_BLOCKED", async () => {
    await manager.install({ ref: "builtin:code-style", type: "rule", caller: "cli" })
    await manager.activate("code-style", "rule", "cli", workspaceDir)

    await expect(
      manager.uninstall({ name: "code-style", type: "rule", caller: "cli", keepBackup: false }),
    ).rejects.toThrow(ResourceError)

    // Cleanup
    await manager.deactivate("code-style", "rule", "cli")
  })

  it("uninstall clone with keepBackup creates backup", async () => {
    // Create a clone manually
    const cloneSourceDir = path.join(tmpDir, "installed", "clones", "built-in", "backup-test")
    fs.mkdirSync(cloneSourceDir, { recursive: true })
    fs.writeFileSync(path.join(cloneSourceDir, "persona.md"), "# Backup Test", "utf-8")

    const { RegistryStore } = await import("../resource")
    const registry = new RegistryStore(tmpDir)
    registry.upsert({
      name: "backup-test",
      type: "clone",
      source: "builtin",
      ref: "builtin:backup-test",
      group: "built-in",
      installed: true,
      verified: true,
      status: "installed",
      installedAt: new Date().toISOString(),
      installPath: cloneSourceDir,
      dependsOn: [],
      activated: false,
    })

    const result = await manager.uninstall({
      name: "backup-test",
      type: "clone",
      caller: "cli",
      keepBackup: true,
    })

    expect(result.status).toBe("uninstalled")
    expect(result.backupPath).toBeDefined()
    expect(result.backupPath).toContain(path.join("backups", "clones", "backup-test"))
    expect(fs.existsSync(result.backupPath!)).toBe(true)
  })

  it("uninstall clone without keepBackup performs clean removal", async () => {
    // Create a clone manually
    const cloneSourceDir = path.join(tmpDir, "installed", "clones", "built-in", "clean-test")
    fs.mkdirSync(cloneSourceDir, { recursive: true })
    fs.writeFileSync(path.join(cloneSourceDir, "persona.md"), "# Clean Test", "utf-8")

    const { RegistryStore } = await import("../resource")
    const registry = new RegistryStore(tmpDir)
    registry.upsert({
      name: "clean-test",
      type: "clone",
      source: "builtin",
      ref: "builtin:clean-test",
      group: "built-in",
      installed: true,
      verified: true,
      status: "installed",
      installedAt: new Date().toISOString(),
      installPath: cloneSourceDir,
      dependsOn: [],
      activated: false,
    })

    const result = await manager.uninstall({
      name: "clean-test",
      type: "clone",
      caller: "cli",
      keepBackup: false,
    })

    expect(result.status).toBe("uninstalled")
    expect(result.backupPath).toBeUndefined()
  })

  it("activate writes audit record", async () => {
    await manager.install({ ref: "builtin:code-style", type: "rule", caller: "cli" })
    await manager.activate("code-style", "rule", "cli", workspaceDir)

    const audit = manager.auditQuery()
    expect(audit.find((r: any) => r.action === "activate")).toBeDefined()

    // Cleanup
    await manager.deactivate("code-style", "rule", "cli")
  })

  it("deactivate writes audit record", async () => {
    await manager.install({ ref: "builtin:code-style", type: "rule", caller: "cli" })
    await manager.activate("code-style", "rule", "cli", workspaceDir)
    await manager.deactivate("code-style", "rule", "cli")

    const audit = manager.auditQuery()
    expect(audit.find((r: any) => r.action === "deactivate")).toBeDefined()
  })
})

// ── isPathWithinBase ─────────────────────────────────────────────

describe("isPathWithinBase", () => {
  it("returns true for path within base", () => {
    expect(isPathWithinBase("/home/user/project/file.txt", "/home/user/project")).toBe(true)
  })

  it("returns false for path outside base", () => {
    expect(isPathWithinBase("/etc/passwd", "/home/user/project")).toBe(false)
  })

  it("returns false for path traversal", () => {
    expect(isPathWithinBase("/home/user/project/../../etc/passwd", "/home/user/project")).toBe(false)
  })
})

// ── T1: ResourceType Expansion (6 values) ──────────────────────

describe("ResourceType expansion", () => {
  it("accepts all 6 resource types", () => {
    expect(ResourceType.parse("skill")).toBe("skill")
    expect(ResourceType.parse("agent")).toBe("agent")
    expect(ResourceType.parse("workflow")).toBe("workflow")
    expect(ResourceType.parse("rule")).toBe("rule")
    expect(ResourceType.parse("command")).toBe("command")
    expect(ResourceType.parse("clone")).toBe("clone")
  })

  it("rejects unknown types", () => {
    expect(() => ResourceType.parse("plugin")).toThrow()
    expect(() => ResourceType.parse("")).toThrow()
  })
})

// ── T1: ResourceEntry activated fields ──────────────────────────

describe("ResourceEntry activated fields", () => {
  it("parses entry with activated=false by default", () => {
    const entry = ResourceEntrySchema.parse({
      name: "test-rule",
      type: "rule",
      source: "builtin",
      ref: "builtin:test-rule",
      group: "built-in",
      installed: true,
      verified: true,
      status: "installed",
      installedAt: new Date().toISOString(),
      installPath: "/tmp/test",
      dependsOn: [],
    })
    expect(entry.activated).toBe(false)
    expect(entry.activatedAt).toBeUndefined()
    expect(entry.activatedTo).toBeUndefined()
  })

  it("parses entry with activated=true and metadata", () => {
    const now = new Date().toISOString()
    const entry = ResourceEntrySchema.parse({
      name: "test-rule",
      type: "rule",
      source: "builtin",
      ref: "builtin:test-rule",
      group: "built-in",
      installed: true,
      verified: true,
      status: "installed",
      installedAt: now,
      installPath: "/tmp/test",
      dependsOn: [],
      activated: true,
      activatedAt: now,
      activatedTo: "/workspace/.claude/rules/test-rule.md",
    })
    expect(entry.activated).toBe(true)
    expect(entry.activatedAt).toBe(now)
    expect(entry.activatedTo).toBe("/workspace/.claude/rules/test-rule.md")
  })
})

// ── T1: ResourceAuditAction new actions ─────────────────────────

describe("ResourceAuditAction expansion", () => {
  it("accepts activate and deactivate actions", () => {
    expect(ResourceAuditAction.parse("activate")).toBe("activate")
    expect(ResourceAuditAction.parse("deactivate")).toBe("deactivate")
  })

  it("still accepts existing actions", () => {
    expect(ResourceAuditAction.parse("install")).toBe("install")
    expect(ResourceAuditAction.parse("uninstall")).toBe("uninstall")
  })
})

// ── T1: UninstallRequest keepBackup ─────────────────────────────

describe("UninstallRequest keepBackup", () => {
  it("parses without keepBackup (defaults to false)", () => {
    const req = UninstallRequestSchema.parse({
      name: "test-clone",
      type: "clone",
    })
    expect(req.keepBackup).toBe(false)
  })

  it("parses with keepBackup=true", () => {
    const req = UninstallRequestSchema.parse({
      name: "test-clone",
      type: "clone",
      keepBackup: true,
    })
    expect(req.keepBackup).toBe(true)
  })
})

// ── T1: UninstallResponse backupPath ────────────────────────────

describe("UninstallResponse backupPath", () => {
  it("parses without backupPath", () => {
    const res = UninstallResponseSchema.parse({
      name: "test-rule",
      type: "rule",
      status: "uninstalled",
      verified: true,
    })
    expect(res.backupPath).toBeUndefined()
  })

  it("parses with backupPath", () => {
    const res = UninstallResponseSchema.parse({
      name: "test-clone",
      type: "clone",
      status: "uninstalled",
      verified: true,
      backupPath: "/home/user/.octopus/resources/backups/clones/test-clone-20260804T100000",
    })
    expect(res.backupPath).toContain("backups/clones")
  })
})

// ── T1: ActivateRequest / ActivateResponse schemas ─────────────

describe("ActivateRequest / ActivateResponse", () => {
  it("ActivateRequest validates correctly", () => {
    const req = ActivateRequestSchema.parse({
      name: "my-rule",
      type: "rule",
    })
    expect(req.name).toBe("my-rule")
    expect(req.type).toBe("rule")
    expect(req.caller).toBe("cli") // default
  })

  it("ActivateRequest rejects invalid name", () => {
    expect(() => ActivateRequestSchema.parse({
      name: "",
      type: "rule",
    })).toThrow()
  })

  it("ActivateResponse validates correctly", () => {
    const res = ActivateResponseSchema.parse({
      name: "my-rule",
      type: "rule",
      activatedTo: "/workspace/.claude/rules/my-rule.md",
    })
    expect(res.activatedTo).toContain(".claude/rules")
  })
})

// ── T1: DeactivateRequest / DeactivateResponse schemas ─────────

describe("DeactivateRequest / DeactivateResponse", () => {
  it("DeactivateRequest validates correctly", () => {
    const req = DeactivateRequestSchema.parse({
      name: "my-cmd",
      type: "command",
      caller: "ui",
    })
    expect(req.name).toBe("my-cmd")
    expect(req.type).toBe("command")
    expect(req.caller).toBe("ui")
  })

  it("DeactivateResponse validates correctly", () => {
    const res = DeactivateResponseSchema.parse({
      name: "my-cmd",
      type: "command",
    })
    expect(res.name).toBe("my-cmd")
    expect(res.type).toBe("command")
  })
})

// ── T1: ResourceCountSchema expansion ──────────────────────────

describe("ResourceCountSchema expansion", () => {
  it("includes new type counts", () => {
    const counts = ResourceCountSchema.parse({
      skills: 5,
      agents: 3,
      workflows: 2,
      rules: 4,
      commands: 1,
      clones: 0,
    })
    expect(counts.rules).toBe(4)
    expect(counts.commands).toBe(1)
    expect(counts.clones).toBe(0)
  })

  it("rejects negative counts", () => {
    expect(() => ResourceCountSchema.parse({
      skills: -1,
      agents: 0,
      workflows: 0,
      rules: 0,
      commands: 0,
      clones: 0,
    })).toThrow()
  })

  it("backward compatible — defaults new fields to 0 when missing", () => {
    // Existing sources.json data only has skills/agents/workflows
    const counts = ResourceCountSchema.parse({
      skills: 10,
      agents: 5,
      workflows: 3,
    })
    expect(counts.skills).toBe(10)
    expect(counts.agents).toBe(5)
    expect(counts.workflows).toBe(3)
    expect(counts.rules).toBe(0)
    expect(counts.commands).toBe(0)
    expect(counts.clones).toBe(0)
  })
})

// ── T1: New error codes ────────────────────────────────────────

describe("new activation error codes", () => {
  it("ACTIVATION_BLOCKED has status 409", () => {
    const err = new ResourceError("ACTIVATION_BLOCKED", "already activated")
    expect(err.code).toBe("ACTIVATION_BLOCKED")
    expect(err.status).toBe(409)
  })

  it("DEACTIVATION_BLOCKED has status 409", () => {
    const err = new ResourceError("DEACTIVATION_BLOCKED", "not activated")
    expect(err.code).toBe("DEACTIVATION_BLOCKED")
    expect(err.status).toBe(409)
  })

  it("UNINSTALL_BLOCKED has status 409", () => {
    const err = new ResourceError("UNINSTALL_BLOCKED", "deactivate first")
    expect(err.code).toBe("UNINSTALL_BLOCKED")
    expect(err.status).toBe(409)
  })
})

// ── registerBuiltins: phantom-install regression (task enqueue 409) ────

describe("registerBuiltins", () => {
  let tmpDir: string
  let corePackDir: string

  beforeEach(() => {
    tmpDir = createTempDir()
    corePackDir = createTempDir()
    const skillDir = path.join(corePackDir, "skills", "phantom-skill")
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# Phantom", "utf-8")
  })

  afterEach(() => {
    cleanupDir(tmpDir)
    cleanupDir(corePackDir)
  })

  it("materializes files BEFORE claiming installed:true", () => {
    const manager = new ResourceManager({ basePath: tmpDir, corePackBase: corePackDir })
    const result = manager.registerBuiltins()
    expect(result.registered).toBeGreaterThanOrEqual(1)

    const entry = manager.get("skill", "phantom-skill")
    expect(entry?.installed).toBe(true)
    expect(entry?.sourceHash).toBeTruthy()
    expect(fs.existsSync(path.join(entry!.installPath, "SKILL.md"))).toBe(true)
  })

  it("self-heals legacy phantom rows (installed:true, dir missing)", () => {
    // Simulate the legacy bug: registry row without copied files.
    const registry = new RegistryStore(tmpDir)
    const installPath = path.join(tmpDir, "installed", "skills", "built-in", "phantom-skill")
    registry.upsert(makeEntry({
      name: "phantom-skill",
      type: "skill",
      installPath,
      installed: true,
    }))
    expect(fs.existsSync(installPath)).toBe(false)

    const manager = new ResourceManager({ basePath: tmpDir, corePackBase: corePackDir })
    manager.registerBuiltins()

    expect(fs.existsSync(path.join(installPath, "SKILL.md"))).toBe(true)
    expect(manager.get("skill", "phantom-skill")?.sourceHash).toBeTruthy()
  })

  it("install() re-materializes a phantom instead of throwing ALREADY_INSTALLED", async () => {
    const registry = new RegistryStore(tmpDir)
    registry.upsert(makeEntry({
      name: "phantom-skill",
      type: "skill",
      installPath: path.join(tmpDir, "installed", "skills", "built-in", "phantom-skill"),
      installed: true,
    }))

    const manager = new ResourceManager({ basePath: tmpDir, corePackBase: corePackDir })
    const result = await manager.install({ ref: "builtin:phantom-skill", caller: "cli" })
    expect(result.status).toBe("installed")
    expect(fs.existsSync(path.join(manager.get("skill", "phantom-skill")!.installPath, "SKILL.md"))).toBe(true)
  })

  it("is idempotent: healthy rows are skipped, not re-copied", async () => {
    const manager = new ResourceManager({ basePath: tmpDir, corePackBase: corePackDir })
    await manager.install({ ref: "builtin:phantom-skill", caller: "cli" })
    const before = manager.get("skill", "phantom-skill")!

    const result = manager.registerBuiltins()
    expect(result.registered).toBe(0)

    const after = manager.get("skill", "phantom-skill")!
    expect(after.installedAt).toBe(before.installedAt)
    expect(fs.existsSync(path.join(after.installPath, "SKILL.md"))).toBe(true)
  })

  it("leaves non-builtin phantoms untouched (files unrecoverable here)", () => {
    const registry = new RegistryStore(tmpDir)
    const installPath = path.join(tmpDir, "installed", "skills", "my-org", "phantom-skill")
    registry.upsert(makeEntry({
      name: "phantom-skill",
      type: "skill",
      source: "git",
      ref: "git:my-org/phantom-skill",
      group: "my-org",
      installPath,
      installed: true,
    }))

    const manager = new ResourceManager({ basePath: tmpDir, corePackBase: corePackDir })
    manager.registerBuiltins()

    // Row survives as-is (a builtin copy would silently switch its source).
    const row = manager.get("skill", "phantom-skill")!
    expect(row.source).toBe("git")
    expect(fs.existsSync(installPath)).toBe(false)
  })
})
