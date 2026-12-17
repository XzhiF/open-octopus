'use client'

// classic 事项窗（2026-12-02 用户 · 原型 docs/cabin-design/classic-v7.html）：
// 舱内零散小待办 —— 未决 / 记录 / 全部 · 搜索 · 新建 · 编辑器 ·
// 投递给主对话 / 带到输入框 / 完成 / 搁置 / 重开 / 删除（5s 撤销）。
//
// 数据与投递全部复用全舱同一套：items-store（cabin_items 读缓存 + 乐观写）+
// useItemDeliveryWithChat（空闲直发 / 在跑进排队条）。这里只做 classic 皮肤。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { CabinItemDTO, CabinItemKind, CabinItemStatus } from '@octopus/shared'
import type { CockpitChatApi } from '@/components/cockpit/state/cockpit-state'
import {
  applyItemLocal, closeItemsRemote, commitItem, createItem, deleteItemRemote,
  hideItemLocal, isItemOpen, itemLabel, reopenItemRemote, restoreItemLocal,
  useCabinItems,
} from '@/components/cockpit/items/items-store'
import { useItemDeliveryWithChat } from '@/components/cockpit/items/use-item-delivery'
import { cn } from '@/lib/utils'
import { useCabinContext } from '../cabin-provider'

const UNDO_MS = 5000
const COMMIT_DELAY = 600

type Tab = 'open' | 'record' | 'all'
const KINDS: CabinItemKind[] = ['optimize', 'fix', 'idea']
const KIND_LABEL: Record<CabinItemKind, string> = { optimize: '优化', fix: '修复', idea: '想法' }
const STATUS_LABEL: Record<CabinItemStatus, string> = {
  todo: '未决',
  delivered: '交付中',
  done: '已完成',
  dropped: '已搁置',
}
const STATUS_TONE: Record<CabinItemStatus, string> = {
  todo: 'border-pop-amber/45 text-pop-amber',
  delivered: 'border-pop-cyan/45 text-pop-cyan',
  done: 'border-pop-green/45 text-pop-green',
  dropped: 'border-pop-bd text-pop-dim',
}
const KIND_TONE: Record<CabinItemKind, string> = {
  optimize: 'border-pop-violet/40 text-pop-violet',
  fix: 'border-pop-red/40 text-pop-red',
  idea: 'border-pop-cyan/40 text-pop-cyan',
}

function pad2(n: number): string { return String(n).padStart(2, '0') }
function fmtStamp(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}
function itemTitle(item: CabinItemDTO): string {
  return item.title.trim() || '（未命名事项）'
}

export function CabinItems({ chat, focusComposer }: {
  chat: CockpitChatApi | null
  focusComposer?: () => void
}) {
  const { cabinId, closeModule } = useCabinContext()
  const { items, loading, error } = useCabinItems(cabinId)
  const { deliver, stage } = useItemDeliveryWithChat(cabinId, chat, focusComposer ?? (() => {}))

  const [activeId, setActiveId] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('open')
  const [query, setQuery] = useState('')
  const [picks, setPicks] = useState<string[]>([])
  const [draft, setDraft] = useState<{ id: string; title: string; body: string } | null>(null)
  const [pending, setPending] = useState<{ item: CabinItemDTO; index: number } | null>(null)
  const [saving, setSaving] = useState<'done' | 'dropped' | null>(null)

  const titleRef = useRef<HTMLInputElement | null>(null)
  const draftRef = useRef(draft)
  /**
   * 草稿是否被用户真正改过（v27 2026-12-17 修数据丢失 bug）。
   * 旧实现：选中项就把 {title, body} 快照塞进 draft，切项 / 切页签 / 关窗无条件
   * PATCH 回去 —— 哪怕一个字没改。没重载的旧窗（或另一个标签页）会把别处（MCP /
   * 另一个窗口）刚写进去的正文覆盖回旧版。现在：没 dirty 就绝不回写。
   */
  const dirtyRef = useRef(false)
  /** 载入一份新草稿（从真源项快照）—— 重置脏标记。 */
  const loadDraft = useCallback((next: { id: string; title: string; body: string } | null) => {
    dirtyRef.current = false
    draftRef.current = next
    setDraft(next)
  }, [])
  const activeIdRef = useRef<string | null>(null)
  const commitTimerRef = useRef<number | null>(null)
  const pendingRef = useRef<{ item: CabinItemDTO; index: number; timer: number } | null>(null)
  useEffect(() => { draftRef.current = draft }, [draft])

  const openCount = useMemo(() => items.filter(isItemOpen).length, [items])
  const recordCount = items.length - openCount

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items
      .filter((item) => {
        if (q && !`${item.title} ${item.body}`.toLowerCase().includes(q)) return false
        if (tab === 'open') return isItemOpen(item)
        if (tab === 'record') return !isItemOpen(item)
        return true
      })
      .sort((a, b) =>
        (isItemOpen(a) ? 0 : 1) - (isItemOpen(b) ? 0 : 1)
        || b.created_at.localeCompare(a.created_at))
  }, [items, query, tab])

  const active = useMemo(
    () => items.find((item) => item.id === activeId) ?? null,
    [items, activeId],
  )
  const picked = useMemo(
    () => picks.map((id) => items.find((item) => item.id === id)).filter((item): item is CabinItemDTO => isItemOpen(item)),
    [picks, items],
  )
  const chatReady = !!chat
  const busy = chat?.streaming ?? false

  // ── 编辑落盘（600ms 防抖；切项 / 关窗 / 卸载先 flush）────────────────
  const commitDraft = useCallback(() => {
    const d = draftRef.current
    if (!d || !dirtyRef.current) return
    dirtyRef.current = false
    void commitItem(cabinId, d.id, { title: d.title, body: d.body })
  }, [cabinId])

  const flushCommit = useCallback(() => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current)
      commitTimerRef.current = null
    }
    commitDraft()
  }, [commitDraft])

  const scheduleCommit = useCallback(() => {
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current)
    commitTimerRef.current = window.setTimeout(() => {
      commitTimerRef.current = null
      commitDraft()
    }, COMMIT_DELAY)
  }, [commitDraft])

  const flushPendingDelete = useCallback(() => {
    const p = pendingRef.current
    if (!p) return
    window.clearTimeout(p.timer)
    pendingRef.current = null
    setPending(null)
    void deleteItemRemote(cabinId, p.item.id).catch((err: unknown) => {
      toast.error(`删除失败：${err instanceof Error ? err.message : String(err)}`)
    })
  }, [cabinId])

  // 关窗 / 卸载：把还在防抖里的编辑写完再走（丢字比多写一次更糟）。
  useEffect(() => () => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current)
      commitTimerRef.current = null
    }
    commitDraft()
  }, [commitDraft])

  // 选中项跟随页签 / 列表。
  useEffect(() => {
    const visibleId = activeId && filtered.some((item) => item.id === activeId)
      ? activeId
      : filtered[0]?.id ?? null
    if (visibleId === activeIdRef.current) return
    flushCommit()
    activeIdRef.current = visibleId
    if (visibleId !== activeId) setActiveId(visibleId)
    const item = items.find((x) => x.id === visibleId) ?? null
    loadDraft(item ? { id: item.id, title: item.title, body: item.body } : null)
  }, [activeId, filtered, items, flushCommit, loadDraft])

  // 外部写入（MCP / 另一个窗口）刷到面板：草稿没被改过就跟着真源走。
  useEffect(() => {
    if (dirtyRef.current) return
    const cur = draftRef.current
    if (!cur) return
    const fresh = items.find((x) => x.id === cur.id)
    if (!fresh || (fresh.title === cur.title && fresh.body === cur.body)) return
    const next = { id: fresh.id, title: fresh.title, body: fresh.body }
    draftRef.current = next
    setDraft(next)
  }, [items])

  const create = useCallback(async () => {
    flushCommit()
    try {
      const item = await createItem(cabinId, { title: '', body: '', kind: 'optimize' })
      setTab('open')
      setQuery('')
      setActiveId(item.id)
      window.requestAnimationFrame(() => titleRef.current?.focus())
    } catch (err) {
      toast.error(`新建事项失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [cabinId, flushCommit])

  const select = useCallback((id: string) => {
    if (id === activeIdRef.current) return
    flushCommit()
    activeIdRef.current = id
    setActiveId(id)
    const item = items.find((x) => x.id === id)
    loadDraft(item ? { id: item.id, title: item.title, body: item.body } : null)
  }, [flushCommit, items, loadDraft])

  const onTitle = useCallback((value: string) => {
    const d = draftRef.current
    if (!d) return
    dirtyRef.current = true
    const next = { ...d, title: value }
    draftRef.current = next
    setDraft(next)
    applyItemLocal(cabinId, d.id, { title: value })
    scheduleCommit()
  }, [cabinId, scheduleCommit])

  const onBody = useCallback((value: string) => {
    const d = draftRef.current
    if (!d) return
    dirtyRef.current = true
    const next = { ...d, body: value }
    draftRef.current = next
    setDraft(next)
    applyItemLocal(cabinId, d.id, { body: value })
    scheduleCommit()
  }, [cabinId, scheduleCommit])

  const onKind = useCallback((kind: CabinItemKind) => {
    const d = draftRef.current
    if (!d) return
    applyItemLocal(cabinId, d.id, { kind })
    void commitItem(cabinId, d.id, { kind })
  }, [cabinId])

  const remove = useCallback((id: string) => {
    flushCommit()
    flushPendingDelete()
    const hidden = hideItemLocal(cabinId, id)
    if (!hidden) return
    const timer = window.setTimeout(() => {
      pendingRef.current = null
      setPending(null)
      void deleteItemRemote(cabinId, hidden.item.id).catch((err: unknown) => {
        toast.error(`删除失败：${err instanceof Error ? err.message : String(err)}`)
      })
    }, UNDO_MS)
    pendingRef.current = { item: hidden.item, index: hidden.index, timer }
    setPending({ item: hidden.item, index: hidden.index })
    setPicks((prev) => prev.filter((x) => x !== id))
  }, [cabinId, flushCommit, flushPendingDelete])

  const undoDelete = useCallback(() => {
    const p = pendingRef.current
    if (!p) return
    window.clearTimeout(p.timer)
    pendingRef.current = null
    setPending(null)
    restoreItemLocal(cabinId, p.item, p.index)
    activeIdRef.current = p.item.id
    setActiveId(p.item.id)
    loadDraft({ id: p.item.id, title: p.item.title, body: p.item.body })
  }, [cabinId, loadDraft])

  const closeItem = useCallback(async (outcome: 'done' | 'dropped') => {
    const d = draftRef.current
    if (!d || saving) return
    flushCommit()
    setSaving(outcome)
    try {
      await closeItemsRemote(cabinId, [d.id], outcome)
      toast(outcome === 'done' ? '已勾掉 · 记录已留' : '已搁置 · 记录已留')
    } catch (err) {
      toast.error(`关项失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(null)
    }
  }, [cabinId, flushCommit, saving])

  const reopen = useCallback(async () => {
    const d = draftRef.current
    if (!d) return
    const item = await reopenItemRemote(cabinId, d.id)
    if (!item) {
      toast.error('重新打开失败')
      return
    }
    setTab('open')
  }, [cabinId])

  // 投递成功 → 收窗看主对话（回执卡挂在消息后面）。
  const deliverList = useCallback((list: CabinItemDTO[]) => {
    flushCommit()
    const result = deliver(list)
    if (!result.ok) {
      toast.error(result.reason === 'no-chat' ? '主对话未就绪 · 先完成舱初始化' : '没有可投递的事项')
      return
    }
    setPicks([])
    closeModule('items')
    if (result.queued) toast(`主对话在跑 · 已排队（第 ${result.position} 位）`)
    else toast(`已投递 ${list.length} 条 · 收到回执后确认关项`)
  }, [deliver, flushCommit, closeModule])

  const stageList = useCallback((list: CabinItemDTO[]) => {
    flushCommit()
    if (!stage(list)) {
      toast.error('主对话未就绪 · 先完成舱初始化')
      return
    }
    setPicks([])
    closeModule('items')
    toast('已带到输入框 · 发出去才算交付')
  }, [stage, flushCommit, closeModule])

  const togglePick = useCallback((id: string) => {
    const item = items.find((x) => x.id === id)
    if (!isItemOpen(item)) return
    setPicks((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }, [items])

  const switchTab = useCallback((next: Tab) => {
    flushCommit()
    setTab(next)
  }, [flushCommit])

  const canDeliverPicked = picked.length > 0 && chatReady

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="cabin-items-body">
      <div className="flex min-h-0 flex-1 gap-3">
        {/* 左：搜索 / 页签 / 列表 */}
        <aside className="flex w-[286px] shrink-0 flex-col gap-1.5 rounded-xl border-[1.5px] border-pop-bd bg-pop-idle/70 p-1.5">
          <div className="flex items-center gap-1">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索事项"
              aria-label="搜索事项"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 rounded-md border border-pop-bd bg-pop-bg px-2 py-1 text-[11px] text-pop-ink outline-none placeholder:text-pop-dim/70 focus:border-pop-dim"
            />
            <button
              type="button"
              title="新建事项"
              aria-label="新建事项"
              data-testid="cabin-item-new"
              onClick={() => void create()}
              className="grid size-6 shrink-0 place-items-center rounded-md border border-pop-bd text-[13px] text-pop-dim transition-colors hover:border-pop-dim hover:text-pop-ink"
            >
              ＋
            </button>
          </div>

          <div className="flex items-center gap-1" role="tablist" aria-label="事项页签">
            {([
              ['open', '未决', openCount],
              ['record', '记录', recordCount],
              ['all', '全部', items.length],
            ] as Array<[Tab, string, number]>).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                data-testid={`cabin-items-tab-${key}`}
                onClick={() => switchTab(key)}
                className={cn(
                  'flex-1 rounded-md px-1 py-[3px] text-[10px] transition-colors',
                  tab === key
                    ? 'bg-white/[0.08] font-semibold text-pop-ink'
                    : 'text-pop-dim hover:bg-white/[0.04] hover:text-pop-ink',
                )}
              >
                {label} <b className="font-mono text-[9px] font-normal">{count}</b>
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto" role="listbox" aria-label="事项列表">
            {filtered.length === 0 ? (
              <div className="flex flex-col items-center gap-1 px-2 py-8 text-center">
                <span className="text-[17px] text-pop-dim/60">{loading ? '◌' : '⌕'}</span>
                <b className="text-[11px] font-normal text-pop-dim">
                  {loading ? '载入事项…' : error ? '读取失败' : query ? '没有匹配的事项' : tab === 'record' ? '还没有记录' : '这里是空的'}
                </b>
                {error && <span className="text-[9.5px] text-pop-red/80">{error}</span>}
              </div>
            ) : filtered.map((item) => {
              const on = item.id === activeId
              const pickedOn = picks.includes(item.id)
              return (
                <div
                  key={item.id}
                  role="option"
                  aria-selected={on}
                  tabIndex={0}
                  data-testid={`cabin-item-row-${item.id}`}
                  onClick={() => select(item.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(item.id) }
                  }}
                  className={cn(
                    'mb-0.5 grid cursor-pointer grid-cols-[18px_44px_minmax(0,1fr)_auto_auto] items-center gap-1.5 rounded-md px-1.5 py-[5px] text-[10.5px] transition-colors',
                    on ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]',
                    pickedOn && 'ring-1 ring-pop-cyan/40',
                    !isItemOpen(item) && 'opacity-70',
                  )}
                >
                  {isItemOpen(item) ? (
                    <button
                      type="button"
                      title="选中投递"
                      aria-label="选中投递"
                      aria-pressed={pickedOn}
                      onClick={(event) => { event.stopPropagation(); togglePick(item.id) }}
                      className={cn(
                        'grid size-[14px] place-items-center rounded-[4px] border text-[9px] leading-none transition-colors',
                        pickedOn
                          ? 'border-pop-green bg-pop-green/20 text-pop-green'
                          : 'border-pop-bd text-transparent hover:border-pop-dim',
                      )}
                    >
                      ✓
                    </button>
                  ) : (
                    <span className="grid size-[14px] place-items-center text-[9px] text-pop-dim/50" title="已关闭 · 不可投递" aria-hidden="true">✓</span>
                  )}
                  <span className="font-mono text-[9px] text-pop-purple">{itemLabel(item)}</span>
                  <span className="truncate text-pop-ink" title={itemTitle(item)}>{itemTitle(item)}</span>
                  <span className={cn('rounded border px-1 font-mono text-[8px] leading-[13px]', KIND_TONE[item.kind])}>
                    {KIND_LABEL[item.kind]}
                  </span>
                  <span className={cn('rounded border px-1 font-mono text-[8px] leading-[13px]', STATUS_TONE[item.status])}>
                    {STATUS_LABEL[item.status]}
                  </span>
                </div>
              )
            })}
          </div>
        </aside>

        {/* 右：编辑器 */}
        <section className="flex min-w-0 flex-1 flex-col rounded-xl border-[1.5px] border-pop-bd bg-pop-paper p-3">
          {active && draft && draft.id === active.id ? (
            <>
              <div className="flex items-center gap-2">
                <input
                  ref={titleRef}
                  value={draft.title}
                  onChange={(event) => onTitle(event.target.value)}
                  placeholder="一句话说清这条事项"
                  aria-label="事项标题"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 border-0 bg-transparent text-[14px] font-semibold text-pop-ink outline-none placeholder:text-pop-dim/70"
                />
                <span className="shrink-0 font-mono text-[9.5px] text-pop-purple">{itemLabel(active)}</span>
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <span className="text-[10px] text-pop-dim">类型</span>
                {KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={active.kind === kind}
                    onClick={() => onKind(kind)}
                    className={cn(
                      'rounded-md border px-2 py-[2px] text-[10px] transition-colors',
                      active.kind === kind
                        ? cn('font-semibold', KIND_TONE[kind])
                        : 'border-pop-bd text-pop-dim hover:border-pop-dim hover:text-pop-ink',
                    )}
                  >
                    {KIND_LABEL[kind]}
                  </button>
                ))}
                <span className="flex-1" />
                <span className={cn('rounded border px-1.5 py-px font-mono text-[9px]', STATUS_TONE[active.status])}>
                  {STATUS_LABEL[active.status]}
                </span>
              </div>
              <textarea
                value={draft.body}
                onChange={(event) => onBody(event.target.value)}
                placeholder="补充上下文：复现步骤 / 期望行为 / 约束…"
                aria-label="事项正文"
                spellCheck={false}
                className="mt-2.5 min-h-0 flex-1 resize-none rounded-lg border border-pop-bd bg-pop-bg/70 p-2.5 text-[11.5px] leading-relaxed text-pop-ink outline-none placeholder:text-pop-dim/60 focus:border-pop-dim"
              />
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[9.5px] text-pop-dim">
                <span>创建 {fmtStamp(active.created_at)}</span>
                {active.delivered_at && <span className="text-pop-cyan/80">交付 {fmtStamp(active.delivered_at)} · 主对话</span>}
                {active.closed_at && (
                  <span className={active.status === 'done' ? 'text-pop-green/80' : 'text-pop-dim/80'}>
                    关闭 {fmtStamp(active.closed_at)} · {STATUS_LABEL[active.status]}
                  </span>
                )}
              </div>
              <div className="mt-2.5 flex items-center gap-1.5 border-t border-pop-bd/60 pt-2.5">
                {isItemOpen(active) ? (
                  <>
                    <button
                      type="button"
                      className="rounded-md bg-pop-green px-2.5 py-1 text-[10.5px] font-semibold text-pop-bg transition-opacity hover:opacity-90 disabled:opacity-40"
                      disabled={active.status === 'delivered' || !chatReady}
                      title={active.status === 'delivered' ? '已交付，等回执' : !chatReady ? '主对话未就绪' : '投递给主对话'}
                      data-testid="cabin-item-deliver"
                      onClick={() => deliverList([active])}
                    >
                      投递给主对话
                    </button>
                    <button
                      type="button"
                      className="rounded-md border border-pop-bd px-2.5 py-1 text-[10.5px] text-pop-dim transition-colors hover:border-pop-dim hover:text-pop-ink disabled:opacity-40"
                      disabled={active.status === 'delivered' || !chatReady}
                      data-testid="cabin-item-stage"
                      onClick={() => stageList([active])}
                    >
                      带到输入框
                    </button>
                    <button
                      type="button"
                      className="rounded-md border border-pop-green/40 px-2.5 py-1 text-[10.5px] text-pop-green transition-colors hover:bg-pop-green/10 disabled:opacity-40"
                      disabled={saving !== null}
                      data-testid="cabin-item-done"
                      onClick={() => void closeItem('done')}
                    >
                      ✓ 完成
                    </button>
                    <button
                      type="button"
                      className="rounded-md border border-pop-bd px-2.5 py-1 text-[10.5px] text-pop-dim transition-colors hover:border-pop-dim hover:text-pop-ink disabled:opacity-40"
                      disabled={saving !== null}
                      data-testid="cabin-item-drop"
                      onClick={() => void closeItem('dropped')}
                    >
                      搁置
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="rounded-md border border-pop-bd px-2.5 py-1 text-[10.5px] text-pop-dim transition-colors hover:border-pop-dim hover:text-pop-ink"
                    data-testid="cabin-item-reopen"
                    onClick={() => void reopen()}
                  >
                    重新打开
                  </button>
                )}
                <span className="flex-1" />
                <button
                  type="button"
                  className="rounded-md px-2 py-1 text-[10px] text-pop-red/80 transition-colors hover:bg-pop-red/10 hover:text-pop-red"
                  data-testid="cabin-item-delete"
                  onClick={() => remove(active.id)}
                >
                  删除
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center">
              <span className="text-[22px] text-pop-dim/50">☑</span>
              <b className="text-[12px] font-normal text-pop-dim">还没有选中事项</b>
              <span className="text-[10.5px] text-pop-dim/70">左边点一条，或者新建一条小待办。</span>
            </div>
          )}
        </section>
      </div>

      {/* 底：已选 + 投递两档 */}
      <div className="mt-2.5 flex shrink-0 items-center gap-2 rounded-lg border border-pop-bd/70 bg-pop-idle/60 px-2.5 py-1.5 text-[10px] text-pop-dim">
        <span>已选 <b className="text-pop-ink">{picked.length}</b> 条</span>
        <span className="text-pop-dim/70">主对话 · {chatReady ? (busy ? '正在跑 · 投递将排队' : '空闲') : '未就绪'}</span>
        <span className="flex-1" />
        <button
          type="button"
          className="rounded-md border border-pop-bd px-2.5 py-1 text-[10px] text-pop-dim transition-colors hover:border-pop-dim hover:text-pop-ink disabled:opacity-40"
          disabled={!canDeliverPicked}
          data-testid="cabin-items-stage-picked"
          onClick={() => stageList(picked)}
        >
          带到输入框
        </button>
        <button
          type="button"
          className="rounded-md bg-pop-green px-2.5 py-1 text-[10px] font-semibold text-pop-bg transition-opacity hover:opacity-90 disabled:opacity-40"
          disabled={!canDeliverPicked}
          data-testid="cabin-items-deliver-picked"
          onClick={() => deliverList(picked)}
        >
          投递给主对话 →
        </button>
      </div>

      {pending && (
        <div className="mt-1.5 flex items-center gap-2 rounded-md border border-pop-amber/30 px-2.5 py-1 text-[10px] text-pop-dim" role="status">
          已删除「{itemTitle(pending.item)}」
          <button type="button" className="text-pop-cyan hover:underline" onClick={undoDelete}>撤销</button>
        </div>
      )}
    </div>
  )
}
