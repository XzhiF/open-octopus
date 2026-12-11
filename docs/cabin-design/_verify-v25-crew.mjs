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

  // ── 不分屏换人（A 方案另一半）：激活哪扇窗，左舷就是谁 ──
  const crewNow = () => page.evaluate(() => {
    const box = document.querySelector('.ck12-crew')
    const vids = [...document.querySelectorAll('.ck12-crew video')].filter((v) => v.readyState > 0)
    const front = vids.filter((v) => Number(getComputedStyle(v).opacity) > 0.5)
    return { crew: box?.dataset.crew ?? null, w: (front[0] ?? vids[0])?.videoWidth ?? null }
  })
  const poke = (i) => page.evaluate((idx) => {
    const el = document.querySelectorAll('.ck12-cwin')[idx]
    el?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    return !!el
  }, i)

  // 首屏视频可能还在抓包：等到真有一支 readyState>0 再读（否则 videoWidth 是 0/null）
  await page.waitForFunction(
    () => [...document.querySelectorAll('.ck12-crew video')].some((v) => v.readyState > 0),
    undefined, { timeout: 15000 },
  ).catch(() => {})
  const c0 = await crewNow()
  ok(c0.crew === 'xiyin' && c0.w === 768, '不分屏初始：左舷是汐音（768 素材）', `${c0.crew}/${c0.w}`)

  // 开两扇后焦点落在最新一扇 = 位 2 → 紫苑
  const chatBtns = await page.locator('[data-testid^="cockpit-rail-chat-"]').all()
  // 只开 2 扇：编队里的会话数会随测试增长，全点会把焦点推到第 5 扇 —— 那按
  // 「最多 3 人」的口径本来就该回到汐音，断言会假失败。
  for (const btn of chatBtns.slice(0, 2)) { await btn.click({ force: true }); await page.waitForTimeout(1100) }
  await page.waitForTimeout(2200)
  const c1 = await crewNow()
  ok(c1.crew === 'ziyuan' && c1.w === 640, '焦点在第 2 扇 → 左舷换紫苑（640 素材）', `${c1.crew}/${c1.w}`)

  await poke(0)
  await page.waitForTimeout(2600)
  const c2 = await crewNow()
  ok(c2.crew === 'qingning' && c2.w === 640, '点第 1 扇 → 左舷换青柠', `${c2.crew}/${c2.w}`)

  await poke(1)
  await page.waitForTimeout(2600)
  const c3 = await crewNow()
  ok(c3.crew === 'ziyuan', '点第 2 扇 → 回紫苑', `${c3.crew}/${c3.w}`)

  await page.evaluate(() => document.querySelector('.ck12-comms')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  await page.waitForTimeout(2600)
  const c4 = await crewNow()
  ok(c4.crew === 'xiyin' && c4.w === 768, '点主通讯台 → 回汐音（素材也换回来）', `${c4.crew}/${c4.w}`)
  if (w === 1600) await page.screenshot({ path: OUT + w + '-swap.png' })

  // 进分屏（窗已经开好了）
  await page.click('[data-testid="cockpit-winbar-toggle"]')
  await page.waitForTimeout(2200)
  const s = await readTiles()

  ok(s.hasLayer, '分屏：船员层挂上了', `z=${s.layerZ}`)

  // 用户 2026-12-11：「分屏时候主人物不渲染，然后在前 3 窗口里会展示不同角色的，
  // 这个我看截图没有」。两个根因分别钉住：
  //   ① CockpitCrew 原无条件渲染 → 分屏时左舷还多立一位（4 人同屏）
  //   ② 船员层 z-index 128 < 坞内窗 132 → 整层被窗盖死（逐像素 diff 是 0%）
  const mainLeft = await page.evaluate(() => document.querySelectorAll('.ck12-crew').length)
  ok(mainLeft === 0, '分屏：左舷主人物收掉（人已分到前三格）', `${mainLeft} 位`)

  const winZ = await page.evaluate(() => {
    const el = document.querySelector('.ck12-cwin.is-slot')
    return el ? Number(getComputedStyle(el).zIndex) || 0 : 0
  })
  ok(s.layerZ > winZ, '船员层压得住坞内窗（否则整层被盖死、截图里没有人）', `层 ${s.layerZ} > 窗 ${winZ}`)

  ok(s.tiles.length === 3, '三格各一位', `${s.tiles.length} 位`)
  ok(JSON.stringify(s.tiles.map((t) => t.crew)) === JSON.stringify(EXPECT),
    '按格位轮值：汐音 → 青柠 → 紫苑', s.tiles.map((t) => t.crew).join(' / '))
  ok(s.tiles.every((t) => t.ready >= 2), '视频都真能播（readyState ≥ 2）', s.tiles.map((t) => t.ready).join(','))
  // 0.84（原 0.58 实测在 4 列格 130×195 里几乎看不见，像素统计亮 0~7%）
  ok(s.tiles.every((t) => t.op >= 0.8 && t.op < 1), '半透明压在工作内容上（且看得见）', s.tiles.map((t) => t.op).join(','))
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
