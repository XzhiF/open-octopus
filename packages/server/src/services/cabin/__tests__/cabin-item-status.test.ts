// 事项写入（2026-11-26 用户 / 2026-12-07 合并为 cabin_update_item）：
//   覆盖 done / dropped 关项、todo 重开、正文 append 去重、缺 id 不拖垮整批、舱隔离。

import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { applySchema } from "../../../db/schema"
import { CabinItemService } from "../cabin-item-service"

describe("CabinItemService.setStatus", () => {
  let db: Database.Database
  let svc: CabinItemService

  const insertCabin = (id: string) =>
    db.prepare(
      "INSERT INTO cabins (id, name, path, created_at, updated_at) VALUES (?,?,?,?,?)",
    ).run(id, id, `C:\\tmp\\${id}`, "2026-11-26T00:00:00.000Z", "2026-11-26T00:00:00.000Z")

  beforeEach(() => {
    db = new Database(":memory:")
    applySchema(db)
    svc = new CabinItemService(db)
    insertCabin("c1")
    insertCabin("c2")
  })

  afterEach(() => {
    db.close()
  })

  it("done / dropped 关项并写 closed_at，todo 重开并清空 closed_at", () => {
    const a = svc.create("c1", { title: "A" })
    const b = svc.create("c1", { title: "B" })
    svc.deliver("c1", [a.id, b.id])

    const done = svc.setStatus("c1", [a.id], "done")
    expect(done.missing).toEqual([])
    expect(done.items[0].status).toBe("done")
    expect(done.items[0].closed_at).toBeTruthy()

    const dropped = svc.setStatus("c1", [b.id], "dropped")
    expect(dropped.items[0].status).toBe("dropped")

    const reopened = svc.setStatus("c1", [a.id], "todo")
    expect(reopened.items[0].status).toBe("todo")
    expect(reopened.items[0].closed_at).toBeNull()
  })

  it("缺 id 报 missing，其余照常改；别的舱的 id 不能动", () => {
    const mine = svc.create("c1", { title: "mine" })
    const other = svc.create("c2", { title: "other" })

    const res = svc.setStatus("c1", [mine.id, "ci-nope", other.id], "done")
    expect(res.missing.sort()).toEqual(["ci-nope", other.id].sort())
    expect(res.items).toHaveLength(1)
    expect(res.items[0].status).toBe("done")
    expect(svc.get("c2", other.id).status).toBe("todo")
  })

  it("重复改同一目标状态是幂等的，不会刷新 closed_at 以外的行", () => {
    const a = svc.create("c1", { title: "A" })
    svc.setStatus("c1", [a.id], "done")
    const first = svc.get("c1", a.id)
    const again = svc.setStatus("c1", [a.id], "done")
    expect(again.items[0].status).toBe("done")
    expect(again.items[0].closed_at).toBe(first.closed_at)
  })
})

describe("CabinItemService.appendBody", () => {
  let db: Database.Database
  let svc: CabinItemService

  beforeEach(() => {
    db = new Database(":memory:")
    applySchema(db)
    svc = new CabinItemService(db)
    db.prepare(
      "INSERT INTO cabins (id, name, path, created_at, updated_at) VALUES (?,?,?,?,?)",
    ).run("c1", "c1", "C:\\tmp\\c1", "2026-12-07T00:00:00.000Z", "2026-12-07T00:00:00.000Z")
  })

  afterEach(() => {
    db.close()
  })

  it("追加到已有正文末尾，原来的行保留", () => {
    const a = svc.create("c1", { title: "A", body: "需求原文" })
    const row = svc.appendBody("c1", a.id, "已做：改了列宽 | commit abc123")
    expect(row.body).toBe("需求原文\n已做：改了列宽 | commit abc123")
  })

  it("同一段重复贴是幂等的；已存在的行不重复写", () => {
    const a = svc.create("c1", { title: "A", body: "需求原文" })
    const block = "待确认方案：把列宽调成 120 然后重新构建前端"
    svc.appendBody("c1", a.id, block)
    svc.appendBody("c1", a.id, block)
    expect(svc.get("c1", a.id).body).toBe(`需求原文\n${block}`)
  })

  it("空正文时追加就是整段；追加空文本不改动", () => {
    const a = svc.create("c1", { title: "A" })
    const row = svc.appendBody("c1", a.id, "已做：一件事")
    expect(row.body).toBe("已做：一件事")
    expect(svc.appendBody("c1", a.id, "  \n ").body).toBe("已做：一件事")
  })
})
