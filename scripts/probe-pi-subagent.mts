/**
 * 实机探针：pi provider 的子代理可观测性（P0 改动的端到端验证）。
 *
 * 验证：
 *   1. `delegate_to_*` 是否真的能跑起来（真模型、真子会话）；
 *   2. 子代理过程事件是否经 provider 的 cwd→sink 表流成 `subagent` chunk
 *      （started / log / progress / completed）；
 *   3. 事件里的身份（id = 主 Agent 的 toolCallId、agentType、prompt）是否完整。
 *
 * 用法：npx tsx scripts/probe-pi-subagent.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PiAgentProvider } from '../packages/providers/src/pi/provider'

const MODEL = 'gzmiyuan/deepseek-v4-flash'
const cwd = path.join(os.tmpdir(), `pi-subagent-probe-${Date.now()}`)
fs.mkdirSync(cwd, { recursive: true })

async function main() {
  const provider = new PiAgentProvider()
  console.log(`cwd = ${cwd}`)

  const t0 = Date.now()
  const chunks: any[] = []
  for await (const chunk of provider.sendQuery(
    '用 delegate_to_echo 工具把任务「请回传 PONG 这个词」交给子代理，然后把它回答里的内容告诉我。',
    cwd,
    undefined,
    {
      model: MODEL,
      env: { GZMIYUAN_API_KEY: process.env.GZMIYUAN_API_KEY ?? '' } as any,
      agents: {
        echo: {
          description: '测试用回显子代理：收到任务后只回答 PONG 加一句确认。',
          prompt: '你是一个测试子代理。无论收到什么任务，都只回答「PONG」再补一句「已收到任务」。不要使用任何工具。',
          tools: [],
        },
      },
    } as any,
  )) {
    chunks.push(chunk)
  }

  const error = chunks.find((c) => c.type === 'error')
  if (error) {
    console.error(`FAIL: ${error.code} ${error.message}`)
    process.exitCode = 1
    return
  }

  const subagentEvents = chunks.filter((c) => c.type === 'subagent').map((c) => c.event)
  const result = chunks.find((c) => c.type === 'result')
  const delegateCall = chunks.find((c) => c.type === 'tool_call' && String(c.toolName).startsWith('delegate_to_'))
  const delegateResult = chunks.find((c) => c.type === 'tool_result' && String(c.toolName).startsWith('delegate_to_'))

  console.log(`\n耗时 ${Date.now() - t0}ms`)
  console.log(`delegate 调用: ${delegateCall?.toolName ?? '(无)'}`)
  console.log(`delegate 结果: ${String(delegateResult?.content ?? '').replace(/\s+/g, ' ').slice(0, 200)}`)
  console.log(`最终回答: ${String(result?.content ?? '').replace(/\s+/g, ' ').slice(0, 200)}`)
  console.log(`\nsubagent 事件 ${subagentEvents.length} 条：`)
  for (const e of subagentEvents) {
    const blocks = (e.blocks ?? []).map((b: any) => `${b.kind}${b.toolName ? `:${b.toolName}` : ''}`).join(',')
    console.log(
      `  [${e.phase}] id=${e.id} agent=${e.agentType} status=${e.status ?? '-'} ` +
        `tools=${e.toolUses ?? 0} ${e.lastToolName ? `last=${e.lastToolName} ` : ''}` +
        `${blocks ? `blocks=[${blocks}] ` : ''}${e.summary ? `summary="${String(e.summary).replace(/\s+/g, ' ').slice(0, 60)}"` : ''}`,
    )
  }

  const phases = subagentEvents.map((e) => e.phase)
  const checks: Array<[string, boolean]> = [
    ['主 Agent 真的调用了 delegate_to_echo', Boolean(delegateCall)],
    ['子代理返回了 PONG', String(delegateResult?.content ?? '').includes('PONG')],
    ['收到 subagent started 事件', phases.includes('started')],
    ['收到 subagent completed 事件', phases.includes('completed')],
    ['completed.summary 有内容', Boolean(subagentEvents.at(-1)?.summary)],
    ['started 事件带 prompt（详情窗可见指令）', Boolean(subagentEvents.find((e) => e.phase === 'started')?.prompt)],
    ['事件 id 与主 Agent 的 toolCallId 一致', subagentEvents.every((e) => e.id === delegateCall?.toolCallId)],
    ['agentType 正确', subagentEvents.every((e) => e.agentType === 'echo')],
  ]

  console.log('\n=== 判据 ===')
  let allPass = true
  for (const [label, ok] of checks) {
    if (!ok) allPass = false
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  }
  process.exitCode = allPass ? 0 : 1
}

main().catch((err) => {
  console.error('探针失败:', err)
  process.exitCode = 1
})
