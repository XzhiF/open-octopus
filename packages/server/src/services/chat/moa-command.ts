// packages/server/src/services/chat/moa-command.ts
//
// `/moa <需求> [--models=a,b] [--count=N]` 的命令解析 + 主 Agent 提醒文案。
//
// 解析放在服务端而不是 Pi local-commands：MoA 需要 server 知道 pending 状态、
// 注册 octopus-moa 工具、给主 Agent 注入提醒；Pi 的 local command 只能由
// provider 自己执行，接不到这些。所有会话（自由对话 / 作战舱 / 任务线程）都走
// 同一个 /sessions/:id/chat，所以命令识别天然一致。

import type { MoaConfig } from '@octopus/shared'
import type { PendingMoa } from './moa-session-state'
import type { MoaRunResult } from '@octopus/providers'

export interface MoaCommand {
  /** 原始需求；`cancel=true` 时为空。 */
  topic: string
  /** --models=a,b 指定时直接带上。 */
  models?: string[]
  /** --count=N。 */
  count?: number
  cancel?: boolean
}

const MOA_RE = /^\/moa(?:\s+([\s\S]*))?$/

/** 与 providers/pi/local-commands.ts 的 strip 同义：尾部 system-reminder 不参与命令匹配。 */
function stripTrailingReminders(text: string): string {
  let out = text.trim()
  for (;;) {
    const end = out.lastIndexOf('</system-reminder>')
    if (end < 0) return out
    if (out.slice(end + '</system-reminder>'.length).trim() !== '') return out
    const start = out.lastIndexOf('<system-reminder>', end)
    if (start < 0) return out
    out = out.slice(0, start).trim()
  }
}

export function parseMoaCommand(input: string): MoaCommand | null {
  if (typeof input !== 'string') return null
  const text = stripTrailingReminders(input)
  const m = MOA_RE.exec(text)
  if (!m) return null

  const rest = (m[1] ?? '').trim()
  if (/^cancel$/i.test(rest)) return { topic: '', cancel: true }

  const models: string[] = []
  let count: number | undefined

  // flag 可以在正文前，也可以嵌在正文里；支持 `--models=a,b` / `--count=2`。
  let body = rest.replace(/--models=([^\s]+)/gi, (_all, value: string) => {
    models.push(...value.split(',').map((s) => s.trim()).filter(Boolean))
    return ' '
  })
  body = body.replace(/--count=(\d+)/gi, (_all, value: string) => {
    count = Number(value)
    return ' '
  })

  const uniqueModels = [...new Set(models)]
  return {
    topic: body.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim(),
    ...(uniqueModels.length > 0 ? { models: uniqueModels } : {}),
    ...(count !== undefined ? { count } : {}),
  }
}

/**
 * 拼进本轮 user message 尾部的 `<system-reminder>`（不改进 system prompt，
 * 保护 provider 的缓存前缀）。
 */
export function buildMoaReminder(
  pending: PendingMoa,
  config: MoaConfig,
  firstTurn: boolean,
): string {
  const max = config.max_models
  return [
    'MoA 模式（本轮由 /moa 触发）',
    `- 原始需求：${pending.topic.slice(0, 2000)}`,
    '- 可用模型：先调用 moa_list_models 获取候选与预设组合。',
    `- 模型数量：2–${max} 个；用户已点名就用点名的；没有点名时：`,
    '  1) 调用 moa_list_models；',
    '  2) 用 AskUserQuestion 给用户选（选项用预设组合，用户可选 Other 自定义）；',
    '  3) 得到用户确认后再调用 moa_run。',
    `- 系统闸门：模型确认是系统行为；未经用户确认（且用户还没答过）时，moa_run 会被拒绝。`,
    pending.models?.length
      ? `- 用户已在命令里指定模型：${pending.models.join('、')}。不要再调用 AskUserQuestion；确认可用后直接 moa_run。`
      : '',
    pending.count ? `- 用户指定数量：${pending.count} 个。` : '',
    '- 调用 moa_run 时：',
    '  · models 只用用户确认过的模型；',
    '  · artifact_contract 由你根据需求写清产物结构（默认 report.md；涉及界面/原型时要求 report.html）；',
    '  · requirements 只写补充规格/约束，不要把别的模型结论或你自己的结论塞进去。',
    '- 汇总纪律：',
    '  · 不要读取任何产物全文，不要用文件工具打开 artifacts/；',
    '  · 只依据 moa_run 返回的 summary 和 artifacts 路径；',
    '  · 对比要指出共识、分歧、独有洞察、风险，不要揉成温吞的平均答案；',
    '  · 最终回复必须逐条列出每个模型的全部产物完整绝对路径（原样复制 path_list_markdown 或 experts[].artifacts）；',
    '  · 有模型失败就照实说明，不要隐藏。',
    '- 用户取消时调用 moa_cancel，并简短确认。',
    firstTurn ? '' : '- 这是用户对模型选择的回答；解析后直接 moa_run，不要重复提问。',
  ].filter(Boolean).join('\n')
}

/** 确定性的系统行：不依赖模型是否听话，产物路径一定出现在转录里。 */
export function formatMoaRow(result: MoaRunResult): string {
  const ok = result.experts.filter((e) => e.status === 'completed').length
  const interrupted = result.experts.some((e) => e.status === 'aborted')
  const head = interrupted ? '✸ MoA 已中断' : '✸ MoA 完成'
  const lines = [`${head} · ${ok}/${result.experts.length} 个模型 · run ${result.run_id}`]
  for (const e of result.experts) {
    lines.push(
      `- ${e.label} (${e.model}) · ${Math.round(e.durationMs / 1000)}s · ${e.artifacts.length} 个产物`,
    )
    for (const p of e.artifacts) lines.push(`  ${p}`)
    if (e.status !== 'completed') {
      lines.push(`  状态：${e.status}${e.error ? ` · ${e.error}` : ''}`)
    }
  }
  return lines.join('\n')
}

export const MOA_USAGE_TEXT =
  '用法：/moa <需求> [--models=a,b] [--count=N]\n' +
  '例：/moa --models=miyuanai/deepseek-v4-flash,miyuanai/qwen3.8-flash 设计离线优先的笔记同步方案'
