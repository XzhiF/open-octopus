'use client'

// v22-winbar（2026-12-03 用户）：WINDOWS 条 = 跨本舱 / 时空隧道所有对话的体征栏。
//
//   · 状态只留小字形 + 颜色 + 动画：⠋ mm:ss 运行中、✔ 待看、◉ 在看、⚠ 受阻、
//     ⌄ 已收起 —— chip 上不写「待看 / 受阻」这类字，完整说明进 title / ＋N 列表。
//   · 条上最多 3 个（主通讯 + 优先级最高的 2 扇），其余折进 ＋N；正在看的窗
//     必须留在条上（不够位时顶掉第 2 扇）。
//   · 状态一变自动重排：受阻 → 待看 → 运行中 → 在看 → 已看过 → 已收起，带 FLIP。
//   · 这一行就是分屏入口（2026-12-09 用户第 3 轮）：点窗口 chip = 进分屏并落到那一格；
//     版式选项也住在这里（顶部坞条已退役）；WINDOWS 按钮 = 分屏开关（点它开 / 关），
//     按钮上只留 WINDOWS + 状态点（2026-12-09 第 5 轮：后面的「分屏」小字多余）。
//     原来的「点 chip 收起 / 展开」仍然作废。
//   · 旧口径（已作废）：点窗口 chip = 把它放进坞 /
//     换到某一格，不再另放「分屏」按钮，原来的「点一下就收起/展开」作废。
//     主通讯 chip 仍是开合通讯台（它不进坞，坞条上有「✦ 主通讯」回位）。
//
// 数据：未读 → 待看（真源 CockpitStateProvider.threads）；运行中 →
// GateCabinProvider 的 runningBySession（与时空隧道同一份 /sessions/running）；
// 受阻 → 编队线程状态；在看 → active-win 的置顶窗。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatRunClock } from '@/lib/format'
import { useCockpitState } from '../state/CockpitStateProvider'
import { accentOfAnchor } from '../fleet/project-accent'
import { useCockpitThreads } from './use-cockpit-threads'
import { useActiveWin } from './active-win'
import { useGateCabins } from '../gate/gate-cabins'
import { focusGate, useGateWins } from '../gate/gate-store'
import { SPLIT_SLOT_MARK, GATE_SLOT_PREFIX } from './split-layout'
import { duoPaneNo } from './duo-layout'
import { SplitLayoutPicker } from './CockpitSplitDock'

const RUN_SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
/** 浮层压过 inbox / activity（120），低于设置类面板。 */
const WINBAR_POP_LAYER_PRIORITY = 121
/**
 * 条上除主通讯外最多再放几扇 —— 2026-12-11 用户放开到 4：
 * 「windows 那个 bar，超过 3 个会话窗会不展示后面的，使用 ...，现在放开到 5 个」
 * 即主通讯 + 4 = 条上直接可见 5 扇，第 6 扇起才收进「…」浮层。
 */
const OTHERS_ON_BAR = 4
const PING_MS = 1400

type BarKind = 'main' | 'chat' | 'gate'
type BarState = 'blocked' | 'done' | 'run' | 'active' | 'seen' | 'min'

const RANK: Record<BarState, number> = {
  blocked: 0, done: 1, run: 2, active: 3, seen: 4, min: 5,
}

const STATE_TEXT: Record<BarState, string> = {
  blocked: '受阻', done: '待你看', run: '运行中', active: '在看', seen: '已看过', min: '已收起',
}

const STATE_GLYPH: Record<Exclude<BarState, 'run'>, string> = {
  blocked: '⚠', done: '✔', active: '◉', seen: '○', min: '⌄',
}

interface BarItem {
  /** DOM 锚点 / 排序键：main / w1 / g1。 */
  id: string
  testId: string
  kind: BarKind
  glyph: string
  title: string
  /** ＋N 浮层里的第二行（条上不显示）。 */
  subtitle: string
  accent: string
  min: boolean
  running: boolean
  since: number | null
  unread: number
  blocked: boolean
  /** 窗在顶层且没收起 —— 用于「跑完时没在看 → 待看」的判定。 */
  watching: boolean
  active: boolean
  /** 本轮跑完时没在看（本地瞬时态；聚焦即清）。 */
  finished: boolean
  open: () => void
}

/** 展示态优先级与原型一致：受阻 > 待看 > 运行中 > 在看 > 已收起 > 已看过。 */
function visOf(item: BarItem): BarState {
  if (item.blocked) return 'blocked'
  if (item.unread > 0 || item.finished) return 'done'
  if (item.running) return 'run'
  if (item.active) return 'active'
  if (item.min) return 'min'
  return 'seen'
}

/**
 * 排序键 —— 与 `visOf`（**显示**态）故意分开。
 *
 * 用户 2026-12-11：「下面这个窗口条，点一个激活它的顺序就变了。让他们保持谁先打开的
 * 顺序，点击激活不要改变顺序。」
 *
 * 原来排序直接用 `visOf`，`active`（在看）是 RANK 里独立一档（3），比 `seen`（4）靠前
 * —— 于是点一下窗口，它就顶到前面，整条栏跟着抖。这里把 `active` 从**排序**里摘掉：
 * 激活只影响高亮和徽标（`visOf`），不影响位置。
 *
 * 受阻 / 待看 / 运行中 / 已收起 仍然优先 —— 那些是「需要你注意」的信号，不是点击产生的。
 */
function sortKeyOf(item: BarItem): BarState {
  if (item.blocked) return 'blocked'
  if (item.unread > 0 || item.finished) return 'done'
  if (item.running) return 'run'
  if (item.min) return 'min'
  return 'seen'
}

function sortByState(items: readonly BarItem[]): BarItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const ra = RANK[sortKeyOf(a.item)]
      const rb = RANK[sortKeyOf(b.item)]
      if (ra !== rb) return ra - rb
      // 运行中按起跑先后，其余保持原序（不抖）。
      if (ra === RANK.run) return (a.item.since ?? 0) - (b.item.since ?? 0)
      return a.index - b.index
    })
    .map((entry) => entry.item)
}

function BarRunClock({ start }: { start: number | null }) {
  const [now, setNow] = useState(() => Date.now())
  const [frame, setFrame] = useState(0)
  useEffect(() => {
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [start])
  useEffect(() => {
    if (
      typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) return
    const timer = window.setInterval(() => setFrame((f) => (f + 1) % RUN_SPIN.length), 100)
    return () => window.clearInterval(timer)
  }, [])
  const ms = start == null ? null : Math.max(0, now - start)
  return (
    <span
      className="ck12-wbchip-clock"
      title={ms == null ? '运行中' : `已运行 ${formatRunClock(ms)}`}
    >
      <span className="ck12-wbchip-spin" aria-hidden="true">{RUN_SPIN[frame]}</span>
      {ms != null && <span className="ck12-wbchip-time">{formatRunClock(ms, { compact: true })}</span>}
    </span>
  )
}

function Tail({ item, state }: { item: BarItem; state: BarState }) {
  if (state === 'run') return <BarRunClock start={item.since} />
  // 已看过不挂字形：静默当默认态，chip 上不留多余符号。
  if (state === 'seen') return null
  return (
    <i className={`ck12-wbchip-tail is-${state}`} title={STATE_TEXT[state]} aria-hidden="true">
      {STATE_GLYPH[state]}
    </i>
  )
}

function Chip({ item, ping, slotNo = 0, duoNo = 0, duoBack = false }: {
  item: BarItem
  ping: boolean
  slotNo?: number
  /** v25-duo：在并排右栏 → 2；不在 duo 里 → 0。 */
  duoNo?: number
  /** v25-duo：在后台卡片里（点了会换到右栏）。 */
  duoBack?: boolean
}) {
  const state = visOf(item)
  const cls = [
    'ck12-wbchip',
    item.kind === 'main' ? 'is-main' : '',
    item.kind === 'gate' ? 'is-gate' : '',
    item.kind === 'chat' ? 'is-wacc' : '',
    `is-${state}`,
    item.min ? 'is-min' : '',
    ping ? 'is-ping' : '',
  ].filter(Boolean).join(' ')
  return (
    <button
      type="button"
      className={cls}
      style={{ ['--waccent' as string]: item.accent }}
      data-testid={item.testId}
      data-winchip={item.id}
      title={`${item.title} · ${STATE_TEXT[state]}${item.min ? ' · 已收起' : ''}`}
      onClick={item.open}
    >
      <span aria-hidden="true">{item.glyph}</span>
      {slotNo > 0 && (
        <em className="ck12-wbchip-slot" title={`分屏第 ${slotNo} 格`} data-testid={`${item.testId}-slot`}>
          {SPLIT_SLOT_MARK[slotNo]}
        </em>
      )}
      {/* v25-duo（2026-12-11 用户）：并排时标出「在右栏（2）」和「在后台（▤）」，
          一眼看得出谁在哪 —— 并排和分屏两套同时存在，不能只靠位置猜。 */}
      {duoNo > 0 && (
        <em className="ck12-wbchip-duo" title={`并排第 ${duoNo} 栏`} data-testid={`${item.testId}-duo`}>{duoNo}</em>
      )}
      {duoBack && (
        <em className="ck12-wbchip-duoback" title="在后台卡片里 · 点它换到右栏" data-testid={`${item.testId}-back`}>▤</em>
      )}
      <span className="ck12-wbchip-name">{item.title}</span>
      <Tail item={item} state={state} />
    </button>
  )
}

export function CockpitWinBar() {
  const { wins, chatWindow, threads: api, layer, split, duo } = useCockpitState()
  const { threads, byKey } = useCockpitThreads()
  const gates = useGateWins()
  const { byId: gateCabins, runningBySession } = useGateCabins()
  const activeWin = useActiveWin()

  const [pop, setPop] = useState(false)
  const [pings, setPings] = useState<ReadonlySet<string>>(() => new Set())
  /** 本轮跑完时没在看 → ✔（聚焦即清）；与未读两条来源合一。 */
  const [finished, setFinished] = useState<ReadonlySet<string>>(() => new Set())

  /** 主通讯恒在最左；其余按状态排序后进条 / ＋N。 */
  const items = useMemo(() => {
    const mainThread = threads[0]
    const mainSession = mainThread?.sessionId ?? null
    const mainRunning = !!mainSession && runningBySession.has(mainSession)
    const mainSince = mainSession ? runningBySession.get(mainSession) ?? null : null
    const mainWatching = activeWin === null
      && chatWindow.open && !chatWindow.mini && !chatWindow.docked
    const main: BarItem = {
      id: 'main',
      testId: 'cockpit-winbar-main',
      kind: 'main',
      glyph: '💬',
      title: '主通讯',
      subtitle: '本舱 · 汐音',
      accent: 'var(--ck12-teal)',
      min: false,
      running: mainRunning,
      since: mainRunning ? mainSince : null,
      unread: api.unread.main ?? 0,
      blocked: false,
      watching: mainWatching,
      // 主通讯台是常驻台面，不参与「在看」显示（否则永远亮着）。
      active: false,
      finished: finished.has('main'),
      open: () => {
        // 坞开着时点主通讯 = 回台面（坞条上也有「✦ 主通讯」，两处同一语义）。
        api.clearUnread('main')
        if (split.on) split.exit()
        chatWindow.openWithFocus()
      },
    }

    const others: BarItem[] = []
    for (const win of wins.windows) {
      const watching = activeWin === win.id && !win.min
      if (!win.threadKey) {
        // v23 新会话窗：没有编队线程，靠 sessionId 读运行态。
        const running = !!win.sessionId && runningBySession.has(win.sessionId)
        others.push({
          id: win.id,
          testId: `cockpit-winbar-chip-${win.id}`,
          kind: 'chat',
          glyph: win.sessionId ? '💬' : '✚',
          title: win.sessionId ? (win.title || '新会话') : '新会话',
          subtitle: win.sessionId ? '本舱 · 会话' : '本舱 · 草稿',
          accent: win.sessionId ? accentOfAnchor(`session:${win.sessionId}`) : 'var(--ck12-sky)',
          min: win.min,
          running,
          since: running && win.sessionId ? runningBySession.get(win.sessionId) ?? null : null,
          unread: 0,
          blocked: false,
          watching,
          active: watching,
          finished: finished.has(win.id),
          // 2026-12-09 用户第 6 轮：点 chip 只把窗放出来（分屏开着才定位到它的格），
          // 不再顺手把分屏打开 —— 用户已经退出分屏，点一下又跳回去是不对的。
          open: () => {
            if (split.on) split.place(win.id)
            else wins.setWindowMin(win.id, false)
          },
        })
        continue
      }
      const threadKey = win.threadKey
      const thread = byKey.get(threadKey)
      if (!thread) continue
      const running = !!thread.sessionId && runningBySession.has(thread.sessionId)
      others.push({
        id: win.id,
        testId: `cockpit-winbar-chip-${win.id}`,
        kind: 'chat',
        glyph: '💬',
        title: thread.title,
        subtitle: thread.kind === 'delegation' ? '本舱 · 会话' : '本舱 · 作战线程',
        accent: thread.accent,
        min: win.min,
        running,
        since: running && thread.sessionId ? runningBySession.get(thread.sessionId) ?? null : null,
        unread: api.unread[threadKey] ?? 0,
        blocked: thread.state === 'blocked',
        watching,
        active: watching,
        finished: finished.has(win.id),
        open: () => {
          api.clearUnread(threadKey)
          if (split.on) split.place(win.id)
          else wins.setWindowMin(win.id, false)
        },
      })
    }

    for (const gate of gates) {
      const info = gateCabins.get(gate.cabinId)
      // 通道窗聊的是目标舱主会话：优先按会话判断；老会话没 cabin_id 时退到舱级读数。
      const gateSession = info?.cabin.main_session_id ?? null
      const sessionLive = !!gateSession && runningBySession.has(gateSession)
      const live = sessionLive || (info?.live ?? 0) > 0
      const watching = activeWin === `gate:${gate.id}` && !gate.min
      others.push({
        // v23-split-gate：坞位 / 排序 / “在看”一律用 `gate:` 前缀的 id，
        // 与本舱窗 w1 不撞；点它就跟本舱窗一样进坞落在自己那一格。
        id: `${GATE_SLOT_PREFIX}${gate.id}`,
        testId: `cockpit-gate-chip-${gate.id}`,
        kind: 'gate',
        glyph: '⌁',
        title: info ? `${info.cabin.name} · ${gate.mark}` : '异地舱',
        subtitle: `时空隧道 · ${gate.mark}`,
        accent: info?.color ?? 'var(--ck12-sky)',
        min: gate.min,
        running: live,
        since: live
          ? (sessionLive ? runningBySession.get(gateSession) ?? null : info?.liveSince ?? null)
          : null,
        unread: gate.unread,
        blocked: info?.state === 'blocked',
        watching,
        active: watching,
        finished: finished.has(`${GATE_SLOT_PREFIX}${gate.id}`),
        // 分屏开着：点 chip = 把这扇隧道窗放进坞（坞满换下最久没碰的那格）；
        // 没开分屏：还是原来的「放出来 + 置顶」。
        open: () => (split.on ? split.place(`${GATE_SLOT_PREFIX}${gate.id}`) : focusGate(gate.id)),
      })
    }

    return { main, others }
  }, [
    threads, wins, api, byKey, gates, gateCabins, runningBySession, activeWin, chatWindow, finished, split,
  ])

  const sortedOthers = useMemo(() => sortByState(items.others), [items])
  /** 待看新到 → 只 ping 一次（首帧不 ping 已存在的待看）。 */
  const prevDoneRef = useRef<ReadonlySet<string> | null>(null)
  useEffect(() => {
    const doneNow = new Set(
      [items.main, ...items.others].filter((item) => visOf(item) === 'done').map((item) => item.id),
    )
    const prev = prevDoneRef.current
    prevDoneRef.current = doneNow
    if (prev === null) return
    const fresh = [...doneNow].filter((id) => !prev.has(id))
    if (fresh.length === 0) return
    setPings(new Set(fresh))
    const timer = window.setTimeout(() => setPings(new Set()), PING_MS)
    return () => window.clearTimeout(timer)
  }, [items])

  /** 运行 → 停，且停的那一刻不看这扇窗 → 记待看；聚焦即清。 */
  const prevRunningRef = useRef<Map<string, boolean> | null>(null)
  useEffect(() => {
    const all = [items.main, ...items.others]
    const runningNow = new Map(all.map((item) => [item.id, item.running]))
    const prev = prevRunningRef.current
    prevRunningRef.current = runningNow
    setFinished((prevFinished) => {
      let changed = false
      const next = new Set(prevFinished)
      for (const item of all) {
        // 打开 / 聚焦即视为看过。
        if (item.watching && next.delete(item.id)) changed = true
        // 新一轮开跑 = 不再等你看：旧 ✔ 会把转字 + 秒表盖住（2026-12-17 用户：
        // 主通讯的计时没有了）。
        if (item.running && next.delete(item.id)) changed = true
        if (prev?.get(item.id) === true && !item.running && !item.watching && !next.has(item.id)) {
          next.add(item.id)
          changed = true
        }
      }
      // 窗关了：本地待看标记一起清掉。
      for (const id of [...next]) {
        if (!all.some((item) => item.id === id)) {
          next.delete(id)
          changed = true
        }
      }
      return changed ? next : prevFinished
    })
  }, [items])

  /**
   * 主通讯可见就把主未读消掉（2026-12-17 用户：主通讯的计时没有了）。
   * 旧实现只给其它线程清未读（点 chip 时），`unread.main` 一旦被累（主台收起时
   * 答了作者提问 / 到达）就再也没人清 —— `visOf` 是「待看 > 运行中」，于是主通讯
   * chip 永久停在 ✔ 待你看，运行中的 ⠋ 秒表永远不出现。
   */
  useEffect(() => {
    const mainVisible = chatWindow.open && !chatWindow.mini && !chatWindow.docked
    if (mainVisible && (api.unread.main ?? 0) > 0) api.clearUnread('main')
  }, [chatWindow.open, chatWindow.mini, chatWindow.docked, api])

  const closePop = useCallback(() => setPop(false), [])

  // 点外部 / Esc 收起浮层；点 ＋N 与浮层内部不算。
  useEffect(() => {
    if (!pop) return
    const onDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.ck12-wpop, [data-winbar-more]')) return
      setPop(false)
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [pop])
  useEffect(() => {
    if (!pop) return
    return layer.register('cockpit-winbar-pop', WINBAR_POP_LAYER_PRIORITY, () => setPop(false))
  }, [pop, layer])

  // FLIP：状态重排时芯片平移而不是闪跳。
  const barRef = useRef<HTMLDivElement | null>(null)
  const posRef = useRef<Map<string, number>>(new Map())
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const reduce = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const next = new Map<string, number>()
    bar.querySelectorAll<HTMLElement>('[data-winchip]').forEach((node) => {
      const id = node.dataset.winchip
      if (!id) return
      const left = node.getBoundingClientRect().left
      next.set(id, left)
      const before = posRef.current.get(id)
      if (reduce || before == null) return
      const dx = before - left
      if (Math.abs(dx) < 1 || typeof node.animate !== 'function') return
      node.animate(
        [{ transform: `translateX(${dx}px)` }, { transform: 'none' }],
        { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' },
      )
    })
    posRef.current = next
  })

  // 2026-12-09 用户第 7 轮：分屏时独立窗可能全被关掉（坞里只剩主通讯台）——
  // 这时条子也必须留着，否则 WINDOWS 按钮没了，退不出分屏。
  if (!wins.windows.length && !gates.length && !split.on) return null

  // 正在看的窗必须留在条上：不够位时顶掉第 2 扇。
  let visible = sortedOthers.slice(0, OTHERS_ON_BAR)
  const activeOther = sortedOthers.find((item) => item.active && !item.min)
  if (activeOther && !visible.includes(activeOther)) {
    visible = [...sortedOthers.slice(0, OTHERS_ON_BAR - 1), activeOther]
  }
  const shown = new Set(visible.map((item) => item.id))
  const hidden = sortedOthers.filter((item) => !shown.has(item.id))
  const onBar = new Set([items.main.id, ...visible.map((item) => item.id)])

  const all = [items.main, ...items.others]
  const dot: 'blocked' | 'done' | 'run' | null = all.some((item) => visOf(item) === 'blocked')
    ? 'blocked'
    : all.some((item) => visOf(item) === 'done')
      ? 'done'
      : all.some((item) => visOf(item) === 'run')
        ? 'run'
        : null

  return (
    <>
      <div
        ref={barRef}
        className={`ck12-winbar${hidden.length > 0 ? ' is-dense' : ''}${split.on ? ' is-split-on' : ''}`}
        data-testid="cockpit-winbar"
        role="toolbar"
        aria-label="窗口条 · 点窗口进分屏"
      >
        {/* WINDOWS 按钮 = 分屏开关（2026-12-09 用户第 4 轮：恢复这个按钮，点它切换）。
            开：把所有会话窗一次铺进坞；再点：退出，每扇窗回原来的浮窗位置。
            版式选项就在这一行右边（SplitLayoutPicker）。 */}
        <button
          type="button"
          className="ck12-winbar-label"
          data-testid="cockpit-winbar-toggle"
          aria-pressed={split.on}
          title={split.on ? '退出分屏 · 每扇窗回到浮窗位置（⌥S）' : '开启分屏 · 把会话窗并排铺进坞（⌥S）'}
          onClick={() => { setPop(false); split.toggle() }}
        >
          WINDOWS
          {dot && <i className={`ck12-winbar-dot is-${dot}`} aria-hidden="true" data-testid="cockpit-winbar-dot" />}
        </button>
        <Chip item={items.main} ping={false} />
        {visible.map((item) => (
          <Chip
            key={item.id}
            item={item}
            ping={pings.has(item.id)}
            slotNo={split.slots.indexOf(item.id) + 1}
            duoNo={!split.on && !duo.panes.single ? duoPaneNo(duo.panes, item.id) : 0}
            duoBack={!split.on && duo.stack.includes(item.id) && duoPaneNo(duo.panes, item.id) === 0}
          />
        ))}
        <SplitLayoutPicker />
        {hidden.length > 0 && (
          <button
            type="button"
            className="ck12-wbmore"
            data-winbar-more
            data-testid="cockpit-winbar-more"
            title={`还有 ${hidden.length} 扇 · 按状态排序`}
            onClick={() => setPop((prev) => !prev)}
          >
            ＋<b>{hidden.length}</b>
          </button>
        )}
      </div>
      {pop && (
        <div className="ck12-wpop" data-testid="cockpit-winbar-pop" role="dialog" aria-label="全部会话">
          <div className="ck12-wpop-h">
            <b>全部会话</b>
            <span>{all.length} 扇 · 按状态排序</span>
            <button type="button" className="ck12-wpop-x" aria-label="收起列表" onClick={closePop}>✕</button>
          </div>
          <div className="ck12-wpop-list">
            {[items.main, ...sortedOthers].map((item) => {
              const state = visOf(item)
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`ck12-wpoprow is-${state}`}
                  title={STATE_TEXT[state]}
                  onClick={() => { setPop(false); item.open() }}
                >
                  <span className="ck12-wpop-glyph" aria-hidden="true">{item.glyph}</span>
                  <span className="ck12-wpop-text">
                    <b>{item.title}</b>
                    <i>{item.subtitle}</i>
                  </span>
                  <span className="ck12-wpop-state">
                    {state === 'run'
                      ? <BarRunClock start={item.since} />
                      : STATE_GLYPH[state]}
                  </span>
                  {split.slots.includes(item.id) && (
                    <span className="ck12-wpop-slot" title={`分屏第 ${split.slots.indexOf(item.id) + 1} 格`}>
                      {SPLIT_SLOT_MARK[split.slots.indexOf(item.id) + 1]}
                    </span>
                  )}
                  {onBar.has(item.id) && <span className="ck12-wpop-on" title="在条上">•</span>}
                </button>
              )
            })}
          </div>
          <div className="ck12-wpop-f">点条目进分屏（坞满换下最久没碰的那格）· 空闲 / 运行中一目了然</div>
        </div>
      )}
    </>
  )
}
