import path from 'path'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'

/**
 * MoA 专家路径守卫（逻辑隔离第二道，见设计稿 §5.2）。
 *
 * 工具白名单已经去掉了 bash / powershell / grep / find；这条守卫负责
 * 「即使模型知道绝对路径也读不到 root 之外」：
 *   - 所有带 `path` 的调用先 resolve 再判定是否落在 root 内；
 *   - shell 工具直接 block（白名单外，但防御性再挡一次）。
 *
 * root 每次 run 新建，里面没有预置软链；不开放 shell 也就无法自己造软链。
 */
const BLOCKED_TOOLS = new Set(['bash', 'powershell'])

export function createMoaIsolationGuard(root: string): ExtensionFactory {
  const rootAbs = path.resolve(root)
  const inside = (p: string) => {
    const abs = path.resolve(rootAbs, p.replace(/^~(?=$|[\\/])/, process.env.HOME ?? '~'))
    return abs === rootAbs || abs.startsWith(rootAbs + path.sep)
  }

  return (pi) => {
    pi.on('tool_call', (event) => {
      const name = (event as any)?.toolName as string
      if (BLOCKED_TOOLS.has(name)) {
        return { block: true, reason: 'MoA isolation: shell tools are not allowed.' }
      }
      const input = ((event as any)?.input ?? {}) as Record<string, unknown>
      const p = input.path ?? input.file_path
      if (typeof p === 'string' && p.trim() !== '' && !inside(p)) {
        return {
          block: true,
          reason: `MoA isolation: "${p}" is outside your workspace (${rootAbs}).`,
        }
      }
      return undefined
    })
  }
}
