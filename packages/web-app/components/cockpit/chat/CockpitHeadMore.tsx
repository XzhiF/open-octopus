'use client'

// v23-headfit（2026-12-11 用户 IT-6）：窗头上的 ⋯ 与它的小菜单。
//
// 与 head-fit.ts 的分工：
//   · head-fit.ts 只负责「量」——决定哪些项收起来（打 is-fit-off / is-fit-ghost）；
//   · 这里只负责「露出入口」——⋯ 按钮 + 一个小菜单，把收起来的项列出来。
// 菜单**不维护第二份条目表**：打开的那一刻从窗头 DOM 读 data-fit-* 属性，
// 所以窗头的增删改会自动反映到菜单里，两处永远不会不同步。
//
// 为什么 portal 到 body + position:fixed：窗根是 overflow:hidden（圆角要裁），
// 窗头本身也 overflow:hidden（收纳要裁），菜单如果留在里面就被裁掉；
// body 层 + fixed 不受任何祖先裁剪，且 z-index 稳压浮窗（与 Radix 下拉同法）。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCockpitState } from '../state/CockpitStateProvider'
import { readFitEntries, runFitEntry, type FitId } from './head-fit'

/** 压过所有浮窗（坞内窗最高 134）与右栏（160）/ 面板（201）。 */
const HEAD_MENU_LAYER = 66
const MENU_GAP = 6
const MENU_MIN_W = 210
const MENU_MAX_W = 320

export interface CockpitHeadMoreProps {
  hidden: readonly FitId[]
  /** 窗头元素（读条目 / 代理点击用）。 */
  headRef: React.RefObject<HTMLDivElement | null>
  /** 参与测试与日志的名字（comms / win-xxx / gate-xxx）。 */
  scope: string
  /** ⋯ 相对窗头右缘的宿主角色的提示语。 */
  title?: string
}

interface MenuGeo {
  left: number
  top: number
  width: number
  maxHeight: number
  above: boolean
}

export function CockpitHeadMore({ hidden, headRef, scope, title }: CockpitHeadMoreProps) {
  const { layer } = useCockpitState()
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [geo, setGeo] = useState<MenuGeo | null>(null)

  const close = useCallback(() => setOpen(false), [])

  // 条目随窗头 DOM 现读（hidden 变了 / 窗头内容变了都重读）。
  const entries = open ? readFitEntries(headRef.current, hidden) : []

  // 位置：以 ⋯ 为锚点向下展开，夹在视口内；下方放不开就向上翻。
  useLayoutEffect(() => {
    if (!open) return
    const btn = btnRef.current
    if (!btn) return
    const place = () => {
      const rect = btn.getBoundingClientRect()
      const rows = Math.max(1, (hidden.length || 1))
      const width = Math.min(MENU_MAX_W, Math.max(MENU_MIN_W, window.innerWidth - 16))
      const wanted = 34 + rows * 30 + 26
      const below = window.innerHeight - rect.bottom - MENU_GAP - 8
      const above = rect.top - MENU_GAP - 8
      const flip = below < Math.min(wanted, 180) && above > below
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
      const maxHeight = Math.max(120, Math.min(wanted, flip ? above : below))
      setGeo({
        left: Math.round(left),
        top: Math.round(flip ? rect.top - MENU_GAP - maxHeight : rect.bottom + MENU_GAP),
        width: Math.round(width),
        maxHeight: Math.round(maxHeight),
        above: flip,
      })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, hidden.length])

  // 点外部 / Esc 收起（Esc 走层栈，先于窗自己的「停流 / 收窗」）。
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && (btnRef.current?.contains(target) || menuRef.current?.contains(target))) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open])
  useEffect(() => {
    if (!open) return
    return layer.register(`cockpit-head-more-${scope}`, HEAD_MENU_LAYER, close)
  }, [open, layer, scope, close])

  // 收起态变化（比如窗又变宽，项回到条上）时菜单自然没内容 → 关掉。
  useEffect(() => {
    if (open && hidden.length === 0) setOpen(false)
  }, [open, hidden.length])

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`ck12-fitmore${open ? ' is-open' : ''}`}
        data-testid={`cockpit-head-more-${scope}`}
        // 量宽度时 head-fit 会把它强行展开（它是条上真实占位），量完再由 React 收回去。
        data-fit-more="1"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={hidden.length ? `还有 ${hidden.length} 项` : '更多'}
        title={title ?? (hidden.length ? `窗头放不下 ${hidden.length} 项，点开看` : '更多')}
        // 没有收起项时整颗按钮不占位（不预留宽度 → 不会为了这颗按钮多收一项）。
        hidden={hidden.length === 0 && !open}
        onClick={(event) => {
          event.stopPropagation()
          setOpen((prev) => !prev)
        }}
      >
        ⋯
        {hidden.length > 0 && <b>{hidden.length}</b>}
      </button>
      {open && geo && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          className={`ck12-fitmenu${geo.above ? ' is-above' : ''}`}
          role="menu"
          aria-label="窗头放不下的选项"
          data-testid={`cockpit-head-menu-${scope}`}
          style={{ left: geo.left, top: geo.top, width: geo.width, maxHeight: geo.maxHeight }}
        >
          <div className="ck12-fitmenu-h">
            <b>放不下的选项</b>
            <span>{entries.length} 项</span>
          </div>
          <div className="ck12-fitmenu-list">
            {entries.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="menuitem"
                className="ck12-fitmenu-row"
                data-testid={`cockpit-head-menu-row-${scope}-${entry.id}`}
                title={entry.hint || entry.label}
                onClick={() => {
                  setOpen(false)
                  runFitEntry(entry)
                }}
              >
                <span className="ck12-fitmenu-g" aria-hidden="true">{entry.glyph}</span>
                <span className="ck12-fitmenu-t">{entry.label}</span>
                {entry.hint && <span className="ck12-fitmenu-k">{entry.hint}</span>}
              </button>
            ))}
          </div>
          <div className="ck12-fitmenu-f">点空白 / Esc 关闭 · 窗变宽了自动回到窗头</div>
        </div>,
        document.body,
      )}
    </>
  )
}
