// 船员动态 = 汐音 v22 同流程：绿幕动作 mp4 → 抠像 → 归一化 alpha WebM（768×1152）。
// 归一化目标与 _motion-v22.mjs 完全一致：人物高 1040 / 脚底 1105 / 躯干中轴 384。
// 出场/离开 clip 含走位：裁切框用全片并集，但对齐统计只取站定段
// （enter=末 1.2s，exit=首 1.2s），否则走位中位数会把站定位置推离中线。
//
// 依赖 ffmpeg（含 libvpx-vp9 / colorkey / despill）。
// 复跑：cd docs/cabin-design && node _motion-crew.mjs [out名|pose]
// 产物：crew/motion/<name>-<pose>.webm + thumbs/<同名>.png
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, 'crew', 'motion');
const THUMB_DIR = path.join(OUT_DIR, 'thumbs');

// src 相对仓库根；VideoGen 落盘后按实际文件名核对
// key：VideoGen 出的绿幕是中绿（实测 0x60B173 / 0x539c66），不是纯绿，
//      v22 的 0.22+despill 会把薄荷发色洗白、把紫发啃成半透明（qa/*-compare.png）。
//      12 支统一 0.10/0.05 无 despill，实测保色且边缘干净。
//      紫苑/汐音（紫/青系，G 不主导）加 despill 洗绿残边；青柠（薄荷发色 G 主导）禁 despill。
//      例外：紫苑 typing 的全息键盘半透明翼混了绿底，despill mix=0.8 洗成中性白。
//      例外：2026-12-11 批紫苑源普遍带脚底投影，整帧 sim 提至 0.16/0.08 洗掉暗绿阴影（紫发核心色距≈0.26，smile 实测不啃发）。
//      教训：绿幕道具必须显式偏蓝色相（青柠 working v1-v3 的"全息/青色"面板都被模型画成绿青、与绿幕同色相，任何 sim/chromakey 都救不回；v4 写死 #0060FF 纯蓝后完整存活）。typing 键盘能活是因为其青色 B≫G。
//      教训：补汐音动作时参考图必须取 v22 成片全身帧（crew-sources/refs/ref-xiyin-v22-idle-frame.png，由 07-idle.webm 铺绿底得到）。用 crew/xiyin-idle.png 半身像会让模型自行重设下半身为白泳装、黑色腿甲与手套消失，与在用 13 支不同源（首批 cheer/bow/wave 4 支已废，见 proposals/）。
const CLIPS = [
  { out: 'qingning-typing.webm',   src: '../crew-sources/mp4/motion-qingning-typing_1796897774.mp4',   pose: 'typing', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-thinking.webm', src: '../crew-sources/mp4/motion-qingning-thinking_1796897775.mp4', pose: 'thinking', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-cheer.webm',    src: '../crew-sources/mp4/motion-qingning-cheer-v3_1796899831.mp4',    pose: 'cheer', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-idle.webm',      src: '../crew-sources/mp4/motion-qingning-idle_1796955536.mp4',      pose: 'idle', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-smile.webm',     src: '../crew-sources/mp4/motion-qingning-smile_1796955538.mp4',     pose: 'smile', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-wink.webm',      src: '../crew-sources/mp4/motion-qingning-wink_1796955539.mp4',      pose: 'wink', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-command.webm',   src: '../crew-sources/mp4/motion-qingning-command_1796955540.mp4',   pose: 'command', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-alert.webm',     src: '../crew-sources/mp4/motion-qingning-alert_1796955541.mp4',     pose: 'alert', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-concerned.webm', src: '../crew-sources/mp4/motion-qingning-concerned_1796955543.mp4', pose: 'concerned', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-ready.webm',     src: '../crew-sources/mp4/motion-qingning-ready_1796955634.mp4',     pose: 'ready', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-working.webm',   src: '../crew-sources/mp4/motion-qingning-working-v4_1796958924.mp4',   pose: 'working', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-bow.webm',       src: '../crew-sources/mp4/motion-qingning-bow_1796955727.mp4',       pose: 'bow', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-wave.webm',      src: '../crew-sources/mp4/motion-qingning-wave_1796955697.mp4',      pose: 'wave', key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'ziyuan-typing.webm',     src: '../crew-sources/mp4/motion-ziyuan-typing_1796897778.mp4',     pose: 'typing', key: { sim: 0.10, blend: 0.05, despill: true, mix: 0.8 } },
  { out: 'ziyuan-thinking.webm',   src: '../crew-sources/mp4/motion-ziyuan-thinking_1796897779.mp4',   pose: 'thinking' },
  { out: 'ziyuan-cheer.webm',      src: '../crew-sources/mp4/motion-ziyuan-cheer_1796897780.mp4',      pose: 'cheer' },
  { out: 'ziyuan-smile.webm',      src: '../crew-sources/mp4/motion-ziyuan-smile_1796956732.mp4',      pose: 'smile', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-command.webm',    src: '../crew-sources/mp4/motion-ziyuan-command_1796956734.mp4',    pose: 'command', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-wink.webm',       src: '../crew-sources/mp4/motion-ziyuan-wink_1796956733.mp4',       pose: 'wink', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-idle.webm',       src: '../crew-sources/mp4/motion-ziyuan-idle_1796956731.mp4',       pose: 'idle', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-alert.webm',      src: '../crew-sources/mp4/motion-ziyuan-alert_1796956735.mp4',      pose: 'alert', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-concerned.webm',  src: '../crew-sources/mp4/motion-ziyuan-concerned_1796956812.mp4',  pose: 'concerned', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-working.webm',    src: '../crew-sources/mp4/motion-ziyuan-working_1796957357.mp4',    pose: 'working', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-ready.webm',      src: '../crew-sources/mp4/motion-ziyuan-ready_1796957294.mp4',      pose: 'ready', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-wave.webm',       src: '../crew-sources/mp4/motion-ziyuan-wave_1796957405.mp4',       pose: 'wave', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'ziyuan-bow.webm',        src: '../crew-sources/mp4/motion-ziyuan-bow_1796957459.mp4',        pose: 'bow', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'xiyin-cheer.webm',       src: '../crew-sources/mp4/motion-xiyin-cheer-s3_1796982616.mp4',    pose: 'cheer' },
  { out: 'xiyin-wave.webm',        src: '../crew-sources/mp4/motion-xiyin-wave-s2_1796982212.mp4',     pose: 'wave' },
  { out: 'xiyin-bow.webm',         src: '../crew-sources/mp4/motion-xiyin-bow-s2_1796982213.mp4',      pose: 'bow', key: { sim: 0.16, blend: 0.08, despill: true, mix: 0.6 } },
  { out: 'xiyin-enter.webm',       src: '../crew-sources/mp4/motion-xiyin-enter_1796898306.mp4',       pose: 'enter', win: [3.8, 5] },
  { out: 'xiyin-exit.webm',        src: '../crew-sources/mp4/motion-xiyin-exit_1796898307.mp4',        pose: 'exit',  win: [0, 1.2] },
  { out: 'qingning-enter.webm',    src: '../crew-sources/mp4/motion-qingning-enter_1796898309.mp4',    pose: 'enter', win: [3.8, 5], key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'qingning-exit.webm',     src: '../crew-sources/mp4/motion-qingning-exit_1796898310.mp4',     pose: 'exit',  win: [0, 1.2], key: { sim: 0.10, blend: 0.05, despill: false } },
  { out: 'ziyuan-enter.webm',      src: '../crew-sources/mp4/motion-ziyuan-enter_1796898312.mp4',      pose: 'enter', win: [3.8, 5] },
  { out: 'ziyuan-exit.webm',       src: '../crew-sources/mp4/motion-ziyuan-exit_1796898313.mp4',       pose: 'exit',  win: [0, 1.2] },
];

/**
 * 2026-12-11：本管线直接出 640×960@24fps（原来是 768×1152@30fps CRF24，
 * 再走 `_shrink-crew.mjs` 二次压缩）。
 *
 * 为什么不二次压缩了：ffmpeg 这个版本的 libvpx-vp9 **编码器端留不住 alpha** ——
 * 拿一支已经带 alpha 的 768 webm 原样重编码（连 scale 都不做），输出 alpha 直接变
 * 全 255（实测 alphaextract 78% → 0%）。`-pix_fmt yuva420p` / `-auto-alt-ref 0` /
 * `-b:v 0` / `-row-mt` / 去 CRF 全试过，一律 0%。而本脚本「mp4 → webm」这一趟
 * 是**从无 alpha 素材生成 alpha**（colorkey 造出来的），所以不受影响。
 *
 * 结论：alpha 只能在这一趟里生成，那就把输出尺寸/帧率直接定成终态。
 * 三常量按 640/768 = 0.8333 同比缩放，人物比例与 768 版完全一致；
 * Web 侧只依赖 2:3 比例（aspect-ratio: 2 / 3 + object-fit: fill），不认像素。
 */
const OW = 640, OH = 960;
const TARGET_H = 866;      // 1040 × 0.8333
const TARGET_BOTTOM = 921; // 1105 × 0.8333
const TARGET_X = 320;      // 384 × 0.8333
const FPS = 24;
const CRF = '33';
const ALPHA_THR = 64;
const SW = 720, SH = 1280;

const ff = (args, opts = {}) => execFileSync('ffmpeg', ['-v', 'error', ...args], { maxBuffer: 1 << 29, ...opts });
const alphaGray = (input, pre = []) =>
  ff(['-i', input, '-vf', [...pre, 'alphaextract', 'format=gray'].join(','), '-f', 'rawvideo', '-']);
const decodeAlpha = file =>
  ff(['-c:v', 'libvpx-vp9', '-i', file, '-vf', 'alphaextract,format=gray', '-f', 'rawvideo', '-']);

function frameStats(buf, w, h, frames, thr = ALPHA_THR) {
  const fsz = w * h, n = Math.min(frames, Math.floor(buf.length / fsz));
  const rows = [];
  let ux0 = w, uy0 = h, ux1 = -1, uy1 = -1;
  for (let f = 0; f < n; f++) {
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      const o = f * fsz + y * w;
      for (let x = 0; x < w; x++) {
        if (buf[o + x] > thr) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) continue;
    if (minX < ux0) ux0 = minX; if (minY < uy0) uy0 = minY;
    if (maxX > ux1) ux1 = maxX; if (maxY > uy1) uy1 = maxY;
    const bh = maxY - minY + 1;
    const y0 = Math.round(minY + bh * 0.35), y1 = Math.round(minY + bh * 0.60);
    let sum = 0, cnt = 0;
    for (let y = y0; y <= y1; y++) {
      const o = f * fsz + y * w;
      for (let x = minX; x <= maxX; x++) if (buf[o + x] > thr) { sum += x; cnt++; }
    }
    rows.push({ h: bh, bottom: maxY + 1, torsoX: cnt ? sum / cnt : (minX + maxX) / 2 });
  }
  if (!rows.length) return null;
  const med = a => { a.sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  return {
    h: med(rows.map(r => r.h)), bottom: med(rows.map(r => r.bottom)), torsoX: med(rows.map(r => r.torsoX)),
    ux: ux0, uy: uy0, uw: ux1 - ux0 + 1, uh: uy1 - uy0 + 1,
  };
}

const even = v => Math.max(2, Math.round(v / 2) * 2);

function keyColor(mp4) {
  const rgb = ff(['-i', mp4, '-vf', 'crop=2:2:4:4,scale=1:1:flags=area,format=rgb24', '-vframes', '1', '-f', 'rawvideo', '-']);
  return '0x' + rgb.toString('hex');
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(THUMB_DIR, { recursive: true });

const only = process.argv.slice(2);
for (const clip of CLIPS) {
  if (only.length && !only.includes(clip.out.replace(/\.webm$/, '')) && !only.includes(clip.pose)) continue;
  const src = path.resolve(__dirname, '..', '..', clip.src);
  if (!fs.existsSync(src)) { console.log(`SKIP ${clip.out}: 缺 ${src}`); continue; }

  const color = keyColor(src);
  const ks = clip.key || { sim: 0.10, blend: 0.05, despill: true, mix: 0.6 };
  const key = [`colorkey=${color}:${ks.sim}:${ks.blend}`];
  if (ks.despill) key.push(`despill=type=green:mix=${ks.mix ?? 0.5}`);
  const full = frameStats(alphaGray(src, [...key, 'fps=6']), SW, SH, 30);
  if (!full) { console.log(`SKIP ${clip.out}: 抠像后全透明`); continue; }

  // 走位 clip：身高/脚底/中轴只统计站定段；裁切框仍用全片并集
  let align = full;
  if (clip.win) {
    const [a, b] = clip.win;
    const w = frameStats(alphaGray(src, [...key, `trim=start=${a}:end=${b}`, 'setpts=PTS-STARTPTS', 'fps=6']), SW, SH, 30);
    if (w) align = { ...full, h: w.h, bottom: w.bottom, torsoX: w.torsoX };
    else console.log(`WARN ${clip.out}: 站定段全透明，退回全片统计`);
  }

  const M = 12;
  const cx = even(Math.max(0, full.ux - M)), cy = even(Math.max(0, full.uy - M));
  const cw = even(Math.min(SW - cx, full.uw + M * 2)), ch = even(Math.min(SH - cy, full.uh + M * 2));
  let k = TARGET_H / align.h;
  k = Math.min(k, (OW - 2) / cw, (OH - 2) / ch);
  const sw = even(cw * k), sh = even(ch * k);
  const kx = sw / cw, ky = sh / ch;
  const offX = Math.round(TARGET_X - (align.torsoX - cx) * kx);
  const offY = Math.round(TARGET_BOTTOM - (align.bottom - cy) * ky);
  if (offX < 0 || offY < 0 || offX + sw > OW || offY + sh > OH) {
    console.log(`WARN ${clip.out}: 归一化后越界 offX=${offX} offY=${offY} ${sw}x${sh}`);
  }

  const out = path.join(OUT_DIR, clip.out);
  ff([
    '-i', src, '-an',
    '-vf', [
      ...key,
      `crop=${cw}:${ch}:${cx}:${cy}`,
      `scale=${sw}:${sh}:flags=lanczos`,
      `pad=${OW}:${OH}:${offX}:${offY}:color=0x00000000`,
      'format=yuva420p',
      `fps=${FPS}`,
    ].join(','),
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0',
    '-crf', CRF, '-b:v', '0', '-row-mt', '1', '-cpu-used', '4', '-g', String(FPS * 2),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    out, '-y',
  ]);

  const thumb = path.join(THUMB_DIR, clip.out.replace(/\.webm$/, '.png'));
  ff(['-c:v', 'libvpx-vp9', '-ss', '1.2', '-i', out, '-vf', 'scale=320:480:flags=lanczos', '-vframes', '1', thumb, '-y']);

  const chk = frameStats(decodeAlpha(out), OW, OH, 150);
  const size = (fs.statSync(out).size / 1048576).toFixed(2);
  console.log(`OK  ${clip.out}  key=${color}  ${sw}x${sh}@${offX},${offY}  ${size}MB` +
    (chk ? `  median h=${chk.h} bottom=${chk.bottom} torso=${chk.torsoX.toFixed(1)}` : '  (alpha 校验未取到)'));
}

console.log(`\n目标：人物高 ${TARGET_H} · 脚底 ${TARGET_BOTTOM} · 中轴 ${TARGET_X}（与汐音 v22 统一）`);