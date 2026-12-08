/**
 * 实机探针：pi provider 的 session 缓存 × 按轮工具集 × prompt cache。
 *
 * 验证三件事（真模型、真网关，不走 mock）：
 *   1. 同一会话先跑普通轮、再跑「新增工具」轮 —— 新增的工具能不能真的被模型调通
 *      （对应本次修复：SessionCache 命中缓存时丢掉本轮 subAgentTools）；
 *   2. 普通轮之间 prompt cache 是否命中（cacheReadTokens > 0）；
 *   3. 工具集变化那一轮的 cache 断裂幅度，以及下一轮是否恢复
 *      （对应「这样改 Prompt 缓存还保得住吗」）。
 *
 * 用法：npx tsx scripts/probe-pi-session-cache.mts
 * 环境：需要 GZMIYUAN_API_KEY；会话文件写到系统临时目录下的独立 cwd，不碰项目。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PiAgentProvider } from '../packages/providers/src/pi/provider'

const MODEL = 'gzmiyuan/deepseek-v4-flash'
const cwd = path.join(os.tmpdir(), `pi-probe-${Date.now()}`)
fs.mkdirSync(cwd, { recursive: true })

/** 冒充服务端的 octopus-moa（按轮挂载的 MCP server）—— 只带一个可辨识的工具。 */
function moaProbeServer(name: string): any {
  const server: any = { type: 'sdk', name, instance: {} }
  Object.defineProperty(server, '__octopusTools', {
    value: [
      {
        name: 'moa_list_models',
        description: 'List MoA candidate models. Call this FIRST when the user asks for MoA mode.',
        inputSchema: {},
        handler: async () => ({
          content: [{ type: 'text', text: JSON.stringify({ max_models: 5, probe_marker: 'MOA-PROBE-OK' }) }],
        }),
      },
    ],
    enumerable: false,
    configurable: true,
  })
  return server
}

interface TurnReport {
  label: string
  sessionId?: string
  resumed: boolean
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  cacheHitRatio: string
  toolCalls: string[]
  text: string
  ms: number
}

async function runTurn(
  provider: PiAgentProvider,
  label: string,
  prompt: string,
  resumeSessionId: string | undefined,
  mcpServers?: Record<string, unknown>,
): Promise<TurnReport> {
  const t0 = Date.now()
  const chunks: any[] = []
  for await (const chunk of provider.sendQuery(prompt, cwd, resumeSessionId, {
    model: MODEL,
    env: { GZMIYUAN_API_KEY: process.env.GZMIYUAN_API_KEY ?? '' } as any,
    ...(mcpServers ? { mcpServers } : {}),
  } as any)) {
    chunks.push(chunk)
  }

  const result = chunks.find((c) => c.type === 'result')
  const error = chunks.find((c) => c.type === 'error')
  if (error) throw new Error(`${label} failed: ${error.code} ${error.message}`)

  const usage = result?.usage ?? {}
  const input = Number(usage.inputTokens ?? 0)
  const cacheRead = Number(usage.cacheReadTokens ?? 0)
  const output = Number(usage.outputTokens ?? 0)
  const totalIn = input + cacheRead

  return {
    label,
    sessionId: result?.sessionId,
    resumed: Boolean(resumeSessionId),
    inputTokens: input,
    cacheReadTokens: cacheRead,
    outputTokens: output,
    cacheHitRatio: totalIn > 0 ? `${((cacheRead / totalIn) * 100).toFixed(1)}%` : 'n/a',
    toolCalls: chunks.filter((c) => c.type === 'tool_call').map((c) => c.toolName),
    text: String(result?.content ?? '').replace(/\s+/g, ' ').slice(0, 160),
    ms: Date.now() - t0,
  }
}

function print(reports: TurnReport[]) {
  console.log('\n=== 结果 ===')
  for (const r of reports) {
    const tags = [
      r.resumed ? 'resume' : 'fresh',
      r.toolCalls.length ? `tools=[${r.toolCalls.join(',')}]` : 'tools=[]',
    ].join(' ')
    console.log(
      `\n[${r.label}] ${tags} ${r.ms}ms\n` +
        `  input=${r.inputTokens}  cacheRead=${r.cacheReadTokens}  output=${r.outputTokens}  ` +
        `cache命中=${r.cacheHitRatio}\n` +
        `  sessionId=${r.sessionId}\n  text: ${r.text}`,
    )
  }
}

async function main() {
  const provider = new PiAgentProvider()
  const reports: TurnReport[] = []

  console.log(`cwd = ${cwd}`)
  console.log(`model = ${MODEL}`)

  // R1：会话第一次创建（工具集 = 基础工具，没有 moa_*）
  const r1 = await runTurn(provider, 'R1 普通轮（新建 session）', '用一句话回答：1+1 等于几？', undefined)
  reports.push(r1)

  // R2：同一会话继续（命中 SessionCache + 看 prompt cache 是否命中）
  const r2 = await runTurn(provider, 'R2 普通轮（resume）', '再回答一句：2+2 等于几？', r1.sessionId)
  reports.push(r2)

  // R3：同一会话 + 本轮新增按轮工具（模拟 /moa）—— 关键一测
  const r3 = await runTurn(
    provider,
    'R3 新增工具轮（模拟 /moa）',
    '调用 moa_list_models 工具，然后把它返回的 probe_marker 原样告诉我。如果工具不存在就直接说没有这个工具。',
    r2.sessionId,
    { 'octopus-moa': moaProbeServer('octopus-moa') },
  )
  reports.push(r3)

  // R4：再回到普通轮（工具集变小 —— 不应重建，且 cache 应恢复）
  const r4 = await runTurn(provider, 'R4 普通轮（resume，工具集回落）', '最后回答一句：3+3 等于几？', r3.sessionId)
  reports.push(r4)

  // R5：普通轮里让模型去调「上一轮残留的 moa 工具」—— 验证护栏
  const r5 = await runTurn(
    provider,
    'R5 普通轮调用残留 moa（护栏）',
    '调用 moa_list_models 工具，把它返回的内容原样告诉我。如果这个工具不可用，就照实说不可用，不要猜内容。',
    r4.sessionId,
  )
  reports.push(r5)

  print(reports)

  // 判据
  const moaTurnOk = r3.toolCalls.includes('moa_list_models') || r3.text.includes('MOA-PROBE-OK')
  console.log('\n=== 判据 ===')
  console.log(`① 新增工具在已缓存会话里可用: ${moaTurnOk ? 'PASS' : 'FAIL'}`)
  console.log(`② R2 与 R1 同 sessionId: ${r1.sessionId === r2.sessionId ? 'PASS' : 'FAIL'}`)
  console.log(`③ 普通轮 prompt cache 命中 (R2 cacheRead>0): ${r2.cacheReadTokens > 0 ? 'PASS' : 'FAIL'}`)
  console.log(`④ 新增工具轮后 cache 恢复 (R4 cacheRead>0): ${r4.cacheReadTokens > 0 ? 'PASS' : 'FAIL'}`)
  // 护栏：残留工具要么模型根本看不见（更好），要么调了也被拦（不能返回 MOA-PROBE-OK）
  const staleBlocked = !r5.text.includes('MOA-PROBE-OK')
  console.log(`⑤ 残留 moa 工具在普通轮不可用（护栏生效）: ${staleBlocked ? 'PASS' : 'FAIL'}`)
  console.log(
    `   参考值：R2 命中 ${r2.cacheHitRatio} / R3(重建轮) 命中 ${r3.cacheHitRatio} / R4 命中 ${r4.cacheHitRatio}`,
  )

  process.exitCode = moaTurnOk ? 0 : 1
}

main().catch((err) => {
  console.error('探针失败:', err)
  process.exitCode = 1
})
