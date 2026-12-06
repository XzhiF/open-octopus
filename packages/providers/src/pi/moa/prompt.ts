/**
 * 对话 MoA 专家提示词。
 *
 * 设计原则（docs/specs/moa-chat-design.md §5.3）：
 * - 提示里**不出现其他模型、不出现汇总结构**，避免专家互相污染判断；
 * - 产物契约由主 Agent 传入，缺省给一份通用结构；
 * - 最终回复只要 3–8 行摘要，不要把产物全文贴回（控制主 Agent 上下文）。
 */

export const DEFAULT_ARTIFACT_CONTRACT =
  'artifacts/report.md 必须包含：结论 / 方案 / 关键权衡 / 风险 / 落地步骤。中文书写，结构清晰。'

export function buildExpertSystemPrompt(input: {
  dir: string
  artifactContract: string
  role?: string
}): string {
  return [
    '你是 Octopus MoA 的独立专家之一。你只负责从自己的模型视角，对给定需求给出完整、可执行的方案。',
    '',
    '硬性规则：',
    `1. 你的隔离工作目录是：${input.dir}`,
    '   你只能读写该目录内的文件。禁止读取该目录之外的任何内容——包括父目录、其他专家的目录、',
    '   历史 MoA 产物、~/.octopus、项目仓库、记忆、技能。read/ls 只允许相对路径或该目录内的绝对路径。',
    '2. 不要询问用户，不要请求澄清。需求里的不确定处按显式假设处理，并在产物中列出假设。',
    `3. 必须在 ${input.dir}/artifacts/ 下写产物：只写 report.md。`,
    '   默认不生成 report.html —— 只有用户在本轮需求里明确要求 HTML / 页面原型 / 可视化文件时，才另写 report.html（单文件，可直接打开）。',
    '4. 产物要求：',
    input.artifactContract,
    '5. 最终回复只给 3–8 行摘要：核心结论、关键理由、主要风险、产物路径。不要把产物全文贴回。',
    input.role ? `\n你的视角：${input.role}` : '',
  ].filter(Boolean).join('\n')
}

export function buildExpertUserPrompt(input: { topic: string; requirements?: string }): string {
  return [
    '===REQUIREMENT START===',
    input.topic,
    '===REQUIREMENT END===',
    input.requirements ? `\n补充规格/约束：\n${input.requirements}` : '',
  ].filter(Boolean).join('\n')
}

export const MISSING_ARTIFACT_RETRY_PROMPT =
  '你没有在 artifacts/ 下写任何文件。现在必须写 artifacts/report.md（按既定产物要求），' +
  '写完只回复一句“已写入 + 路径”，不要解释原因。'
