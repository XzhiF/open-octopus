/**
 * 首次启动向导 · 复制给 coding agent 的文案（纯函数）。
 *
 * 2026-12-16/17 用户确认：
 * - 主推 Pi；复制文案内嵌完整 models.yaml 样例（含 moa）；
 * - 用户自己的 coding agent 负责收集信息并落盘，向导不保存密钥；
 * - 样例 / prompt 不写 cost（计价走 Octopus 设置里的定价）。
 */

export interface SetupPromptForm {
  baseUrl?: string
  modelId?: string
  envKey?: string
}

export type SetupPromptTarget = 'claude' | 'pi' | 'yaml'

export const SETUP_SAMPLE_DEFAULTS = {
  baseUrl: 'https://your-gateway.example/v1',
  modelId: 'deepseek-v4-flash',
  envKey: 'MY_GATEWAY_API_KEY',
} as const

export function sampleValues(form: SetupPromptForm = {}) {
  return {
    baseUrl: form.baseUrl?.trim() || SETUP_SAMPLE_DEFAULTS.baseUrl,
    modelId: form.modelId?.trim() || SETUP_SAMPLE_DEFAULTS.modelId,
    envKey: form.envKey?.trim() || SETUP_SAMPLE_DEFAULTS.envKey,
  }
}

export function buildModelsYaml(form: SetupPromptForm = {}): string {
  const v = sampleValues(form)
  const p = v.modelId
  return [
    '# ~/.octopus/models.yaml · 完整配置样例（含 MoA）',
    '# 样例值：把 my_gateway / base_url / env_key / 模型列表换成你的真实信息。',
    `# 密钥不要写进本文件，只放环境变量 ${v.envKey}。`,
    'default: pro',
    '# 可选默认模型（未知模型选择时使用；省略则用 Agent 配置的 model）',
    `# default_model: pi/my_gateway/${p}`,
    '',
    'providers:',
    '  pi:',
    `    pro-max: my_gateway/${p}`,
    `    pro: my_gateway/${p}`,
    '    se: my_gateway/qwen3.8-flash',
    '  claude:',
    '    pro-max: opus',
    '    pro: sonnet',
    '    se: haiku',
    '',
    'custom_providers:',
    '  my_gateway:',
    `    base_url: ${v.baseUrl}`,
    '    api: openai-completions',
    `    env_key: ${v.envKey}`,
    '    models:',
    `      - id: ${p}`,
    '        name: My Gateway Model',
    '        context_window: 1048576',
    '        max_tokens: 65536',
    '        reasoning: true',
    '        efforts: [low, high, max]',
    '      - id: qwen3.8-flash',
    '        name: Qwen3.8 Flash',
    '        context_window: 1048576',
    '        max_tokens: 65536',
    '        reasoning: true',
    '        thinking_format: qwen',
    '      - id: ZHIPU/GLM-5.3-Flash',
    '        name: GLM-5.3 Flash',
    '        context_window: 1048576',
    '        max_tokens: 65536',
    '        reasoning: true',
    '        efforts: [low, high, max]',
    '',
    '# MoA：/moa 并行拉起 2–5 个模型专家；至少配置 2 个模型。',
    'moa:',
    '  max_models: 5',
    '  default_count: 3',
    '  timeout_seconds: 900',
    '  artifact_required: true',
    '  max_summary_chars: 1200',
    '  models:',
    `    - id: my_gateway/${p}`,
    '      label: My Gateway Model',
    '      effort: high',
    '    - id: my_gateway/qwen3.8-flash',
    '      label: Qwen3.8 Flash',
    '    - id: my_gateway/ZHIPU/GLM-5.3-Flash',
    '      label: GLM-5.3 Flash',
    '      effort: high',
    '  presets:',
    '    - label: 推荐 3 模型',
    '      models:',
    `        - my_gateway/${p}`,
    '        - my_gateway/qwen3.8-flash',
    '        - my_gateway/ZHIPU/GLM-5.3-Flash',
    '    - label: 轻量 2 模型',
    '      models:',
    `        - my_gateway/${p}`,
    '        - my_gateway/qwen3.8-flash',
  ].join('\n')
}

export function buildPiPrompt(target: 'claude' | 'pi', form: SetupPromptForm = {}): string {
  const v = sampleValues(form)
  const who = target === 'pi' ? '（由 Pi coding agent 执行）' : '（由 Claude Code 执行）'
  const intro = target === 'pi'
    ? `请按下面步骤帮我配置 Octopus 桌面版的 Pi 模型 ${who}：`
    : `请帮我配置 Octopus 桌面版的 Pi 模型 ${who}：`

  return [
    intro,
    '',
    '注意：Octopus 的 Pi 运行时只读 ~/.octopus/models.yaml 和环境变量，',
    '不读取 ~/.pi/agent 下的登录态或模型文件。',
    '',
    '缺少网关地址 / 模型 / 环境变量名时先问我。下面是一份**完成配置样例（含 MoA）**，',
    '请按我的实际信息替换示例值，写入 ~/.octopus/models.yaml（已有文件先备份为 models.yaml.bak，尽量保留原有配置）：',
    '',
    buildModelsYaml(form),
    '',
    '要求：',
    `1. 密钥只通过环境变量 ${v.envKey} 注入，不要写进 models.yaml、仓库或提交历史；`,
    '2. providers.pi 指向你选择的模型；MoA 至少保留 2 个可用模型；',
    '3. 修改后确认 YAML 可解析且字段符合上面的结构；',
    '4. 完成后告诉我如何重启 Octopus，并说明回向导点「重新检测」。',
  ].join('\n')
}

export function buildClaudePrompt(): string {
  return [
    '请帮我检查并配置本机的 Claude Code 登录态（供 Octopus 桌面版自动检测）：',
    '',
    '1. 检查 ~/.claude/settings.json 与现有 Claude Code 登录状态；',
    '2. 如果尚未登录，请指导我完成 Claude Code 登录；',
    '3. 如需使用网关，请把 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN 配到',
    '   用户环境变量或 ~/.claude/settings.json 的 env 段；',
    '4. 不要打印我的 API Key / Token；完成后告诉我重启 Octopus 并重新检测。',
  ].join('\n')
}

export function promptForTarget(target: SetupPromptTarget, form: SetupPromptForm = {}): string {
  if (target === 'yaml') return buildModelsYaml(form)
  if (target === 'pi') return buildPiPrompt('pi', form)
  return buildPiPrompt('claude', form)
}
