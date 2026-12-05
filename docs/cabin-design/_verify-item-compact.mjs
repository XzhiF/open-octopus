// cockpit-v22-item-compact 验证：计划模式（prompt 识别「每完成一步 compact」· design/38）
//
// 覆盖面：
//   1) 启动无 console 错误
//   2) prompt 识别：含 compact + 逐项语义 → 拆步骤计划；普通指令不触发
//   3) 计划全程：步骤计划卡 / 输入框上方计划条（随步骤翻状态 / 可收缩展开，收起显示当前·下一个·进度）/
//      ◆ 检查点行 / ⛁ 压缩行（token 对比）/ ⟳ 自动续跑签 / 收尾汇总
//   4) 计划跑着时人再输入 → 进排队条（与计划条同屏、颜色区分）→ 收口后自动送达
//   5) 事项窗不再有逐项压缩开关（触发只认 prompt）
//
// 跑：cd docs/cabin-design && node _verify-item-compact.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8172;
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
const open = async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  await page.goto(`http://127.0.0.1:${PORT}/cockpit-v22-item-compact.html`);
  await page.waitForTimeout(1800);
  return { page, errs };
};
const typeSend = async (page, text) => {
  await page.fill('#cmdInput', text);
  await page.press('#cmdInput', 'Enter');
};

// ── 1) 启动 ──
{
  const { page, errs } = await open();
  ok(errs.length === 0, '启动无 console 错误', errs.join(' | '));
  // 2026-12-05 用户：生产代码没有输入框上方的「当前行」块（con-cur），原型不得再有
  const noCur = await page.evaluate(() => ({
    block: !!document.querySelector('.con-cur'),
    line: !!document.querySelector('#curLine'),
    // 最后一条消息应直接落在转录里，而不是被「当前行」块截走
    last: (document.querySelector('#conLog')?.textContent || '').includes('AC-3 那条红'),
  }));
  ok(!noCur.block && !noCur.line, '没有生产代码中不存在的「当前行」块', JSON.stringify(noCur));
  ok(noCur.last, '最后一条消息留在转录区（不再被当前行块截走）');
  // 2026-12-05 用户：转录摘要行必须逐字对齐生产 TuiTranscript 的 TuiMeta（12.5px / pop 色板）
  const meta = await page.evaluate(() => {
    const el = document.querySelector('.tmeta')
    const pick = (sel) => {
      const n = el?.querySelector(sel)
      if (!n) return null
      const s = getComputedStyle(n)
      return { text: n.textContent.trim(), color: s.color, size: s.fontSize, weight: s.fontWeight }
    }
    const s = el ? getComputedStyle(el) : null
    const mark = document.querySelector('.tline.xy .mark')
    const you = document.querySelector('.tline.me .p')
    return {
      row: s ? { size: s.fontSize, lineHeight: s.lineHeight, color: s.color, gap: s.columnGap } : null,
      who: pick('.who'), status: pick('.st'), dur: pick('.dur'), steps: pick('.steps'),
      tools: pick('.tools'), thinks: pick('.thinks'), toks: pick('.toks'), cost: pick('.cost'),
      time: pick('.tm'),
      mark: mark ? { text: mark.textContent, color: getComputedStyle(mark).color } : null,
      you: you?.textContent ?? null,
    }
  })
  ok(meta.row?.size === '12.5px' && meta.row?.color === 'rgb(150, 152, 163)' && meta.row?.gap === '6px',
    '摘要行 = 生产 TuiMeta 基准（12.5px · pop-dim · 6px gap）', JSON.stringify(meta.row))
  ok(meta.who?.text.includes('汐音') && meta.who?.color === 'rgb(201, 191, 255)', '行头 ✦ 汐音（#C9BFFF）', meta.who?.text)
  ok(meta.status?.text === '已完成' && meta.status?.color === 'rgb(126, 231, 135)' && meta.status?.weight === '600',
    '状态 已完成（pop-green 600）', JSON.stringify(meta.status))
  ok(meta.dur?.color === 'rgb(255, 133, 92)' && meta.steps?.weight === '600' && meta.steps?.color === 'rgba(245, 245, 242, 0.85)',
    '耗时 pink · N 步 ink/85% 600', `${meta.dur?.color} / ${meta.steps?.color}`)
  ok(meta.tools?.color === 'rgb(79, 209, 217)' && meta.thinks?.color === 'rgb(210, 168, 255)'
    && meta.toks?.color === 'rgb(126, 231, 135)' && meta.cost?.color === 'rgb(255, 200, 87)',
    '工具 cyan · 思考 purple · tok green · 费用 amber', [meta.tools?.color, meta.thinks?.color, meta.toks?.color, meta.cost?.color].join(' '))
  ok(meta.time?.size === '8.5px' && meta.time?.color === 'rgba(141, 134, 184, 0.62)', '行尾时间 8.5px（.ck12-msgacts 同款）', JSON.stringify(meta.time))
  ok(meta.mark?.text === '✳' && meta.mark?.color === 'rgba(255, 133, 92, 0.85)', '助手正文段首 ✳（pop-pink/85 11px）', JSON.stringify(meta.mark))
  ok(meta.you === '❯ YOU', '用户行行头 ❯ YOU（生产 cockpit 同款）', String(meta.you));
  await page.close();
}

// ── 2) 意图识别口径 ──
{
  const { page } = await open();
  const r = await page.evaluate(() => ({
    a: compactPlanIntent('这 3 个任务每完成一个 compact 一次'),
    b: compactPlanIntent('帮我 compact 一下上下文'),        // 无逐项语义 → 不触发
    c: compactPlanIntent('按顺序把这些都做了'),              // 无 compact → 不触发
    d: compactPlanIntent('逐 phase 开发，每个阶段完成后压缩一次'),
    steps: parseCompactPlan('帮我按顺序完成 3 个任务：1. 登录页超时优化 2. 舱籍列表时间列加宽 3. 归档报告附录排序').map(s => s.title),
  }));
  ok(r.a && r.d, '含 compact + 逐项语义 → 触发');
  ok(!r.b && !r.c, '只说 compact / 只说按顺序 → 不触发');
  ok(r.steps.length === 3 && r.steps[0] === '登录页超时优化', '编号任务解析成步骤', r.steps.join(' / '));
  await page.close();
}

// ── 3) 计划全程 + 排队共存 ──
{
  const { page, errs } = await open();
  const tokBefore = await page.evaluate(() => state.tokens);
  await typeSend(page, '帮我按顺序完成 3 个任务：1. 登录页超时优化 2. 舱籍列表时间列加宽 3. 归档报告附录排序。每完成一个任务 compact 一次。');
  // 计划条出现（ack 800 + 拆卡 1800）
  await page.waitForTimeout(3200);
  const strip0 = await page.evaluate(() => ({
    hidden: document.querySelector('#conPlan').hidden,
    steps: document.querySelectorAll('#conPlan .ckp-row').length,
    cps: document.querySelectorAll('#conPlan .ck').length,
    run: document.querySelectorAll('#conPlan .st.run').length,
    head: document.querySelector('#conPlan .ckp-h span')?.textContent || '',
  }));
  ok(!strip0.hidden && strip0.steps === 3 && strip0.cps === 3 && strip0.run === 1, '输入框上方常驻完整计划框（3 行步骤 · 每行 ◆ 完成后压缩 · S1 进行中）', JSON.stringify(strip0));
  ok(strip0.head.includes('✦ 步骤计划') && strip0.head.includes('每步收轮后 ⛁ 压缩一次'), '计划框标题与收口卡同款', strip0.head);
  // 2026-12-05 用户反馈：整框圆角矩形（四边都有边框，不用切角），顶部有进度条
  const planBox = await page.evaluate(() => {
    const el = document.querySelector('#conPlan');
    const cs = getComputedStyle(el);
    const bar = document.querySelector('#conPlan .pl-track i');
    return {
      border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
      radius: cs.borderTopLeftRadius,
      clip: cs.clipPath,
      barW: bar ? parseFloat(getComputedStyle(bar).width) : 0,
      beforeInput: !!(el.compareDocumentPosition(document.querySelector('#conIn')) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  ok(planBox.border.every(w => parseFloat(w) > 0), '计划卡四边都有边框（无缺失）', planBox.border.join('/'));
  ok(parseFloat(planBox.radius) >= 10, '计划卡是圆角矩形', planBox.radius);
  ok(planBox.clip === 'none', '计划卡不再用切角（clip-path:none）', planBox.clip);
  ok(planBox.barW > 0, '计划卡顶部进度条可见', String(planBox.barW));
  ok(planBox.beforeInput, '计划卡在输入框上方（composer 内、#conIn 之前）');  // 计划卡片本身也改成整框圆角矩形
  // 2026-12-05 用户：计划框可收缩 / 展开；收起时只留一行，展示「当前 · 下一个 · 进度 1/N」
  await page.click('#conPlan [data-plan-fold]');
  await page.waitForTimeout(250);
  const folded = await page.evaluate(() => {
    const el = document.querySelector('#conPlan');
    const head = el.querySelector('.ckp-h');
    return {
      folded: el.classList.contains('folded'),
      rows: el.querySelectorAll('.ckp-row').length,
      cur: el.querySelector('.pl-cur')?.textContent || '',
      nx: el.querySelector('.pl-nx')?.textContent || '',
      pg: el.querySelector('.pg')?.textContent || '',
      track: !!el.querySelector('.pl-track'),
      aria: el.querySelector('[data-plan-fold]')?.getAttribute('aria-expanded'),
      foldLast: head?.lastElementChild?.hasAttribute('data-plan-fold'),
      closeBtn: !!el.querySelector('[data-plan-close]'),
    };
  });
  ok(folded.folded && folded.rows === 0 && folded.track, '计划框可收缩（收起后步骤行隐藏、进度条保留）', JSON.stringify({folded:folded.folded,rows:folded.rows}));
  ok(folded.foldLast === true, '折叠/展开钮在标题行最右侧', String(folded.foldLast));
  ok(folded.closeBtn === false, '计划卡没有用户侧关闭按钮', String(folded.closeBtn));
  ok(folded.cur.includes('S1') && folded.cur.includes('登录页超时优化') && folded.cur.includes('进行中'), '收起态展示当前步骤 + 状态', folded.cur);
  ok(folded.nx.includes('S2') && folded.nx.includes('舱籍列表时间列加宽'), '收起态展示下一个步骤', folded.nx);
  ok(/^1\/3$/.test(folded.pg) && folded.aria === 'false', '收起态展示进度 1/3', `${folded.pg} / aria=${folded.aria}`);
  await page.click('#conPlan [data-plan-fold]');
  await page.waitForTimeout(250);
  const unfolded = await page.evaluate(() => ({
    folded: document.querySelector('#conPlan').classList.contains('folded'),
    rows: document.querySelectorAll('#conPlan .ckp-row').length,
    aria: document.querySelector('#conPlan [data-plan-fold]')?.getAttribute('aria-expanded'),
  }));
  ok(!unfolded.folded && unfolded.rows === 3 && unfolded.aria === 'true', '再次点击展开（步骤行全部回来）', JSON.stringify(unfolded));
  // 计划跑着 → 人再输入一条 → 排队条出现（与计划条同屏）
  await page.waitForTimeout(1500);
  await typeSend(page, '顺便：待会儿帮我看一眼网关日志');
  await page.waitForTimeout(400);
  const both = await page.evaluate(() => ({
    plan: !document.querySelector('#conPlan').hidden,
    queue: !document.querySelector('#conQueue').hidden,
    qText: document.querySelector('#conQueue').textContent,
    queued: state.msgQueue.length,
  }));
  ok(both.plan && both.queue && both.queued === 1, '计划条 + 排队条同屏共存', both.qText.trim().slice(0, 40));
  const qBox = await page.evaluate(() => {
    const el = document.querySelector('#conQueue');
    const cs = getComputedStyle(el);
    return {
      border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
      radius: cs.borderTopLeftRadius,
      items: el.querySelectorAll('.cq-item').length,
      hint: el.textContent.includes('计划进行中'),
      beforeInput: !!(el.compareDocumentPosition(document.querySelector('#conIn')) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  ok(qBox.border.every(w => parseFloat(w) > 0), '排队卡四边都有边框（无缺失）', qBox.border.join('/'));
  ok(parseFloat(qBox.radius) >= 10, '排队卡是圆角矩形', qBox.radius);
  ok(qBox.items === 1 && qBox.hint && qBox.beforeInput, '排队 prompt 逐条成 pill · 标「计划进行中」· 同在输入框上方', JSON.stringify(qBox));
  const duringPlanMsgs = await page.evaluate(() => threadOf('main').filter(m => m.who === 'plan').length);
  ok(duringPlanMsgs === 0, '计划开始时转录里不展示计划卡（进度只看输入框上方）', String(duringPlanMsgs));
  await page.screenshot({ path: path.join(SHOTS, 'item-compact-plan-running.png') });
  // 等全程跑完：3 步 × ~5.6s + 压缩间隔 ≈ 19s，再等排队送达
  await page.waitForTimeout(24000);
  const r = await page.evaluate(() => {
    const th = threadOf('main');
    const log = document.querySelector('#conLog');
    return {
      planMsgs: th.filter(m => m.who === 'plan').length,
      planRows: log.querySelectorAll('.ckp-row').length,
      ckpt: th.filter(m => m.who === 'ckpt').length,
      cmpct: th.filter(m => m.who === 'cmpct').length,
      cont: th.filter(m => m.who === 'you' && m.via === 'auto-continue').length,
      contChips: log.querySelectorAll('.tvia.ac').length,
      compacts: (state.ckPlan || {}).compacts || 0,
      tokens: state.tokens,
      queueLeft: state.msgQueue.length,
      flushed: th.some(m => m.who === 'you' && m.text.includes('网关日志')),
      acked: th.some(m => m.who === 'xy' && m.text.includes('排队的那条')),
      running: (state.ckPlan || {}).running,
      planStillVisible: !document.querySelector('#conPlan').hidden,
      planDoneLab: document.querySelector('#conPlan .pl-run')?.textContent || '',
      planBar: document.querySelector('#conPlan .pl-track i')?.style.width || '',
      planLast: th.length > 0 && th[th.length - 1].who === 'plan',
      planAfterLastCompact: th.findIndex(m => m.who === 'plan') > th.map((m, i) => (m.who === 'cmpct' ? i : -1)).filter(i => i >= 0).pop(),
      planAllDone: [...log.querySelectorAll('.ckplan .ckp-row .st')].every(el => (el.textContent || '').includes('✓ 完成')),
      cmpctLine: [...log.querySelectorAll('.tline.xy')].map(el => el.textContent || '').find(t => t.includes('上下文已压缩')) || '',
      cmpctBar: !!log.querySelector('.cmpct-bar'),
    };
  });
  ok(r.planMsgs === 1 && r.planRows === 3, '转录步骤计划卡（1 卡 3 步）');
  ok(r.ckpt === 3, '◆ 检查点行 ×3', String(r.ckpt));
  ok(r.cmpct === 2, '⛁ 压缩行 ×2（3 步只压中间 2 次）', String(r.cmpct));
  // 2026-12-05 用户：压缩回执按生产真实文案与 TuiMessage 形状（不再有旧 TUI 的进度条/标签）
  ok(r.cmpctLine.includes('上下文已压缩：') && r.cmpctLine.includes('→') && r.cmpctLine.includes('tokens') && !r.cmpctBar,
    '压缩回执 = 生产真实文案（上下文已压缩：A → B tokens）', r.cmpctLine.trim());
  ok(r.cont === 2 && r.contChips === 2, '⟳ 自动续跑轮 ×2', `${r.cont}/${r.contChips}`);
  ok(r.cmpct === 2 && r.tokens < tokBefore, '计次 + 上下文遥测回落', `${tokBefore} → ${r.tokens}`);
  ok(!r.running, '计划收口（running=false）');
  ok(!r.planStillVisible, '收口后输入框上方的常驻计划卡消失', String(r.planStillVisible));
  ok(r.planLast && r.planAllDone && r.planAfterLastCompact, '转录末尾补一条完整计划卡（三步全 ✓，位于最后一条压缩回执之后）', JSON.stringify({last:r.planLast, allDone:r.planAllDone, afterCompact:r.planAfterLastCompact}));
  const cardBox = await page.evaluate(() => {
    const el = document.querySelector('.ckplan');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { radius: cs.borderTopLeftRadius, clip: cs.clipPath };
  });
  ok(!!cardBox && parseFloat(cardBox.radius) >= 10 && cardBox.clip === 'none', '收口卡同为圆角矩形（不用切角）', cardBox ? `${cardBox.radius}/${cardBox.clip}` : 'missing');
  ok(r.queueLeft === 0 && r.flushed && r.acked, '排队指令收口后自动送达并回执');
  await page.screenshot({ path: path.join(SHOTS, 'item-compact-plan.png') });
  ok(errs.length === 0, '全程无 console 错误', errs.join(' | '));
  await page.close();
}

// ── 4) 事项窗无逐项压缩开关（触发只认 prompt） ──
{
  const { page, errs } = await open();
  await page.evaluate(() => toggleItemsWin(true));
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => ({
    tog: !!document.querySelector('[data-ictog]'),
    txt: document.querySelector('#itemsWin').textContent.includes('逐项压缩'),
  }));
  ok(!r.tog && !r.txt, '事项窗里没有逐项压缩开关/签');
  // 事项投递走旧路径（无检查点）
  await page.evaluate(() => { toggleItemPick('it12'); });
  await page.click('[data-isend]');
  await page.waitForTimeout(5200);
  const r2 = await page.evaluate(() => {
    const th = threadOf('main');
    return { ckpt: th.filter(m => m.who === 'ckpt').length, plan: th.filter(m => m.who === 'plan').length, receipt: th.filter(m => m.who === 'receipt').length };
  });
  ok(r2.ckpt === 0 && r2.plan === 0 && r2.receipt === 1, '事项投递 = 旧路径（回执照出，无计划/检查点）');
  ok(errs.length === 0, '无 console 错误', errs.join(' | '));
  await page.close();
}

// ── 5) 终止 / 取消计划（2026-12-05 用户决策：没有用户侧关闭钮） ──
{
  const { page, errs } = await open();
  await typeSend(page, '帮我按顺序完成 3 个任务：1. 登录页超时优化 2. 舱籍列表时间列加宽 3. 归档报告附录排序。每完成一个任务 compact 一次。');
  await page.waitForTimeout(3200);
  const stop = await page.evaluate(() => ({ visible: !document.querySelector('#btnStop').hidden }));
  ok(stop.visible, '计划跑着时输入框右侧停止钮可见');
  const closeCount = await page.evaluate(() => document.querySelectorAll('#conPlan [data-plan-close]').length);
  ok(closeCount === 0, '计划卡没有用户侧关闭按钮');
  await page.click('#btnStop');
  await page.waitForTimeout(400);
  const halted = await page.evaluate(() => ({
    halted: !!state.ckPlan?.halted, running: !!state.ckPlan?.running,
    pill: document.querySelector('#conPlan .pl-run')?.textContent || '',
    sys: [...document.querySelectorAll('#conLog .tline.sys')].some(e => e.textContent.includes('本轮已停止')),
    active: [...document.querySelectorAll('#conPlan .ckp-row')].some(r => r.textContent.includes('已停止')),
  }));
  ok(halted.halted && !halted.running && halted.pill.includes('已停止') && halted.sys && halted.active,
    '停止钮先终止本轮：计划停在当前步骤、不自动续跑', JSON.stringify(halted));
  await page.waitForTimeout(3200);
  const noMore = await page.evaluate(() => threadOf('main').filter(m => m.who === 'ckpt').length);
  ok(noMore === 0, '停止后不再产生检查点 / 续跑（定时器已停）', String(noMore));
  await typeSend(page, '取消这个多任务');
  await page.waitForTimeout(1500);
  const cancelled = await page.evaluate(() => ({
    plan: state.ckPlan,
    hidden: document.querySelector('#conPlan').hidden,
    stopHidden: document.querySelector('#btnStop').hidden,
    bgLive: bgLiveCount(),
    reply: [...document.querySelectorAll('#conLog .tline')].some(e => e.textContent.includes('取消了')),
    sys: document.querySelector('#conLog').textContent.includes('多任务计划已取消'),
  }));
  ok(cancelled.plan === null && cancelled.hidden,
    'Agent 取消后计划卡从输入框上方消失', JSON.stringify({ hidden: cancelled.hidden, plan: cancelled.plan }));
  ok(cancelled.stopHidden === (cancelled.bgLive === 0), '停止钮只随后台作业显示（计划已不在）', `hidden=${cancelled.stopHidden} bg=${cancelled.bgLive}`);
  ok(cancelled.reply && cancelled.sys, '取消由 Agent 回话并留系统行（不是用户关窗）', `reply=${cancelled.reply} sys=${cancelled.sys}`);
  ok(errs.length === 0, '取消流程无 console 错误', errs.join(' | '));
  await page.close();
}

await browser.close();
server.close();
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);