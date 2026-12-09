// cockpit-v23-f 验证：一条流（spine + 节点 + 就地展开 + 信号条）
//
// 用户 v23-e 反馈（2026-12-09 第七轮）：「不好，没有眼前一亮的感觉。而且上面变成了 tab，
// 没有突出整体感觉就像堆砌。」→ 病根是三个矩形并列（收件条 / chat / 车道）。
// 本脚本把「不再堆砌」写成可断言的结构约束，而不只是口头约定。
//
// 结构断言：
//   S1 窗口正体只有 3 个直接子块：头 / 一个舞台 / 状态行 —— 舞台内部没有并列矩形
//   S2 全窗只有一个滚动容器（#flow），没有第二个列表/面板
//   S3 没有 tab 语义元素，没有右栏注册列表，没有顶部收件条
//   S4 一根脊（.rail 1 个），且与事件节点水平中线对齐（±1px）
//   S5 事件不是"列表行"而是挂在脊上的节点：节点数 = 事件数
// 行为断言：
//   B1 点行就地展开（明细在原处长出，滚动位置不跳走）
//   B2 展开体内「↩ 回它」→ 引用条写明目标；发送写回同一块
//   B3 尾部「inbox #A-n ↗」只在要拍板/验收的块上
//   B4 信号条刻度 = 事件数，点刻度滚到该块且只保留一个展开
//   B5 头部计数与流内容一致（在跑 / 待你 / 新回复）
//   B6 输入框贴底、与流同宽、不遮挡最后一行
//   B7 0 console / page 错误
//
// 跑：cd docs/cabin-design && node _verify-v23f.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8176;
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
const page = await browser.newPage({ viewport: { width: 1240, height: 900 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
await page.goto(`http://127.0.0.1:${PORT}/cockpit-v23-f.html`, { waitUntil: 'load' });
await page.waitForTimeout(800);

/* ── S1..S5 结构 ── */
const st = await page.evaluate(() => {
  const cx = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return Math.round(b.x + b.width / 2); };
  const winKids = [...document.querySelector('.win').children].filter((n) => !n.classList.contains('toast')).map((n) => n.className.split(' ')[0]);
  const scrollers = [...document.querySelectorAll('.win *')].filter((n) => {
    if (n.tagName === 'TEXTAREA') return false;
    const s = getComputedStyle(n);
    return /auto|scroll/.test(s.overflowY);
  }).length;
  return {
    winKids,
    scrollers,
    rails: document.querySelectorAll('.rail').length,
    railCx: cx('.rail'), nodeCx: cx('.ev .node'),
    nodes: document.querySelectorAll('.ev .node').length,
    evs: document.querySelectorAll('.ev').length,
    tabs: document.querySelectorAll('[role="tab"],[data-tab],.tabbar').length,
    aside: document.querySelectorAll('aside,.rail-list,.tick').length,
    lamps: document.querySelectorAll('.rail .lamp').length,
    anchor: document.querySelectorAll('.sigwrap').length,
  };
});
ok(st.winKids.length === 3, '窗口正体只有 头 / 舞台 / 状态行 三块，舞台内无并列矩形', st.winKids.join(' | '));
ok(st.scrollers === 1, '全窗只有一个滚动容器（一条流）', String(st.scrollers));
ok(st.tabs === 0 && st.aside === 0, '没有 tab、没有右栏注册列表、没有顶部收件条', `tabs=${st.tabs} aside=${st.aside}`);
ok(st.rails === 1 && st.railCx !== null && Math.abs(st.railCx - st.nodeCx) <= 1, '一根脊，且与节点中线对齐', `rail ${st.railCx} / node ${st.nodeCx}`);
ok(st.nodes === st.evs && st.evs >= 11, '每个会话都是脊上的节点（非列表行）', `${st.nodes}/${st.evs}`);
ok(st.lamps >= 1, '脊上有活的光（在跑的会话让脊线流动）', String(st.lamps));
ok(st.anchor === 1, '全窗只有一处视觉锚（路由六边徽）');

/* ── B1 就地展开 ── */
const before = await page.evaluate(() => document.querySelector('#flow').scrollTop);
await page.click('.ev[data-ev="TSK-12"] [data-toggle]');
await page.waitForTimeout(350);
const exp = await page.evaluate(() => ({
  on: document.querySelectorAll('.ev.on').length,
  h: Math.round(document.querySelector('.ev.on .ev-b')?.getBoundingClientRect().height || 0),
  scroll: document.querySelector('#flow').scrollTop,
  rep: !!document.querySelector('.ev.on [data-rep]'),
  ib: document.querySelector('.ev.on [data-ib]')?.textContent.trim(),
}));
ok(exp.on === 1 && exp.h > 40, '点行就地长开明细（没有切页）', `h=${exp.h}px`);
ok(Math.abs(exp.scroll - before) < 260, '展开不把流甩走', `${before}→${exp.scroll}`);
ok(exp.rep && (exp.ib || '').includes('inbox'), '展开体有「↩ 回它」与 inbox 引用', String(exp.ib));

/* ── B2 定向回复写回同一块 ── */
await page.click('.ev.on [data-rep]');
await page.waitForTimeout(250);
const q = await page.evaluate(() => ({
  on: document.querySelector('#qbar')?.classList.contains('on'),
  t: document.querySelector('#qbT')?.textContent.trim(),
  ph: document.querySelector('#input')?.placeholder,
}));
ok(q.on && (q.t || '').includes('TSK-12'), '引用条写明定向目标', String(q.t));
ok((q.ph || '').includes('重构鉴权模块'), '输入框提示改成"直接回它"', String(q.ph));

await page.fill('#input', 'AC-3：只给只读 token，不动 prod 写权限。');
await page.click('#send');
await page.waitForTimeout(700);
const back = await page.evaluate(() => ({
  me: document.querySelectorAll('.ev.on .tl.me').length,
  tool: document.querySelectorAll('.ev.on .tl.tool').length,
  qoff: !document.querySelector('#qbar')?.classList.contains('on'),
  stillOn: document.querySelectorAll('.ev.on').length,
}));
ok(back.me === 1 && back.tool >= 2, '回复写回同一块（YOU 行 + 路由转达）', `${back.me}/${back.tool}`);
ok(back.qoff && back.stillOn === 1, '发完清引用、块仍展开在原处');
await page.screenshot({ path: path.join(SHOTS, 'v23f-expanded.png') });

/* ── B4 信号条 ── */
const sig = await page.evaluate(() => ({
  ticks: document.querySelectorAll('#sigbar .tk').length,
  needs: document.querySelectorAll('#sigbar .tk.needs').length,
  nowmark: document.querySelectorAll('#sigbar .nowmark').length,
}));
ok(sig.ticks === st.evs, '信号条刻度 = 事件数（整条流的缩影）', `${sig.ticks}/${st.evs}`);
ok(sig.needs >= 2 && sig.nowmark === 1, '要你动手的刻度带脉冲 + 有当前位置标', `${sig.needs}/${sig.nowmark}`);
await page.click('#sigbar .tk:nth-child(3)');
await page.waitForTimeout(450);
const after = await page.evaluate(() => document.querySelectorAll('.ev.on').length);
ok(after === 1, '点刻度只保留一个展开块', String(after));

/* ── B5 计数一致 ── */
const cnt = await page.evaluate(() => {
  const head = document.querySelector('#cnt')?.textContent.replace(/\s+/g, ' ').trim();
  const strip = document.querySelector('#strip')?.textContent.replace(/\s+/g, ' ').trim();
  const needs = document.querySelectorAll('.ev.needs').length;
  const live = document.querySelectorAll('.ev .tag.run').length;
  return { head, strip, needs, live };
});
ok((cnt.head || '').includes(`在跑 ${cnt.live}`) && (cnt.head || '').includes(`待你 ${cnt.needs}`),
  '头部计数 由流内容派生', String(cnt.head).slice(0, 40));
ok((cnt.strip || '').includes(`在跑 ${cnt.live}`) && (cnt.strip || '').includes(`待你 ${cnt.needs}`),
  '状态行计数与头部一致', String(cnt.strip).slice(0, 46));

/* ── B6 输入贴底 ── */
const geo = await page.evaluate(async () => {
  const f = document.querySelector('#flow');
  f.style.scrollBehavior = 'auto';
  f.scrollTop = f.scrollHeight;
  await new Promise((r) => requestAnimationFrame(r));
  const r = (s) => { const e = document.querySelector(s); const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
  const lastRow = [...document.querySelectorAll('.ev-h')].pop().getBoundingClientRect();
  return { win: r('.win'), flow: r('#flow'), cmp: r('.cmp'), strip: r('.strip'), lastRowBottom: Math.round(lastRow.bottom), atBottom: Math.abs(f.scrollTop + f.clientHeight - f.scrollHeight) < 2 };
});
ok(geo.cmp.w >= geo.flow.w - 40, '输入行与流同宽（不是独立面板）', `${geo.cmp.w}/${geo.flow.w}`);
ok(geo.atBottom && geo.lastRowBottom < geo.cmp.y, '滚到底时输入条不遮挡最后一行', `${geo.lastRowBottom} < ${geo.cmp.y}`);
ok(geo.flow.h > 600, '流占满舞台高度', `${geo.flow.h}px`);

ok(errs.length === 0, '全程无 console / page 错误', errs.join(' | '));

await page.screenshot({ path: path.join(SHOTS, 'v23f-home.png') });
await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
