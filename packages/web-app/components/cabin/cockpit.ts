// 驾驶舱纯数据 + 派生（K3：mood 由 view 派生，绝不落库）。逐字对照原型
// docs/cabin-design/index.html 的 THEMES / DEFAULT_COCKPIT / CREW / XY_FORMS /
// XY_ICON / XY_LINES / HRANGES / crewState（1532-1764）。prefs 经 cockpit_prefs
// 持久化（autonomy 是行为键，cabin-tools 读取）；其余为舱面氛围 cosmetic。

import type { CabinStatus } from '@octopus/shared'

export type CockpitTheme = 'terminal' | 'hyperion' | 'luna' | 'amber' | 'acid' | 'crimson'
export type CockpitFloat = 'glass' | 'solid' | 'holo'
export type CabinAutonomy = 'off' | 'observe' | 'auto'
/** 在场频率：静默多少秒之后主动搭话（2026-11-15 v13：随机间隔改静默计时）。 */
export type PresenceRate = 'quiet' | 'std' | 'active'
/** 反馈特效强度：炫 / 标准 / 克制（只影响背景特效，不影响通知窗）。 */
export type PresenceFxLevel = 'full' | 'std' | 'lite'
/** 舱窗星野渲染帧率：std = 30fps（默认）/ high = 60fps。 */
export type CockpitFrameRate = 'std' | 'high'
export type MoodKey = 'boot' | 'idle' | 'working' | 'alert' | 'happy' | 'sleep' | 'thinking' | 'cheer' | 'wink' | 'worried'
export type CabinMood = 'auto' | MoodKey

export interface CockpitPrefs {
  theme: CockpitTheme
  float: CockpitFloat
  floatAmp: number
  hud: boolean
  scan: number
  grid: number
  glow: number
  particles: number
  blur: number
  charScale: number
  mood: CabinMood
  sound: boolean
  autonomy: CabinAutonomy
  /** C11 自动打盹阈值（分钟）；0 = 关闭自动打盹。 */
  dormantMinutes: number
  /** 在场：汐音主动搭话开关。 */
  presenceOn: boolean
  /** 在场：静默计时档位（30s / 90s / 5min）。 */
  presenceRate: PresenceRate
  /** 反馈背景特效强度。 */
  fxLevel: PresenceFxLevel
  /** v21 二轮：窗口整体不透明度（0.4–1，设置滑杆；只作用于舱系窗口）。 */
  winAlpha: number
  /** v23：舱窗星野帧率（设置 → 性能）。std 省电、high 顺滑。 */
  frameRate: CockpitFrameRate
}

export const THEMES: Record<CockpitTheme, { name: string; a: string; b: string; c: string }> = {
  // v21（design 31 §1.1 / 32 §1.3）：默认「净黑终端」校准到原型三主色。
  terminal: { name: '净黑终端', a: '#2EE6D6', b: '#7B4DFF', c: '#F5C542' },
  hyperion: { name: '休伯利安', a: '#38BDF8', b: '#60A5FA', c: '#FFC857' },
  luna: { name: '月光王座', a: '#D2A8FF', b: '#F472B6', c: '#FFC857' },
  amber: { name: '琥珀纪元', a: '#FFC857', b: '#FF855C', c: '#4FD1D9' },
  acid: { name: '酸性绿', a: '#A3E635', b: '#7EE787', c: '#4FD1D9' },
  crimson: { name: '赤鸢', a: '#FF5C5C', b: '#F472B6', c: '#FFC857' },
}

export const DEFAULT_COCKPIT: CockpitPrefs = {
  theme: 'terminal', float: 'glass', floatAmp: 5, hud: true, scan: 5, grid: 30,
  glow: 1, particles: 18, blur: 3, charScale: 1, mood: 'auto', sound: true,
  autonomy: 'auto', dormantMinutes: 30, presenceOn: true, presenceRate: 'active',
  fxLevel: 'full', winAlpha: 1, frameRate: 'std',
}

export const PRESENCE_RATES: Record<PresenceRate, { label: string; seconds: number }> = {
  active: { label: '活跃', seconds: 30 },
  std: { label: '标准', seconds: 90 },
  quiet: { label: '安静', seconds: 300 },
}

/** 「30 秒」/「5 分钟」：设置面与浮层共用的读数。 */
export function presenceRateLabel(rate: PresenceRate): string {
  const r = PRESENCE_RATES[rate] ?? PRESENCE_RATES.active
  return r.seconds >= 120 ? `${Math.round(r.seconds / 60)} 分钟` : `${r.seconds} 秒`
}

export interface HRange { k: keyof CockpitPrefs; label: string; min: number; max: number; step: number }
export const HRANGES: HRange[] = [
  { k: 'floatAmp', label: '悬浮幅度', min: 0, max: 10, step: 1 },
  { k: 'scan', label: '扫描速度', min: 0, max: 10, step: 1 },
  { k: 'grid', label: '网格密度', min: 12, max: 60, step: 2 },
  { k: 'glow', label: '辉光', min: 0, max: 2, step: 0.1 },
  { k: 'particles', label: '粒子', min: 0, max: 60, step: 1 },
  { k: 'blur', label: '氛围模糊', min: 0, max: 12, step: 1 },
  { k: 'charScale', label: '角色大小', min: 0.6, max: 1.5, step: 0.05 },
]

export const CREW: Record<MoodKey, { label: string; speech: string }> = {
  boot: { label: '初始化', speech: '正在点亮舱系统…' },
  working: { label: '运行中', speech: '盯着工作流呢，放心 ✦' },
  alert: { label: '需要你', speech: '有 %n 件事等你裁决！' },
  happy: { label: '完成', speech: '搞定啦 ✦ 干得漂亮' },
  sleep: { label: '打盹', speech: '眯一会儿 · 叫我一声就醒' },
  idle: { label: '待命', speech: '待命 · 下达指令吧' },
  thinking: { label: '思考', speech: '让我推演一下方案…' },
  cheer: { label: '庆祝', speech: '耶！又下一城 ✦' },
  wink: { label: '俏皮', speech: '指挥官，看这边 ✦' },
  worried: { label: '担心', speech: '这里有点不对劲…' },
}

export const XY_FORMS: { k: MoodKey; name: string; tag: string; desc: string }[] = [
  { k: 'idle', name: '待命', tag: 'IDLE', desc: '随时待命，下达指令吧' },
  { k: 'working', name: '运行', tag: 'RUN', desc: '盯着工作流呢，放心' },
  { k: 'alert', name: '需要你', tag: 'ALERT', desc: '有事等你裁决！' },
  { k: 'happy', name: '完成', tag: 'DONE', desc: '搞定啦 ✦ 干得漂亮' },
  { k: 'sleep', name: '打盹', tag: 'NAP', desc: '眯一会儿 · 有互动就醒' },
  { k: 'thinking', name: '思考', tag: 'THINK', desc: '正在推演方案…' },
  { k: 'cheer', name: '庆祝', tag: 'CHEER', desc: '耶！又下一城 ✦' },
  { k: 'wink', name: '俏皮', tag: 'WINK', desc: '指挥官，看这边 ✦' },
  { k: 'worried', name: '担心', tag: 'CARE', desc: '这里有点不对劲…' },
]

export const XY_ICON: Record<MoodKey, string> = {
  idle: '✦', working: '⚡', alert: '❗', happy: '✅', cheer: '🎉', sleep: '💤',
  boot: '⌛', thinking: '💭', wink: '✨', worried: '💦',
}

export const XY_LINES: [string, MoodKey][] = [
  ['指挥官，我在。主 chat 负责下达指令，我负责把消息和待办整理好给你。', 'idle'],
  ['今天的工作树都在并行推进，有回流我会第一时间报给你 ✦', 'working'],
  ['需要验收或裁决时，我会举牌提醒——你只管在主 chat 拍板。', 'alert'],
  ['搞定啦 ✦ 这一轮干得漂亮，给你比个心！', 'cheer'],
  ['指挥官，看这边 ✦ 去画廊看看我别的表情吧？', 'wink'],
  ['嗯…让我推演一下接下来的方案。', 'thinking'],
  ['这里有点不对劲，我已经标记出来了，等你裁决。', 'worried'],
  ['舱面一切正常。想看我别的表情，就多点我几下吧。', 'happy'],
  ['助理汐音，随时待命。把密集的信息交给我，你专注指挥就好。', 'idle'],
]

export const MOOD_OPTIONS: [CabinMood, string][] = [
  ['auto', '自动'], ['working', '运行'], ['alert', '需要你'], ['happy', '完成'],
  ['sleep', '打盹'], ['idle', '待命'], ['boot', '初始化'], ['thinking', '思考'],
  ['cheer', '庆祝'], ['wink', '俏皮'], ['worried', '担心'],
]

/** boot 无独立立绘 → 复用 thinking（原型 XY_IMG.boot=XY_IMG.thinking）。 */
export function moodPortrait(mood: MoodKey): string {
  // 文件名即 mood 语义（对照 docs/cabin-design/index.html 的 XY_IMG）。
  // 2026-11-13：P5 曾把这批 PNG 循环改名（idle 拿到了 alert 的立绘），
  // 已按原型顺序还原；再动这些文件前先做逐 mood 对图，别批量 rename。
  return `/cabin/xiyin-${mood === 'boot' ? 'thinking' : mood}.png`
}

/** 舱内浮舱用的**动态**立绘（classic-v8 原型本轮新做的那套半身动图）。
 *  与 `moodPortrait`（静态 PNG，画廊 / 调校台下载仍用它）分开两条轨：
 *  - 动图在 `public/cabin/classic/*.webp`，1.0–1.3MB/张，共 9 张；
 *  - `<img>` 加载失败时由 CabinCrew 兜底回落 PNG，所以这里只负责给 webp 地址。
 *  boot 同样复用 thinking。 */
export function moodPortraitAnim(mood: MoodKey): string {
  return `/cabin/classic/xiyin-${mood === 'boot' ? 'thinking' : mood}.webp`
}

/** 预加载用的全部动图状态（原型 XY_MOODS）。 */
export const XY_ANIM_MOODS: MoodKey[] = [
  'idle', 'working', 'alert', 'happy', 'sleep', 'thinking', 'cheer', 'wink', 'worried',
]

const clamp = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** 合并默认 + 服务端 prefs，逐键校验范围/枚举（malformed → 默认，绝不抛）。 */
export function normalizePrefs(raw: unknown): CockpitPrefs {
  const p = (raw ?? {}) as Record<string, unknown>
  const theme = (typeof p.theme === 'string' && p.theme in THEMES ? p.theme : DEFAULT_COCKPIT.theme) as CockpitTheme
  const float = (p.float === 'glass' || p.float === 'solid' || p.float === 'holo' ? p.float : DEFAULT_COCKPIT.float) as CockpitFloat
  const autonomy = (p.autonomy === 'off' || p.autonomy === 'observe' || p.autonomy === 'auto' ? p.autonomy : DEFAULT_COCKPIT.autonomy) as CabinAutonomy
  const presenceRate = (p.presenceRate === 'quiet' || p.presenceRate === 'std' || p.presenceRate === 'active' ? p.presenceRate : DEFAULT_COCKPIT.presenceRate) as PresenceRate
  const fxLevel = (p.fxLevel === 'full' || p.fxLevel === 'std' || p.fxLevel === 'lite' ? p.fxLevel : DEFAULT_COCKPIT.fxLevel) as PresenceFxLevel
  const frameRate = (p.frameRate === 'std' || p.frameRate === 'high' ? p.frameRate : DEFAULT_COCKPIT.frameRate) as CockpitFrameRate
  const mood = (typeof p.mood === 'string' && (p.mood === 'auto' || p.mood in CREW) ? p.mood : DEFAULT_COCKPIT.mood) as CabinMood
  return {
    theme, float, autonomy, mood, presenceRate, fxLevel, frameRate,
    floatAmp: clamp(p.floatAmp, 0, 10, DEFAULT_COCKPIT.floatAmp),
    hud: typeof p.hud === 'boolean' ? p.hud : DEFAULT_COCKPIT.hud,
    scan: clamp(p.scan, 0, 10, DEFAULT_COCKPIT.scan),
    grid: clamp(p.grid, 12, 60, DEFAULT_COCKPIT.grid),
    glow: clamp(p.glow, 0, 2, DEFAULT_COCKPIT.glow),
    particles: clamp(p.particles, 0, 60, DEFAULT_COCKPIT.particles),
    blur: clamp(p.blur, 0, 12, DEFAULT_COCKPIT.blur),
    charScale: clamp(p.charScale, 0.6, 1.5, DEFAULT_COCKPIT.charScale),
    sound: typeof p.sound === 'boolean' ? p.sound : DEFAULT_COCKPIT.sound,
    dormantMinutes: clamp(p.dormantMinutes, 0, 1440, DEFAULT_COCKPIT.dormantMinutes),
    presenceOn: typeof p.presenceOn === 'boolean' ? p.presenceOn : DEFAULT_COCKPIT.presenceOn,
    winAlpha: clamp(p.winAlpha, 0.4, 1, DEFAULT_COCKPIT.winAlpha),
  }
}

/** --ck-* 变量（原型 applyCockpit 1549-1559）。 */
export function cockpitCssVars(prefs: CockpitPrefs): Record<string, string> {
  const th = THEMES[prefs.theme] ?? THEMES.terminal
  return {
    '--ck-a': th.a, '--ck-b': th.b, '--ck-c': th.c,
    '--ck-glow': String(prefs.glow),
    '--ck-grid': `${prefs.grid}px`,
    '--ck12-winop': String(prefs.winAlpha),
    '--ck-blur': `${prefs.blur}px`,
    '--ck-float': `${prefs.floatAmp}px`,
    '--ck-char-scale': String(prefs.charScale),
    '--ck-scan-dur': `${prefs.scan === 0 ? 8 : 22 - prefs.scan * 2}s`,
  }
}

export interface MoodInput {
  prefsMood: CabinMood
  override: MoodKey | null
  status: CabinStatus | undefined
  personAttention: number
  running: number
  streaming: boolean
  hasBlocked: boolean
}

/** 前端纯派生（design 07-frontend.md:38）：手动覆盖 → 瞬时 override → boot →
 *  alert → worried → working → thinking → sleep → idle。 */
export function deriveMood(input: MoodInput): MoodKey {
  if (input.prefsMood !== 'auto') return input.prefsMood
  if (input.override) return input.override
  if (!input.status) return 'idle'
  if (input.status === 'initializing') return 'boot'
  if (input.status === 'archived') return 'sleep'
  if (input.personAttention > 0) return 'alert'
  if (input.hasBlocked) return 'worried'
  if (input.running > 0) return 'working'
  if (input.streaming) return 'thinking'
  if (input.status === 'dormant') return 'sleep'
  return 'idle'
}

/** 随机一套舱面风格（原型 randomizeCockpit 1631-1637）。 */
export function randomPrefs(): CockpitPrefs {
  const keys = Object.keys(THEMES) as CockpitTheme[]
  const rnd = (a: number, b: number) => a + Math.random() * (b - a)
  const floats: CockpitFloat[] = ['glass', 'solid', 'holo']
  return {
    ...DEFAULT_COCKPIT,
    theme: keys[Math.floor(Math.random() * keys.length)],
    float: floats[Math.floor(Math.random() * 3)],
    floatAmp: Math.round(rnd(0, 10)),
    scan: Math.round(rnd(1, 10)),
    grid: Math.round(rnd(12, 60)),
    glow: +rnd(0.4, 2).toFixed(1),
    particles: Math.round(rnd(6, 50)),
    blur: Math.round(rnd(0, 10)),
    charScale: +rnd(0.7, 1.4).toFixed(2),
    mood: 'auto',
    hud: true,
  }
}

/* ════════════ 在场 PRESENCE（classic-v4）════════════
   「定时 + 随机时间」：每轮从档位区间抽一个随机间隔，到点再过闸门才开口。
   事实优先（需要你 > 收件箱 > 排队 > 运行中 > 打盹），每三轮夹一条闲聊；
   对话只出现在立绘旁（不写进 chat，不花 token）。纯函数在这里，调度在 provider。 */

export interface PresenceLineData {
  text: string
  mood: MoodKey
  /** 对话框停留毫秒；省略时按 9s。 */
  hold?: number
  /** 主按钮要打开的浮窗 id（没有则只显示「静 30 分」）。 */
  open?: string
  label?: string
}

export interface PresencePickInput {
  personAttention: number
  attentionTotal: number
  queued: number
  running: number
  dormant: boolean
  firstAttentionTitle?: string | null
  hour: number
  /** 已开口次数：每三轮夹一条闲聊，避免同一件事连着复读。 */
  n: number
  lastText?: string | null
  rnd?: () => number
}

/** 静默多久后开口（毫秒）：从「最后一次交互」起算，不是从现在起算。 */
export function presenceGap(rate: PresenceRate): number {
  const r = PRESENCE_RATES[rate] ?? PRESENCE_RATES.active
  return r.seconds * 1000
}

export type PresenceBlock = 'off' | 'snooze' | 'hidden' | 'streaming' | 'busy' | 'typing' | 'quiet' | 'ok'

export interface PresenceGateInput {
  on: boolean
  now: number
  snoozedUntil: number
  hidden: boolean
  streaming: boolean
  /** 立绘对白/助理菜单正开着（别叠加）。 */
  busy: boolean
  /** 焦点在输入框（正在打字）。 */
  editing: boolean
  lastUserAt: number
  idleMs: number
  hour: number
}

/** 到点后的闸门：只有 ok 才开口；其余原因决定下次重排的等待。 */
export function presenceGate(i: PresenceGateInput): PresenceBlock {
  if (!i.on) return 'off'
  if (i.snoozedUntil > i.now) return 'snooze'
  if (i.hidden) return 'hidden'
  if (i.streaming) return 'streaming'
  if (i.busy) return 'busy'
  if (i.editing) return 'typing'
  if (i.now - i.lastUserAt < i.idleMs) return 'busy'
  if (i.hour >= 22 || i.hour < 8) return 'quiet'
  return 'ok'
}

const IDLE_AFTERNOON: PresenceLineData[] = [
  { text: '下午的舱面很稳，没有冲突要裁决；想推进点什么直接说。', mood: 'idle' },
  { text: '指挥官，要不要看看我别的表情？点我一下就行 ✦', mood: 'wink', open: 'gallery', label: '开画廊 →' },
]

/** 生成一句主动搭话：事实优先、每三轮夹一条闲聊、闲聊不连发同一句。 */
export function buildPresenceLine(i: PresencePickInput): PresenceLineData {
  const rnd = i.rnd ?? Math.random
  let fact: PresenceLineData | null = null
  if (i.personAttention > 0) {
    const one = i.personAttention === 1 && i.firstAttentionTitle ? `：${i.firstAttentionTitle}` : ''
    fact = { text: `指挥官，有 ${i.personAttention} 件事挂在你这里${one}。要我摆出来吗？`, mood: 'alert', hold: 9500, open: 'overview', label: '看需要你 →' }
  } else if (i.attentionTotal > 0) {
    fact = { text: `收件箱里还有 ${i.attentionTotal} 条在流转，我在盯着；需要你拍板时单独提卡。`, mood: 'working', hold: 8000, open: 'queue', label: '看收件箱 →' }
  } else if (i.queued > 0) {
    fact = { text: `队列里还有 ${i.queued} 个作业在排队，我按优先级理好了；你说一声我就去调度。`, mood: 'working', hold: 8500, open: 'queue', label: '开队列 →' }
  } else if (i.running > 0) {
    fact = { text: `编队里 ${i.running} 个作业在跑，测试与 diff 我都盯着；有回流第一时间报你。`, mood: 'working', hold: 7500, open: 'missions', label: '看编队 →' }
  } else if (i.dormant) {
    fact = { text: '我眯一会儿…有事在 chat 喊我，听见就醒。', mood: 'sleep', hold: 8000 }
  }

  const pool: PresenceLineData[] = i.hour < 6 ? [
    { text: '这么晚了还在指挥…我把舱面音量调低了，剩下的交给我，你去睡吧 ✦', mood: 'worried' },
    { text: '凌晨的编队很安静，没有异常；夜间心跳我一直开着。', mood: 'sleep' },
  ] : i.hour < 11 ? [
    { text: '早上好，指挥官 ✦ 昨晚没有失败回流，今天从干净的主线起步。', mood: 'happy' },
    { text: '新的一天，要不要先看一眼概览，挑一件最要紧的？', mood: 'idle', open: 'overview', label: '开概览 →' },
  ] : i.hour < 14 ? [
    { text: '中午了，去吃点东西；编队我替你看着。', mood: 'happy' },
    { text: '这会儿没有待办，趁空我把昨天的知识沉淀翻了一遍。', mood: 'working' },
  ] : i.hour < 19 ? IDLE_AFTERNOON : [
    { text: '今天辛苦了 ✦ 收尾前我帮你把待验收的列一下？', mood: 'idle', open: 'overview', label: '看概览 →' },
    { text: '晚间巡检完成：工作树干净、主线已同步，可以安心收工。', mood: 'happy' },
  ]

  // 每三轮两条事实 + 一条闲聊。
  const finish = (l: PresenceLineData): PresenceLineData => ({ ...l, hold: l.hold ?? 9000 })
  if (fact && i.n % 3 !== 2) return finish(fact)
  const pick = pool[Math.min(pool.length - 1, Math.floor(rnd() * pool.length))]
  if (i.lastText && pool.length > 1 && pick.text === i.lastText) {
    // 闲聊不连发同一句：顺延到下一句。
    return finish(pool[(pool.indexOf(pick) + 1) % pool.length])
  }
  return finish(pick)
}