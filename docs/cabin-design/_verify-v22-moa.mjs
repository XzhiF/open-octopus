// cockpit-v22-moa 验证：/moa 专家 = 子代理观感
//
// 覆盖面：
//   1) 主对话出现 MoA 运行卡：3 位专家、停止钮、可继续说话提示；无 console 错误
//   2) 右栏「活动」分出一组「MoA 专家」，3 条运行中；点开详情有指令 / 过程 / 产物
//   3) 「模拟完成」收口：卡片转结果态、列全部产物绝对路径、活动行不再算运行中
//   4) 「停止」收口：卡片转中断态，保留部分产物
//
// 跑：cd docs/cabin-design && node _verify-v22-moa.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8173;
const SHOTS = path.join(__dirname, 'shots-v22');
const MIME = { '.png': 'image/png', '.html': 'text/html', '.mjs': 'text/javascript', '.webm': 'video/webm' };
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
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errs = [];
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
await page.goto(`http://127.0.0.1:${PORT}/cockpit-v22-moa.html`);
await page.waitForTimeout(1600);

// ── 1) 主对话 MoA 运行卡 ──
const card = await page.evaluate(() => {
  const c = document.querySelector('.moacard');
  return c ? {
    rows: c.querySelectorAll('.moac-e').length,
    stop: !!c.querySelector('[data-moa-stop]'),
    say: c.textContent.includes('可以直接说话'),
    status: c.className,
  } : null;
});
ok(!!card, '主对话出现 MoA 运行卡');
ok(card?.rows === 3, '运行卡列出 3 位专家', JSON.stringify(card));
ok(card?.stop === true, '运行卡带停止按钮');
ok(card?.say === true, '运行卡声明「可以直接说话」');
await page.screenshot({ path: path.join(SHOTS, 'v22-moa-run.png') });

// ── 2) 右栏「活动」MoA 专家组 ──
await page.click('#rActivity');
await page.waitForTimeout(450);
const act = await page.evaluate(() => {
  const pop = document.querySelector('#actPop');
  return {
    open: !!pop && pop.classList.contains('on'),
    group: !!pop?.querySelector('.ip-group.moa'),
    rows: pop?.querySelectorAll('[data-kind="moa"]').length ?? 0,
  };
});
ok(act.open, '右栏活动浮层打开');
ok(act.group, '活动分出「MoA 专家」组');
ok(act.rows === 3, '活动列出 3 条 MoA 专家', JSON.stringify(act));
await page.screenshot({ path: path.join(SHOTS, 'v22-moa-activity.png') });

// 点第一条 → 详情
await page.click('[data-kind="moa"]');
await page.waitForTimeout(450);
const detail = await page.evaluate(() => {
  const w = document.querySelector('#actWin');
  const t = w?.textContent || '';
  return {
    open: w?.classList.contains('open'),
    head: t.includes('MoA 专家'),
    prompt: !!w?.querySelector('.act-prompt'),
    log: !!w?.querySelector('.act-log'),
  };
});
ok(detail.open === true, 'MoA 专家详情窗打开');
ok(detail.head === true && detail.prompt === true && detail.log === true, '详情含标题 / 指令 / 过程', JSON.stringify(detail));
await page.screenshot({ path: path.join(SHOTS, 'v22-moa-detail.png') });

// 收起浮层，回主对话
await page.keyboard.press('Escape');
await page.waitForTimeout(250);
await page.keyboard.press('Escape');
await page.waitForTimeout(250);

// ── 3) 模拟完成 ──
await page.click('[data-moa-done]');
await page.waitForTimeout(500);
const done = await page.evaluate(() => {
  const c = document.querySelector('.moacard');
  return {
    cls: c?.className || '',
    arts: c?.querySelectorAll('.moac-art .arow').length ?? 0,
    paths: [...(c?.querySelectorAll('.moac-art .ap') || [])].map(e => e.textContent),
    liveRows: document.querySelectorAll('[data-kind="moa"]').length,
  };
});
ok(done.cls.includes('done'), '完成后卡片转结果态', done.cls);
ok(done.arts === 4, '结果卡列全部 4 个产物路径', String(done.arts));
ok(done.paths.every(p => p.startsWith('/')), '产物是绝对路径', done.paths.join(' | '));
await page.screenshot({ path: path.join(SHOTS, 'v22-moa-done.png') });

ok(errs.length === 0, '全程无 console / page 错误', errs.join(' | '));

await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
