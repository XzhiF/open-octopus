// cockpit-v23-e 验证：收件 ticker · 我和路由（TUI 转录）· 注册车道
//
// 用户六轮口径（2026-12-09）：三套「整窗终端化」（tmux / htop / 字符画编排图）都偏了 ——
// 「我只是说我跟 agent 的 chat 信息流是跟我们目前一样的 TUI 风格」。
// 所以本版：窗口 = 全域作战舱的窗口；只有 chat 区沿用现网 TUI 转录语法
// （❯ YOU / ✦ + meta / ▸ 工具 / —— sys ——），无气泡无卡片；排版沿用 C。
//
// 断言：
//   1) chat 区是行式 TUI：无气泡（.msg=0）、有 sys / ✦+meta / ❯ YOU / ▸ 工具 / ⊘ 徽标行
//   2) 头部是「你有新的回复」轻提示（计数型，不是决策队列）
//   3) 收件 ticker 只放要你动手的 3 条，可点；点一下切到定向会话
//   4) 右栏是完整注册列表：11 条、四组分组、状态点、新回复角标、inbox↗、悬停 ↩ 引用
//   5) 定向回复：消息带「↩ 会话」标记，会话回执 + 路由盯守写回
//   6) 引用条：行内 ↩ → 引用条出现并写明目标；✕ 可取消
//   7) 三态开关 关/路由/路由+回显；筛选 全部/新回复/在跑
//   8) 0 console / page 错误
//
// 跑：cd docs/cabin-design && node _verify-v23e.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8178;
const SHOTS = path.join(__dirname, 'shots-v23');
fs.mkdirSync(SHOTS, { recursive: true });

const server = http.createServer((req, res) => {
  const p = path.join(__dirname, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': p.endsWith('.html') ? 'text/html' : 'application/octet-stream' });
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
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
await page.goto(`http://127.0.0.1:${PORT}/cockpit-v23-e.html`, { waitUntil: 'load' });
await page.waitForTimeout(700);

// 1) chat 是行式 TUI，不是气泡
const tui = await page.evaluate(() => ({
  bubbles: document.querySelectorAll('.msg,.bubble').length,
  sys: document.querySelectorAll('#log .tline.sys').length,
  xy: document.querySelectorAll('#log .tline.xy').length,
  meta: document.querySelectorAll('#log .tmeta').length,
  you: document.querySelectorAll('#log .tline.me .p').length,
  badge: document.querySelectorAll('#log .badge-line').length,
  mono: getComputedStyle(document.querySelector('#log .tmeta, #log .tm')).fontFamily.toLowerCase().includes('mono'),
  bodyFont: getComputedStyle(document.querySelector('#log .tline')).fontFamily.slice(0, 24),
}));
ok(tui.bubbles === 0, 'chat 无气泡（行式转录）', String(tui.bubbles));
ok(tui.sys >= 1 && tui.xy >= 1, '有 sys 分隔行与 ✦ 正文行', `${tui.sys}/${tui.xy}`);
ok(tui.meta >= 2, '每轮有 ✦ meta 摘要行（完成/耗时/步数/工具/tok）', String(tui.meta));
ok(tui.you >= 1, '你的话是 ❯ YOU 行', String(tui.you));
ok(tui.badge >= 1, '有一行「已接管 N 条回执」徽标（主会话只收这一行）');
ok(tui.mono, 'meta 行用等宽（现网 TUI 观感：正文 UI 字体 + meta 等宽）', String(tui.bodyFont));

// 2) 头部轻提示
const head = await page.evaluate(() => ({
  chip: document.querySelector('#newchip')?.textContent.replace(/\s+/g, ' ').trim(),
  lock: document.querySelector('.lock')?.textContent.trim(),
  tri: [...document.querySelectorAll('#tri button')].map((b) => b.textContent.trim()),
  mode: document.querySelector('#tri')?.dataset.feedbackMode,
}));
ok((head.chip || '').includes('新的回复'), '头部是「你有新的回复」轻提示', String(head.chip));
ok((head.lock || '').includes('cabin-orchestrator'), '写锁定分身', String(head.lock));
ok(head.tri.join(',') === '关,路由,路由+回显' && head.mode === 'off', '反馈接入三态且默认关', `${head.tri.join(',')} / ${head.mode}`);

// 3) 收件 ticker
const tick = await page.evaluate(() => ({
  count: document.querySelectorAll('.tk').length,
  labels: [...document.querySelectorAll('.tk')].map((n) => n.textContent.replace(/\s+/g, ' ').trim()),
  height: Math.round(document.querySelector('.tick')?.getBoundingClientRect().height || 0),
}));
ok(tick.count === 3, '收件只放要你动手的 3 条', String(tick.count));
ok(tick.height <= 40, '收件是一行 ticker（不占大块）', `${tick.height}px`);
ok(tick.labels.every((t) => t.includes('↗')), '每条都指到 inbox 引用号（#A-n ↗）', tick.labels.join(' | ').slice(0, 60));

// 4) 注册车道
const rail = await page.evaluate(() => ({
  rows: document.querySelectorAll('.regrow').length,
  groups: [...document.querySelectorAll('.grp span:first-child')].map((n) => n.textContent.trim()),
  newBadges: [...document.querySelectorAll('.nd')].map((n) => n.textContent.trim()),
  inboxTags: document.querySelectorAll('.ibx').length,
  quoteBtns: document.querySelectorAll('.qbtn').length,
  strip: document.querySelector('#strip')?.textContent.replace(/\s+/g, ' ').trim(),
}));
ok(rail.rows === 11, '完整注册列表 11 条', String(rail.rows));
ok(rail.groups.length === 4, '按状态分组（在跑/等你/干完了/待命归档）', rail.groups.join(' | '));
ok(rail.newBadges.length >= 5, '有新回复的行有角标', rail.newBadges.join(','));
ok(rail.inboxTags === 3, '要动手的 3 条标 inbox↗', String(rail.inboxTags));
ok(rail.quoteBtns === 11, '每行都有 ↩ 引用入口');
ok((rail.strip || '').includes('托管 11') && (rail.strip || '').includes('新回复'), '底部状态条同时报托管数与新回复', String(rail.strip).slice(0, 44));
await page.screenshot({ path: path.join(SHOTS, 'v23e-home.png') });

// 5) 点收件 → 定向
await page.click('.tk');
await page.waitForTimeout(350);
const pick = await page.evaluate(() => ({
  dir: !!document.querySelector('#chHead .dir'),
  head: document.querySelector('#chHead')?.textContent.replace(/\s+/g, ' ').trim(),
  tools: document.querySelectorAll('#log .tline.tool').length,
  inbox: !!document.querySelector('#chHead [data-inbox]'),
  back: !!document.querySelector('#chHead [data-back]'),
}));
ok(pick.dir && (pick.head || '').includes('↩ 定向'), '点收件 → chat 切成定向会话', String(pick.head).slice(0, 26));
ok(pick.tools >= 1, '定向会话里有 ▸ 工具回报行', String(pick.tools));
ok(pick.inbox && pick.back, '定向态有「去 inbox ↗」与「← 回到路由」');

// 6) 直接回该会话
await page.fill('#input', 'AC-4 这轮补齐再验收。');
await page.click('#send');
await page.waitForTimeout(1000);
const sent = await page.evaluate(() => ({
  me: document.querySelectorAll('#log .tline.me').length,
  dirTags: document.querySelectorAll('#log .tline.me .q').length,
  tools: document.querySelectorAll('#log .tline.tool').length,
  meta: document.querySelectorAll('#log .tmeta').length,
}));
ok(sent.dirTags >= 1, '你的话带「↩ 会话」定向标记', String(sent.dirTags));
ok(sent.tools >= 2 && sent.meta >= 1, '会话回执 + 路由盯守写回转录', `${sent.tools}/${sent.meta}`);

// 7) 引用条
await page.click('[data-back]');
await page.waitForTimeout(250);
await page.hover('.regrow[data-sid="WF-05"]');
await page.click('[data-quote="WF-05"]');
await page.waitForTimeout(300);
const quoted = await page.evaluate(() => ({
  on: document.querySelector('#qbar')?.classList.contains('on'),
  target: document.querySelector('#qbTarget')?.textContent.trim(),
}));
ok(quoted.on && (quoted.target || '').includes('WF-05'), '行内 ↩ → 引用条写明目标', String(quoted.target));
await page.click('#qbX');
await page.waitForTimeout(200);
const cleared = await page.evaluate(() => document.querySelector('#qbar')?.classList.contains('on'));
ok(cleared === false, '✕ 取消引用');

// 8) 筛选 + 三态
await page.click('[data-flt="new"]');
await page.waitForTimeout(250);
const f1 = await page.evaluate(() => document.querySelectorAll('.regrow').length);
await page.click('[data-flt="live"]');
await page.waitForTimeout(250);
const f2 = await page.evaluate(() => document.querySelectorAll('.regrow').length);
await page.click('[data-flt="all"]');
await page.waitForTimeout(200);
const f3 = await page.evaluate(() => document.querySelectorAll('.regrow').length);
ok(f1 >= 1 && f2 >= 1 && f3 === 11, '筛选 新回复 / 在跑 / 全部', `${f1}/${f2}/${f3}`);

const tri = [];
for (const m of ['off', 'router', 'echo']) {
  await page.click(`[data-mode="${m}"]`);
  await page.waitForTimeout(120);
  tri.push(await page.evaluate(() => document.querySelector('#tri')?.dataset.feedbackMode));
}
ok(tri.join(',') === 'off,router,echo', '三态可切', tri.join(','));

ok(errs.length === 0, '全程无 console / page 错误', errs.join(' | '));

await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
