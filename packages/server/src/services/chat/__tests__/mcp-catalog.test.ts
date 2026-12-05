// 防漂移：mcp-catalog 的工具名单必须与 tools 源文件里 tool("name", ...)
// 的集合完全一致。加/删/改工具时不更新 catalog → 这里红。
import { readFileSync } from "fs"
import { join } from "path"
import { describe, it, expect } from "vitest"
import { buildMcpCatalog } from "../mcp-catalog"

const SRC_DIR = join(__dirname, "..")

function toolNamesIn(file: string): Set<string> {
  const text = readFileSync(join(SRC_DIR, file), "utf-8")
  const names = new Set<string>()
  const re = /tool\(\s*"([a-z_]+)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) names.add(m[1])
  return names
}

describe("mcp-catalog ↔ tools 源码 集合一致", () => {
  const catalog = buildMcpCatalog()
  const byServer = new Map(catalog.map((s) => [s.server, s.tools.map((t) => t.name)]))

  it("octopus-workflow 工具集合 = workflow-tools.ts", () => {
    expect([...(byServer.get("octopus-workflow") ?? [])].sort()).toEqual(
      [...toolNamesIn("workflow-tools.ts")].sort(),
    )
  })

  it("octopus-task 工具集合 = task-tools.ts", () => {
    expect([...(byServer.get("octopus-task") ?? [])].sort()).toEqual(
      [...toolNamesIn("task-tools.ts")].sort(),
    )
  })

  it("octopus-memory 工具集合 = memory-tools.ts", () => {
    expect([...(byServer.get("octopus-memory") ?? [])].sort()).toEqual(
      [...toolNamesIn("memory-tools.ts")].sort(),
    )
  })

  it("octopus-cabin 工具集合 = cabin-tools.ts 的舱调度部分", () => {
    // cabin-tools.ts 里有两个 in-process server：舱调度（octopus-cabin）与
    // 委派 doer（octopus-cabin-doer）。按 createCabinDelegationToolServer 切分，
    // 两边各自对账，避免把 doer 工具算进主调度集。
    const text = readFileSync(join(SRC_DIR, "cabin-tools.ts"), "utf-8")
    const split = text.indexOf("export function createCabinDelegationToolServer")
    const mainPart = split >= 0 ? text.slice(0, split) : text
    const doerPart = split >= 0 ? text.slice(split) : ""
    const namesIn = (source: string): string[] => {
      const names = new Set<string>()
      const re = /tool\(\s*"([a-z_]+)"/g
      let m: RegExpExecArray | null
      while ((m = re.exec(source))) names.add(m[1])
      return [...names].sort()
    }
    expect([...(byServer.get("octopus-cabin") ?? [])].sort()).toEqual(namesIn(mainPart))
    expect([...(byServer.get("octopus-cabin-doer") ?? [])].sort()).toEqual(namesIn(doerPart))
  })

  it("octopus-compact-plan 工具集合 = compact-plan.ts", () => {
    expect([...(byServer.get("octopus-compact-plan") ?? [])].sort()).toEqual(
      [...toolNamesIn("compact-plan.ts")].sort(),
    )
  })

  it("每个工具都配了非空描述", () => {
    for (const server of catalog) {
      for (const t of server.tools) {
        expect(t.description.length, `${server.server}.${t.name}`).toBeGreaterThan(8)
      }
    }
  })
})
