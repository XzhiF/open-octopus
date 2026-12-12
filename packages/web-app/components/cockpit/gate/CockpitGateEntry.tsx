'use client'

// 时空隧道入口（design 37 · 2026-12-01 用户）。
//
// 位置：左上 HUD，「绑定项目」左侧 —— 它是全局能力，不属于某一扇 chat。
// 2026-12-02 用户：去掉 chip 上的常驻待办计数徽标；开窗成功也不再弹右上 toast。
// 点击先开星门选择器（不是直接开聊）：选完才多出一扇异地舱主对话窗。
//
// 选择器与舱籍浮层同一套 Radix Popover（portal 到 body），行内全部读真值：
// 状态 / 在跑数 / 「待你」条数 / 最近活跃 / 最近一条待办标题。

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useCabinOptional } from '@/components/cabin/cabin-provider'
import { formatRunClock } from '@/lib/format'
import { cascadeFromConsole } from '../chat/geometry'
import {
  consoleRectOf, defaultConsoleRect,
} from '../chat/open-fleet-window'
import { useCockpitState } from '../state/CockpitStateProvider'
import { useGateCabins } from './gate-cabins'
import {
  cabinCodeOf, GATE_LIMIT, lastActiveLabel, matchesGateQuery,
} from './gate-model'
import {
  gateWinsSnapshot, openGateWindow, setGatePickerOpen, useGatePickerOpen, useGateWins,
} from './gate-store'

/** 星门环：三圈椭圆 + 中心星核（原型 #conGate 的 svg 同形）。 */
function GateGlyph() {
  return (
    <svg viewBox="0 0 15 15" aria-hidden="true">
      <g className="ck12-gring" fill="none" stroke="currentColor" strokeWidth="1.1">
        <ellipse cx="7.5" cy="7.5" rx="6.2" ry="2.6" />
        <ellipse cx="7.5" cy="7.5" rx="6.2" ry="2.6" transform="rotate(60 7.5 7.5)" />
        <ellipse cx="7.5" cy="7.5" rx="6.2" ry="2.6" transform="rotate(120 7.5 7.5)" />
      </g>
      <circle cx="7.5" cy="7.5" r="1.7" fill="currentColor" />
    </svg>
  )
}

function viewportSize() {
  return { width: window.innerWidth, height: window.innerHeight }
}

/** chat 流尾工作行 / 编队行同款 braille 转字（10fps，表示「还在干活」）。 */
const RUN_SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

/** 隧道行活秒表：主对话在流式时才挂，每秒走字 + 转字；起点拿不到就只转字。
 *  自带 interval，只有这一格文本重渲染，整张选择器不跟着每秒重建。 */
function GateRunClock({ start }: { start: number | null }) {
  const [now, setNow] = useState(() => Date.now())
  const [frame, setFrame] = useState(0)
  useEffect(() => {
    if (start === null) return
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
  const ms = start === null ? null : Math.max(0, now - start)
  return (
    <span
      className="ck12-gp-clock"
      data-testid="cockpit-gate-clock"
      title={ms === null ? '主对话在跑' : `已运行 ${formatRunClock(ms)} · 每秒走字 = 还活着`}
    >
      <span className="ck12-gp-spin" aria-hidden="true">{RUN_SPIN[frame]}</span>
      {ms !== null && <b>{formatRunClock(ms, { compact: true })}</b>}
    </span>
  )
}

export function CockpitGateEntry() {
  const { chatWindow, duo } = useCockpitState()
  const homeCabin = useCabinOptional()?.cabin ?? null
  const { cabins, loading, error, refresh } = useGateCabins()
  const gates = useGateWins()
  const open = useGatePickerOpen()
  const [query, setQuery] = useState('')
  const [pickedId, setPickedId] = useState<string | null>(null)

  const openCabinIds = useMemo(() => new Set(gates.map((gate) => gate.cabinId)), [gates])
  const filtered = useMemo(
    () => cabins.filter((info) => matchesGateQuery(info, query)),
    [cabins, query],
  )
  // 悬停 / 键盘聚焦 / 过滤后自动落一个预览目标 —— 路由行永远有终点。
  useEffect(() => {
    if (filtered.length === 0) {
      if (pickedId !== null) setPickedId(null)
      return
    }
    if (!pickedId || !filtered.some((info) => info.cabin.id === pickedId)) {
      setPickedId(filtered[0]!.cabin.id)
    }
  }, [filtered, pickedId])

  const picked = filtered.find((info) => info.cabin.id === pickedId) ?? null
  const homeName = homeCabin?.name ?? '本舱'
  const homeCode = homeCabin ? cabinCodeOf(homeCabin) : 'HOME'

  const openTunnel = useCallback((cabinId: string) => {
    const info = cabins.find((item) => item.cabin.id === cabinId)
    if (!info) return
    if (!info.cabin.main_session_id) {
      toast.error(`${info.cabin.name} 还没有主对话 —— 先在 classic 里完成初始化`)
      return
    }
    const rect = cascadeFromConsole(
      consoleRectOf(chatWindow) ?? defaultConsoleRect(),
      gates.length,
      viewportSize(),
    )
    const result = openGateWindow(cabinId, rect)
    if (result === 'full') {
      toast.error(`时空隧道最多同时开 ${GATE_LIMIT} 扇 —— 先关一扇`)
      return
    }
    /* 用户 2026-12-11：「时空隧道的话，如果打开的话也是去他们分屏的第二个栏目那里」
       —— 新开的通道窗直接占 duo 右栏（原来占着的退到 tab 后台）。 */
    const opened = gateWinsSnapshot().find((gate) => gate.cabinId === cabinId)
    if (opened) duo.place(`gate:${opened.id}`)
    setGatePickerOpen(false)
  }, [cabins, chatWindow, gates.length, duo])

  const toggle = (next: boolean) => {
    setGatePickerOpen(next)
    if (next) {
      setQuery('')
      refresh()
    }
  }

  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`ck12-gatechip${open ? ' on' : ''}`}
          data-testid="cockpit-gate-btn"
          aria-haspopup="dialog"
          aria-expanded={open}
          title="时空隧道 · 不退出本舱，直接开其他作战舱的编队汇报（⌥T）"
        >
          <GateGlyph />
          <span className="ck12-gatechip-l">时空隧道</span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={8}
        className="ck12-gatepop"
        data-testid="cockpit-gate-pop"
      >
        <div className="ck12-gp-h">
          <span className="ck12-gp-orb" aria-hidden="true" />
          <span className="ck12-gp-tt">
            <b>时空隧道</b>
            <span>SPACETIME TUNNEL · 跨舱编队汇报</span>
          </span>
          <span className="ck12-gp-near">当前锚点 · <b>{homeName}</b></span>
          <button
            type="button"
            className="ck12-gp-x"
            aria-label="收起星门选择器"
            title="收起（Esc）"
            onClick={() => setGatePickerOpen(false)}
          >
            ✕
          </button>
        </div>

        <div className="ck12-gp-route" aria-hidden="true">
          <span className="ck12-gp-node">
            <span className="sig">{homeCode}</span>
            <span>{homeName}</span>
          </span>
          <span className="ck12-gp-wire"><i /><i /><i /></span>
          <span
            className="ck12-gp-node is-pick"
            style={picked ? { color: picked.color } : undefined}
          >
            <span
              className="sig"
              style={picked ? { background: `linear-gradient(160deg, ${picked.color}, #FF5C8A)` } : undefined}
            >
              {picked?.code ?? '···'}
            </span>
            <span>{picked?.cabin.name ?? '选择目标舱'}</span>
          </span>
        </div>

        <label className="ck12-gp-search">
          <span aria-hidden="true">⌕</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜舱名 / 代号 / 路径…"
            autoComplete="off"
            spellCheck={false}
            aria-label="搜索作战舱"
            data-testid="cockpit-gate-search"
            autoFocus
          />
        </label>

        <div className="ck12-gp-list" data-testid="cockpit-gate-list">
          {loading && cabins.length === 0 ? (
            <div className="ck12-gp-empty">正在扫描其他作战舱…</div>
          ) : filtered.length === 0 ? (
            <div className="ck12-gp-empty">
              {query.trim()
                ? '没有匹配的舱 · 换个关键词试试'
                : '还没有别的作战舱 · 先在 classic 里建一个'}
            </div>
          ) : filtered.map((info) => {
            const isOpen = openCabinIds.has(info.cabin.id)
            const noSession = !info.cabin.main_session_id
            const full = gates.length >= GATE_LIMIT
            const action = noSession
              ? '无主对话'
              : isOpen
                ? '切到该窗'
                : full ? `已满 ${GATE_LIMIT} 扇` : '开启隧道 ↵'
            return (
              <button
                key={info.cabin.id}
                type="button"
                className={`ck12-gp-row${isOpen ? ' is-open' : ''}${picked?.cabin.id === info.cabin.id ? ' sel' : ''}${noSession ? ' is-off' : ''}`}
                style={{ ['--gc' as string]: info.color }}
                data-gate-cabin={info.cabin.id}
                data-testid={`cockpit-gate-cabin-${info.cabin.id}`}
                title={noSession
                  ? `${info.cabin.name} 还没有主对话`
                  : `${info.cabin.name} · ${info.stateText} · ${info.metaLine}`}
                onMouseEnter={() => setPickedId(info.cabin.id)}
                onFocus={() => setPickedId(info.cabin.id)}
                onClick={() => openTunnel(info.cabin.id)}
              >
                <span className="ck12-gp-orb2"><b>{info.code}</b></span>
                <span className="ck12-gp-main">
                  <span className="ck12-gp-name">
                    <b>{info.cabin.name}</b>
                    <em>{info.code}</em>
                    <i className={`ck12-gp-st ${info.state}`}>{info.stateText}</i>
                    {info.live > 0 && <GateRunClock start={info.liveSince} />}
                  </span>
                  <span className="ck12-gp-path">
                    {info.metaLine} · 最近活跃 {lastActiveLabel(info.lastActive)}
                  </span>
                  <span className="ck12-gp-last">{info.headline}</span>
                </span>
                <span className="ck12-gp-right">
                  {info.needCount > 0 && (
                    <i className="ck12-gp-need">{info.needCount > 9 ? '9+' : info.needCount}</i>
                  )}
                  <span className="ck12-gp-open">{action}</span>
                </span>
              </button>
            )
          })}
        </div>

        <div className="ck12-gp-f">
          {error ? (
            <span className="ck12-gp-err">刷新失败 · {error}</span>
          ) : (
            <span>↵ 开启隧道 · Esc 收起</span>
          )}
          <span className="sp" />
          <span>已开 <b>{gates.length}</b> / {GATE_LIMIT}</span>
        </div>
      </PopoverContent>
    </Popover>
  )
}
