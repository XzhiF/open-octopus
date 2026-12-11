// 船员动作二次压缩（入仓前）：768×1152@30fps CRF24（每支 ~6.4MB / 共 201MB）
//   → 640×960@24fps CRF31（每支 ~0.5MB / 共 ~20MB），alpha 原样保留。
//
// 为什么能这么压：
//   · 出厂尺寸是照着 469×703 的左舷立绘定的 2x 余量；瓦片里只显示到 300px 高，
//     640×960 在 469 宽下仍是 1.36x 缩小，肉眼无差；
//   · 24fps 对「呼吸 / 眨眼 / 小动作」这类素材足够（原 30fps 是管线默认值，不是需求）；
//   · CRF31 是 VP9 alpha 的性价比拐点，再往上边缘开始出块。
//
// 用法：cd docs/cabin-design && node _shrink-crew.mjs [--apply]
//   不带 --apply → 只写到 crew/motion/.shrunk/ 并打印对比表（不覆盖成品）
//   带 --apply  → 覆盖 crew/motion/*.webm（原片可由 _motion-crew.mjs 从 mp4 重生成）
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC_DIR = path.join(__dirname, 'crew', 'motion')
const TMP_DIR = path.join(SRC_DIR, '.shrunk')
const APPLY = process.argv.includes('--apply')

const W = 640, H = 960, FPS = 24, CRF = '31'

function ff(args) {
  execFileSync('ffmpeg', ['-v', 'error', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
}

fs.mkdirSync(TMP_DIR, { recursive: true })

const files = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith('.webm')).sort()
if (files.length === 0) {
  console.error('crew/motion 下没有 webm —— 先跑 node _motion-crew.mjs')
  process.exit(1)
}

let before = 0, after = 0
const rows = []
for (const [i, file] of files.entries()) {
  const src = path.join(SRC_DIR, file)
  const dst = path.join(TMP_DIR, file)
  const b0 = fs.statSync(src).size
  ff([
    '-i', src,
    '-vf', `scale=${W}:${H}:flags=lanczos,fps=${FPS}`,
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0',
    '-crf', CRF, '-b:v', '0', '-row-mt', '1', '-cpu-used', '3',
    '-g', String(FPS * 2), '-an',
    '-y', dst,
  ])
  const b1 = fs.statSync(dst).size
  before += b0
  after += b1
  rows.push([file, b0, b1])
  console.log(`${String(i + 1).padStart(2)}/${files.length}  ${file.padEnd(26)} ${(b0 / 1048576).toFixed(2)}MB → ${(b1 / 1048576).toFixed(2)}MB`)
}

console.log(`\n合计 ${(before / 1048576).toFixed(1)}MB → ${(after / 1048576).toFixed(1)}MB  （${files.length} 支，省 ${(100 - (after / before) * 100).toFixed(0)}%）`)
if (!APPLY) {
  console.log(`\n只写到了 ${path.relative(__dirname, TMP_DIR)}；确认画质后加 --apply 覆盖成品。`)
  process.exit(0)
}
for (const [file] of rows) {
  fs.copyFileSync(path.join(TMP_DIR, file), path.join(SRC_DIR, file))
}
fs.rmSync(TMP_DIR, { recursive: true, force: true })
console.log('\n已覆盖 crew/motion/*.webm（缩略图 thumbs/ 不动，本来就是 320×480）')
