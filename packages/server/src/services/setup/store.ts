import fs from 'fs'
import path from 'path'
import { resolveSetupHomeDir } from './detection'

/**
 * 桌面端首次启动向导状态（机器级，不跟 agent config 的 org 级 onboarding 混用）。
 * 存储：~/.octopus/desktop-setup.json（原子写）。
 */

export type SetupPreferredAgent = 'pi' | 'claude'

/** 向导状态结构版本；未来向导重大改版需要重新弹一次时据此判断。 */
export const CURRENT_DESKTOP_SETUP_WIZARD_VERSION = 1

export interface DesktopSetupState {
  /** 用户点了完成或跳过；为 true 时不再自动弹出向导。 */
  completed: boolean
  skipped: boolean
  preferredAgent: SetupPreferredAgent
  completedAt: string | null
  wizardVersion: number
}

export const DEFAULT_DESKTOP_SETUP_STATE: DesktopSetupState = {
  completed: false,
  skipped: false,
  preferredAgent: 'pi',
  completedAt: null,
  wizardVersion: CURRENT_DESKTOP_SETUP_WIZARD_VERSION,
}

export function getDesktopSetupStatePath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir?: string,
): string {
  return path.join(resolveSetupHomeDir(env, homeDir), '.octopus', 'desktop-setup.json')
}

function normalizeState(raw: unknown): DesktopSetupState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_DESKTOP_SETUP_STATE }
  }
  const record = raw as Record<string, unknown>
  return {
    completed: record.completed === true,
    skipped: record.skipped === true,
    preferredAgent: record.preferredAgent === 'claude' ? 'claude' : 'pi',
    completedAt: typeof record.completedAt === 'string' && record.completedAt.trim()
      ? record.completedAt
      : null,
    wizardVersion: typeof record.wizardVersion === 'number'
      && Number.isInteger(record.wizardVersion)
      && record.wizardVersion > 0
      ? record.wizardVersion
      : CURRENT_DESKTOP_SETUP_WIZARD_VERSION,
  }
}

export function readDesktopSetupState(
  opts: { env?: NodeJS.ProcessEnv; homeDir?: string } = {},
): DesktopSetupState {
  const filePath = getDesktopSetupStatePath(opts.env, opts.homeDir)
  try {
    if (!fs.existsSync(filePath)) return { ...DEFAULT_DESKTOP_SETUP_STATE }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown
    return normalizeState(parsed)
  } catch {
    // 损坏 / 不可读时视为未完成 —— 向导可重新写入。
    return { ...DEFAULT_DESKTOP_SETUP_STATE }
  }
}

export function writeDesktopSetupState(
  state: DesktopSetupState,
  opts: { env?: NodeJS.ProcessEnv; homeDir?: string } = {},
): DesktopSetupState {
  const filePath = getDesktopSetupStatePath(opts.env, opts.homeDir)
  const normalized = normalizeState(state)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf-8')
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }) } catch { /* ignore */ }
    throw err
  }
  return normalized
}

export function resetDesktopSetupState(
  opts: { env?: NodeJS.ProcessEnv; homeDir?: string } = {},
): DesktopSetupState {
  const filePath = getDesktopSetupStatePath(opts.env, opts.homeDir)
  try {
    fs.rmSync(filePath, { force: true })
  } catch {
    // 文件不存在 / 权限问题：返回默认状态即可
  }
  return { ...DEFAULT_DESKTOP_SETUP_STATE }
}
