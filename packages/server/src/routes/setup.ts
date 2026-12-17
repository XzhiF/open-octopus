import { Hono } from 'hono'
import { z } from 'zod'
import { detectSetup } from '../services/setup/detection'
import { getConfigManager } from '../services/agent/config-manager'
import {
  readDesktopSetupState,
  resetDesktopSetupState,
  writeDesktopSetupState,
} from '../services/setup/store'

/**
 * 桌面端首次启动向导 API。
 * 设计：docs/cabin-design/design/42-desktop-setup.md
 *
 * 路由挂载在 /api/setup：
 *   GET  /status   检测 + 向导状态
 *   GET  /state    仅向导状态
 *   POST /complete 完成 / 跳过向导
 *   POST /reset    重置（设置页“重新打开启动向导”）
 */

export function isSetupWizardActive(env: NodeJS.ProcessEnv = process.env): boolean {
  // 桌面 sidecar 启动时设置 OCTOPUS_BRANCH=desktop；dev / 联调可用 OCTOPUS_DESKTOP_SETUP=1 强制打开。
  return env.OCTOPUS_BRANCH === 'desktop' || env.OCTOPUS_DESKTOP_SETUP === '1'
}

const completeBodySchema = z.object({
  action: z.enum(['completed', 'skipped']).optional(),
  preferredAgent: z.enum(['pi', 'claude']).optional(),
})

export function createSetupRoutes(): Hono {
  const router = new Hono()

  router.get('/status', (c) => {
    const active = isSetupWizardActive()
    const state = readDesktopSetupState()
    const detection = detectSetup()
    return c.json({
      active,
      completed: state.completed,
      skipped: state.skipped,
      preferredAgent: state.preferredAgent,
      completedAt: state.completedAt,
      wizardVersion: state.wizardVersion,
      recommended: detection.recommended,
      agents: detection.agents,
      paths: detection.paths,
      checkedAt: detection.checkedAt,
    })
  })

  router.get('/state', (c) => {
    const state = readDesktopSetupState()
    return c.json({
      active: isSetupWizardActive(),
      completed: state.completed,
      skipped: state.skipped,
      preferredAgent: state.preferredAgent,
      completedAt: state.completedAt,
      wizardVersion: state.wizardVersion,
    })
  })

  router.post('/complete', async (c) => {
    let body: unknown = {}
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Invalid JSON body' } }, 400)
    }
    const parsed = completeBodySchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Invalid body' } }, 400)
    }

    const current = readDesktopSetupState()
    const action = parsed.data.action ?? 'completed'

    const preferredAgent = parsed.data.preferredAgent ?? current.preferredAgent ?? 'pi'
    const state = writeDesktopSetupState({
      completed: true,
      skipped: action === 'skipped',
      preferredAgent,
      completedAt: new Date().toISOString(),
      wizardVersion: current.wizardVersion,
    })
    // 首次向导完成后：Agent config 的 model 若缺失/非法，按当前 models.yaml
    // 与用户选中的引擎补一个默认值（已有合法值绝不覆盖）。
    try {
      getConfigManager().ensureModel('', { preferredProvider: preferredAgent })
    } catch { /* 补值失败不阻塞向导完成 */ }
    return c.json({
      ok: true,
      active: isSetupWizardActive(),
      state,
    })
  })

  router.post('/reset', (c) => {
    const state = resetDesktopSetupState()
    return c.json({
      ok: true,
      active: isSetupWizardActive(),
      state,
    })
  })

  return router
}
