// cockpit-v23 验证：主会话只创建 · 路由 = 「我和路由的 chat」+ 引用处理待回复
//
// 用户三轮口径（2026-12-09）：
//   ① 必须有一块区域显示「我和路由的 chat」——这块不变，占满窗口；
//   ② 不要第二份会话清单（那和左栏编队重复）；
//   ③ 要回复的以 chat 流里的「待决策卡」出现，处理动作是**引用**；多条排队时一条一条来。
//
// 覆盖面：
//   1) 编队最上方固定一行「路由」：ROUTER 徽标 / 锁定分身 / 三态开关 / 不是作业行 / 不计入统计
//   2) 点路由 → 打开窗口，**没有**左栏会话清单；chat 区占满高度（≥ 窗口 70%）
//   3) 待回复以 chat 流里的卡片出现（不另开清单），卡片带「引用回复 / 先搁着 / 转给舰长」
//   4) 引用：点卡片 → composer 上方引用条写明来源 / 类型 / 原文 / 「待回复 N · 第 i 条」/「下一条 ›」
//   5) 发送：来源卡片转「已回复」、消息带「↩ 来源」标记、队列自动跳到下一条、剩几条写在路由回话里
//   6) 清空队列：引用条消失、徽标消失、回话说「队列空了」
//   7) 「先搁着」：卡片转已搁置，待回复减少
//   8) 开关三态循环，窗口与编队 chip 同步
//   9) 主对话头部挂「舰长 · 只创建」；转给舰长只在主对话落一行灰徽标
//   10) 全程 0 console / page 错误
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
    chip: document.querySelector('.fr-h [data-rt-mode]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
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

// ── 2) 窗口 = 我和路由的 chat（不是第二份编队清单）──
await page.click('[data-rail-router]');
await page.waitForTimeout(550);
const win = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  const log = w?.querySelector('#rtLog');
  const wr = w?.getBoundingClientRect();
  const lr = log?.getBoundingClientRect();
  return {
    open: !!w?.classList.contains('open'),
    title: w?.querySelector('.ph .pt b')?.textContent?.trim() ?? null,
    sub: w?.querySelector('.ph .pt span')?.textContent ?? null,
    noSideList: !w?.querySelector('.rt-side'),
    noSessionRows: !w?.querySelector('[data-rtsel]'),
    logRatio: wr && lr ? +(lr.height / wr.height).toFixed(2) : 0,
    feedsInStream: w?.querySelectorAll('#rtLog .feed').length ?? 0,
    pendingBadge: w?.querySelector('.rq-badge')?.textContent?.trim() ?? null,
    bar: w?.querySelector('.rq')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    hasInput: !!w?.querySelector('#rtInput'),
  };
});
ok(win.open, '点路由打开路由窗口');
ok((win.title || '').includes('路由'), '窗口标题是「⬢ 路由」', String(win.title));
ok((win.sub || '').includes('cabin-orchestrator'), '副行写锁定分身', String(win.sub));
ok(win.noSideList && win.noSessionRows, '没有左栏会话清单（不重复编队）');
ok(win.logRatio >= 0.7, 'chat 区占满窗口（≥70% 高度）', `log/win = ${win.logRatio}`);
ok(win.feedsInStream === 4, '待回复以 chat 流里的卡片出现', String(win.feedsInStream));
ok(win.pendingBadge === '2', '头部有待回复徽标', String(win.pendingBadge));
ok((win.bar || '').includes('待回复 2') && (win.bar || '').includes('引用'), 'composer 上方有队列条（待回复 N + 引用入口）', String(win.bar));
ok(win.hasInput, '有自己的输入框（chat 不变）');
await page.screenshot({ path: path.join(SHOTS, 'v23-router-chat.png') });

// ── 3) 引用 ──
await page.click('[data-rq="rf1"]');
await page.waitForTimeout(350);
const q = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  const bar = w?.querySelector('.rq.has');
  return {
    has: !!bar,
    bar: bar?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    ph: w?.querySelector('#rtInput')?.placeholder ?? null,
    tagMentionsSrc: !!bar?.querySelector('.rq-src'),
  };
});
ok(q.has && (q.bar || '').includes('M2 · 结算对账'), '引用后要写明来源会话', String(q.bar).slice(0, 40));
ok((q.bar || '').includes('待回复 2 · 第 1 条'), '队列游标写「待回复 N · 第 i 条」', String(q.bar).slice(-30));
ok((q.bar || '').includes('下一条'), '可「下一条」切换');
ok((q.ph || '').includes('回复「M2 · 结算对账」'), '输入框占位跟着引用变', String(q.ph));

// 下一条
await page.click('[data-rqnext]');
await page.waitForTimeout(300);
const q2 = await page.evaluate(() => document.querySelector('#routerWin .rq.has .rq-src')?.textContent?.trim());
ok(q2 === 'M1 · 退款链路', '「下一条」切到队列里下一条', String(q2));
await page.click('[data-rq="rf1"]');
await page.waitForTimeout(250);

// ── 4) 发送（引用回复）──
await page.fill('#rtInput', 'AC-4 这轮补齐再验收，别留尾巴。');
await page.click('[data-rtsend]');
await page.waitForTimeout(1500);
const sent = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  const f = [...w.querySelectorAll('.feed')].find((x) => x.dataset.feed === 'rf1');
  return {
    cardDone: f?.textContent.includes('已回复') ?? false,
    quoteChip: w.querySelector('.tvia.tquote')?.textContent?.trim() ?? null,
    bar: w.querySelector('.rq.has')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    badge: w.querySelector('.rq-badge')?.textContent?.trim() ?? null,
    ack: [...w.querySelectorAll('#rtLog .tline.xy .tx')].slice(-1)[0]?.textContent ?? '',
    inputCleared: (w.querySelector('#rtInput')?.value ?? 'x') === '',
  };
});
ok(sent.cardDone, '来源卡片转「已回复」');
ok((sent.quoteChip || '').includes('M2 · 结算对账'), '你这句话带「↩ 来源」标记（定向发给它）', String(sent.quoteChip));
ok((sent.bar || '').includes('第 1 条') && (sent.bar || '').includes('M1'), '发完自动跳到下一条待回复', String(sent.bar).slice(0, 40));
ok(sent.badge === '1', '待回复徽标从 2 减到 1', String(sent.badge));
ok((sent.ack || '').includes('还剩 1 条'), '路由回话写清还剩几条', sent.ack.slice(0, 40));
ok(sent.inputCleared, '发送后输入框清空');
await page.screenshot({ path: path.join(SHOTS, 'v23-router-quoted.png') });

// ── 5) 清空队列 ──
await page.fill('#rtInput', '原地修断言，别回滚。');
await page.click('[data-rtsend]');
await page.waitForTimeout(1500);
const empty = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  return {
    bar: !!w.querySelector('.rq'),
    badge: !!w.querySelector('.rq-badge'),
    ack: [...w.querySelectorAll('#rtLog .tline.xy .tx')].slice(-1)[0]?.textContent ?? '',
    ph: w.querySelector('#rtInput')?.placeholder ?? null,
  };
});
ok(!empty.bar && !empty.badge, '队列清空后引用条与徽标都消失');
ok((empty.ack || '').includes('队列空了'), '路由回话写「队列空了」', empty.ack.slice(0, 40));
ok((empty.ph || '').includes('和路由说点什么'), '占位恢复成普通对话', String(empty.ph));

// ── 6) 先搁着 ──
await page.reload();
await page.waitForTimeout(1700);
await page.click('[data-rail-router]');
await page.waitForTimeout(450);
const hasSnooze = await page.evaluate(() => !!document.querySelector('#routerWin [data-rqsnooze]'));
await page.click('[data-rqsnooze="rf2"]');
await page.waitForTimeout(400);
const snoozed = await page.evaluate(() => {
  const w = document.querySelector('#routerWin');
  const f = [...w.querySelectorAll('.feed')].find((x) => x.dataset.feed === 'rf2');
  return { txt: f?.textContent.replace(/\s+/g, ' ').trim().slice(0, 30) ?? '', badge: w.querySelector('.rq-badge')?.textContent?.trim() ?? null };
});
ok(hasSnooze, '待决策卡带「先搁着」');
ok((snoozed.txt || '').includes('已搁置'), '「先搁着」→ 卡片转已搁置', snoozed.txt);
ok(snoozed.badge === '1', '待回复从 2 减到 1', String(snoozed.badge));

// ── 7) 三态开关同步 ──
const cycle = [];
for (let i = 0; i < 4; i++) {
  cycle.push(await page.evaluate(() => document.querySelector('#routerWin [data-rt-mode]').textContent.replace(/\s+/g, ' ').trim()));
  await page.click('#routerWin [data-rt-mode]');
  await page.waitForTimeout(200);
}
const railChip = await page.evaluate(() => document.querySelector('.fr-h [data-rt-mode]')?.textContent.replace(/\s+/g, ' ').trim());
const winChip = await page.evaluate(() => document.querySelector('#routerWin [data-rt-mode]')?.textContent.replace(/\s+/g, ' ').trim());
ok(cycle[0].includes('关') && cycle[1].includes('路由') && cycle[2].includes('回显') && cycle[3].includes('关'), '开关循环 关 → 路由 → 路由+回显 → 关', cycle.join(' | '));
ok(winChip === railChip, '窗口内切开关，编队 chip 同步', `${winChip} vs ${railChip}`);
await page.screenshot({ path: path.join(SHOTS, 'v23-router-queue.png') });

// ── 8) 关闭 + 主对话徽标 ──
await page.click('#routerWin [data-rtclose]');
await page.waitForTimeout(350);
const closed = await page.evaluate(() => !document.querySelector('#routerWin').classList.contains('open'));
ok(closed, '✕ 关闭路由窗口');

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
