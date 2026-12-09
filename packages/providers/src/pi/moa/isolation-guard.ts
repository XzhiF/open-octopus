import path from 'path'
import fs from 'fs'
import os from 'os'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'

/**
 * MoA 专家路径守卫（逻辑隔离第二道，见设计稿 §5.2 / v2「读放开、写收窄、同批隔离」）。
 *
 * 为什么是 v2（2026-12-09 用户要求）：v1 把专家**整个文件系统都锁在 run 目录里**，
 * 结果专家读不到要参考的仓库（例如 `C:\xzf\ai\deepseek-harness`），只能凭印象推断，
 * 报告里全是"未验证"。用户的口径是：**读要放开，只不许读同批次其他专家正在做的资料**。
 *
 * v2 三条规则：
 *   R1 写收窄：`write` / `edit` 等写工具的路径必须落在自己的 run 目录内（产物不能乱放）。
 *   R2 读放开：`read` / `ls` 可以读机器上任何地方，但三类例外：
 *      a) 同批次其他专家的目录（`runs/<runId>/<别的 NN-slug>`）；
 *      b) 其它 MoA run 的目录（`runs/<别的 runId>`）；
 *      c) 敏感路径（凭据、私钥、agent 记忆/配置），一律不给。
 *   R3 shell 仍然全禁：给了 shell，上面两条都形同虚设。
 *
 * 目录布局由 root 推导，且只在布局确实是 `.../runs/<runId>/<NN-slug>` 时才启用同批隔离，
 * 避免把测试用的临时目录误判成 run 目录。
 */

/** 一旦有 shell，路径守卫可以被 `type` / `cp` / 符号链接绕过，所以永远不给。 */
const BLOCKED_TOOLS = new Set(['bash', 'powershell', 'shell', 'terminal', 'exec'])

/** 会落盘的写类工具：这些必须留在自己的 run 目录内。 */
const WRITE_TOOLS = new Set([
  'write',
  'edit',
  'str_replace',
  'str_replace_editor',
  'multi_edit',
  'multiedit',
  'apply_patch',
  'notebook_edit',
  'create_file',
])

/** 文件名/后缀命中即拒读（凭据类）。 */
const SENSITIVE_BASENAMES = [/^\.env(\..+)?$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /\.(pem|p12|pfx|key|keystore)$/i, /^credentials(\.json)?$/i, /^secrets?(\.ya?ml|\.json)?$/i]

export interface MoaIsolationGuardOptions {
  /** 覆盖 runs 根目录推导；不传则从 root 推导（要求形如 `<...>/runs/<runId>/<expert>`）。 */
  runsRoot?: string
  /** 覆盖 home 推导（测试用）。 */
  home?: string
}

export function createMoaIsolationGuard(root: string, options: MoaIsolationGuardOptions = {}): ExtensionFactory {
  const rootAbs = path.resolve(root)
  const ownBase = path.basename(rootAbs)
  const runDir = path.dirname(rootAbs)
  const runId = path.basename(runDir)
  const derivedRunsRoot = path.dirname(runDir)
  // 只有真的在 `.../runs/<runId>/<expert>` 布局下才启用同批隔离，否则会误伤普通目录。
  const runsRoot =
    options.runsRoot ??
    (path.basename(derivedRunsRoot).toLowerCase() === 'runs' ? derivedRunsRoot : undefined)
  const home = path.resolve(options.home ?? os.homedir())

  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
  const rootN = norm(rootAbs)
  const sep = path.sep

  /** resolve 相对路径（以 root 为基准）并展开 `~`；返回绝对路径。 */
  const resolvePath = (p: string): string => {
    if (/^~(?=$|[\\/])/.test(p)) {
      const rest = p.slice(1).replace(/^[\\/]/, '')
      return path.resolve(home, rest)
    }
    return path.resolve(rootAbs, p)
  }

  /** target 是否在 parent 内（含 parent 本身）：是则返回相对路径，否则 null。 */
  const relInside = (parent: string, target: string): string | null => {
    const rel = path.relative(norm(parent), norm(target))
    if (rel === '') return ''
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null
    return rel
  }

  /** 路径是不是目录（读不到时按 false 处理）。 */
  const isDir = (p: string): boolean => {
    try {
      return fs.statSync(p).isDirectory()
    } catch {
      return false
    }
  }

  /** 其它 MoA run / 同批其它专家：命中返回拒绝理由。 */
  const sameBatchBlockReason = (abs: string): string | null => {
    if (!runsRoot) return null
    const rel = relInside(runsRoot, abs)
    if (rel === null || rel === '') return null
    const segs = rel.split(sep)
    const head = path.join(runsRoot, segs[0])
    if (segs[0] !== runId) {
      // runs 根目录下直放的文件（索引之类）不算 run 目录，放行。
      if (segs.length === 1 && !isDir(head)) return null
      return `MoA isolation: "${abs}" belongs to another MoA run (${segs[0]}). Other runs are off limits.`
    }
    if (segs.length >= 2 && segs[1] !== ownBase) {
      const peer = path.join(head, segs[1])
      // 专家目录（NN-slug）目录或按命名约定判定；run 目录直下的清单文件仍可读。
      if (isDir(peer) || /^\d{2}-/.test(segs[1])) {
        return `MoA isolation: "${abs}" is another expert of this run (${segs[1]}). Peers must stay unread.`
      }
    }
    return null
  }

  /** 敏感路径：凭据、私钥、agent 记忆与配置。 */
  const sensitiveBlockReason = (abs: string): string | null => {
    const relHome = relInside(home, abs)
    if (relHome !== null && relHome !== '') {
      const first = relHome.split(sep)
      const top = `${first[0]}${first.length > 1 ? sep + first[1] : ''}`.toLowerCase()
      const denied = ['.ssh', '.aws', '.gnupg', '.docker', '.claude', path.join('.octopus', 'agent')]
      if (denied.includes(top)) {
        return `MoA isolation: "${abs}" is a credentials/agent-state path and is not readable.`
      }
    }
    const base = path.basename(abs)
    if (SENSITIVE_BASENAMES.some((re) => re.test(base))) {
      return `MoA isolation: "${abs}" looks like a credentials file and is not readable.`
    }
    return null
  }

  return (pi) => {
    pi.on('tool_call', (event) => {
      const name = String((event as any)?.toolName ?? '')
      if (BLOCKED_TOOLS.has(name)) {
        return { block: true, reason: 'MoA isolation: shell tools are not allowed.' }
      }
      const input = ((event as any)?.input ?? {}) as Record<string, unknown>
      const raw = input.path ?? input.file_path
      if (typeof raw !== 'string' || raw.trim() === '') return undefined

      const abs = resolvePath(raw.trim())
      const isWrite = WRITE_TOOLS.has(name)

      // R1：写只能落在自己的 run 目录内。
      if (isWrite) {
        return relInside(rootAbs, abs) === null
          ? {
              block: true,
              reason: `MoA isolation: writes must stay inside your workspace (${rootAbs}); "${raw}" is outside.`,
            }
          : undefined
      }

      // R2：读放开，但同批/其它 run 与敏感路径仍然拒绝。
      const batch = sameBatchBlockReason(abs)
      if (batch) return { block: true, reason: batch }
      const sensitive = sensitiveBlockReason(abs)
      if (sensitive) return { block: true, reason: sensitive }
      return undefined
    })
  }
}
