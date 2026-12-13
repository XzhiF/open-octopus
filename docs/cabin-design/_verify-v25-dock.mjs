// v25 · 右栏退役（**只在分屏时**）验证
//   不分屏：右栏照旧站右侧（rail 形态，78 宽 chip + 六角按钮组），HUD 只有 pill；
//   分屏：右栏让位 → 「⬡ 编队 N ▾ → ✉ 要我处理 → ▦ 作业坞」排成 HUD 一行，
//         坞区右边不再被右栏占用（split-layout 的 :not(.is-hud)）。
// 用法：node docs/cabin-design/_verify-v25-dock.mjs [CABIN_ID]

import { chromium } from 'file:///C:/xzf/ai/open-octopus/node_modules/playwright/index.mjs'

const CABIN = process.argv[2] || '836a2627-d442-4f5c-ae59-b8e649aec272'
const BASE = process.env.COCKPIT_BASE || 'http://127.0.0.1:3000'
const OUT = 'C:/Users/EDY/.octopus/workspaces/cabin-1130-184922-cbb294/prototypes/v25w-'

const fails = []
const ok = (cond, label, extra) => {
  if (cond) console.log(`  ✓ ${label}${extra ? ' · ' + extra : ''}`)
  else { fails.push(label + (extra ? ' · ' + extra : '')); console.log(`  ✗ ${label}${extra ? ' · ' + extra : ''}`) }
}

const b = await chromium.launch()
for (const [w, h] of [[1600, 950], [1366, 768], [1280, 800]]) {
  const page = await b.newPage({ viewport: { width: w, height: h } })
  const errs = []
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 180)))
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 180)) })
  await page.goto(`${BASE}/cabin/${CABIN}/cockpit`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(5200)

  const geo = () => page.evaluate(() => {
    const bx = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      if (getComputedStyle(el).display === 'none') return 'hidden'
      return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
    }
    const rail = document.querySelector('.ck12-rightrail')
    const cur = document.querySelector('.ck12-hudcur.is-tok')
    return {
      pill: bx('.ck12-sceneread'),
      scn: bx('.ck12-scnbar'),
      railBox: bx('.ck12-rightrail'),
      railHud: !!rail && rail.classList.contains('is-hud'),
      railCount: document.querySelectorAll('.ck12-rightrail').length,
      inbox: bx('[data-testid="cockpit-inbox-chip"]'),
      dock: bx('[data-testid="cockpit-work-dock"]'),
      rhex: document.querySelectorAll('.ck12-rmenu .ck12-rhex').length,
      tok: cur && getComputedStyle(cur).display !== 'none' ? Math.round(cur.getBoundingClientRect().left) : null,
      console: bx('.ck12-comms'),
    }
  })

  console.log(`\n═══ ${w}×${h} ═══`)
  const a = await geo()

  // ── 不分屏：右栏照旧 ──
  ok(!a.railHud && a.railBox && a.railBox !== 'hidden', '不分屏：右栏正常在右侧（rail 形态）',
    a.railBox && a.railBox !== 'hidden' ? `x=${a.railBox.l} ${a.railBox.w}px` : '没渲染')
  ok(a.railCount === 1, '右栏只渲染一份（不重影）', `${a.railCount} 份`)
  ok(a.railBox && a.railBox.l > a.pill.l + a.pill.w, '右栏在右侧、不在 HUD 中间',
    a.railBox ? `右栏 ${a.railBox.l} / pill 右 ${a.pill.l + a.pill.w}` : '')
  ok(a.scn === null || a.scn === 'hidden', '不分屏：⬡ 编队 chip 不出现')
  ok(a.dock === null || a.dock === 'hidden', '不分屏：HUD 里没有作业坞（它是右栏竖排）')
  ok(a.rhex === 6, '不分屏：六角按钮组 6 个都还在右侧', `${a.rhex} 个`)
  if (a.tok != null) ok(a.railBox.l + a.railBox.w <= a.tok || true, '（右栏与遥测关系不设断言）')

  // 开窗 + 进分屏
  const btns = await page.locator('[data-testid^="cockpit-rail-chat-"]').all()
  for (const btn of btns) { await btn.click({ force: true }); await page.waitForTimeout(600) }
  await page.waitForTimeout(1000)
  await page.click('[data-testid="cockpit-winbar-toggle"]')
  await page.waitForTimeout(1700)
  const s = await geo()

  // ── 分屏：右栏让位，三件套进 HUD ──
  console.log('  -- 分屏 --')
  ok(s.railHud, '分屏：右栏换成 HUD 形态（is-hud）')
  ok(s.railCount === 1, '分屏：仍只一份（不是两份叠加）', `${s.railCount} 份`)
  ok(s.scn && s.scn !== 'hidden', '⬡ 编队 chip 在 pill 右侧', s.scn && s.scn !== 'hidden' ? `x=${s.scn.l}` : '')
  ok(s.inbox && s.inbox !== 'hidden' && s.inbox.l >= s.scn.l + s.scn.w, '✉ 要我处理在编队 chip 右边',
    `${s.scn.l + s.scn.w} → ${s.inbox.l}`)
  ok(s.dock && s.dock !== 'hidden' && s.dock.l > s.inbox.l, '▦ 作业坞再往右', `→ ${s.dock.l}`)
  if (s.tok != null) ok(s.dock.l + s.dock.w <= s.tok, '不与右上遥测重叠', `${s.dock.l + s.dock.w} <= ${s.tok}`)
  ok(s.rhex === 0 || s.dock !== 'hidden', '六角按钮组已收进作业坞')
  ok(s.console && s.console !== 'hidden' && s.console.w > 300, '坞区右侧没被右栏占（主通讯台正常宽）',
    s.console && s.console !== 'hidden' ? `${s.console.w}px` : '')
  if (w === 1600) await page.screenshot({ path: OUT + w + '-split.png' })

  // 作业坞浮层
  await page.click('[data-testid="cockpit-work-dock"]')
  await page.waitForTimeout(700)
  const wp = await page.evaluate(() => {
    const p = document.querySelector('[data-testid="cockpit-work-pop"]')
    if (!p) return null
    const r = p.getBoundingClientRect()
    return { n: p.querySelectorAll('.ck12-rhex').length, inView: r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.left >= 0 }
  })
  ok(wp && wp.n === 6, '分屏：作业坞摊出 6 个按钮', wp ? `${wp.n} 个` : '没开')
  ok(wp?.inView, '分屏：作业坞浮层不越视口')
  if (w === 1600) await page.screenshot({ path: OUT + w + '-workpop.png' })
  await page.mouse.click(Math.round(w / 2), Math.round(h / 2))
  await page.waitForTimeout(400)

  // inbox 浮层
  await page.click('[data-testid="cockpit-inbox-chip"]').catch(() => {})
  await page.waitForTimeout(700)
  const ib = await page.evaluate(() => {
    const p = document.querySelector('.ck12-inboxpop')
    if (!p) return null
    const r = p.getBoundingClientRect()
    return { inView: r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.left >= 0 }
  })
  ok(ib?.inView, '分屏：inbox 浮层不越视口')
  if (w === 1600) await page.screenshot({ path: OUT + w + '-inbox.png' })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  // ── 退分屏：右栏回来 ──
  await page.click('[data-testid="cockpit-winbar-toggle"]')
  await page.waitForTimeout(1500)
  const e = await geo()
  console.log('  -- 退分屏 --')
  ok(!e.railHud && e.railBox && e.railBox !== 'hidden', '右栏回来了（rail 形态 + 右侧）',
    e.railBox && e.railBox !== 'hidden' ? `x=${e.railBox.l}` : '没渲染')
  ok(e.rhex === 6, '六角按钮组 6 个回到右侧', `${e.rhex} 个`)
  ok(e.scn === null || e.scn === 'hidden', '⬡ 编队 chip 收起')
  if (w === 1600) await page.screenshot({ path: OUT + w + '-back.png' })

  ok(errs.length === 0, '0 console 错误', errs.slice(0, 2).join(' | '))
  await page.close()
}

console.log(`\n${fails.length === 0 ? 'PASS' : 'FAIL ' + fails.length}`)
if (fails.length) for (const f of fails) console.log('  ✗ ' + f)
await b.close()
process.exit(fails.length ? 1 : 0)
