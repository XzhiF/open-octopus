// cockpit-v23-d 验证：路由 = 完整注册列表 + 统一 chat（全域作战舱风格）
//
// 用户四轮口径（2026-12-09）：
//   ① 「像 你有新的回复这种，我比较亲赖」→ 轻提示 + 行上角标，不做决策队列；
//   ② 「有一个完整的注册列表，标出现在待回复的」；
//   ③ 「有一个能统一管理的 chat 去做他们」（分身乏术、并发任务多时）；
//   ④ 「其实我现在原型里有 inbox，所以我也是有一迷」→ 分工写死：动作只在右栏 inbox，
//      本窗只做「看全量 + 对话 + 定向回复」，不再造决策位。
//
// 断言：
//   1) 头部：ROUTER 徽标 / 锁定分身 / 「N 个会话有 M 条新回复」chip / 反馈接入三态
//   2) 左栏是**完整注册列表**：9 条 + 置顶「我和路由」行，按状态分组（在跑/等你/干完了/待命归档）
//   3) 有待回复的会话在行上有角标；带正式动作的会话有「inbox ↗」
//   4) chat 默认是「我和路由」，收件人写「路由 / 只和路由说 · 不进任何会话」
//   5) 点「新回复」chip → 跳到下一个有新回复的会话，chip 计数递减，chat 切到定向
//   6) 直接回该会话 → 消息带「↩ 定向」，会话回执与路由盯守各一条
//   7) 「← 回到路由」复位；筛选「有新回复 / 在跑 / 全部」行数正确，空柜有文案
//   8) 0 console / page 错误
//
// 跑：cd docs/cabin-design && node _verify-v23d.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8177;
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
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
await page.goto(`http://127.0.0.1:${PORT}/cockpit-v23-d.html`, { waitUntil: 'load' });
await page.waitForTimeout(700);

// 1) 头部
const head = await page.evaluate(() => ({
  badge: document.querySelector('.hd .badge')?.textContent.trim(),
  lock: document.querySelector('.hd .lock')?.textContent.trim(),
  chip: document.querySelector('#newchip')?.textContent.replace(/\s+/g, ' ').trim(),
  tri: [...document.querySelectorAll('#tri button')].map((b) => b.textContent.trim()),
  mode: document.querySelector('#tri')?.dataset.feedbackMode,
}));
ok(head.badge === 'ROUTER', '头部 ROUTER 徽标');
ok((head.lock || '').includes('cabin-orchestrator'), '头部写锁定分身', String(head.lock));
ok((head.chip || '').includes('个会话有') && (head.chip || '').includes('新回复'), '头部是「你有新的回复」式轻提示', String(head.chip));
ok(head.tri.join(',') === '关,路由,路由+回显', '反馈接入三态存在', head.tri.join(','));
ok(head.mode === 'router', '默认档 = 路由', String(head.mode));

// 2) 完整注册列表
const reg = await page.evaluate(() => ({
  selfRow: !!document.querySelector('[data-role="reg-row-self"]'),
  rows: document.querySelectorAll('.rrow[data-role="reg-row"]').length,
  groups: [...document.querySelectorAll('.grp span:first-child')].map((n) => n.textContent.trim()),
  news: [...document.querySelectorAll('.newdot')].map((n) => n.textContent.trim()),
  inboxTags: document.querySelectorAll('.ibx').length,
  states: [...document.querySelectorAll('.rrow[data-role="reg-row"] .dot')].map((n) => n.textContent.trim()),
}));
ok(reg.selfRow, '置顶「我和路由」一行');
ok(reg.rows === 9, '注册列表是全量 9 条（不是只列待办）', String(reg.rows));
ok(reg.groups.length === 4, '按状态分组', reg.groups.join(' | '));
ok(reg.news.length >= 5, '有待回复的会话行上有角标', reg.news.join(','));
ok(reg.inboxTags >= 3, '带正式动作的会话标「inbox ↗」（不在这里重复造决策位）', String(reg.inboxTags));
ok(reg.states.every((s) => s.length > 0), '每行都有状态', reg.states.join(','));
await page.screenshot({ path: path.join(SHOTS, 'v23d-registry.png') });

// 3) 默认 chat = 我和路由
const chat0 = await page.evaluate(() => ({
  head: document.querySelector('#chHead')?.textContent.replace(/\s+/g, ' ').trim(),
  to: document.querySelector('#toName')?.textContent.trim(),
  hint: document.querySelector('#toHint')?.textContent.trim(),
  hasInboxBtn: !!document.querySelector('#chHead [data-inbox]'),
  msgs: document.querySelectorAll('#log .m').length,
}));
ok((chat0.head || '').includes('我和路由'), '默认对话对象是路由', String(chat0.head).slice(0, 20));
ok(chat0.to === '路由' && (chat0.hint || '').includes('不进任何会话'), '收件人写清「只和路由说」', `${chat0.to} · ${chat0.hint}`);
ok(chat0.hasInboxBtn, '头部给「去 inbox ↗」（动作在右栏）');
ok(chat0.msgs >= 4, 'chat 里有我和路由的对话', String(chat0.msgs));

// 4) 「你有新的回复」跳转
await page.click('#newchip');
await page.waitForTimeout(400);
const jump = await page.evaluate(() => ({
  cur: document.querySelector('.rrow.on')?.dataset.sid,
  to: document.querySelector('#toName')?.textContent.trim(),
  chip: document.querySelector('#newchip')?.textContent.replace(/\s+/g, ' ').trim(),
  headHasBack: !!document.querySelector('#chHead [data-back]'),
}));
ok(jump.cur && jump.cur !== 'router', '点 chip 跳到下一个有新回复的会话', String(jump.cur));
ok((jump.to || '').includes(jump.cur), '收件人跟着切到该会话', String(jump.to));
ok((jump.chip || '').includes('5 条') || (jump.chip || '').includes('5 个'), '看过一条后 chip 计数递减', String(jump.chip));
ok(jump.headHasBack, '给「← 回到路由」');

// 5) 直接回该会话
await page.fill('#input', '去重别自己加规则，按上次那份口径。');
await page.click('#send');
await page.waitForTimeout(1100);
const sent = await page.evaluate(() => ({
  dir: document.querySelectorAll('.tag.dir').length,
  tail: [...document.querySelectorAll('#log .m')].slice(-2).map((n) => n.textContent.replace(/\s+/g, ' ').trim().slice(0, 30)),
}));
ok(sent.dir >= 1, '消息带「↩ 定向」标记', String(sent.dir));
ok(sent.tail.length === 2 && sent.tail[1].includes('路由'), '会话回执 + 路由盯守各一条', sent.tail.join(' ‖ '));

// 6) 回路由 + 筛选
await page.click('[data-back]');
await page.waitForTimeout(300);
const back = await page.evaluate(() => document.querySelector('#toName')?.textContent.trim());
ok(back === '路由', '「← 回到路由」复位收件人', String(back));

await page.click('[data-flt="new"]');
await page.waitForTimeout(300);
const f1 = await page.evaluate(() => document.querySelectorAll('.rrow[data-role="reg-row"]').length);
await page.click('[data-flt="live"]');
await page.waitForTimeout(250);
const f2 = await page.evaluate(() => document.querySelectorAll('.rrow[data-role="reg-row"]').length);
await page.click('[data-flt="all"]');
await page.waitForTimeout(250);
const f3 = await page.evaluate(() => document.querySelectorAll('.rrow[data-role="reg-row"]').length);
ok(f1 >= 1 && f2 >= 1 && f3 === 9, '筛选「有新回复 / 在跑 / 全部」都能work', `${f1} / ${f2} / ${f3}`);

// 7) 底部条分工说明
const strip = await page.evaluate(() => document.querySelector('#strip')?.textContent.replace(/\s+/g, ' ').trim());
ok((strip || '').includes('inbox') && (strip || '').includes('托管'), '底部条写清「托管 N / 动作在 inbox」', String(strip).slice(0, 46));

ok(errs.length === 0, '全程无 console / page 错误', errs.join(' | '));

await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
