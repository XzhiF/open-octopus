// cockpit-v23 验证：主会话只创建 · 路由会话专接反馈（复合视图窗口）
//
// 覆盖面：
//   1) 编队最上方固定一行「路由」：ROUTER 徽标 / 锁定分身 / 三态开关 chip / 不是作业行 / 不计入编队统计
//   2) 点路由 → 打开**复合视图窗口**（不是一条混着反馈的 chat）：
//      左 = 它管理的会话清单（状态 / 未读 / 最后一条反馈）；右 = 双页签
//   3) 「会话往来」= 路由 ↔ 该会话的往返（执行者左 / 路由右），带「回复该会话 / 转给舰长」
//   4) 「我和路由」= 只有你 ↔ 路由，不混别人的反馈
//   5) 底部输入框带「发给谁」：路由 / 选中的会话，各去各的线程
//   6) 切会话行：右侧标题与往来跟着换；点开未读清 0
//   7) 三态开关循环：关 → 路由 → 路由+回显 → 关（窗口内与外层 chip 同步）
//   8) 主对话头部挂「舰长 · 只创建」；「转给舰长」只在主对话落一行灰徽标
//   9) 全程 0 console / page 错误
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
  return {
    firstIsRouter: !!rows[0] && rows[0].classList.contains('rt'),
    badge: rt?.querySelector('.rt-badge')?.textContent?.trim() ?? null,
    lock: rt?.querySelector('.rt-lock')?.textContent?.trim() ?? null,
    mode: rt?.querySelector('.rt-mode')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    notJob: !rt?.querySelector('.flpct') && !rt?.querySelector('.flpen') && ![...(rt?.querySelectorAll('.flact') ?? [])].some((b) => b.textContent === '▦'),
    chip: document.querySelector('[data-rt-mode]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    statsNoRouter: !document.querySelector('.fr-sub')?.textContent?.includes('⬢'),
  };
});
ok(rail.firstIsRouter, '路由固定在编队最上方');
ok(rail.badge === 'ROUTER', '路由行带 ROUTER 徽标', String(rail.badge));
ok((rail.lock || '').includes('cabin-orchestrator'), '路由行写锁定分身名', String(rail.lock));
ok((rail.mode || '').includes('关'), '默认反馈接入 = 关', String(rail.mode));
ok(rail.notJob, '路由行不是作业：无百分比 / 无改名 / 无详情');
ok((rail.chip || '').includes('反馈接入'), '编队段头有三态开关 chip', String(rail.chip));
ok(rail.statsNoRouter, '编队统计不计路由行');
await page.screenshot({ path: path.join(SHOTS, 'v23-rail.png') });

// ── 2) 复合视图窗口 ──
await page.click('[data-rail-router]');
await page.waitForTimeout(500);
const win = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  const sel = w?.querySelector('.rt-row.on');
  return {
    open: !!w?.classList.contains('open'),
    title: w?.querySelector('.ph .pt b')?.textContent?.trim() ?? null,
    sub: w?.querySelector('.ph .pt span')?.textContent ?? null,
    rows: w?.querySelectorAll('.rt-row').length ?? 0,
    pending: w?.querySelector('[data-rtfilter]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    selName: sel?.querySelector('.nm')?.textContent?.trim() ?? null,
    selPill: sel?.querySelector('.rt-pill')?.textContent?.trim() ?? null,
    mhName: w?.querySelector('.rt-mh b')?.textContent?.trim() ?? null,
    tabs: [...(w?.querySelectorAll('[data-rttab]') ?? [])].map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
    tabOn: w?.querySelector('[data-rttab].on')?.textContent?.trim() ?? null,
    doerBubbles: w?.querySelectorAll('.rt-b.doer').length ?? 0,
    routerBubbles: w?.querySelectorAll('.rt-b.router').length ?? 0,
    replyBtn: !!w?.querySelector('[data-rtreply]'),
    to: w?.querySelector('[data-rtto] b')?.textContent?.trim() ?? null,
    hint: w?.querySelector('.rt-to .hint')?.textContent?.trim() ?? null,
    hasInput: !!w?.querySelector('#rtInput'),
  };
});
ok(win.open, '点路由打开复合视图窗口（不再是一条 chat）');
ok((win.title || '').includes('路由 · 会话管理'), '窗口标题写「路由 · 会话管理」', String(win.title));
ok((win.sub || '').includes('cabin-orchestrator'), '窗口副行写锁定分身', String(win.sub));
ok(win.rows === 6, '左侧列出 6 条它管理的会话', String(win.rows));
ok((win.pending || '').includes('待回复'), '左栏标出待回复条数', String(win.pending));
ok(win.selPill === '待验收' && win.mhName === 'M2 · 结算对账', '默认选中 M2 且右侧标题跟随', `${win.selName} · ${win.selPill}`);
ok(win.tabs.length === 2 && win.tabOn === '会话往来', '右侧双页签（会话往来 / 我和路由）', win.tabs.join(' | '));
ok(win.doerBubbles >= 1 && win.routerBubbles >= 1, '会话往里有执行者与路由两侧气泡', `${win.doerBubbles}/${win.routerBubbles}`);
ok(win.replyBtn, '执行者回报带「回复该会话」');
ok(win.to === 'M2 · 结算对账', '输入框默认「发给」= 当前会话', String(win.to));
ok((win.hint || '').includes('直接回'), '「发给会话」时提示不经路由转述', String(win.hint));
ok(win.hasInput, '窗口有自己的输入框（chat 仍在）');
await page.screenshot({ path: path.join(SHOTS, 'v23-router-thread.png') });

// ── 3) 切会话 ──
await page.click('[data-rtsel="s-m2g"]');
await page.waitForTimeout(350);
const sw = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  return {
    mhName: w?.querySelector('.rt-mh b')?.textContent?.trim() ?? null,
    pill: w?.querySelector('.rt-row.on .rt-pill')?.textContent?.trim() ?? null,
    unreadGone: !w?.querySelector('.rt-row.on .un'),
    to: w?.querySelector('[data-rtto] b')?.textContent?.trim() ?? null,
  };
});
ok(sw.mhName === 'M2 · 限流阈值' && sw.pill === '等你拍板', '切行：右侧标题与状态跟着换', `${sw.mhName} · ${sw.pill}`);
ok(sw.unreadGone, '点开未读会话后红点清 0');
ok(sw.to === 'M2 · 限流阈值', '「发给」跟着切到新会话', String(sw.to));

// ── 4) 「我和路由」页签不混别人的反馈 ──
await page.click('[data-rttab="mine"]');
await page.waitForTimeout(300);
const mine = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  return {
    bubbles: w?.querySelectorAll('#rtBody .rt-b').length ?? 0,
    doer: w?.querySelectorAll('#rtBody .rt-b.doer').length ?? 0,
    hasReplyBtn: !!w?.querySelector('[data-rtreply]'),
    kinds: [...(w?.querySelectorAll('#rtBody .rt-b .bh') ?? [])].map((n) => n.textContent.trim()),
  };
});
ok(mine.doer === 0 && !mine.hasReplyBtn, '「我和路由」里没有执行者回报卡（不混）');
ok(mine.bubbles >= 1, '「我和路由」有你和路由的对话', String(mine.bubbles));

// ── 5) 发给路由 ──
await page.click('[data-rtto]');
await page.waitForTimeout(250);
const toRouter = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  return { to: w?.querySelector('[data-rtto] b')?.textContent?.trim(), hint: w?.querySelector('.rt-to .hint')?.textContent?.trim() };
});
ok(toRouter.to === '路由' && (toRouter.hint || '').includes('不进任何会话'), '「发给」可切到路由，并写明不进任何会话', `${toRouter.to} · ${toRouter.hint}`);

await page.fill('#rtInput', '两条阻塞我先看 M1，M2 的 AC-4 记得别丢。');
await page.click('[data-rtsend]');
await page.waitForTimeout(1200);
const sent = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  const bubbles = [...(w?.querySelectorAll('#rtBody .rt-b') ?? [])];
  return {
    last: bubbles.slice(-1)[0]?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    youCount: bubbles.filter((b) => b.classList.contains('you')).length,
    routerCount: bubbles.filter((b) => b.classList.contains('router')).length,
    inputCleared: (w?.querySelector('#rtInput')?.value ?? 'x') === '',
  };
});
ok(sent.youCount >= 1 && sent.last.includes('已转达') === false, '发给路由：你的话落进「我和路由」', sent.last.slice(0, 26));
ok(sent.routerCount >= 1, '路由回了你一句', String(sent.routerCount));
ok(sent.inputCleared, '发送后输入框清空');

// ── 6) 三态开关（窗口内 chip 与编队 chip 同步）──
const cycle = [];
for (let i = 0; i < 4; i++) {
  cycle.push(await page.evaluate(() => document.querySelector('#routerWin [data-rt-mode]').textContent.replace(/\s+/g, ' ').trim()));
  await page.click('#routerWin [data-rt-mode]');
  await page.waitForTimeout(220);
}
const railChip = await page.evaluate(() => document.querySelector('.fr-h [data-rt-mode]')?.textContent.replace(/\s+/g, ' ').trim());
const winChip = await page.evaluate(() => document.querySelector('#routerWin [data-rt-mode]')?.textContent.replace(/\s+/g, ' ').trim());
ok(cycle[0].includes('关') && cycle[1].includes('路由') && cycle[2].includes('回显') && cycle[3].includes('关'), '开关循环 关 → 路由 → 路由+回显 → 关', cycle.join(' | '));
ok(winChip === railChip, '窗口内切开关，编队 chip 同步', `${winChip} vs ${railChip}`);
await page.screenshot({ path: path.join(SHOTS, 'v23-router-mine.png') });

// ── 7) 转给舰长 → 主对话一行灰徽标 ──
await page.click('[data-rttab="thread"]');
await page.waitForTimeout(250);
const fwd = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  return !!w?.querySelector('[data-rtfwd]');
});
ok(fwd, '会话往里有「转给舰长」');

// ── 8) 关闭窗口，回主对话看徽标 ──
await page.click('#routerWin [data-rtclose]');
await page.waitForTimeout(350);
const closed = await page.evaluate(() => !document.querySelector('#routerWin').classList.contains('open'));
ok(closed, '✕ 关闭复合视图窗口');

await page.click('#rCmd');
await page.waitForTimeout(400);
const main = await page.evaluate(() => ({
  title: document.querySelector('#conThread')?.textContent?.trim() ?? null,
  badges: document.querySelector('#conModeBadge')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
}));
ok(main.title === '主对话', '通讯台仍是主对话', String(main.title));
ok((main.badges || '').includes('舰长 · 只创建'), '主对话头部挂「舰长 · 只创建」', String(main.badges));

ok(errs.length === 0, '全程无 console / page 错误', errs.join(' | '));

await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
