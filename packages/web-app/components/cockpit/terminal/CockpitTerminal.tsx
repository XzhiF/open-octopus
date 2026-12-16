'use client'

// 全舱终端窗（原型 docs/cabin-design/cockpit-terminal.html）
//
// 入口：右栏「终端」（CockpitMenuRail，紧跟「调试」下方）/ 底部停靠条 / Ctrl+`。
// Header 按用户要求简化：
//   最左 红底 ✕（关闭当前标签页）· 标签页（多 tab）· ＋（新建并选 Shell）… 最右 「— 收起」
// 最小化 → 底部停靠条，所有 tab 会话保持运行；点停靠条或右栏「终端」原样展开。
// 最后一个 tab 关掉 → 窗口与停靠条一起消失。

import { useEffect, useRef, useState } from 'react'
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
  const menuWrapRef = useRef<HTMLDivElement | null>(null)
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

  // 点外面 / Esc 收起 ＋ 菜单。
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && menuWrapRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  // 窗口收起 / 关闭最后一个 tab 时顺手收起菜单。
  useEffect(() => {
    if (!state.open) setMenuOpen(false)
  }, [state.open])

  const createTab = (shell: TerminalShellId) => {
    setMenuOpen(false)
    void createTerminalTab(shell)
  }

  const showDock = state.minimized && !state.open && state.tabs.length > 0

  return (
    <>
      <div
        className={`ck12-termwin${state.open ? '' : ' is-hidden'}`}
        data-testid="cockpit-terminal-window"
        role="dialog"
        aria-label="终端"
        aria-hidden={state.open ? undefined : true}
      >
        <div className="ck12-term-h">
          <button
            type="button"
            className="ck12-termclose"
            title="关闭当前标签页（结束该终端会话）"
            aria-label="关闭当前标签页"
            data-testid="cockpit-terminal-close-tab"
            disabled={state.tabs.length === 0}
            onClick={() => closeTerminalTab()}
          >
            ✕
          </button>

          <div className="ck12-termtabs" role="tablist" aria-label="终端标签页">
            {state.tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={tab.id === state.activeId}
                className={`ck12-termtab${tab.id === state.activeId ? ' is-active' : ''}${tab.status === 'exited' || tab.status === 'error' ? ' is-dead' : ''}`}
                title={tab.sessionId ? `${tab.name} · ${tab.cwd ?? ''}` : tab.name}
                data-testid={`cockpit-terminal-tab-${tab.id}`}
                onClick={() => switchTerminalTab(tab.id)}
              >
                <span className="ledot" aria-hidden="true" />
                {tab.name}
              </button>
            ))}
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
            title="缩小到底部停靠条 · 所有会话保持运行（Ctrl+`）"
            data-testid="cockpit-terminal-minimize"
            onClick={minimizeTerminal}
          >
            — 收起
          </button>
        </div>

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
                    <span className="hint">可点最左 ✕ 关闭此标签页，或 ＋ 换一个 Shell 重试。</span>
                  </div>
                )}
                {tab.status === 'exited' && (
                  <div className="ck12-term-exited" data-testid={`cockpit-terminal-exited-${tab.id}`}>
                    会话已结束（退出码 {tab.exitCode ?? 0}）· 点最左 ✕ 关闭此标签页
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
          <span>收起不杀会话 · 关闭标签页才结束该会话</span>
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
