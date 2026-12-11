// cockpit-v22-split 自检：会话分屏坞（2/3/4 格 · 单格放映回位 · 拖换位 · 窄屏降级）
//
// 覆盖面：
//   1) 默认进坞：3 格 · 左主右二；格不重叠、全在坞内、主格更宽、立绘让位
//   2) 七种版式逐个切换：格数 / 比例 / 田字行列正确
//   3) 单格放映：吃满坞、其余收成坞条 chip；还原后同一格 x/y/w/h 与放映前一致
//   4) 拖窗头 = 换格位（slots 前后对比）
//   5) 退出分屏：各窗回各自的错开位、立绘回位
//   6) 点底部窗口 chip 直接进分屏、⌥S 进出（顶部坞条 / WINDOWS 字样已取消）
//   7) 窄屏降级：1280 四列置灰、980 只剩 2 格
//   8) 信息密度：窗头不溢出、格线不压左右栏、矮格正文仍有高度
//   9) 全程 0 页面异常；截图落 shots-v22-split/
//
// 依赖：本机 Chrome（路径见 CHROME）。不需要 playwright（裸 CDP）。
// 跑：cd docs/cabin-design && node _verify-v22-split.mjs
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SHOTS = path.join(__dirname, 'shots-v22-split')
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 8191
const DBG = 9391
const MIME = { '.png': 'image/png', '.html': 'text/html; charset=utf-8', '.webm': 'video/webm', '.jpg': 'image/jpeg' }
fs.mkdirSync(SHOTS, { recursive: true })

const server = http.createServer((req, res) => {
  const p = path.join(__dirname, decodeURIComponent(req.url.split('?')[0]))
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream', 'Accept-Ranges': 'bytes' })
    res.end(d)
  })
})
await new Promise(r => server.listen(PORT, r))

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${path.join(os.tmpdir(), 'v22-split-chrome')}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--mute-audio', 'about:blank'
], { stdio: 'ignore' })

const sleep = ms => new Promise(r => setTimeout(r, ms))
let target = null
for (let i = 0; i < 80 && !target; i++) {
  try { target = await (await fetch(`http://127.0.0.1:${DBG}/json/new?about:blank`, { method: 'PUT' })).json() } catch { await sleep(250) }
}
if (!target) { console.error('Chrome 没起来（设 CHROME_PATH 指向 chrome.exe）'); process.exit(2) }

const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise(r => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pend = new Map()
const errs = []
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id) }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(m.params.args.map(a => a.value || a.description).join(' '))
})
const cmd = (method, params = {}) => new Promise(res => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })) })
const ev = async expr => {
  const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval failed')
  return r.result?.result?.value
}
const viewport = async (w, h) => { await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(300) }
const shot = async (name, clip) => {
  const p = { format: 'jpeg', quality: 88 }
  if (clip) p.clip = { ...clip, scale: 2 }
  const r = await cmd('Page.captureScreenshot', p)
  fs.writeFileSync(path.join(SHOTS, name + '.jpg'), Buffer.from(r.result.data, 'base64'))
}
const open = async () => { await cmd('Page.navigate', { url: `http://127.0.0.1:${PORT}/cockpit-v22-split.html` }); await sleep(1700) }

let fails = 0
const ok = (cond, label, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  · ' + detail : ''}`); if (!cond) fails++ }
const overlap = (a, b) => !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)
const snapState = () => ev(`({on:state.split.on,layout:state.split.layout,slots:state.split.slots.slice(),full:state.split.full})`)
const rects = () => ev(`[...document.querySelectorAll('.cwin.sp')].sort((a,b)=>+a.dataset.slot-+b.dataset.slot).map(el=>({id:el.dataset.win,slot:+el.dataset.slot,
  x:Math.round(el.getBoundingClientRect().left),y:Math.round(el.getBoundingClientRect().top),w:Math.round(el.getBoundingClientRect().width),h:Math.round(el.getBoundingClientRect().height),
  title:el.querySelector('.sptitle')?.textContent}))`)

await cmd('Page.enable')
await cmd('Runtime.enable')
await viewport(1600, 1000)
await open()

// ── 1) 点 WINDOWS 进坞（2026-12-09 第 9 轮：分屏只由这个开关触发）──
ok((await ev(`!!document.querySelector('#winBar [data-split-toggle]')`)) === true, '底栏有 WINDOWS 开关')
ok((await ev(`state.split.on`)) === false, '进页面不会自己进坞（原来演示代码硬编码 3l）')
await ev(`document.querySelector('#winBar [data-split-toggle]').click()`)
await sleep(700)
let st = await snapState()
ok(st.on && st.layout === '3c', '点 WINDOWS 进坞 · 默认三列等宽', JSON.stringify(st))
let R = await rects()
ok((await ev('state.split.slots.length')) === 3, '渲染 3 格（含主通讯台那格）', JSON.stringify(await ev('state.split.slots')))
let bad = 0
for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) if (overlap(R[i], R[j])) bad++
ok(bad === 0, '格与格不重叠')
const zone = await ev('splitPaneArea()')
ok(R.every(r => r.x >= zone.x - 2 && r.y >= zone.y - 2 && r.x + r.w <= zone.x + zone.w + 2 && r.y + r.h <= zone.y + zone.h + 2), '全部格位落在坞内', JSON.stringify(zone))
ok(Math.abs(R[0].w - R[1].w) <= 4, '默认等比例（左格与右格同宽，用户第 7 轮口径）', `${R[0].w} vs ${R[1].w}`)
ok((await ev(`document.querySelector('#character').classList.contains('splitaway')`)) === true, '立绘让位')
ok((await ev(`document.querySelector('#splitDock')===null`)) === true, '顶部坞条已移除（不再占一行）')
ok((await ev(`!!document.querySelector('#winBar .wbsplit')`)) === true, '分屏版式选项在底部这一行')
ok((await ev(`!!document.querySelector('#winBar [data-split-toggle]')`)) === true, '底栏有 WINDOWS 分屏开关（常驻）')
ok((await ev(`getComputedStyle(document.querySelector('#fleetrail')).display`)) === 'none',
  '分屏时左侧编队栏收起（让出宽度给坞）')
ok((await ev(`document.querySelector('#sceneBar').hidden`)) === false, '顶部中间出现 SCENE 编队条')
ok((await ev('splitPaneArea().x')) <= 14, '坞区左边界从 12 起', String(await ev('splitPaneArea().x')))
ok((await ev(`document.querySelectorAll('#winLayer > .cwin').length`)) >= 1, '格子在坞区里')
await shot('01-3l')

// ── 2) 七种版式 ──
for (const [lay, n, name] of [['2v', 2, '02-2v'], ['2h', 2, '03-2h'], ['3t', 3, '04-3t'], ['3c', 3, '05-3c']]) {
  await ev(`document.querySelector('[data-sd-lay="${lay}"]').click()`)
  await sleep(320)
  const rr = await rects()
  ok((await ev('state.split.slots.length')) === n && (await ev('state.split.layout')) === lay,
    `版式 ${lay} = ${n} 格（含主通讯台）`, rr.map(r => r.w + '×' + r.h).join(' | '))
  await shot(name)
}
// 2026-12-09 第 10 轮：4 格默认 = 四列 1:1:1:1（4v）；田字仍可从选择器换
ok((await ev(`splitAvail('4v')`)) === true, '1600 宽能开四列', '坞 ' + (await ev('JSON.stringify(splitPaneArea())')))
await ev(`document.querySelector('[data-sd-lay="4v"]').click()`)
await sleep(360)
const w4 = JSON.parse(await ev(`JSON.stringify(splitRects().map(r=>r.w))`))
ok(w4.length === 4 && Math.max(...w4) - Math.min(...w4) <= 2, '4v = 四列等宽 1:1:1:1', w4.join(' / '))
await shot('06-4v')
await ev(`document.querySelector('[data-sd-lay="4g"]').click()`)
await sleep(340)
const g4 = await ev('({rows:[splitRects()[0].y,splitRects()[2].y],cols:[splitRects()[0].x,splitRects()[1].x]})')
ok(g4.rows[1] > g4.rows[0] && g4.cols[1] > g4.cols[0], '4g 仍是两行两列田字')
await shot('07-4g')
await ev(`document.querySelector('[data-sd-lay="4v"]').click()`)
await sleep(320)

// ── 3) 单格放映 + 回格位 ──
const dock = await ev(`(()=>{const A=splitPaneArea();return {x:A.x-8,y:A.y-8,width:A.w+16,height:A.h+16}})()`)
await shot('08-dock', dock)
const before = await rects()
const targetId = before[2].id
await ev(`document.querySelector('[data-wfull="${targetId}"]').click()`)
await sleep(340)
const stF = await snapState()
const RF = await rects()
const A = await ev('splitPaneArea()')
ok(stF.full === targetId && RF.length === 1, '单格放映：只剩这一格', JSON.stringify({ full: stF.full, panes: RF.length }))
ok(Math.abs(RF[0].w - A.w) <= 2 && Math.abs(RF[0].h - A.h) <= 2, '放映格吃满坞', `${RF[0].w}×${RF[0].h} vs ${A.w}×${A.h}`)
ok((await ev(`document.querySelectorAll('.cwin.sp').length`)) === 1, '放映时只渲染这一格')
ok((await ev(`document.querySelectorAll('#winBar [data-wb]').length`)) >= 4, '其余窗仍在底部条上，点一下就能切')
await shot('09-full-one')
await shot('10-dock-full', dock)
await ev(`document.querySelector('[data-wunfull="${targetId}"]').click()`)
await sleep(340)
const after = await rects()
const same = after.find(r => r.id === targetId)
const src = before.find(r => r.id === targetId)
ok(!!same && same.x === src.x && same.y === src.y && same.w === src.w && same.h === src.h, '还原回自己原来的格位', JSON.stringify({ before: [src.x, src.y, src.w, src.h], after: same && [same.x, same.y, same.w, same.h] }))

// ── 4) 拖窗头换位 ──
const beforeSlots = (await snapState()).slots.slice()
ok(beforeSlots.length === 4, '换位前 4 格都在坞里', JSON.stringify(beforeSlots))
// 抓窗头里的「空白填充块」(.csp)：标题/按钮都是 button，会被 bindSplitSwap 排除掉
// 窗头左侧 4px 落在 padding 里，命中的是 .cwh 自己（不是任何一个 button）
const h1 = await ev(`(()=>{const hd=document.querySelector('.cwin.sp[data-slot="2"] [data-wdrag]');const r=hd.getBoundingClientRect();const x=Math.round(r.left+4),y=Math.round(r.top+r.height/2);const e=document.elementFromPoint(x,y);return {x,y,hit:e?(e.tagName+'.'+(e.className||'')):null}})()`)
console.log('   拖拽起点:', JSON.stringify(h1))
const h3 = await ev(`(()=>{const r=document.querySelector('.cwin.sp[data-slot="3"]').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: h1.x, y: h1.y, button: 'left', clickCount: 1 })
await sleep(90)
await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: h3.x, y: h3.y, button: 'left' })
await sleep(140)
await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: h3.x, y: h3.y, button: 'left', clickCount: 1 })
await sleep(380)
const afterSlots = (await snapState()).slots.slice()
ok(afterSlots[1] === beforeSlots[2] && afterSlots[2] === beforeSlots[1] && afterSlots[0] === 'comms',
  '拖窗头 = 换格位（主通讯台那格不动）', JSON.stringify({ beforeSlots, afterSlots }))

// ── 5) 退出分屏 ──
await ev(`document.querySelector('[data-sd-exit]').click()`)
await sleep(450)
ok((await snapState()).on === false, '退出分屏')
const winPos = await ev('state.wins.filter(w=>!w.min).map(w=>[w.x,w.y,w.w,w.h])')
ok(winPos.length >= 3 && new Set(winPos.map(p => p[1])).size === winPos.length, '各窗回各自的错开位（不再叠成一块）', JSON.stringify(winPos))
ok((await ev(`document.querySelector('#character').classList.contains('splitaway')`)) === false, '立绘回原位')
await shot('11-exit-float')

// ── 6) WINDOWS 条 + ⌥S ──
await ev(`(()=>{const c=[...document.querySelectorAll('#winBar [data-wb]')].find(e=>e.dataset.wb!=='main');c&&c.click()})()`)
await sleep(380)
ok((await snapState()).on === false, '点 chip 不会把分屏顶开（第 7 轮：只放出那扇窗）')
// 分屏改用 WINDOWS 开关：点一下进坞
await ev(`splitToggle()`)
await sleep(420)
ok((await snapState()).on === true, 'WINDOWS 开关进分屏')
await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 1 })
await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 1 })
await sleep(320)
ok((await snapState()).on === false, '⌥S 退出分屏')
await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'S', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 9 })
await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'S', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 9 })
await sleep(340)
ok((await snapState()).on === true, '⌥S 再进坞')

// ── 7) 窄屏降级 ──
await viewport(1280, 800)
// 2026-12-09 第 10 轮：左栏让位后 1280 屏也够四列（4v 门槛 1100）
ok((await ev(`splitAvail('4v')`)) === true, '1280 宽：四列可用（左栏让位后变宽）')
await ev(`document.querySelector('[data-sd-lay="3l"]').click()`)
await sleep(340)
await shot('12-1280-3l')
await viewport(980, 760)
const avail980 = await ev(`['2v','2h','3l','3t','3c','4g','4v'].filter(splitAvail)`)
ok(avail980.includes('2v') && avail980.includes('2h') && !avail980.includes('4v') && !avail980.includes('3c'),
   '980 宽：2 格可用，四列 / 三列置灰', JSON.stringify(avail980))
await ev(`document.querySelector('[data-sd-lay="2h"]').click()`)
await sleep(340)
ok((await ev('state.split.layout')) === '2h', '980 切到上下两格')
await shot('13-980-2h')

// ── 8) 信息密度（另一张干净页跑一遍矩阵） ──
await viewport(1600, 1000)
await open()
// 演示不再自动进坞 → 这轮显式点 WINDOWS
ok((await ev(`state.split.on`)) === false, '新页面同样不自动进坞')
await ev(`document.querySelector('#winBar [data-split-toggle]').click()`)
await sleep(700)
ok((await ev(`state.split.on`)) === true, '新页面点 WINDOWS 能进坞')
const probe = () => ev(`(()=>{
  const pane=el=>{const h=el.querySelector('.cwh.sp'),t=el.querySelector('.sptitle'),l=el.querySelector('.cwl'),c=el.querySelector('.cwi')
    return {slot:+el.dataset.slot,w:Math.round(el.getBoundingClientRect().width),h:Math.round(el.getBoundingClientRect().height),
      headOverflow:h.scrollWidth-h.clientWidth,bodyH:Math.round(l.getBoundingClientRect().height),inputH:Math.round(c.getBoundingClientRect().height),
      titleClipped:!!t&&t.scrollWidth>t.clientWidth+1,msgs:l.children.length,
      geoOk:(()=>{const r=splitRects()[+el.dataset.slot-1];return !!r&&Math.abs(parseFloat(el.style.left)-r.x)<1&&Math.abs(parseFloat(el.style.width)-r.w)<1})()}}
  const panes=[...document.querySelectorAll('.cwin.sp')].sort((a,b)=>+a.dataset.slot-+b.dataset.slot).map(pane)
  const d=document.querySelector('#winBar')
  const fr=document.querySelector('.fleetrail').getBoundingClientRect(),rr=document.querySelector('.rightrail').getBoundingClientRect()
  const railOver=panes.some(p=>{const r=document.querySelector('.cwin.sp[data-slot="'+p.slot+'"]').getBoundingClientRect();return r.left<fr.right-1||r.right>rr.left+1})
  return {layout:state.split.layout,panes,dockOver:Math.max(0,d.scrollWidth-d.clientWidth),railOver}})()`)
for (const [w, h, lay] of [[1600, 1000, '3l'], [1600, 1000, '4g'], [1600, 1000, '4v'], [1600, 1000, '3t'], [1440, 900, '4g'], [1366, 768, '4g'], [1280, 800, '3l'], [980, 760, '2h']]) {
  await viewport(w, h)
  if (lay === '4g' || lay === '4v') { await ev(`openWin('j-m7')`); await sleep(280) }
  if (!(await ev(`splitAvail('${lay}')`))) { ok(false, `${w}×${h} ${lay} 应可用`); continue }
  await ev(`document.querySelector('[data-sd-lay="${lay}"]').click()`)
  await sleep(320)
  const r = await probe()
  const badP = r.panes.filter(p => p.headOverflow > 1 || p.titleClipped || p.bodyH < 70 || p.inputH < 30 || p.msgs === 0 || !p.geoOk)
  ok(badP.length === 0 && r.dockOver <= 0 && !r.railOver, `${w}×${h} ${lay}：窗头不溢出 / 格线不压栏 / 正文有高度`,
    r.panes.map(p => p.w + '×' + p.h + '(正文' + p.bodyH + ')').join(' | ') + (badP.length ? ' ⚠ ' + JSON.stringify(badP) : ''))
}

// ── 9) 异常 ──
ok(errs.length === 0, '无页面异常', errs.slice(0, 3).join(' | '))

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`)
ws.close(); server.close(); chrome.kill()
process.exit(fails === 0 ? 0 : 1)
