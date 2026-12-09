'use client'

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import { useEscapeClose } from '@/lib/escape-stack'

export interface ChatTimelineItem {
  id: string
  text: string
}

/** 服务端「用户轮次索引」的一页（GET /sessions/:id/turns）。
 *  `no` 是服务端算好的稳定轮次编号，`total` 是全量 COUNT。 */
export interface ChatTurnEntry {
  id: string
  no: number
  text: string
  created_at: string
}
export type ChatTurnsPage = { total: number; has_more: boolean; items: ChatTurnEntry[] }
export type ChatTurnsFetcher = (query?: { limit?: number; cursor?: string; cursorId?: string }) => Promise<ChatTurnsPage>

/** Longest dash stack before the collapsed rail windows to the latest turns. */
const MAX_DASHES = 12

/** 轮次索引一页多少条（服务端单页上限 200）。50 条 ≈ 面板里滚 4 屏，
 *  既不会把 1 万轮一次性铺进 DOM，也不会为滑一下就打一次请求。 */
const TURN_PAGE_SIZE = 50

interface ChatTimelineProps {
  /** 已加载窗口里的真人输入（classic 竖轨 + 服务端不可用时的兜底）。 */
  items: ChatTimelineItem[]
  activeId: string | null
  onJump: (id: string) => void
  /** Workspace dock occupies the right column (lg+) — shift the rail clear of it. */
  clearDock?: boolean
  /** 全域座舱：索引搬进浮窗标题栏（portal 到 index 槽），正文区零常驻控件。
   *  classic 的一竖排短杠与展开列表完全不变（2026-11-14 用户口径）。 */
  compact?: boolean
  /** compact 的挂载点（CockpitChatWindow 注册的标题栏槽）。没有槽就不渲染 ——
   *  绝不回退成正文右侧的悬浮把手。 */
  portalHost?: HTMLElement | null
  /** 面板的定位主机（v22 #5：编队独立窗是 .ck12-cwin，通讯台缺省 .ck12-comms）。 */
  hostSelector?: string
  /** 服务端权威轮数（≡ N 轮）；给了就用它，不再数已加载的消息。 */
  total?: number | null
  /** 服务端轮次索引取页器。给了 = 列表改成分页懒加载（50 条一页，滚到底取更早）——
   *  10000 轮的会话不会把整段历史铺进 DOM。 */
  fetchTurns?: ChatTurnsFetcher | null
  /** 取页的作用域键（= sessionId）；换了就丢掉已取的页。 */
  turnsKey?: string | null
}

/** User-turn scrubber (DeepSeek style): one dash per prompt hugging the right
 *  edge; hovering (or tabbing in) expands a scrollable list of the truncated
 *  prompts; clicking one scrolls the transcript to that turn. Hidden until a
 *  second prompt exists (a single turn needs no navigation).
 *
 *  compact（全域）：把同一个索引做成标题栏里的一枚 `≡ N轮` 按钮，点开在
 *  标题下弹编号列表（新的在上），↑↓ 选、⏎ 跳、Esc 收。转录区不再有常驻元素。
 *
 *  z-[25]: below the floating column (dock z-30 / editor z-40) so open panes
 *  simply cover the rail instead of colliding with it.
 *  Open state is JS (hover / focus / click): Esc dismisses it while the pointer
 *  stays put; hovering out and back in re-opens. */
export function ChatTimeline({
  items,
  activeId,
  onJump,
  clearDock,
  compact,
  portalHost,
  hostSelector = '.ck12-comms',
  total,
  fetchTurns,
  turnsKey,
}: ChatTimelineProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  // 面板挂在浮窗本体上（不在标题栏槽里），这样宽度能按窗宽夹住 —— 槽只有
  // 52px 宽，右对齐弹 300px 会从窗左缘漏出去被 overflow:hidden 裁掉。
  const [panelGeom, setPanelGeom] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)
  const listId = useId()
  const dashes = items.length > MAX_DASHES ? items.slice(-MAX_DASHES) : items

  // ── 服务端轮次索引（compact）─────────────────────────────────
  // 权威 `total` + 50 条一页最新在前，滚到底再要更早的一页。10000 轮的会话
  // 也只把已看过的几十条铺进 DOM（用户口径 2026-12-08：不能一次载 1 万轮）。
  const activeKey = turnsKey ?? 'session'
  const [remote, setRemote] = useState<{ key: string; items: ChatTurnEntry[]; hasMore: boolean; total: number } | null>(null)
  const [loadingTurns, setLoadingTurns] = useState(false)
  const loadingTurnsRef = useRef(false)
  const fetchedKeyRef = useRef<string | null>(null)
  const fetchTurnsRef = useRef(fetchTurns)
  fetchTurnsRef.current = fetchTurns

  // 打开面板（或轮数变了 = 刚多了一轮）→ 重取第一页。
  useEffect(() => {
    if (!compact || !open) return
    const fetchPage = fetchTurnsRef.current
    if (!fetchPage) return
    const key = `${activeKey}:${total ?? ''}`
    if (fetchedKeyRef.current === key) return
    fetchedKeyRef.current = key
    let cancelled = false
    loadingTurnsRef.current = true
    setLoadingTurns(true)
    fetchPage({ limit: TURN_PAGE_SIZE })
      .then((page) => {
        if (cancelled) return
        setRemote({ key: activeKey, items: page.items, hasMore: page.has_more, total: page.total })
      })
      .catch(() => {
        // 接口不可用（旧服务 / 路由未部署）：回退到本地已加载窗口的计数。
        if (!cancelled) fetchedKeyRef.current = null
      })
      .finally(() => {
        if (cancelled) return
        loadingTurnsRef.current = false
        setLoadingTurns(false)
      })
    return () => { cancelled = true }
  }, [compact, open, activeKey, total])

  const loadMoreTurns = useCallback(() => {
    const fetchPage = fetchTurnsRef.current
    if (!fetchPage || !remote || !remote.hasMore || loadingTurnsRef.current) return
    const last = remote.items[remote.items.length - 1]
    if (!last) return
    loadingTurnsRef.current = true
    setLoadingTurns(true)
    fetchPage({ limit: TURN_PAGE_SIZE, cursor: last.created_at, cursorId: last.id })
      .then((page) => {
        setRemote((prev) => {
          if (!prev || prev.key !== activeKey) return prev
          const have = new Set(prev.items.map((it) => it.id))
          return {
            key: prev.key,
            total: page.total,
            hasMore: page.has_more,
            items: [...prev.items, ...page.items.filter((it) => !have.has(it.id))],
          }
        })
      })
      .catch(() => { /* 网络抖动：保留 hasMore，滚一下再试 */ })
      .finally(() => {
        loadingTurnsRef.current = false
        setLoadingTurns(false)
      })
  }, [remote, activeKey])

  const remoteReady = !!remote && remote.key === activeKey
  const displayTotal = remoteReady ? remote.total : (total ?? items.length)
  // 列表统一成一个形状：服务端条目（带稳定 no）优先，否则用本地已加载的那几条。
  const entries: ChatTurnEntry[] = remoteReady
    ? remote.items
    : items.map((item, index) => ({ id: item.id, no: index + 1, text: item.text, created_at: '' })).reverse()
  const rangeHint = remoteReady && remote.items.length > 0
    ? `第 ${remote.items[remote.items.length - 1].no}–${remote.items[0].no} 轮${remote.hasMore ? ' · 往下滚加载更早' : ''}`
    : ''

  // 滚到列表底 → 取更早一页（面板只有 262px 高，50 条一般会溢出）。
  useEffect(() => {
    if (!compact || !open || !remoteReady || !remote?.hasMore) return
    const el = listRef.current
    if (!el) return
    const onScroll = () => {
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 40) loadMoreTurns()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    if (el.scrollHeight <= el.clientHeight + 20) loadMoreTurns()
    return () => el.removeEventListener('scroll', onScroll)
  }, [compact, open, remoteReady, remote?.hasMore, loadMoreTurns])

  // 最低优先级：被面板/编辑器盖住时（此时也点不到）先让它们关。
  useEscapeClose(open, () => setOpen(false), 5)

  useEffect(() => {
    if (!activeId) return
    listRef.current
      ?.querySelector<HTMLElement>(`[data-timeline-id="${activeId}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeId, open])

  // compact：点开时把焦点放到当前轮（没有就最新一条），↑↓ 才能立刻用。
  useEffect(() => {
    if (!compact || !open) return
    const node =
      listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]') ??
      listRef.current?.querySelector<HTMLElement>('[data-timeline-id]')
    node?.focus({ preventScroll: true })
  }, [compact, open])

  // compact：面板挂在浮窗本体上，按按钮位置算一个夹在窗内的 left/宽度。
  const windowHost = portalHost?.closest<HTMLElement>(hostSelector) ?? portalHost ?? null
  useLayoutEffect(() => {
    if (!compact || !open || !windowHost) return
    const place = () => {
      const trigger = triggerRef.current
      if (!trigger) return
      const host = windowHost.getBoundingClientRect()
      const btn = trigger.getBoundingClientRect()
      // v21 二轮：以按钮为中心向下展开，宽度 / 位置夹在通讯台内（原型 posDrop）。
      const width = Math.max(220, Math.min(300, host.width - 12))
      let left = btn.left + btn.width / 2 - width / 2 - host.left
      left = Math.max(6, Math.min(left, host.width - width - 6))
      const top = btn.bottom - host.top + 6
      const maxHeight = Math.max(120, Math.min(262, host.bottom - btn.bottom - 16))
      setPanelGeom({ left, top, width, maxHeight })
    }
    place()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null
    observer?.observe(windowHost)
    window.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [compact, open, windowHost])

  // compact：点外面收起（标题栏本身是拖拽区，这里只认按钮与面板之外）。
  useEffect(() => {
    if (!compact || !open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [compact, open])

  const moveFocus = useCallback((dir: 1 | -1) => {
    const nodes = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-timeline-id]') ?? []),
    ]
    if (nodes.length === 0) return
    const current = nodes.findIndex((node) => node === document.activeElement)
    const next = current < 0
      ? (dir > 0 ? 0 : nodes.length - 1)
      : (current + dir + nodes.length) % nodes.length
    nodes[next].focus({ preventScroll: true })
    nodes[next].scrollIntoView({ block: 'nearest' })
  }, [])

  // 非 compact（classic 竖轨）单轮没有导航意义；compact（舱内 ≡ N 轮）恒显示，
  // 与原型一致（0 轮也给出「还没有你的输入」空态）。
  if (!compact && items.length <= 1) return null

  // ── 全域：标题栏索引（正文区不渲染任何东西）─────────────────────────
  if (compact) {
    if (!portalHost) return null
    const close = () => setOpen(false)
    return (
      <>
        {createPortal(
          <div
            ref={rootRef}
            className="ck12-idx"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              ref={triggerRef}
              type="button"
              className="ck12-idx-btn"
              data-testid="chat-timeline-handle"
              aria-haspopup="listbox"
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              title={`对话索引 · ${displayTotal} 轮（点开跳转）`}
              onClick={() => setOpen((value) => !value)}
            >
              <span className="ck12-idx-glyph" aria-hidden="true">≡</span>
              <span className="ck12-idx-count">{displayTotal} 轮</span>
            </button>
          </div>,
          portalHost,
        )}

        {open && windowHost && createPortal(
          <div
            ref={panelRef}
            className="ck12-idx-panel"
            data-testid="chat-timeline-panel"
            style={{
              left: panelGeom?.left ?? 6,
              top: panelGeom?.top ?? 34,
              width: panelGeom?.width ?? 300,
              maxHeight: panelGeom?.maxHeight,
            }}
          >
            <div className="ck12-idx-head">
              <b>用户输入历史 · {displayTotal} 轮</b>
              <span>{rangeHint || '↑↓ 选 · ⏎ 跳 · Esc 收'}</span>
            </div>
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label="用户输入历史"
              data-testid="chat-timeline-list"
              className="ck12-idx-list"
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  // 已到已载末尾：先把更早的一页接上，键盘能继续往下走。
                  const nodes = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-timeline-id]')
                  if (nodes && nodes.length > 0 && nodes[nodes.length - 1] === document.activeElement) {
                    loadMoreTurns()
                  }
                  moveFocus(1)
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  moveFocus(-1)
                }
              }}
            >
              {entries.length === 0 && !loadingTurns && (
                <div className="ck12-idx-empty">还没有你的输入</div>
              )}
              {entries.map(({ id, no, text }) => {
                const active = id === activeId
                return (
                  <button
                    key={id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-timeline-id={id}
                    title={text}
                    onClick={() => {
                      onJump(id)
                      close()
                      requestAnimationFrame(() => triggerRef.current?.focus())
                    }}
                    className={cn('ck12-idx-item', active && 'on')}
                  >
                    <span className="ck12-idx-no" aria-hidden="true">
                      #{no}
                    </span>
                    <span className="ck12-idx-text">{text}</span>
                  </button>
                )
              })}
              {/* 分页尾巴：加载中 / 还能接着滚 / 已到最早一轮。 */}
              {remoteReady && (
                <div className="ck12-idx-foot" data-testid="chat-timeline-foot">
                  {loadingTurns
                    ? '加载中…'
                    : remote?.hasMore
                      ? `已载 ${entries.length} 条 · 往下滚加载更早`
                      : '已到最早一轮'}
                </div>
              )}
            </div>
          </div>,
          windowHost,
        )}
      </>
    )
  }

  // ── classic / 桌面：一竖排短杠 + 悬停展开（逐字不变）──────────────────
  return (
    <div
      data-testid="chat-timeline"
      data-open={open ? 'true' : undefined}
      className={cn(
        'absolute top-1/2 z-[25] hidden -translate-y-1/2 md:block',
        clearDock ? 'right-2 lg:right-[68px]' : 'right-2',
      )}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      {/* Collapsed: one dash per turn, windowed to the latest MAX_DASHES. */}
      <div
        className={cn(
          'flex flex-col items-end gap-[5px] px-1.5 py-2 transition-opacity',
          open && 'opacity-0',
        )}
      >
        {dashes.map((item) => (
          <span
            key={item.id}
            aria-hidden
            className={cn(
              'h-[3px] w-4 rounded-full transition-colors',
              item.id === activeId ? 'bg-pop-pink' : 'bg-pop-dim/45',
            )}
          />
        ))}
      </div>

      {/* Hover / focus: prompt list, scrollable, follows the transcript scroll. */}
      <div
        className={cn(
          'absolute right-0 top-1/2 -translate-y-1/2 transition-opacity duration-150',
          open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
        )}
      >
        <div
          ref={listRef}
          data-testid="chat-timeline-list"
          className="max-h-[min(58vh,320px)] w-[264px] overflow-y-auto overscroll-contain rounded-xl border border-white/[0.08] bg-pop-paper/95 p-1.5 shadow-pop-lg backdrop-blur-xl"
        >
          {items.map((item) => {
            const active = item.id === activeId
            return (
              <button
                key={item.id}
                type="button"
                data-timeline-id={item.id}
                aria-current={active ? 'true' : undefined}
                title={item.text}
                onClick={() => onJump(item.id)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-[7px] px-2 py-[5px] text-left text-[11.5px] leading-tight transition-colors',
                  active
                    ? 'text-pop-pink'
                    : 'text-pop-dim hover:bg-white/[0.05] hover:text-pop-ink',
                )}
              >
                <span className="min-w-0 flex-1 truncate">{item.text}</span>
                <span
                  aria-hidden
                  className={cn(
                    'h-[3px] w-3.5 shrink-0 rounded-full transition-colors',
                    active ? 'bg-pop-pink shadow-[0_0_6px_var(--pop-pink)]' : 'bg-pop-dim/35',
                  )}
                />
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}