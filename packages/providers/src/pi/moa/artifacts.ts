import fs from 'fs'
import path from 'path'
import type { SubagentUsage } from '../../types'

export interface ArtifactFile {
  /** Absolute path. */
  path: string
  bytes: number
}

/**
 * 只扫 `<dir>/artifacts/`，递归、跳过隐藏文件。
 * 不读文件内容 —— 主 Agent 也不该读全文。
 */
export function scanArtifacts(dir: string): ArtifactFile[] {
  const root = path.join(dir, 'artifacts')
  if (!fs.existsSync(root)) return []
  const out: ArtifactFile[] = []

  const walk = (d: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue
      const abs = path.join(d, ent.name)
      if (ent.isDirectory()) {
        walk(abs)
      } else if (ent.isFile()) {
        try {
          out.push({ path: abs, bytes: fs.statSync(abs).size })
        } catch {
          // race: file removed while scanning — skip
        }
      }
    }
  }
  walk(root)
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * token 汇总形状 —— 单源在 `types.ts`（`SubagentUsage`）。
 * MoA 专家与普通子代理写的是同一批 `subagent_runs` token 列，形状必须一致。
 */
export type UsageSum = SubagentUsage

/** 汇总 Pi 会话里所有消息的 usage（兼容 message.usage 与顶层 usage 两种形状）。 */
export function sumUsage(messages: any[]): UsageSum {
  const sum: UsageSum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const raw of messages) {
    const u = raw?.message?.usage ?? raw?.usage
    if (!u) continue
    sum.input += Number(u.input ?? u.input_tokens ?? 0) || 0
    sum.output += Number(u.output ?? u.output_tokens ?? 0) || 0
    sum.cacheRead += Number(u.cacheRead ?? u.cache_read_input_tokens ?? 0) || 0
    sum.cacheWrite += Number(u.cacheWrite ?? u.cache_creation_input_tokens ?? 0) || 0
  }
  return sum
}

/** `miyuanai/ZHIPU/GLM-5.3-Flash` → `zhipu-glm-5.3-flash`（目录名安全）。 */
export function slugifyModel(model: string): string {
  return (
    model
      .replace(/^[^/]+\//, '') // drop provider prefix
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 48) || 'model'
  )
}
