// cockpit-v22 · 时空隧道（2026-12-01）验证
//
// 覆盖面：
//   1) 左上 HUD「绑定项目」左侧的入口（2026-12-02 用户：无徽标、开窗不弹 toast）
//   2) 点开星门选择器：5 个异地舱（状态 / 未读）、悬停预览路由终点、搜索过滤
//   3) 选舱 → 开出异地舱主对话窗：与本地 chat 窗同壳（.cwh / .cwl / .cwi、左 ✕、右小按钮）、
//      默认与主对话框同位置同尺寸（生产 cascadeFromConsole）、目标舱主色、
//      周边持续流动光线、路由行（状态 / 编队 / 不切舱）；同尺寸窗与本舱可互相让位
//   4) 开窗动效（gateWinIn + 隧道建立标注）→ 发消息 → 本舱标签 → 异地舱汐音回应；关窗重开消息还在
//   5) 汇报标注可切换，窗头 / 路由行 / WINDOWS 条同步
//   6) 收起 → WINDOWS 条 chip → 展开；同时最多 4 扇
//   7) 通讯台最大化时通道窗仍在最上层（elementFromPoint 命中通道窗）
//   8) 560×900 窄屏：入口文字收起，选择器与通道窗都不越视口
//
// 跑：cd docs/cabin-design && node _verify-gate-v22.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8173;
const SHOTS = path.join(__dirname, 'shots-v22');
const MIME = { '.png': 'image/png', '.html': 'text/html', '.mjs': 'text/javascript', '.webm': 'video/webm', '.jpg': 'image/jpeg' };
fs.mkdirSync(SHOTS, { recursive: true });

const server = http.createServer((req, res) => {
  const p = path.join(__dirname, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream', 'Accept-Ranges': 'bytes' });
    res.end(d);
  });
});
await new Promise(r => server.listen(PORT, r));

let fails = 0;
const ok = (cond, label, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  · ' + detail : ''}`); if (!cond) fails++; };

const browser = await chromium.launch();
const open = async (w, h) => {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  await page.goto(`http://127.0.0.1:${PORT}/cockpit-v22.html`);
  await page.waitForTimeout(1500);
  return { page, errs };
};

// ── 1) 入口 + 徽标 + 选择器 ──
{
  const { page, errs } = await open(1600, 1000);
  const entry = await page.evaluate(() => {
    const b = document.querySelector('#conGate');
    const r = b.getBoundingClientRect();
    return { text: b.textContent.replace(/\s+/g, ' ').trim(), badge: !!document.querySelector('#conGateN'),
      w: r.width, h: r.height,
      inHud: !!b.closest('.hud'), beforeProj: document.querySelector('#btnProj')?.previousElementSibling === b,
      top: Math.round(r.top) };
  });
  ok(entry.text.includes('时空隧道'), '左上 HUD 入口有「时空隧道」', entry.text);
  ok(entry.inHud && entry.beforeProj, '入口位于左上「绑定项目」左侧', `inHud=${entry.inHud} beforeProj=${entry.beforeProj}`);
  ok(entry.top < 60, '入口在顶部 HUD 行（全屏通讯台时仍可见）', `top=${entry.top}`);
  ok(!entry.badge, '入口不再挂常驻计数徽标', String(entry.badge));
  ok(entry.w > 50 && entry.h > 20, '入口可点尺寸', `${entry.w.toFixed(0)}×${entry.h.toFixed(0)}`);

  await page.click('#conGate');
  await page.waitForTimeout(350);
  const pop = await page.evaluate(() => ({
    open: !document.querySelector('#gatePop').hidden,
    rows: document.querySelectorAll('.grow').length,
    home: document.querySelector('#gateHomeName')?.textContent,
    count: document.querySelector('#gateOpenN')?.textContent,
    first: document.querySelector('.grow .gname b')?.textContent,
    gun: document.querySelector('.grow .gun')?.textContent,
    inView: (() => { const r = document.querySelector('#gatePop').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })(),
  }));
  ok(pop.open && pop.rows === 5, '星门选择器打开 · 5 个异地舱', `rows=${pop.rows}`);
  ok(pop.home === '账务中台' && pop.count === '0', '锚点 = 本舱 · 已开 0', `${pop.home}/${pop.count}`);
  ok(pop.gun === '3', '异地舱未读数进列表', String(pop.gun));
  ok(pop.inView, '选择器不越视口');
  await page.screenshot({ path: path.join(SHOTS, 'gate-picker-1600.png') });

  // 悬停预览路由终点
  await page.locator('[data-gate-cabin="obs"]').hover();
  await page.waitForTimeout(120);
  const pick = await page.evaluate(() => ({ name: document.querySelector('#gatePickName').textContent, sig: document.querySelector('#gatePickSig').textContent }));
  ok(pick.name === '观测站' && pick.sig === 'OBS', '悬停更新路由终点', `${pick.sig}/${pick.name}`);

  // 搜索过滤
  await page.fill('#gateQ', '调度');
  await page.waitForTimeout(120);
  const filtered = await page.evaluate(() => [...document.querySelectorAll('.grow .gname b')].map(x => x.textContent));
  ok(filtered.length === 1 && filtered[0] === '调度中枢', '搜索按舱名过滤', filtered.join(','));
  await page.fill('#gateQ', '');
  await page.waitForTimeout(120);
  ok(errs.length === 0, '入口 / 选择器无 console 错误', errs.join(' | '));
  await page.close();
}

// ── 2) 开窗 + 区分度 + 发消息 ──
{
  const { page, errs } = await open(1600, 1000);
  await page.evaluate(() => document.querySelector('#toast')?.classList.remove('show'));
  await page.click('#conGate');
  await page.waitForTimeout(200);
  await page.locator('[data-gate-cabin="obs"]').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'gate-warp-1600.png') });
  await page.waitForTimeout(400);
  const win = await page.evaluate(() => {
    const w = document.querySelector('.gwin'); if (!w) return null;
    const cs = getComputedStyle(w);
    const r = w.getBoundingClientRect();
    const flow = w.querySelector('.gflow');
    const head = w.querySelector('.gh');
    return {
      accent: cs.getPropertyValue('--gc').trim(),
      border: cs.borderTopColor,
      bw: cs.borderTopWidth,
      bg: cs.backgroundImage,
      route: [...w.querySelectorAll('.gmark .gm-route b')].map(x => x.textContent),
      src: w.querySelector('.gmark .gm-src')?.textContent.replace(/\s+/g, ' ').trim(),
      st: w.querySelector('.gmark .gm-st')?.textContent.replace(/\s+/g, ' ').trim(),
      rowTitle: w.querySelector('.gmark')?.getAttribute('title') || '',
      msgs: w.querySelectorAll('.gmsg').length,
      shell: { header: !!head?.classList.contains('cwh'), log: !!w.querySelector('.cwl'), input: !!w.querySelector('.cwi'),
        closeFirst: head?.firstElementChild?.hasAttribute('data-gclose'), rightBtns: head ? [...head.children].filter(x => x.classList.contains('cwbtn')).length : 0 },
      flow: flow ? { n: getComputedStyle(flow).animationName, bg: getComputedStyle(flow).backgroundImage } : null,
      inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    };
  });
  ok(!!win, '选舱后开出通道窗');
  const toasted = await page.evaluate(() => document.querySelector('#toast')?.classList.contains('show'));
  ok(!toasted, '开窗成功不弹右上提示框', String(toasted));
  ok(win && win.accent === '#35C7F0', '通道窗用目标舱主色', win?.accent);
  ok(win && win.shell.header && win.shell.log && win.shell.input, '窗壳复用主对话框版式（.cwh / .cwl / .cwi）', JSON.stringify(win?.shell));
  ok(win && win.shell.closeFirst && win.shell.rightBtns >= 3, '左边 ✕ 关闭 · 右边一组小按钮', JSON.stringify(win?.shell));
  ok(win && win.bw === '2px', '与本地会话窗同 2px 描边', win?.bw);
  ok(win && win.route.join('→') === '账务中台→观测站', '路由行 本舱 ⤳ 目标舱', win?.route.join('→'));
  ok(win && /编队 B/.test(win.src) && /在跑/.test(win.st) && /不切舱/.test(win.rowTitle), '路由行带编队 / 运行状态 · 提示只转写不切舱', `${win?.st} / ${win?.src} / ${win?.rowTitle}`);
  ok(win && win.flow && /gfaSpin/.test(win.flow.n) && /conic-gradient/.test(win.flow.bg), '周边持续流动的光线（跨舱身份）', `${win?.flow?.n} / ${win?.flow?.bg?.slice(0, 24)}`);
  ok(win && win.msgs >= 5, '带入目标舱主对话消息', String(win?.msgs));
  ok(win && win.inView, '通道窗不越视口');
  const anim = await page.evaluate(() => {
    const w = document.querySelector('.gwin');
    return { cls: w.classList.contains('opening'), anim: getComputedStyle(w).animationName,
      fx: !!w.querySelector('.gfx'), label: w.querySelector('.gfx')?.dataset.label || '',
      title: w.querySelector('.gh .cwtitle .tt')?.textContent || '', src: w.querySelector('.gmark .gm-src')?.textContent || '',
      mark: w.querySelector('.gmark .gm-tag.on')?.textContent || '',
      link: w.querySelector('.gmsg.gate')?.textContent || '' };
  });
  ok(anim.cls && /gateWinIn/.test(anim.anim), '开 Chat 有通道建立动效（窗口入场动画）', `${anim.cls}/${anim.anim}`);
  ok(anim.fx && /隧道建立/.test(anim.label), '动效带「隧道建立 · 舱 / 编队」标注', anim.label);
  ok(/编队汇报/.test(anim.title) && /编队 B/.test(anim.src) && anim.mark === '编队汇报', '窗头标注来源舱的编队与汇报类型', `${anim.title} / ${anim.src} / ${anim.mark}`);
  ok(/隧道建立/.test(anim.link) && /编队 B/.test(anim.link), '会话里落下「隧道建立」来源行', anim.link);
  await page.click('.gwin [data-gmark-kind="任务汇报"]');
  await page.waitForTimeout(250);
  const marked = await page.evaluate(() => ({
    mark: state.gates[0].mark,
    header: document.querySelector('.gwin .gh .cwtitle .tt')?.textContent || '',
    chip: [...document.querySelectorAll('[data-gb] .tt2')].map(x => x.textContent).join(' | '),
  }));
  ok(marked.mark === '任务汇报' && /任务汇报/.test(marked.header) && /任务汇报/.test(marked.chip), '可切换汇报标注并同步窗头 / 窗口条', `${marked.mark} · ${marked.chip}`);
  await page.screenshot({ path: path.join(SHOTS, 'gate-open-1600.png') });

  // 发消息：本舱标签 + 异地回应
  const before = await page.evaluate(() => document.querySelectorAll('.gwin .gmsg').length);
  await page.fill('.gwin textarea', '这边全屏跑着，先问你一句：灰度要不要继续？');
  await page.press('.gwin textarea', 'Enter');
  await page.waitForTimeout(300);
  const sent = await page.evaluate(() => ({
    me: [...document.querySelectorAll('.gwin .gmsg.me .gwho')].map(x => x.textContent).pop(),
    txt: [...document.querySelectorAll('.gwin .gmsg.me .gtx')].map(x => x.textContent).pop(),
    typing: !!document.querySelector('.gwin .gtyping'),
  }));
  ok(sent.me === '来自 FIN' && /灰度要不要继续/.test(sent.txt), '发出的消息带「来自 FIN」标签', sent.me);
  await page.waitForTimeout(2200);
  const replied = await page.evaluate(() => ({
    n: document.querySelectorAll('.gwin .gmsg').length,
    last: [...document.querySelectorAll('.gwin .gmsg.xy .gtx')].map(x => x.textContent).pop(),
    turns: document.querySelector('.gwin .gh .cwidx b')?.textContent,
  }));
  ok(replied.n > before + 1 && replied.last && replied.last.length > 8, '观测站汐音经通道回应', (replied.last || '').slice(0, 26));
  ok(replied.turns === '2', '窗头轮次 +1', String(replied.turns));

  // 关窗重开：消息保留
  const saved = await page.evaluate(() => document.querySelectorAll('.gwin .gmsg').length);
  await page.click('.gwin [data-gclose]');
  await page.waitForTimeout(250);
  await page.click('#conGate');
  await page.waitForTimeout(200);
  await page.locator('[data-gate-cabin="obs"]').click();
  await page.waitForTimeout(350);
  const reopened = await page.evaluate(() => document.querySelectorAll('.gwin .gmsg').length);
  ok(reopened === saved, '关窗再开，通道里的消息还在', `${saved}→${reopened}`);
  await page.screenshot({ path: path.join(SHOTS, 'gate-reopen-1600.png') });
  ok(errs.length === 0, '开窗 / 发消息无 console 错误', errs.join(' | '));
  await page.close();
}

// ── 3) 收起 / 展开 / 多窗 / 最大化层级 ──
{
  const { page, errs } = await open(1600, 1000);
  // 开两扇
  for (const cid of ['obs', 'mobile']) {
    await page.click('#conGate');
    await page.waitForTimeout(180);
    await page.locator(`[data-gate-cabin="${cid}"]`).click();
    await page.waitForTimeout(350);
  }
  const two = await page.evaluate(() => ({ wins: document.querySelectorAll('.gwin').length, chips: document.querySelectorAll('[data-gb]').length }));
  ok(two.wins === 2 && two.chips === 2, '同时开两扇 · WINDOWS 条两枚通道 chip', JSON.stringify(two));

  // 默认几何 = 主对话框同尺寸（生产 cascadeFromConsole：盖在通讯台上，逐扇错开 18px）
  const geo = await page.evaluate(() => {
    const c = document.querySelector('#console').getBoundingClientRect();
    return { con: { x: Math.round(c.left), y: Math.round(c.top), w: Math.round(c.width), h: Math.round(c.height) },
      gates: state.gates.map(g => ({ x: g.x, y: g.y, w: g.w, h: g.h })) };
  });
  ok(geo.gates[0].x === geo.con.x && geo.gates[0].y === geo.con.y && geo.gates[0].w === geo.con.w && geo.gates[0].h === geo.con.h,
    '第一扇 = 主对话框同位置同尺寸', `${JSON.stringify(geo.gates[0])} vs ${JSON.stringify(geo.con)}`);
  ok(geo.gates[1] && geo.gates[1].x === geo.gates[0].x + 18 && geo.gates[1].y === geo.gates[0].y + 18 && geo.gates[1].w === geo.gates[0].w,
    '多扇逐扇错开 18px · 尺寸不变', JSON.stringify(geo.gates[1]));

  // 同尺寸互相让位：点「主通讯」→ 通讯台到上层；点通道 chip → 通道回到上层
  const firstId = await page.evaluate(() => document.querySelector('.gwin').dataset.gate);
  await page.click('[data-wb="main"]');
  await page.waitForTimeout(300);
  const ord = await page.evaluate(() => {
    const c = document.querySelector('#console').getBoundingClientRect();
    const t = document.elementFromPoint(c.left + c.width / 2, c.top + 30);
    return { consoleTop: !!(t && t.closest('#console')), gateZ: getComputedStyle(document.querySelector('#gateLayer')).zIndex };
  });
  ok(ord.consoleTop && ord.gateZ === '6', '点「主通讯」把通道层让到通讯台下面', JSON.stringify(ord));
  await page.click(`[data-gb="${firstId}"]`);
  await page.waitForTimeout(300);
  const ord2 = await page.evaluate(() => {
    const w = document.querySelector('.gwin'); const r = w.getBoundingClientRect();
    const t = document.elementFromPoint(r.left + r.width / 2, r.top + 30);
    return { gateTop: !!(t && t.closest('.gwin')), gateZ: getComputedStyle(document.querySelector('#gateLayer')).zIndex };
  });
  ok(ord2.gateTop && ord2.gateZ === '44', '点通道 chip 把通道层抬回最上层', JSON.stringify(ord2));

  // 收起第一扇 → chip 恢复（同尺寸级联下先点 chip 聚焦，再收起被盖住的窗头）
  await page.click(`[data-gb="${firstId}"]`);
  await page.waitForTimeout(250);
  await page.click(`[data-gate="${firstId}"] [data-gmin]`);
  await page.waitForTimeout(300);
  const min = await page.evaluate(id => ({ shown: !!document.querySelector(`[data-gate="${id}"]`), chip: !!document.querySelector(`[data-gb="${id}"]`) }), firstId);
  ok(!min.shown && min.chip, '收起 → 窗消失、chip 保留', JSON.stringify(min));
  await page.click(`[data-gb="${firstId}"]`);
  await page.waitForTimeout(300);
  ok(await page.evaluate(id => !!document.querySelector(`[data-gate="${id}"]`), firstId), '点 chip 展开通道窗');

  // 最大化通讯台后，通道窗仍在上层。
  // 同尺寸通道窗会盖住通讯台窗头，所以先全部收起 → 最大化 → 再从 WINDOWS chip 展开。
  const allIds = await page.evaluate(() => state.gates.slice().sort((a, b) => b.z - a.z).map(g => g.id));
  for (const id of allIds) { await page.click(`[data-gate="${id}"] [data-gmin]`); await page.waitForTimeout(250); }
  await page.click('#conMax');
  await page.waitForTimeout(350);
  await page.click(`[data-gb="${allIds[0]}"]`);
  await page.waitForTimeout(400);
  const z = await page.evaluate(() => {
    const w = document.querySelector('.gwin'); const r = w.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + 40);
    return { consoleMax: state.conMax, inside: !!(top && top.closest('.gwin')), consoleZ: getComputedStyle(document.querySelector('#console')).zIndex, gateZ: getComputedStyle(document.querySelector('#gateLayer')).zIndex };
  });
  ok(z.consoleMax && z.inside, '全屏通讯台时通道窗压在最上层', `console z=${z.consoleZ} · gateLayer z=${z.gateZ}`);
  await page.screenshot({ path: path.join(SHOTS, 'gate-on-max-1600.png') });
  for (const id of allIds) {
    const shown = await page.evaluate(i => !!document.querySelector(`[data-gate="${i}"]`), id);
    if (!shown) { await page.click(`[data-gb="${id}"]`); await page.waitForTimeout(250); }
  }

  // 第 5 扇被挡
  for (const cid of ['wiki', 'sched', 'proto']) {
    await page.click('#conGate');
    await page.waitForTimeout(160);
    await page.locator(`[data-gate-cabin="${cid}"]`).click();
    await page.waitForTimeout(220);
  }
  const cap = await page.evaluate(() => ({ wins: document.querySelectorAll('.gwin').length, toast: document.querySelector('#toast').textContent }));
  ok(cap.wins === 4 && /最多同时开 4 扇/.test(cap.toast), '同时最多 4 扇 · 第 5 扇提示', JSON.stringify(cap));
  ok(errs.length === 0, '多窗 / 最大化无 console 错误', errs.join(' | '));
  await page.close();
}

// ── 4) 窄屏 560×900 ──
{
  const { page, errs } = await open(560, 900);
  const compact = await page.evaluate(() => { const l = document.querySelector('.gatechip .gl'); return l ? getComputedStyle(l).display : 'none'; });
  ok(compact === 'none', '窄屏入口只留图标');
  await page.click('#conGate');
  await page.waitForTimeout(300);
  const popIn = await page.evaluate(() => { const r = document.querySelector('#gatePop').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + .5 && r.bottom <= innerHeight + .5; });
  ok(popIn, '窄屏选择器不越视口');
  await page.locator('[data-gate-cabin="mobile"]').click();
  await page.waitForTimeout(400);
  const winIn = await page.evaluate(() => { const r = document.querySelector('.gwin').getBoundingClientRect(); return { left: r.left, right: r.right, w: r.width, vw: innerWidth, ok: r.left >= 0 && r.right <= innerWidth + .5 }; });
  ok(winIn.ok && winIn.w >= 300, '窄屏通道窗可用且不越视口', `${winIn.w.toFixed(0)} / vw ${winIn.vw}`);
  await page.screenshot({ path: path.join(SHOTS, 'gate-560.png') });
  ok(errs.length === 0, '窄屏无 console 错误', errs.join(' | '));
  await page.close();
}

await browser.close();
server.close();
console.log(`\n${fails ? 'FAIL' : 'PASS'} · ${fails} 项失败`);
process.exit(fails ? 1 : 0);
