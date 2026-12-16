'use client'

// 全舱终端窗（原型 docs/cabin-design/cockpit-terminal.html）
//
// 入口：右栏「终端」（CockpitMenuRail，紧跟「调试」下方）/ 底部停靠条 / Ctrl+`。
// Header 按用户要求简化：标签页（多 tab）· ＋（新建并选 Shell）… 最右 「— 收起」
// 单 tab 关闭 / 重命名 = 右键该标签页 → 右键菜单（后续可继续加项）。
// 最小化 → 底部停靠条，所有 tab 会话保持运行；点停靠条或右栏「终端」原样展开。
// Esc = 隐藏弹窗（等同「收起」，会话不中断）；菜单 / 重命名态下 Esc 先关菜单。
// 最后一个 tab 关掉 → 窗口与停靠条一起消失。

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  TERMINAL_SHELL_OPTIONS,
  type TerminalShellId,
} from '@/lib/terminal-api'
import {
  bindTerminalCabin,
  closeTerminalTab,
  createTerminalTab,
  expandTerminal,
  minimizeTerminal,
  renameTerminalTab,
  resetTerminalOnUnmount,
  switchTerminalTab,
  terminateTerminalsOnPageHide,
  useTerminalState,
} from './terminal-controller'
import { TerminalTabPane } from './TerminalTabPane'

function statusText(status: string | undefined): string {
  switch (status) {
    case 'ready': return '● 已连接'
    case 'connecting': return '○ 连接中'
    case 'exited': return '○ 已结束'
    case 'error': return '○ 启动失败'
    default: return '○ 未连接'
  }
}

function statusClass(status: string | undefined): string {
  if (status === 'ready') return 'ok'
  if (status === 'error') return 'err'
  return ''
}

export function CockpitTerminal({ cabinId }: { cabinId: string }) {
  const state = useTerminalState()
  const [menuOpen, setMenuOpen] = useState(false)
  const [tabMenu, setTabMenu] = useState<{ tabId: string; left: number; top: number } | null>(null)
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const menuWrapRef = useRef<HTMLDivElement | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement | null>(null)
  const winRef = useRef<HTMLDivElement | null>(null)
  const activeTab = state.tabs.find((tab) => tab.id === state.activeId) ?? null

  useEffect(() => {
    bindTerminalCabin(cabinId)
    const onPageHide = () => terminateTerminalsOnPageHide()
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      resetTerminalOnUnmount()
    }
  }, [cabinId])

  // 点外面 / Esc 收起 ＋ 菜单与标签页右键菜单。
  useEffect(() => {
    if (!menuOpen && !tabMenu) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (menuOpen && !(target instanceof Node && menuWrapRef.current?.contains(target))) {
        setMenuOpen(false)
      }
      if (tabMenu && !(target instanceof Node && ctxMenuRef.current?.contains(target))) {
        setTabMenu(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        setTabMenu(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen, tabMenu])

  // 窗口收起 / 关闭最后一个 tab 时顺手收起菜单与重命名态。
  useEffect(() => {
    if (!state.open) {
      setMenuOpen(false)
      setTabMenu(null)
      setRenamingTabId(null)
    }
  }, [state.open])

  // tab 被关闭 / 换舱清空后，清掉指向已消失 tab 的菜单与重命名态。
  useEffect(() => {
    if (tabMenu && !state.tabs.some((tab) => tab.id === tabMenu.tabId)) setTabMenu(null)
    if (renamingTabId && !state.tabs.some((tab) => tab.id === renamingTabId)) setRenamingTabId(null)
  }, [state.tabs, tabMenu, renamingTabId])

  // Esc 隐藏终端弹窗（= 收起，会话保持运行）。
  // capture 阶段拦截，避免 xterm 把 Esc 当成终端输入，也避免违反「按 Esc 收起」的预期；
  // 菜单 / 重命名态下不接入，Esc 先由它们的逻辑关闭菜单 / 取消重命名。
  useEffect(() => {
    if (!state.open || menuOpen || tabMenu || renamingTabId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      // 终端内搜索条打开且焦点在搜索条里：Esc 先关搜索，不收窗。
      if (event.target instanceof Element && event.target.closest('[data-escape-stop]')) return
      event.preventDefault()
      event.stopPropagation()
      minimizeTerminal()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [state.open, menuOpen, tabMenu, renamingTabId])

  const createTab = (shell: TerminalShellId) => {
    setMenuOpen(false)
    void createTerminalTab(shell)
  }

  const openTabMenu = (event: ReactMouseEvent<HTMLButtonElement>, tabId: string) => {
    event.preventDefault()
    event.stopPropagation()
    setMenuOpen(false)
    const win = winRef.current
    const rect = event.currentTarget.getBoundingClientRect()
    const winRect = win?.getBoundingClientRect()
    const menuWidth = 150
    const left = winRect
      ? Math.max(8, Math.min(rect.left - winRect.left, winRect.width - menuWidth - 8))
      : event.clientX
    const top = winRect ? Math.max(4, rect.bottom - winRect.top + 4) : event.clientY
    setTabMenu({ tabId, left, top })
  }

  const startRename = (tabId: string) => {
    const tab = state.tabs.find((item) => item.id === tabId)
    if (!tab) return
    setTabMenu(null)
    setRenameDraft(tab.name)
    setRenamingTabId(tabId)
  }

  const commitRename = () => {
    if (renamingTabId) renameTerminalTab(renamingTabId, renameDraft)
    setRenamingTabId(null)
  }

  const cancelRename = () => setRenamingTabId(null)

  const onRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      commitRename()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancelRename()
    }
  }

  const showDock = state.minimized && !state.open && state.tabs.length > 0

  return (
    <>
      <div
        ref={winRef}
        className={`ck12-termwin${state.open ? '' : ' is-hidden'}`}
        data-testid="cockpit-terminal-window"
        role="dialog"
        aria-label="终端"
        aria-hidden={state.open ? undefined : true}
      >
        <div className="ck12-term-h">
          <div className="ck12-termtabs" role="tablist" aria-label="终端标签页">
            {state.tabs.map((tab) => {
              const isActive = tab.id === state.activeId
              const tabTitle = `${tab.name}${tab.cwd ? ` · ${tab.cwd}` : ''}（右键：重命名 / 关闭）`
              if (renamingTabId === tab.id) {
                return (
                  <div
                    key={tab.id}
                    role="tab"
                    aria-selected={isActive}
                    className={`ck12-termtab is-renaming${isActive ? ' is-active' : ''}`}
                    data-testid={`cockpit-terminal-tab-${tab.id}`}
                  >
                    <span className="ledot" aria-hidden="true" />
                    <input
                      type="text"
                      className="ck12-termrename"
                      data-testid={`cockpit-terminal-rename-input-${tab.id}`}
                      value={renameDraft}
                      maxLength={32}
                      autoFocus
                      aria-label="重命名标签页"
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={onRenameKeyDown}
                      onBlur={commitRename}
                      onClick={(event) => event.stopPropagation()}
                    />
                  </div>
                )
              }
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`ck12-termtab${isActive ? ' is-active' : ''}${tab.status === 'exited' || tab.status === 'error' ? ' is-dead' : ''}`}
                  title={tabTitle}
                  data-testid={`cockpit-terminal-tab-${tab.id}`}
                  onClick={() => switchTerminalTab(tab.id)}
                  onContextMenu={(event) => openTabMenu(event, tab.id)}
                >
                  <span className="ledot" aria-hidden="true" />
                  {tab.name}
                </button>
              )
            })}
          </div>

          <div className="ck12-termnewwrap" ref={menuWrapRef}>
            <button
              type="button"
              className="ck12-termadd"
              title="新建终端标签页"
              aria-label="新建终端标签页"
              aria-expanded={menuOpen}
              data-testid="cockpit-terminal-new-tab"
              onClick={(event) => {
                event.stopPropagation()
                setMenuOpen((open) => !open)
              }}
            >
              ＋
            </button>
            {menuOpen && (
              <div className="ck12-termmenu" role="menu" data-testid="cockpit-terminal-new-menu">
                {TERMINAL_SHELL_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="menuitem"
                    data-testid={`cockpit-terminal-new-${option.id}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      createTab(option.id)
                    }}
                  >
                    <span className="k" aria-hidden="true">{option.hint}</span>
                    新建 · {option.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <span className="sp" />

          <button
            type="button"
            className="ck12-termmin"
            title="缩小到底部停靠条 · 所有会话保持运行（Ctrl+` / Esc）"
            data-testid="cockpit-terminal-minimize"
            onClick={minimizeTerminal}
          >
            — 收起
          </button>
        </div>

        {tabMenu && (
          <div
            ref={ctxMenuRef}
            className="ck12-termctx"
            role="menu"
            data-testid="cockpit-terminal-tab-menu"
            style={{ left: tabMenu.left, top: tabMenu.top }}
          >
            <button
              type="button"
              role="menuitem"
              data-testid="cockpit-terminal-tab-menu-rename"
              onClick={() => startRename(tabMenu.tabId)}
            >
              重命名
            </button>
            <button
              type="button"
              role="menuitem"
              className="is-danger"
              data-testid="cockpit-terminal-tab-menu-close"
              onClick={() => {
                const id = tabMenu.tabId
                setTabMenu(null)
                closeTerminalTab(id)
              }}
            >
              关闭标签页
            </button>
          </div>
        )}

        <div className="ck12-term-body" data-testid="cockpit-terminal-body">
          {state.tabs.length === 0 && (
            <div className="ck12-term-empty">没有终端标签页 · 点 ＋ 新建</div>
          )}
          {state.tabs.map((tab) => {
            const isActive = tab.id === state.activeId
            return (
              <div
                key={tab.id}
                className={`ck12-term-pane${isActive ? ' is-active' : ''}`}
                data-testid={`cockpit-terminal-pane-${tab.id}`}
              >
                {tab.status === 'connecting' && (
                  <div className="ck12-term-state">正在启动终端会话…</div>
                )}
                {tab.status === 'error' && (
                  <div className="ck12-term-state is-err" data-testid={`cockpit-terminal-error-${tab.id}`}>
                    <b>终端启动失败</b>
                    <span>{tab.error ?? '未知错误'}</span>
                    <span className="hint">可右键标签页 → 关闭标签页，或 ＋ 换一个 Shell 重试。</span>
                  </div>
                )}
                {tab.status === 'exited' && (
                  <div className="ck12-term-exited" data-testid={`cockpit-terminal-exited-${tab.id}`}>
                    会话已结束（退出码 {tab.exitCode ?? 0}）· 右键标签页可关闭
                  </div>
                )}
                <TerminalTabPane
                  tab={tab}
                  active={state.open && isActive}
                />
              </div>
            )
          })}
        </div>

        <div className="ck12-term-foot">
          <span className={`ck12-termconn ${statusClass(activeTab?.status)}`}>
            {statusText(activeTab?.status)}
          </span>
          <span className="sp" />
          <span>Ctrl+F 搜索 · Ctrl+Shift+C/V 复制粘贴 · Esc 收起不杀会话 · 右键标签页可关闭 / 重命名</span>
          <span className="kbd">关闭标签页 = taskkill /T /F 清理进程树</span>
        </div>
      </div>

      {showDock && (
        <button
          type="button"
          className="ck12-termdock"
          title="展开终端（所有会话保持运行）"
          data-testid="cockpit-terminal-dock"
          onClick={expandTerminal}
        >
          <span className="led" aria-hidden="true" />
          <span>终端 · {state.tabs.length} 个会话</span>
          <span className="hint">运行中 · 点击展开（会话未中断）</span>
        </button>
      )}
    </>
  )
}
