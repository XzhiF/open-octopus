// packages/web-app/e2e/tests/compact-plan-fidelity.spec.ts
//
// design 38 · 计划检查点 · 真机 UI 高保真验收（全域座舱）。
//
// 纪律（同 cockpit-v21-fidelity）：
//   · 真后端（OCTOPUS_SERVER_URL ?? http://localhost:3001）+ 真 Vite；
//   · 不发聊天消息（不烧 LLM）：舱用 REST 播种，转录行直接写 dev DB；
//   · 计划卡状态从消息行派生 —— 静态会话（streaming=false）下未完成的计划
//     按产品设计呈现为「已停止」，所以这里分别播三种终态：完成 / 已停止 / 已取消；
//     「进行中」由组件测试与原型验证脚本覆盖。
//   · 截图落在 /tmp/octopus-design38/，供人眼对照原型。

import { expect, request, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { cleanupCabin, gotoCockpit, log, serverReachable, SERVER_URL } from '../helpers/cockpit-helpers'

const VIEWPORT = { width: 1600, height: 900 }
const SHOT_DIR = process.env.DESIGN38_SHOT_DIR ?? '/tmp/octopus-design38'
const DB_PATH = process.env.OCTOPUS_DB_PATH ?? path.join(os.homedir(), '.octopus', 'db', 'octopus.db')

const STEPS = [
  { n: 1, title: '登录页超时优化' },
  { n: 2, title: '舱籍列表时间列加宽' },
  { n: 3, title: '归档报告附录排序' },
]

interface Cabin {
  id: string
  name: string
  path: string
  main_session_id: string | null
}

let cabin: Cabin | null = null
let skipReason: string | null = null

function now(offsetSeconds: number): string {
  return new Date(Date.UTC(2026, 11, 5, 9, 0, 0) + offsetSeconds * 1000).toISOString()
}

type Row = {
  role: 'user' | 'assistant' | 'system'
  content: string
  meta?: Record<string, unknown>
  at: string
}

/** 清空并重播一个静态计划场景（写 dev DB，走真实 GET /api/agent/sessions/:id）。 */
function seedTranscript(sessionId: string, rows: Row[]): void {
  const stamp = Date.now()
  const payload = {
    db: DB_PATH,
    sessionId,
    lastAt: rows.at(-1)?.at ?? now(0),
    rows: rows.map((r, i) => ({
      id: `e2e-d38-${stamp}-${i + 1}`,
      role: r.role,
      content: r.content,
      metadata: r.meta ? JSON.stringify(r.meta) : null,
      createdAt: r.at,
    })),
  }
  execFileSync(process.execPath, [path.join(process.cwd(), 'e2e/helpers/seed-d38-transcript.cjs')], {
    input: JSON.stringify(payload),
    timeout: 10_000,
  })
}

const userRow = (text: string, at: string, via?: string): Row => ({
  role: 'user',
  content: text,
  at,
  ...(via ? { meta: { via } } : {}),
})

const planRow = (at: string): Row => ({
  role: 'system',
  content: `✦ 步骤计划 · ${STEPS.length} 步 · 每步收轮后 ⛁ 压缩一次`,
  at,
  meta: { displayType: 'compact_plan', plan: { runId: 'run-d38', steps: STEPS } },
})

const checkpointRow = (step: string, done: number, at: string): Row => ({
  role: 'system',
  content: `◆ 检查点 · ${step} · 剩余 ${STEPS.length - done} 步`,
  at,
  meta: {
    displayType: 'compact_checkpoint',
    checkpoint: { step, remaining: STEPS.length - done, done, note: null },
    plan: { runId: 'run-d38' },
  },
})

const compactRow = (at: string): Row => ({
  role: 'assistant',
  content: '上下文已压缩：422.6K → 114.2K tokens',
  at,
})

/** 收口回执：服务端在最后一步之后补的完整计划卡（三步全 ✓）。 */
const doneRow = (at: string): Row => ({
  role: 'system',
  content: `✦ 步骤计划 · ${STEPS.length} 步 · 每步收轮后 ⛁ 压缩一次`,
  at,
  meta: { displayType: 'compact_plan_done', plan: { runId: 'run-d38', steps: STEPS } },
})

const autoContinueRow = (text: string, at: string): Row => userRow(text, at, 'auto-continue')

async function createCabin(): Promise<Cabin> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'octopus-e2e-cockpit-'))
  const name = `E2E-Cockpit-D38-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const ctx = await request.newContext()
  try {
    const res = await ctx.post(`${SERVER_URL}/api/cabins`, {
      data: { name, path: dir, requirements: 'design 38 UI fidelity fixture — safe to delete.' },
    })
    if (!res.ok()) throw new Error(`seed cabin failed (${res.status()}): ${await res.text()}`)
    const body = (await res.json()) as { cabin: Cabin }
    if (!body.cabin.main_session_id) throw new Error('seeded cabin has no main session')
    return body.cabin
  } finally {
    await ctx.dispose()
  }
}

/** 打开全域座舱的通讯台浮窗（同 v21 fidelity 的 Meta+k 路径）。 */
async function openComms(page: import('@playwright/test').Page): Promise<void> {
  await expect.poll(async () => {
    const rows = await page.locator('[data-testid^="cockpit-rail-row-"]').count()
    const empty = await page.getByTestId('cockpit-rail-empty').count()
    return rows + empty
  }, { timeout: 20_000 }).toBeGreaterThan(0)
  await page.waitForTimeout(400)
  await page.keyboard.press('Meta+k')
  const win = page.getByTestId('cockpit-chat-window')
  await expect(win).toHaveAttribute('data-open', 'true')
  await expect.poll(async () => {
    const a = (await win.boundingBox())?.width ?? 0
    await page.waitForTimeout(220)
    const b = (await win.boundingBox())?.width ?? 0
    return a > 100 && Math.abs(a - b) < 2 ? a : 0
  }, { timeout: 15_000 }).toBeGreaterThan(100)
}

async function shot(page: import('@playwright/test').Page, name: string): Promise<void> {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: false })
}

test.describe.configure({ mode: 'serial' })

test.describe('design 38 · 计划检查点 UI 高保真', () => {
  test.beforeAll(async () => {
    if (!(await serverReachable())) {
      skipReason = 'OCTOPUS backend unreachable (OCTOPUS_SERVER_URL ?? http://localhost:3001)'
      return
    }
    if (!fs.existsSync(DB_PATH)) {
      skipReason = `dev DB not found: ${DB_PATH}`
      return
    }
    cabin = await createCabin()
    log(`d38 seed cabin ${cabin.id} main session ${cabin.main_session_id}`)
  })

  test.beforeEach(async ({ page }) => {
    test.skip(!!skipReason, skipReason ?? '')
    await page.setViewportSize(VIEWPORT)
  })

  test.afterAll(async () => {
    if (!cabin) return
    await cleanupCabin(cabin.id)
  })

  test('完成态：输入框上方计划卡消失 · 转录末尾补一条三步全 ✓ 的收口卡', async ({ page }) => {
    seedTranscript(cabin!.main_session_id!, [
      userRow('3 个任务：登录页超时、舱籍列表时间列、归档附录排序。每完成一个 compact 一次。', now(0)),
      planRow(now(4)),
      checkpointRow('S1 登录页超时优化', 1, now(20)),
      compactRow(now(21)),
      autoContinueRow('继续下一步：S2 舱籍列表时间列加宽。', now(22)),
      checkpointRow('S2 舱籍列表时间列加宽', 2, now(40)),
      compactRow(now(41)),
      autoContinueRow('继续下一步：S3 归档报告附录排序。', now(42)),
      checkpointRow('S3 归档报告附录排序', 3, now(60)),
      compactRow(now(61)),
      doneRow(now(62)),
    ])

    await gotoCockpit(page, cabin!.id)
    await openComms(page)
    await expect(page.locator('[data-tui-composer] textarea')).toBeVisible({ timeout: 15_000 })

    // 收口后输入框上方不再常驻计划卡
    await expect(page.locator('[data-compact-plan]')).toHaveCount(0)

    // 转录里只有一条计划卡：开始时那条不渲染，末尾的收口回执渲染
    const card = page.locator('[data-tui-msg="compact-plan"]')
    await expect(card).toHaveCount(1)
    await expect(card).toContainText('✦ 步骤计划 · 3 步 · 每步收轮后 ⛁ 压缩一次')
    for (const title of ['登录页超时优化', '舱籍列表时间列加宽', '归档报告附录排序']) {
      await expect(card).toContainText(title)
    }
    await expect(card.getByText('✓ 完成')).toHaveCount(3)
    await expect(card.getByText('◆ 完成后压缩')).toHaveCount(3)

    // 回执卡在最后一条压缩回执之后（按转录行顺序）
    const order = await page.evaluate(() => [...document.querySelectorAll('[data-tui-row]')].map((el) => el.textContent ?? ''))
    const planIdx = order.findIndex((t) => t.includes('✦ 步骤计划'))
    const lastCompactIdx = order.map((t, i) => (t.includes('上下文已压缩：') ? i : -1)).filter((i) => i >= 0).pop()!
    expect(planIdx).toBeGreaterThan(lastCompactIdx)
    expect(planIdx).toBe(order.length - 1)

    // 转录其余行照旧：检查点 ×3 / 自动续跑签 ×2
    await expect(page.locator('[data-tui-msg="compact_checkpoint"]')).toHaveCount(3)
    await expect(page.locator('[data-testid="cockpit-auto-continue-tag"]')).toHaveCount(2)

    await shot(page, '01-complete-done-card')
  })

  test('已停止态：琥珀状态签 · 当前步 ⏹ 已停止 · 计划留在原地', async ({ page }) => {
    seedTranscript(cabin!.main_session_id!, [
      userRow('3 个任务：登录页超时、舱籍列表时间列、归档附录排序。每完成一个 compact 一次。', now(0)),
      planRow(now(4)),
      checkpointRow('S1 登录页超时优化', 1, now(20)),
      compactRow(now(21)),
      autoContinueRow('继续下一步：S2 舱籍列表时间列加宽。', now(22)),
      {
        role: 'system',
        content: '⏹ 本轮已停止 · 计划停在 S2「舱籍列表时间列加宽」 · 说一句「取消这个多任务」结束计划，或继续交代别的',
        at: now(30),
        meta: { displayType: 'compact_plan_halt', plan: { runId: 'run-d38', halted: true } },
      },
    ])

    await gotoCockpit(page, cabin!.id)
    await openComms(page)
    const strip = page.locator('[data-compact-plan]')
    await expect(strip).toBeVisible({ timeout: 15_000 })

    await expect(strip.locator('[data-plan-status]')).toHaveText('已停止 · 2/3')
    await expect(strip.locator('[data-plan-status]')).toHaveCSS('color', 'rgb(255, 176, 32)')
    await expect(strip.locator('[data-plan-row="1"]')).toContainText('✓ 完成')
    await expect(strip.locator('[data-plan-row="2"]')).toContainText('⏹ 已停止')
    await expect(strip.locator('[data-plan-row="3"]')).toContainText('· 等待')
    // 停止态有手动关闭 ✕（+ 折叠钮）；开始时那条计划卡不渲染（计划只在输入框上方看）
    await expect(strip.locator('button')).toHaveCount(2)
    await expect(strip.locator('[data-plan-dismiss]')).toBeVisible()
    await expect(page.locator('[data-tui-msg="compact_plan_halt"]')).toBeVisible()
    await expect(page.locator('[data-tui-msg="compact-plan"]')).toHaveCount(0)

    // 收起后当前步状态标「⏹ 已停止」
    await strip.locator('[data-plan-fold]').click()
    await expect(strip.locator('[data-plan-current]')).toContainText('舱籍列表时间列加宽')
    await expect(strip.locator('[data-plan-current]')).toContainText('⏹ 已停止')
    await expect(strip.locator('[data-plan-progress]')).toHaveText('2/3')
    await shot(page, '03-halted-folded')
  })

  test('已取消态：Agent 取消行落库后计划卡消失，转录留一行回执', async ({ page }) => {
    seedTranscript(cabin!.main_session_id!, [
      userRow('3 个任务：登录页超时、舱籍列表时间列、归档附录排序。每完成一个 compact 一次。', now(0)),
      planRow(now(4)),
      checkpointRow('S1 登录页超时优化', 1, now(20)),
      {
        role: 'system',
        content: '⏹ 本轮已停止 · 计划停在 S2「舱籍列表时间列加宽」 · 说一句「取消这个多任务」结束计划，或继续交代别的',
        at: now(30),
        meta: { displayType: 'compact_plan_halt', plan: { runId: 'run-d38', halted: true } },
      },
      userRow('取消这个多任务', now(40)),
      {
        role: 'system',
        content: '✕ 多任务计划已取消 · 停在 1/3 步 · 未完成步骤不再续跑',
        at: now(41),
        meta: { displayType: 'compact_plan_cancel', plan: { runId: 'run-d38', cancelled: true } },
      },
    ])

    await gotoCockpit(page, cabin!.id)
    await openComms(page)
    await expect(page.locator('[data-tui-msg="compact_plan_cancel"]')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-compact-plan]')).toHaveCount(0)
    await expect(page.locator('[data-tui-msg="compact-plan"]')).toHaveCount(0)
    await expect(page.getByText('多任务计划已取消', { exact: false }).first()).toBeVisible()
    await shot(page, '04-cancelled')
  })

  test('进行中态：命中流挂起时 · 青色状态签 · 当前步 ● 进行中（真实 ChatArea 状态机）', async ({ page }) => {
    seedTranscript(cabin!.main_session_id!, [
      userRow('3 个任务：登录页超时、舱籍列表时间列、归档附录排序。每完成一个 compact 一次。', now(0)),
      planRow(now(4)),
      checkpointRow('S1 登录页超时优化', 1, now(20)),
      compactRow(now(21)),
      autoContinueRow('继续下一步：S2 舱籍列表时间列加宽。', now(22)),
    ])

    await gotoCockpit(page, cabin!.id)
    await openComms(page)
    const strip = page.locator('[data-compact-plan]')
    await expect(strip).toBeVisible({ timeout: 15_000 })

    // 冷加载（没有在飞的流）：未完成的计划按产品语义呈现为「已停止」。
    await expect(strip.locator('[data-plan-status]')).toHaveText('已停止 · 2/3')

    // 把本轮命中流挂起：不烧模型，但 ChatArea 的真实 streaming 状态会置真。
    const sid = cabin!.main_session_id!
    let held: import('@playwright/test').Route | null = null
    await page.route(
      (url) => url.pathname.endsWith(`/api/agent/sessions/${sid}/chat`),
      (route) => { held = route },
    )

    const textarea = page.locator('[data-tui-composer] textarea')
    await textarea.fill('补充一句：保持现有风格，不用大改。')
    await textarea.press('Enter')

    // 计划卡切到进行中：2/3 步，S2 当前步高亮，进度条 50%（1.5/3）。
    await expect(strip.locator('[data-plan-status]')).toHaveText('进行中 · 2/3', { timeout: 10_000 })
    await expect(strip.locator('[data-plan-status]')).toHaveCSS('color', 'rgb(53, 199, 240)')
    await expect(strip.locator('[data-plan-row="2"]')).toContainText('● 进行中')
    await expect(strip.locator('[data-plan-row="3"]')).toContainText('· 等待')

    // 造型逐项对照原型：12px 圆角、1px 紫边、紫→青渐变；折叠钮最右、卡内只有它一个按钮。
    const head = strip.locator('[data-plan-fold]').locator('..')
    expect(await head.evaluate((el) => el.lastElementChild?.hasAttribute('data-plan-fold') ?? false)).toBe(true)
    await expect(strip.locator('button')).toHaveCount(1)
    await expect(strip).not.toContainText('✕')
    const style = await strip.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { radius: cs.borderTopLeftRadius, borderWidth: cs.borderTopWidth, borderColor: cs.borderTopColor, bg: cs.backgroundImage, overflow: cs.overflow, width: el.getBoundingClientRect().width }
    })
    expect(style.radius).toBe('12px')
    expect(style.borderWidth).toBe('1px')
    expect(style.borderColor).toBe('rgba(123, 77, 255, 0.5)')
    expect(style.bg).toContain('linear-gradient')
    expect(style.overflow).toBe('hidden')
    expect(style.width).toBeGreaterThan(240)
    // 卡片在输入框上方（composer 内、textarea 之前）
    expect(await strip.evaluate((el, ta) => {
      const input = document.querySelector(ta as string)
      return !!input && !!(el.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING)
    }, '[data-tui-composer] textarea')).toBe(true)
    // 进度条有 500ms 过渡：轮询到 50%（1.5/3），不要抓过渡中间帧。
    await expect.poll(async () => (
      await strip.locator('i').evaluate((el) => Math.round(parseFloat(getComputedStyle(el).width) / parseFloat(getComputedStyle(el.parentElement!).width) * 100))
    ), { timeout: 5_000 }).toBeGreaterThanOrEqual(48)
    const pct = await strip.locator('i').evaluate((el) => Math.round(parseFloat(getComputedStyle(el).width) / parseFloat(getComputedStyle(el.parentElement!).width) * 100))
    expect(pct).toBeLessThanOrEqual(52)
    await shot(page, '06-running')

    // 收起：当前步 S2「● 进行中」，下一个 S3，进度 2/3。
    await strip.locator('[data-plan-fold]').click()
    await expect(strip.locator('[data-plan-current]')).toContainText('舱籍列表时间列加宽')
    await expect(strip.locator('[data-plan-current]')).toContainText('● 进行中')
    await expect(strip.locator('[data-plan-next]')).toContainText('归档报告附录排序')
    await expect(strip.locator('[data-plan-progress]')).toHaveText('2/3')
    await shot(page, '02-running-folded')

    if (held) await (held as import('@playwright/test').Route).abort()
  })

  test('无计划：输入框上方不出现空壳', async ({ page }) => {
    seedTranscript(cabin!.main_session_id!, [
      userRow('普通一问：解释一下检查点是什么', now(0)),
      { role: 'assistant', content: '检查点就是每完成一步收轮压缩的位置。', at: now(3) },
    ])

    await gotoCockpit(page, cabin!.id)
    await openComms(page)
    await expect(page.locator('[data-tui-composer] textarea')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-compact-plan]')).toHaveCount(0)
    await shot(page, '05-no-plan')
  })
})
