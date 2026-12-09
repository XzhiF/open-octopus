// cockpit-v23-c 验证：路由窗口（收件两段 · 不是所有回报都要拍板）
//
// 用户口径（2026-12-09 修订）：「不是所有都是待我拍板。有时候单纯就是管理多会话，
// 有一些可能是调研，我让他干活，干完了，不是拍板。有一些可能是闲聊。」
//
// 断言：
//   1) 头部两枚徽标：待你处理 / 新回复（分开计数）
//   2) 收件分两段：待你处理（授权拍板 / 阻塞处置 / 交付验收）· 新回复（交付就绪 / 完成回执 / 随口一问）
//   3) 待你处理的卡有 P 级 + 路由意见 + 引用/采纳/处置；新回复是紧凑行式卡 + 「全部看过」
//   4) 「看过✓」与「全部看过」都把回执归档、徽标递减、清空后给空态
//   5) 车道（按状态泳道）含「已完成」组，行上带收件类型标签
//   6) 引用回复：引用条带目标 → 发送后定向回复 + 回显档补审计行
//   7) 反馈接入三态可点
//   8) 0 console / page 错误
//
// 跑：cd docs/cabin-design && node _verify-v23c.mjs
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
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
await page.goto(`http://127.0.0.1:${PORT}/cockpit-v23-c.html`);
await page.waitForTimeout(900);

// 1) 两枚徽标 + 段 1
const head = await page.evaluate(() => ({
  b1: document.querySelector('#qbadge')?.textContent.trim(),
  b2: document.querySelector('#qbadge2')?.textContent.trim(),
  segs: [...document.querySelectorAll('[data-seg]')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
  kinds: [...document.querySelectorAll('.qkind')].map((n) => n.textContent.trim()),
  cards: document.querySelectorAll('.qcard').length,
  hasAdvice: !!document.querySelector('.qadvice'),
  btns: [...document.querySelectorAll('.qcard:first-of-type button')].map((b) => b.textContent.trim()),
}));
ok(head.b1 === '待你处理 3', '头部徽标「待你处理」单独计数', String(head.b1));
ok(head.b2 === '新回复 2', '头部徽标「新回复」单独计数', String(head.b2));
ok(head.segs.length === 2, '收件分两段', head.segs.join(' | '));
ok(head.cards === 3, '待你处理段 3 张卡', String(head.cards));
ok(head.kinds.join(',') === '授权拍板,阻塞处置,交付验收', '只有授权/阻塞/验收进「待你处理」', head.kinds.join(','));
ok(head.hasAdvice, '待你处理的卡带「路由意见」');
ok(head.btns.includes('引用回复') && head.btns.includes('采纳建议') && head.btns.includes('处置✓'), '卡上三动作齐全', head.btns.join('/'));
await page.screenshot({ path: path.join(SHOTS, 'v23c-needs.png') });

// 2) 段 2：新回复
await page.click('[data-seg="read"]');
await page.waitForTimeout(300);
const read = await page.evaluate(() => ({
  cards: document.querySelectorAll('.rcard').length,
  doCards: document.querySelectorAll('.qcard').length,
  types: [...document.querySelectorAll('.rcard .rt2')].map((n) => n.textContent.trim()),
  readAll: getComputedStyle(document.querySelector('#readAll')).display !== 'none',
  hasPeek: !!document.querySelector('[data-act="peek"]'),
  cnt: document.querySelector('#qcnt')?.textContent.trim(),
}));
ok(read.cards === 2 && read.doCards === 0, '新回复段是独立的一组卡', String(read.cards));
ok(read.types.includes('交付就绪') && read.types.includes('随口一问'), '干完了 / 闲聊 都落在「新回复」', read.types.join(','));
ok(read.readAll, '有「全部看过 ✓」批量动作');
ok(read.hasPeek, '交付就绪的卡有「看结论」');
ok((read.cnt || '').includes('看过即归档'), '段说明写清「看过即归档」', String(read.cnt));

// 3) 单条过目 → 全部过目 → 空态
await page.click('.rcard [data-act="read"]');
await page.waitForTimeout(350);
const one = await page.evaluate(() => ({ b2: document.querySelector('#qbadge2')?.textContent.trim(), cards: document.querySelectorAll('.rcard').length }));
ok(one.b2 === '新回复 1' && one.cards === 1, '看过一条：徽标与卡片同步递减', `${one.b2} / ${one.cards}`);

await page.click('#readAll');
await page.waitForTimeout(350);
const none = await page.evaluate(() => ({
  b2: document.querySelector('#qbadge2')?.textContent.trim(),
  empty: document.querySelector('.qempty')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
}));
ok(none.b2 === '新回复 0', '全部看过之后徽标归零', String(none.b2));
ok(none.empty.includes('新回复都看过了'), '给空态文案', none.empty.slice(0, 24));

// 4) 车道：已完成组 + 类型标签
const lanes = await page.evaluate(() => ({
  groups: [...document.querySelectorAll('.lgh .sname')].map((n) => n.textContent.trim()),
  types: [...document.querySelectorAll('.ltype')].map((n) => n.textContent.trim()),
  strip: document.querySelector('#strip')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
}));
ok(lanes.groups.includes('已完成'), '车道有「已完成」组（干完的不再算在跑）', lanes.groups.join(','));
ok(lanes.types.includes('交付就绪') && lanes.types.includes('授权拍板'), '车道行带收件类型标签', lanes.types.join(','));
ok(lanes.strip.includes('待你 3') && lanes.strip.includes('新回复 0'), '状态条同时报「待你 / 新回复」', lanes.strip.slice(-26));
await page.screenshot({ path: path.join(SHOTS, 'v23c-reads.png') });

// 5) 引用回复 + 三态
await page.click('[data-seg="do"]');
await page.waitForTimeout(200);
await page.click('.qcard [data-act="adopt"]');
await page.waitForTimeout(300);
const quoted = await page.evaluate(() => ({
  shown: document.querySelector('#qbar')?.classList.contains('show'),
  target: document.querySelector('#qbarTarget')?.textContent.trim(),
  draft: document.querySelector('#input')?.value.slice(0, 12),
}));
ok(quoted.shown && (quoted.target || '').includes('TSK-12'), '引用条挂上目标会话', String(quoted.target));
ok((quoted.draft || '').includes('同意路由意见'), '「采纳建议」把意见填成草稿', String(quoted.draft));

await page.fill('#input', '只给 staging 写权限，prod 先人工过。');
await page.click('#send');
await page.waitForTimeout(700);
const sent = await page.evaluate(() => ({
  quoteChips: document.querySelectorAll('.quote').length,
  echo: [...document.querySelectorAll('.msg.echo')].length,
  last: [...document.querySelectorAll('.msg')].slice(-1)[0]?.textContent.replace(/\s+/g, ' ').trim().slice(0, 44) ?? '',
}));
ok(sent.quoteChips >= 1, '消息带「↩ 定向回复 → TSK-12」标记');
ok(sent.echo >= 1, '回显档补一条审计行', sent.last);

const tri = [];
for (const m of ['off', 'route', 'echo']) {
  await page.click(`[data-mode="${m}"]`);
  await page.waitForTimeout(150);
  tri.push(await page.evaluate(() => document.querySelector('#tri')?.dataset.feedbackMode));
}
ok(tri.join(',') === 'off,route,echo', '反馈接入三态可点', tri.join(','));

ok(errs.length === 0, '全程无 console / page 错误', errs.join(' | '));

await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
