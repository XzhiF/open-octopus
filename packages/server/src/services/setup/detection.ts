import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'node:child_process'
import * as yaml from 'js-yaml'
import { ModelAliasConfigSchema, resolveModelAlias } from '@octopus/shared'

/**
 * 桌面端首次启动向导 · 本机 Coding Agent 检测。
 *
 * 设计：docs/cabin-design/design/42-desktop-setup.md
 * 只读本机配置，不返回 / 不记录任何密钥值；响应只包含变量名与布尔状态。
 */

export type SetupAgentId = 'pi' | 'claude'
export type SetupAgentStatus = 'ready' | 'not_configured' | 'needs_env' | 'invalid' | 'error'

export interface SetupAgentInfo {
  id: SetupAgentId
  label: string
  status: SetupAgentStatus
  /** 是否发现本机痕迹 / 配置（CLI、配置文件等）；不等于 ready。 */
  detected: boolean
  /** 给人看的一句话（不包含任何密钥）。 */
  detail: string
  /** 检测来源（路径 / 变量名 / CLI）。 */
  source?: string
  /** 绝对路径（本机路径，可用于“打开文件位置”）。 */
  configPath?: string
  /** needs_env 时只返回变量名，绝不返回值。 */
  missingEnvKey?: string
  /** Pi 可用模型数（custom_providers 下的模型总数，或解析到的模型数）。 */
  models?: number
}

export interface SetupPaths {
  modelsYaml: string
  claudeSettings: string
  claudeJson: string
  piAgentDir: string
}

export interface SetupDetectionResult {
  recommended: 'pi'
  agents: SetupAgentInfo[]
  paths: SetupPaths
  checkedAt: string
}

export interface SetupDetectionOptions {
  /** 覆盖用户 home（测试用）；默认优先 OCTOPUS_SETUP_HOME，再 HOME / os.homedir()。 */
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** 可注入 CLI 探测（测试用）；默认执行 where/which。 */
  hasCli?: (bin: string) => boolean
  now?: () => Date
}

const CLAUDE_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
] as const

const CLAUDE_SETTINGS_ENV_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const

/** 与 packages/providers/src/pi/provider.ts 的内置 provider 环境变量映射保持一致。 */
const PI_PROVIDER_ENV_MAP: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_API_KEY',
  dashscope: 'DASHSCOPE_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  xai: 'XAI_API_KEY',
  groq: 'GROQ_API_KEY',
  together: 'TOGETHER_API_KEY',
  fireworks: 'FIREWORKS_API_KEY',
}

/**
 * 解析生效的用户 home。与 routes/system.ts 的 getModelsYamlPath 同律：
 * Windows 桌面 sidecar 常常没有 HOME；Git Bash 的 HOME 可能是 POSIX 形态。
 * OCTOPUS_SETUP_HOME 仅作为测试 / 桌面联调隔离入口。
 */
export function resolveSetupHomeDir(
  env: NodeJS.ProcessEnv = process.env,
  explicit?: string,
): string {
  if (explicit) return explicit
  if (env.OCTOPUS_SETUP_HOME) return env.OCTOPUS_SETUP_HOME
  const candidates = [env.HOME, os.homedir()].filter((h): h is string => Boolean(h))
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // ignore
    }
  }
  return os.homedir()
}

export function buildSetupPaths(homeDir: string): SetupPaths {
  return {
    modelsYaml: path.join(homeDir, '.octopus', 'models.yaml'),
    claudeSettings: path.join(homeDir, '.claude', 'settings.json'),
    claudeJson: path.join(homeDir, '.claude.json'),
    piAgentDir: path.join(homeDir, '.pi', 'agent'),
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultHasCli(bin: string, platform: NodeJS.Platform): boolean {
  try {
    const command = platform === 'win32' ? 'where' : 'which'
    execFileSync(command, [bin], {
      stdio: 'ignore',
      timeout: 1200,
      windowsHide: true,
    })
    return true
  } catch {
    return false
  }
}

function readJsonFile(filePath: string, maxBytes: number): { exists: boolean; data?: Record<string, unknown>; error?: string } {
  try {
    if (!fs.existsSync(filePath)) return { exists: false }
    const stat = fs.statSync(filePath)
    if (stat.size > maxBytes) return { exists: true, error: 'file too large' }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown
    if (!isRecord(parsed)) return { exists: true, error: 'not a JSON object' }
    return { exists: true, data: parsed }
  } catch (err) {
    return { exists: true, error: err instanceof Error ? err.message : String(err) }
  }
}

function detectClaude(
  paths: SetupPaths,
  env: NodeJS.ProcessEnv,
  opts: { hasCli: (bin: string) => boolean },
): SetupAgentInfo {
  const base = {
    id: 'claude' as const,
    label: 'Claude Code',
    configPath: paths.claudeSettings,
  }

  const envKey = CLAUDE_ENV_KEYS.find((key) => nonEmptyString(env[key]))
  if (envKey) {
    return {
      ...base,
      status: 'ready',
      detected: true,
      detail: `检测到 ${envKey}（环境变量）`,
      source: '环境变量',
    }
  }

  const settings = readJsonFile(paths.claudeSettings, 2 * 1024 * 1024)
  if (settings.data && isRecord(settings.data.env)) {
    const settingsEnv = settings.data.env
    const settingsKey = CLAUDE_SETTINGS_ENV_KEYS.find((key) => nonEmptyString(settingsEnv[key]))
    if (settingsKey) {
      return {
        ...base,
        status: 'ready',
        detected: true,
        detail: `检测到登录态 / API Key（${settingsKey}）`,
        source: '~/.claude/settings.json',
      }
    }
  }

  const claudeJson = readJsonFile(paths.claudeJson, 5 * 1024 * 1024)
  if (claudeJson.data) {
    const data = claudeJson.data
    const oauth = isRecord(data.oauthAccount) ? data.oauthAccount : null
    const hasOauth = Boolean(oauth && Object.keys(oauth).length > 0)
    const hasPrimaryKey = nonEmptyString(data.primaryApiKey)
    const hasAccount = data.hasCompletedOnboarding === true && nonEmptyString(data.userID)
    if (hasOauth || hasPrimaryKey || hasAccount) {
      return {
        ...base,
        status: 'ready',
        detected: true,
        detail: '检测到本机 Claude 登录态',
        source: '~/.claude.json 登录态',
      }
    }
  }

  const cliDetected = opts.hasCli('claude')
  return {
    ...base,
    status: 'not_configured',
    detected: cliDetected || settings.exists || claudeJson.exists,
    detail: cliDetected
      ? '检测到 claude CLI，但未检测到登录态 / API Key'
      : '未发现 Claude 登录态 / API Key',
    source: cliDetected ? 'claude CLI（未登录）' : '无',
  }
}

interface PiCandidate {
  ref: string
  envKey: string
}

function resolvePiCandidate(
  ref: string,
  custom: Record<string, { env_key?: string; models: Array<{ id: string }> }>,
): PiCandidate | null {
  const slash = ref.indexOf('/')
  if (slash <= 0) return null
  const provider = ref.slice(0, slash)
  const modelId = ref.slice(slash + 1)
  const customDef = custom[provider]
  if (customDef) {
    if (!customDef.models.some((m) => m.id === modelId)) return null
    return {
      ref,
      envKey: customDef.env_key ?? `${provider.toUpperCase()}_API_KEY`,
    }
  }
  const builtinEnvKey = PI_PROVIDER_ENV_MAP[provider]
  if (!builtinEnvKey) return null
  return { ref, envKey: builtinEnvKey }
}

function detectPi(paths: SetupPaths, env: NodeJS.ProcessEnv): SetupAgentInfo {
  const base = {
    id: 'pi' as const,
    label: 'Pi',
    configPath: paths.modelsYaml,
  }
  const piAgentDirExists = fs.existsSync(paths.piAgentDir)

  if (!fs.existsSync(paths.modelsYaml)) {
    return {
      ...base,
      status: 'not_configured',
      detected: piAgentDirExists,
      detail: piAgentDirExists
        ? '仅检测到 ~/.pi/agent；Octopus 需要 ~/.octopus/models.yaml'
        : '未找到 ~/.octopus/models.yaml',
      source: piAgentDirExists ? '~/.pi/agent（Octopus 不读取）' : '无',
      models: 0,
    }
  }

  let raw: string
  try {
    raw = fs.readFileSync(paths.modelsYaml, 'utf-8')
  } catch (err) {
    return {
      ...base,
      status: 'error',
      detected: true,
      detail: `无法读取 ~/.octopus/models.yaml：${err instanceof Error ? err.message : String(err)}`,
      source: '~/.octopus/models.yaml',
      models: 0,
    }
  }

  let doc: unknown
  try {
    doc = yaml.load(raw)
  } catch (err) {
    return {
      ...base,
      status: 'invalid',
      detected: true,
      detail: `models.yaml 解析失败：${err instanceof Error ? err.message : String(err)}`,
      source: '~/.octopus/models.yaml',
      models: 0,
    }
  }

  const parsed = ModelAliasConfigSchema.safeParse(doc)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const pathText = first && first.path.length > 0 ? `${first.path.join('.')}: ` : ''
    return {
      ...base,
      status: 'invalid',
      detected: true,
      detail: `models.yaml 校验失败：${pathText}${first?.message ?? '格式不正确'}`,
      source: '~/.octopus/models.yaml',
      models: 0,
    }
  }

  const config = parsed.data
  const custom = (config.custom_providers ?? {}) as Record<string, {
    env_key?: string
    models: Array<{ id: string }>
  }>
  const customModelsCount = Object.values(custom).reduce((sum, cp) => sum + (cp.models?.length ?? 0), 0)

  const piTiers = config.providers?.pi ?? {}
  const refs: string[] = []
  for (const tier of Object.keys(piTiers)) {
    const resolved = resolveModelAlias(tier, 'pi', config)
    if (resolved) refs.push(resolved)
  }

  const candidates = refs
    .map((ref) => resolvePiCandidate(ref, custom))
    .filter((candidate): candidate is PiCandidate => candidate !== null)

  if (candidates.length === 0) {
    return {
      ...base,
      status: 'not_configured',
      detected: true,
      detail: 'models.yaml 中没有可用的 Pi 模型（providers.pi 未指向已声明模型）',
      source: '~/.octopus/models.yaml',
      models: customModelsCount,
    }
  }

  const models = customModelsCount > 0 ? customModelsCount : new Set(refs).size
  const readyCandidate = candidates.find((candidate) => nonEmptyString(env[candidate.envKey]))
  if (readyCandidate) {
    return {
      ...base,
      status: 'ready',
      detected: true,
      detail: `${models} 个模型可用 · ${readyCandidate.envKey} 已设置`,
      source: '~/.octopus/models.yaml',
      models,
    }
  }

  const missingEnvKey = candidates[0].envKey
  return {
    ...base,
    status: 'needs_env',
    detected: true,
    detail: `已找到 models.yaml，但环境变量 ${missingEnvKey} 未设置（设置后需重启 Octopus）`,
    source: '~/.octopus/models.yaml',
    missingEnvKey,
    models,
  }
}

/**
 * 只判断 Claude 是否有本地配置 / 登录态（不测连通性、不探测 CLI）。
 * Chat 的模型列表按这个「有没有配置」过滤，而不是判断「能不能用」。
 */
export function isClaudeConfigured(opts: SetupDetectionOptions = {}): boolean {
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  const homeDir = resolveSetupHomeDir(env, opts.homeDir)
  const paths = buildSetupPaths(homeDir)
  return detectClaude(paths, env, { hasCli: () => false }).status === 'ready'
}

export function detectSetup(opts: SetupDetectionOptions = {}): SetupDetectionResult {
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  const homeDir = resolveSetupHomeDir(env, opts.homeDir)
  const paths = buildSetupPaths(homeDir)
  const hasCli = opts.hasCli ?? ((bin: string) => defaultHasCli(bin, platform))

  const claude = detectClaude(paths, env, { hasCli })
  const pi = detectPi(paths, env)

  return {
    // 2026-12-16 用户确认：强烈推荐 Pi、主推 Pi；Claude 仅作自动检测到的备选。
    recommended: 'pi',
    agents: [pi, claude],
    paths,
    checkedAt: (opts.now ?? (() => new Date()))().toISOString(),
  }
}
