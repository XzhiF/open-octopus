// cockpit-v24-a 验证：作战台 DECK（HUD + 单位注册表实时 + 完整 chat + 待你处置）
//
// 用户第八轮（2026-12-09）：「再设计吧。chat 里要完整，有注册列表，当前待回复的相关工作
// 项目，注册列表里工作状态要实时显示。有一种在游戏操作台里的感觉。」
// → 四条硬需求，逐条断言；外加"操作台"的形态约束（台体 + 下沉屏幕 + HUD + 键位条）。
//
// 断言：
//   G1 操作台形态：台体带螺丝/顶灯条、三块下沉屏幕（inset 阴影 + CRT 扫描线）、HUD 顶条、键位条
//   R1 注册列表：11 个单位，每行都有状态灯 + 实时进度条 + 计时器 + 类型徽记
//   R2 实时：等 3 秒后进度条宽度与计时器都必须变（不是静态图）
//   R3 实时：单位会自己冒出新回复（不必刷新页面）
//   C1 chat 完整：助手整段回复（多段落），不是一行摘要；有 meta 摘要行
//   C2 待回复挂在具体工作项目上：chat 内嵌「待你答复」卡（带项目号 + inbox 号 + 三个选项）
//   T1 右栏待你处置：3 张卡，类型标签（授权/阻塞/验收）+ 关联项目号 + 等待时长 + 两个动作
//   T2 选项闭环：点 chat 内选项 → 写回 chat + 该条从右栏移出
//   T3 定向回复：点左侧单位 → 引用条写明目标；发送即定向
//   K1 键位条：1-9 / ⏎ / Tab / I / N
//   K2 键盘：按 2 选中第 2 个单位
//   E1 0 console / page 错误
//   E2 1320×940 下无滚动、三屏不挤压（每屏宽 > 240）
//
// 跑：cd docs/cabin-design && node _verify-v24a.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8174;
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
const page = await browser.newPage({ viewport: { width: 1320, height: 940 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
await page.goto(`http://127.0.0.1:${PORT}/cockpit-v24-a.html`, { waitUntil: 'load' });
await page.waitForTimeout(900);

/* G1 形态 */
const form = await page.evaluate(() => {
  const cs = (s, p) => getComputedStyle(document.querySelector(s))[p];
  return {
    deckShadow: cs('.deck', 'boxShadow').length > 20,
    screens: document.querySelectorAll('.scr').length,
    insetShadow: cs('.scr', 'boxShadow').includes('inset'),
    scanlines: getComputedStyle(document.querySelector('.scr'), '::after').backgroundImage.includes('gradient'),
    hudSegs: document.querySelectorAll('.hud .seg i').length,
    keybar: document.querySelectorAll('.keys kbd').length,
  };
});
ok(form.screens === 3, '台面三块下沉屏幕', String(form.screens));
ok(form.deckShadow && form.insetShadow, '屏幕是「陷进台体」的（inset 阴影 + 台体投影）');
ok(form.scanlines, '屏幕有 CRT 扫描线');
ok(form.hudSegs >= 20, 'HUD 分段仪表（单位/在跑/负载）', String(form.hudSegs));
ok(form.keybar >= 5, '键位条给到手柄式快捷键', String(form.keybar));

/* R1 注册列表 */
const reg = await page.evaluate(() => ({
  units: document.querySelectorAll('.u').length,
  leds: document.querySelectorAll('.u .led').length,
  pbs: document.querySelectorAll('.u .pbar i').length,
  tms: document.querySelectorAll('.u [data-tm]').length,
  pcs: document.querySelectorAll('.u [data-pc]').length,
  needsMarks: document.querySelectorAll('.u.needs').length,
  groups: [...document.querySelectorAll('.ugrp span:first-child')].map((n) => n.textContent),
}));
ok(reg.units === 11, '注册列表 11 个单位', String(reg.units));
ok(reg.leds === 11 && reg.pbs === 11 && reg.tms === 11, '每行都有 状态灯 / 进度条 / 计时器', `${reg.leds}/${reg.pbs}/${reg.tms}`);
ok(reg.pcs === 11, '每行有百分比读数（实时）', String(reg.pcs));
ok(reg.needsMarks === 3, '要你处置的 3 行有红色脉冲条', String(reg.needsMarks));
ok(reg.groups.length === 4, '按状态分组', reg.groups.join(' | '));

/* R2 实时：进度与计时必须走 */
const t0 = await page.evaluate(() => ({
  w: parseFloat(document.querySelector('.pbar i').style.width),
  tm: document.querySelector('[data-tm]').textContent,
  clk: document.querySelector('#clk').textContent,
}));
await page.waitForTimeout(3200);
const t1 = await page.evaluate(() => ({
  w: parseFloat(document.querySelector('.pbar i').style.width),
  tm: document.querySelector('[data-tm]').textContent,
  clk: document.querySelector('#clk').textContent,
}));
ok(t1.w > t0.w, '进度条在涨（真的在跑）', `${t0.w}% → ${t1.w}%`);
ok(t1.tm !== t0.tm, '计时器在走', `${t0.tm} → ${t1.tm}`);
ok(t1.clk !== t0.clk, 'HUD 时钟在走', `${t0.clk} → ${t1.clk}`);

/* C1 chat 完整 */
const chat = await page.evaluate(() => {
  const bodies = [...document.querySelectorAll('#log .as .tx')].map((n) => n.textContent.trim());
  return {
    lines: document.querySelectorAll('#log .tl').length,
    asBlocks: bodies.length,
    longest: Math.max(0, ...bodies.map((b) => b.length)),
    hasNewline: bodies.some((b) => b.includes('\n')),
    metas: document.querySelectorAll('#log .ameta').length,
    tools: document.querySelectorAll('#log .tl.tool').length,
    you: document.querySelectorAll('#log .tl.me').length,
  };
});
ok(chat.asBlocks >= 5, 'chat 里有多轮完整回复', String(chat.asBlocks));
ok(chat.longest > 120 && chat.hasNewline, '回复是整段的（含多段落），不是一行摘要', `最长 ${chat.longest} 字`);
ok(chat.metas >= 5, '每轮带 ✦ meta 摘要行', String(chat.metas));
ok(chat.tools >= 2 && chat.you >= 1, '有 ▸ 工具回执行与 ❯ YOU 行', `${chat.tools}/${chat.you}`);

/* C2 chat 内嵌待你答复卡 */
const ask = await page.evaluate(() => {
  const a = [...document.querySelectorAll('#log .ask')];
  return {
    n: a.length,
    ids: a.map((x) => x.dataset.ask),
    opts: a.map((x) => x.querySelectorAll('[data-opt]').length),
    inboxRefs: a.map((x) => x.querySelector('.ib2')?.textContent.trim()),
    hasWait: a.every((x) => x.textContent.includes('已等')),
  };
});
ok(ask.n >= 2, 'chat 内嵌「待你答复」卡（挂在具体工作项目上）', ask.ids.join(','));
ok(ask.opts.every((n) => n >= 2), '每张卡给出可直接选的口径', ask.opts.join(','));
ok(ask.inboxRefs.every((x) => /#A-\d/.test(x || '')), '卡上同时给 inbox 引用号（正式处置在那边）', ask.inboxRefs.join(','));
ok(ask.hasWait, '卡上给出已等待时长');

/* T1 右栏 */
const todo = await page.evaluate(() => ({
  n: document.querySelectorAll('.tk').length,
  types: [...document.querySelectorAll('.tk .ty')].map((n) => n.textContent.trim()),
  pids: [...document.querySelectorAll('.tk .pid')].map((n) => n.textContent.trim()),
  waits: [...document.querySelectorAll('.tk .wait')].map((n) => n.textContent.replace(/\s+/g, ' ').trim()),
  acts: [...document.querySelectorAll('.tk .act button')].map((n) => n.textContent.trim()),
}));
ok(todo.n === 3, '右栏 3 件待你处置', String(todo.n));
ok(todo.types.join(',') === '授权,阻塞,验收', '类型标签覆盖 授权/阻塞/验收', todo.types.join(','));
ok(todo.pids.every((p) => /#A-\d/.test(p)), '每条都挂在 inbox 引用号上', todo.pids.join(','));
ok(todo.waits.every((w) => w.includes('已等')), '每条有等待时长', todo.waits[0]);
ok(todo.acts.some((a) => a.includes('通讯台')) && todo.acts.some((a) => a.includes('inbox')), '每条两个动作（回话 / inbox）');
await page.screenshot({ path: path.join(SHOTS, 'v24a-home.png') });

/* T2 选项闭环 */
await page.click('[data-opt="TSK-12"]');
await page.waitForTimeout(500);
const closed = await page.evaluate(() => ({
  todo: document.querySelectorAll('.tk').length,
  meLast: [...document.querySelectorAll('#log .tl.me .tx')].pop()?.textContent || '',
  lines: document.querySelectorAll('#log .tl').length,
}));
ok(closed.todo === 2, '选完口径 → 该条从右栏移出', String(closed.todo));
ok(closed.meLast.includes('TSK-12'), '你的选择写回 chat（带项目号）', closed.meLast.slice(0, 30));

/* T3 定向 */
await page.click('.u[data-u="WF-05"]');
await page.waitForTimeout(300);
const q = await page.evaluate(() => ({
  on: document.querySelector('#qbar')?.classList.contains('on'),
  t: document.querySelector('#qbT')?.textContent.trim(),
  ph: document.querySelector('#input')?.placeholder,
}));
ok(q.on && (q.t || '').includes('WF-05'), '点单位 → 引用条写明定向目标', String(q.t));
ok((q.ph || '').includes('周报'), '输入框提示改成回它', String(q.ph));
await page.fill('#input', '补一张只读 token，我这就转发给 crawl-proxy 重跑。');
await page.click('#send');
await page.waitForTimeout(700);
const sent = await page.evaluate(() => ({
  me: [...document.querySelectorAll('#log .tl.me .tx')].pop()?.textContent || '',
  tools: document.querySelectorAll('#log .tl.tool').length,
  qoff: !document.querySelector('#qbar')?.classList.contains('on'),
}));
ok(sent.me.includes('只读 token') && sent.qoff, '定向消息发出、引用条清空');
ok(sent.tools >= 3, '路由侧有转达回执行', String(sent.tools));

/* K2 键盘 */
await page.click('#log');
await page.keyboard.press('2');
await page.waitForTimeout(250);
const kb = await page.evaluate(() => document.querySelector('#qbT')?.textContent.trim());
ok((kb || '').includes('AGT-04'), '按 2 选中第 2 个单位', String(kb));

/* R3 实时新回复 */
const nu0 = await page.evaluate(() => document.querySelector('#alertNewTx').textContent);
await page.waitForTimeout(12000);
const nu1 = await page.evaluate(() => document.querySelector('#alertNewTx').textContent);
ok(nu1 !== nu0, '单位会自己冒出新回复（HUD 计数跳动）', `${nu0} → ${nu1}`);

/* E1/E2 */
const geo = await page.evaluate(() => {
  const w = (s) => Math.round(document.querySelector(s).getBoundingClientRect().width);
  return { units: w('.units'), comms: w('.comms'), todo: w('.todo'), sw: document.documentElement.scrollWidth, iw: innerWidth };
});
ok(geo.units > 240 && geo.comms > 400 && geo.todo > 220, '三屏宽度都不被挤坏', `${geo.units}/${geo.comms}/${geo.todo}`);
ok(geo.sw <= geo.iw + 1, '1320×940 下无横向滚动', `${geo.sw}/${geo.iw}`);
ok(errs.length === 0, '全程无 console / page 错误', errs.join(' | '));

await page.screenshot({ path: path.join(SHOTS, 'v24a-after.png') });
await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
