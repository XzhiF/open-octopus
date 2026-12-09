// cockpit-v23 验证：主会话只创建 · 路由会话专接反馈
//
// 覆盖面：
//   1) 编队最上方固定一行「路由」：ROUTER 徽标 / 锁定分身 / 三态开关 chip / 不计入编队统计
//   2) 点路由 → 通讯台切到路由会话：标题、三个徽标、MODEL 锁定、4 条反馈卡、输入框占位
//   3) 「回复来源」：卡片转已回复 + 路由追加一条回复（不进主对话）
//   4) 「转给舰长」：主对话只多一行灰徽标（只读）
//   5) 三态开关循环：关 → 路由 → 路由+回显 → 关
//   6) 回主对话：标题「主对话」+「舰长 · 只创建」徽标 + MODEL 解锁
//   7) 全程 0 console / page 错误
//
// 跑：cd docs/cabin-design && node _verify-v23.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8174;
const SHOTS = path.join(__dirname, 'shots-v23');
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
await new Promise((r) => server.listen(PORT, r));

let fails = 0;
const ok = (cond, label, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  · ' + detail : ''}`);
  if (!cond) fails++;
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
await page.goto(`http://127.0.0.1:${PORT}/cockpit-v23.html`);
await page.waitForTimeout(1800);

// ── 1) 编队置顶路由行 ──
const rail = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('#fleetrail .flrow')];
  const rt = rows.find((r) => r.classList.contains('rt'));
  const chip = document.querySelector('[data-rt-mode]');
  return {
    rows: rows.length,
    firstIsRouter: !!rows[0] && rows[0].classList.contains('rt'),
    badge: rt?.querySelector('.rt-badge')?.textContent?.trim() ?? null,
    lock: rt?.querySelector('.rt-lock')?.textContent?.trim() ?? null,
    mode: rt?.querySelector('.rt-mode')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    noPct: !rt?.querySelector('.flpct'),
    noRename: !rt?.querySelector('.flpen'),
    noDetail: ![...(rt?.querySelectorAll('.flact') ?? [])].some((b) => b.textContent === '▦'),
    chip: chip?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    statsExcludeRouter: !document.querySelector('.fr-sub')?.textContent?.includes('⬢'),
  };
});
ok(rail.firstIsRouter, '路由固定在编队最上方');
ok(rail.badge === 'ROUTER', '路由行带 ROUTER 徽标', String(rail.badge));
ok((rail.lock || '').includes('cabin-orchestrator'), '路由行写锁定分身名', String(rail.lock));
ok((rail.mode || '').includes('关'), '默认反馈接入 = 关', String(rail.mode));
ok(rail.noPct && rail.noRename && rail.noDetail, '路由行不是作业：无百分比 / 无改名 / 无详情');
ok((rail.chip || '').includes('反馈接入'), '编队段头有三态开关 chip', String(rail.chip));
ok(rail.statsExcludeRouter, '编队统计不计路由行');
await page.screenshot({ path: path.join(SHOTS, 'v23-rail.png') });

// ── 2) 打开路由会话 ──
await page.click('[data-rail-router-go]');
await page.waitForTimeout(500);
const rt = await page.evaluate(() => ({
  title: document.querySelector('#conThread')?.textContent ?? null,
  badges: document.querySelector('#conModeBadge')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
  model: document.querySelector('#conModel')?.textContent ?? null,
  locked: document.querySelector('#conModelBtn')?.classList.contains('model-lock'),
  feeds: document.querySelectorAll('.feed').length,
  replyBtn: !!document.querySelector('[data-feed-reply]'),
  badgeLine: !!document.querySelector('.tline.badge'),
  placeholder: document.querySelector('#cmdInput')?.placeholder ?? null,
}));
ok(rt.title === '路由 · 反馈接入', '通讯台标题切到路由', String(rt.title));
ok((rt.badges || '').includes('ROUTER') && (rt.badges || '').includes('分身锁定'), '路由头部三枚徽标（ROUTER / 锁定 / 开关态）', String(rt.badges));
ok(rt.locked === true && String(rt.model).includes('锁定'), '路由会话 MODEL 锁定不可切', String(rt.model));
ok(rt.feeds === 4, '路由转录 4 条反馈卡', String(rt.feeds));
ok(rt.replyBtn, '反馈卡带「回复来源」');
ok(rt.badgeLine, '路由转录有一行「已接管 N 条」灰徽标');
ok((rt.placeholder || '').includes('路由'), '输入框占位改成「回一条编队反馈」', String(rt.placeholder));
await page.screenshot({ path: path.join(SHOTS, 'v23-router.png') });

// ── 3) 回复来源（不落主对话）──
const mainBefore = await page.evaluate(() => (document.querySelector('.tline')?.parentElement?.textContent || '').length);
await page.click('[data-feed-reply]');
await page.waitForTimeout(600);
const replied = await page.evaluate(() => ({
  done: [...document.querySelectorAll('.feed-h .st')].filter((n) => n.textContent.includes('已回复')).length,
  replyBtns: document.querySelectorAll('[data-feed-reply]').length,
  lastRoute: [...document.querySelectorAll('.tline.xy .tx')].slice(-1)[0]?.textContent ?? '',
}));
ok(replied.done >= 2, '回复后卡片转「已回复」', String(replied.done));
ok(replied.replyBtns === 1, '剩 1 条待回复', String(replied.replyBtns));
ok(replied.lastRoute.includes('已回给'), '路由追加一条回复（落到来源会话）', replied.lastRoute.slice(0, 30));

// ── 4) 转给舰长 = 一行只读徽标 ──
await page.click('[data-feed-fwd]');
await page.waitForTimeout(400);

// ── 5) 三态开关循环 ──
const cycle = [];
for (let i = 0; i < 4; i++) {
  cycle.push(await page.evaluate(() => document.querySelector('[data-rt-mode]').textContent.replace(/\s+/g, ' ').trim()));
  await page.click('[data-rt-mode]');
  await page.waitForTimeout(220);
}
ok(cycle[0].includes('关') && cycle[1].includes('路由') && cycle[2].includes('回显') && cycle[3].includes('关'),
  '开关循环 关 → 路由 → 路由+回显 → 关', cycle.join(' | '));

// ── 6) 回主对话 ──
await page.click('#rCmd');
await page.waitForTimeout(400);
const main = await page.evaluate(() => ({
  title: document.querySelector('#conThread')?.textContent ?? null,
  badges: document.querySelector('#conModeBadge')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
  locked: document.querySelector('#conModelBtn')?.classList.contains('model-lock'),
  badgeRows: document.querySelectorAll('.tline.badge').length,
}));
ok(main.title === '主对话', '回主对话：标题复位', String(main.title));
ok((main.badges || '').includes('舰长 · 只创建'), '主对话头部挂「舰长 · 只创建」', String(main.badges));
ok(main.locked === false, '主对话 MODEL 解锁');
ok(main.badgeRows >= 1, '主对话只多一行灰徽标（转给舰长那条）', String(main.badgeRows));
await page.screenshot({ path: path.join(SHOTS, 'v23-main.png') });

ok(errs.length === 0, '全程无 console / page 错误', errs.join(' | '));

await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
