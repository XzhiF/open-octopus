// v25 · 分屏瓦片船员验证（A 方案：按格位轮值）
//   格 1 汐音 / 格 2 青柠 / 格 3 紫苑 / 第 4 格不上人；不分屏 0 位。
//   顺带验：视频真能播、半透明、不吃点击、不压到窗头按钮。
// 用法：node docs/cabin-design/_verify-v25-crew.mjs [CABIN_ID]

import { chromium } from 'file:///C:/xzf/ai/open-octopus/node_modules/playwright/index.mjs'

const CABIN = process.argv[2] || '836a2627-d442-4f5c-ae59-b8e649aec272'
const BASE = process.env.COCKPIT_BASE || 'http://127.0.0.1:3000'
const OUT = 'C:/Users/EDY/.octopus/workspaces/cabin-1130-184922-cbb294/prototypes/v25c-'
const EXPECT = ['xiyin', 'qingning', 'ziyuan']

const fails = []
const ok = (cond, label, extra) => {
  if (cond) console.log(`  ✓ ${label}${extra ? ' · ' + extra : ''}`)
  else { fails.push(label + (extra ? ' · ' + extra : '')); console.log(`  ✗ ${label}${extra ? ' · ' + extra : ''}`) }
}

const b = await chromium.launch()
for (const [w, h] of [[1600, 950], [1366, 768]]) {
  const page = await b.newPage({ viewport: { width: w, height: h } })
  const errs = []
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 180)))
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 180)) })
  await page.goto(`${BASE}/cabin/${CABIN}/cockpit`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(5200)

  console.log(`\n═══ ${w}×${h} ═══`)

  const readTiles = () => page.evaluate(() => {
    const layer = document.querySelector('.ck12-crewtiles')
    const tiles = [...document.querySelectorAll('.ck12-wactor')].map((el) => {
      const r = el.getBoundingClientRect()
      const v = el.querySelector('video')
      return {
        crew: el.dataset.crew,
        box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
        op: Number(getComputedStyle(el).opacity),
        pe: getComputedStyle(el).pointerEvents,
        ready: v?.readyState ?? null,
        videoSize: v ? [v.videoWidth, v.videoHeight] : null,
        src: v ? v.currentSrc.split('/').pop() : null,
      }
    })
    const head = document.querySelector('.ck12-comms-head, .ck12-cwin-head')
    const hb = head?.getBoundingClientRect()
    const btn = head?.querySelector('button')
    const bb = btn?.getBoundingClientRect()
    return {
      hasLayer: !!layer,
      layerZ: layer ? getComputedStyle(layer).zIndex : null,
      tiles,
      headTop: hb ? Math.round(hb.top) : null,
      headBtn: bb ? { l: Math.round(bb.left), t: Math.round(bb.top), r: Math.round(bb.right) } : null,
    }
  })

  // ── 不分屏：一位都没有（左舷那位归 CockpitCrew） ──
  const a = await readTiles()
  ok(a.tiles.length === 0, '不分屏：没有瓦片角色（左舷仍是单独那一位）', `${a.tiles.length} 位`)

  // 开窗 + 分屏
  const btns = await page.locator('[data-testid^="cockpit-rail-chat-"]').all()
  for (const btn of btns) { await btn.click({ force: true }); await page.waitForTimeout(600) }
  await page.waitForTimeout(900)
  await page.click('[data-testid="cockpit-winbar-toggle"]')
  await page.waitForTimeout(2200)
  const s = await readTiles()

  ok(s.hasLayer, '分屏：船员层挂上了', `z=${s.layerZ}`)
  ok(s.tiles.length === 3, '三格各一位', `${s.tiles.length} 位`)
  ok(JSON.stringify(s.tiles.map((t) => t.crew)) === JSON.stringify(EXPECT),
    '按格位轮值：汐音 → 青柠 → 紫苑', s.tiles.map((t) => t.crew).join(' / '))
  ok(s.tiles.every((t) => t.ready >= 2), '视频都真能播（readyState ≥ 2）', s.tiles.map((t) => t.ready).join(','))
  ok(s.tiles.every((t) => t.op > 0.4 && t.op < 0.8), '半透明压在工作内容上', s.tiles.map((t) => t.op).join(','))
  ok(s.tiles.every((t) => t.pe === 'none'), '不吃点击（pointer-events:none）')
  ok(s.tiles.every((t) => t.videoSize && t.videoSize[0] > 0), '素材真加载了（videoWidth > 0）',
    s.tiles.map((t) => (t.videoSize ? t.videoSize.join('×') : '?')).join(' '))
  ok(s.tiles.every((t, i, arr) => i === 0 || t.box[0] > arr[i - 1].box[0]), '从左到右依次排开',
    s.tiles.map((t) => t.box[0]).join(' < '))
  // 不压窗头：角色顶边应在窗头下沿之下
  if (s.headTop != null) ok(s.tiles.every((t) => t.box[1] >= s.headTop + 30), '不盖住窗头按钮',
    `角色顶 ${s.tiles.map((t) => t.box[1]).join(',')} / 窗头顶 ${s.headTop}`)
  if (w === 1600) await page.screenshot({ path: OUT + w + '-split.png' })

  // ── 4 格版式：第 4 格不上人 ──
  const lay = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="cockpit-split-lay-4v"]')
    if (!btn) return 'missing'
    if (btn.disabled) return 'disabled'
    btn.click()
    return 'clicked'
  })
  await page.waitForTimeout(1400)
  const f = await readTiles()
  ok(lay === 'clicked' || lay === 'disabled', `4v 版式可切（${lay}）`)
  if (lay === 'clicked') {
    ok(f.tiles.length === 3, '第 4 格不上人（仍然是 3 位）', `${f.tiles.length} 位`)
    ok(JSON.stringify(f.tiles.map((t) => t.crew)) === JSON.stringify(EXPECT), '4v 下仍按格位轮值')
  }
  if (w === 1600) await page.screenshot({ path: OUT + w + '-4v.png' })

  // ── 退分屏：层收掉 ──
  await page.click('[data-testid="cockpit-winbar-toggle"]')
  await page.waitForTimeout(1500)
  const e = await readTiles()
  ok(e.tiles.length === 0, '退分屏：船员层收掉')

  ok(errs.length === 0, '0 console 错误', errs.slice(0, 2).join(' | '))
  await page.close()
}

console.log(`\n${fails.length === 0 ? 'PASS' : 'FAIL ' + fails.length}`)
if (fails.length) for (const f of fails) console.log('  ✗ ' + f)
await b.close()
process.exit(fails.length ? 1 : 0)
