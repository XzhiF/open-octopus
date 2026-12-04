import { describe, it, expect } from "vitest"
import { readFileSync } from "fs"
import { join } from "path"

// C5（ADR-0016 采集层清扫的收口）：Pi 采集卫生门禁。
// 探针定夺依据 = 读源 pi-agent-core@0.80.3：agent_end 的 emit 恒为 {type, messages}，
// 从不携带 usage。本门禁锁两件事，防其在依赖升级/重构中复活：
//   G1 aggregator 只有两个**互斥**喂源：message_end（每轮 assistant 实测）+
//      compaction_end（压缩摘要本身是一次 LLM 调用，不产生 message_end）；
//      agent_end 僵尸双源仍然禁止
//   G2 llm_calls 明细接线 per-message 实测 usage（Pi 行恒 0 bug 已修）
//
// 2026-12-04：原始版本锁「只有 1 个喂点」。用户实机发现 /compact 那轮账本零行
// ——压缩摘要真花钱却没人记账。补 compaction_end 喂点后门禁改成「枚举白名单」，
// 防双源的意图不变。

const PROVIDER_SRC = readFileSync(join(__dirname, "..", "pi", "provider.ts"), "utf8")

describe("pi collection hygiene (C5)", () => {
  it("G1: tokenAgg.add 只有两个合法喂点（message_end / compaction_end），无 agent_end 双源", () => {
    const addCalls = PROVIDER_SRC.match(/tokenAgg\.add\(/g) ?? []
    expect(addCalls.length).toBe(2)
    // 喂点一：message_end 分支内（usage 取自 event.message）
    const messageEndBlock = PROVIDER_SRC.match(
      /event\.type === 'message_end'[\s\S]*?\n      \}/,
    )
    expect(messageEndBlock, "message_end 分支缺失").not.toBeNull()
    expect(messageEndBlock![0]).toContain("tokenAgg.add(")
    // 喂点二：compaction_end 分支内（usage 取自 event.result，压缩是独立一次调用，
    // 与 message_end 互斥 —— 不会双计）
    const compactionBlock = PROVIDER_SRC.match(
      /event\.type === 'compaction_end'[\s\S]*?\n      \}/,
    )
    expect(compactionBlock, "compaction_end 分支缺失").not.toBeNull()
    expect(compactionBlock![0]).toContain("tokenAgg.add(")
    expect(compactionBlock![0]).toContain("event.result?.usage")
    // 显式反证：不存在 agent_end 携带 usage 的喂入
    expect(PROVIDER_SRC).not.toMatch(/agent_end[\s\S]{0,80}tokenAgg\.add/)
  })

  it("G2: message_end 的 onMessageDelta 接线实测 usage（Pi llm_calls 不再恒 0）", () => {
    const deltaWithUsage = PROVIDER_SRC.match(
      /onMessageDelta\(\s*event\.stopReason,\s*usage \?/,
    )
    expect(deltaWithUsage, "onMessageDelta 未接线 usage —— Pi 明细将退回恒 0").not.toBeNull()
  })
})
