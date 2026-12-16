'use client'

// 单个终端标签页的 xterm 视图。
//
// 生命周期：
//   · tab.sessionId 到手后建 xterm + 连 WS（/api/terminal/ws/:sessionId）；
//   · 服务端先发 ready{buffer}（256KB ring buffer 回放），再持续推 data；
//   · 用户输入 → WS input；容器尺寸变化 → FitAddon.fit() + WS resize；
//   · 窗口收起 / 切 tab 时组件仍挂载（只是 display:none），xterm 缓冲不丢；
//   · 卸载（关闭 tab / 离开舱）→ 关 WS（服务端会话由 controller 的 DELETE 结束）。
//
// 与目录窗 / 便签窗同一套「不杀会话」语义：最小化 ≠ 销毁。

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { ClipboardAddon } from '@xterm/addon-clipboard'
import '@xterm/xterm/css/xterm.css'
import {
  markTerminalTabError,
  markTerminalTabExited,
  type TerminalTab,
} from './terminal-controller'
import { deleteTerminalSession, terminalWsUrl } from '@/lib/terminal-api'

const TERM_THEME = {
  background: '#0b0a1a',
  foreground: '#e6e4f5',
  cursor: '#2ee6d6',
  cursorAccent: '#0b0a1a',
  selectionBackground: 'rgba(46, 230, 214, 0.28)',
  black: '#0b0a1a',
  red: '#ff5c7a',
  green: '#5ef2a0',
  yellow: '#ffb020',
  blue: '#5aa7ff',
  magenta: '#b38cff',
  cyan: '#2ee6d6',
  white: '#e6e4f5',
  brightBlack: '#6c6a85',
  brightRed: '#ff7d97',
  brightGreen: '#84f7b6',
  brightYellow: '#ffd166',
  brightBlue: '#82bcff',
  brightMagenta: '#c9aaff',
  brightCyan: '#6ff2e6',
  brightWhite: '#ffffff',
} as const

interface ServerMessage {
  type?: string
  data?: string
  buffer?: string
  exitCode?: number
  message?: string
  session?: { alive?: boolean; exitCode?: number | null }
}

const SEARCH_DECORATIONS = {
  matchBackground: '#134e4a',
  matchBorder: '#2ee6d6',
  matchOverviewRuler: '#2ee6d6',
  activeMatchBackground: '#7a4b00',
  activeMatchBorder: '#ffd166',
  activeMatchColorOverviewRuler: '#ffd166',
}

function makeSearchOptions(incremental: boolean) {
  return {
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    incremental,
    decorations: SEARCH_DECORATIONS,
  }
}

function isAllowedExternalUrl(uri: string): boolean {
  try {
    const url = new URL(uri)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export function TerminalTabPane({
  tab,
  active,
}: {
  tab: TerminalTab
  active: boolean
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchAddonRef = useRef<SearchAddon | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const fitAndResizeRef = useRef<() => void>(() => {})
  const sessionId = tab.sessionId

  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResult, setSearchResult] = useState<{ index: number; count: number } | null>(null)

  const runSearch = (direction: 'next' | 'prev', query: string) => {
    const addon = searchAddonRef.current
    if (!addon) return
    if (!query) {
      addon.clearDecorations()
      setSearchResult(null)
      return
    }
    if (direction === 'next') addon.findNext(query, makeSearchOptions(false))
    else addon.findPrevious(query, makeSearchOptions(false))
  }

  const onSearchQueryChange = (value: string) => {
    setSearchQuery(value)
    const addon = searchAddonRef.current
    if (!addon) return
    if (!value) {
      addon.clearDecorations()
      setSearchResult(null)
      return
    }
    addon.findNext(value, makeSearchOptions(true))
  }

  const closeSearch = () => {
    try { searchAddonRef.current?.clearDecorations() } catch {}
    setSearchOpen(false)
    setSearchQuery('')
    setSearchResult(null)
    requestAnimationFrame(() => termRef.current?.focus())
  }

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeSearch()
      return
    }
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault()
      event.stopPropagation()
      runSearch(event.shiftKey ? 'prev' : 'next', searchQuery)
    }
  }

  // 搜索条出现后把焦点落到输入框（Ctrl+F 的 rAF 兜底；也覆盖搜索条重新渲染）。
  useEffect(() => {
    if (!searchOpen) return
    const input = searchInputRef.current
    if (input) {
      input.focus()
      input.select()
    }
  }, [searchOpen])

  const searchCountText = !searchQuery
    ? ''
    : !searchResult || searchResult.count === 0
      ? '无匹配'
      : searchResult.index < 0
        ? `${searchResult.count}+ 匹配`
        : `${searchResult.index + 1} / ${searchResult.count}`

  // 建 xterm + 连 WS（只在拿到 sessionId 后做一次）。
  useEffect(() => {
    const host = hostRef.current
    if (!host || !sessionId) return

    let disposed = false
    let wsErrored = false
    const term = new Terminal({
      fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace',
      fontSize: 12,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      convertEol: false,
      // SearchAddon 的匹配高亮（registerDecoration）走 proposed API。
      allowProposedApi: true,
      theme: TERM_THEME,
    })
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.open(host)
    termRef.current = term
    fitRef.current = fitAddon

    const searchAddon = new SearchAddon()
    const webLinksAddon = new WebLinksAddon((event, uri) => {
      event.preventDefault()
      if (!isAllowedExternalUrl(uri)) return
      window.open(uri, '_blank', 'noopener,noreferrer')
    })
    term.loadAddon(searchAddon)
    term.loadAddon(webLinksAddon)
    term.loadAddon(new ClipboardAddon())
    searchAddonRef.current = searchAddon
    const searchResultsSub = searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
      if (!disposed) setSearchResult({ index: resultIndex, count: resultCount })
    })

    // 终端内的快捷键：Ctrl+F 搜索；复制 Ctrl+Shift+C / Ctrl+Insert（macOS ⌘C）；
    // 粘贴 Ctrl+Shift+V / Shift+Insert（macOS ⌘V）。Tab 等其余键一律交回 xterm → shell。
    const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      const key = event.key.toLowerCase()
      if (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && key === 'f') {
        event.preventDefault()
        setSearchOpen(true)
        requestAnimationFrame(() => {
          const input = searchInputRef.current
          if (input) {
            input.focus()
            input.select()
          }
        })
        return false
      }
      const copyCombo =
        (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && key === 'c') ||
        (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && key === 'insert') ||
        (isMac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === 'c')
      const pasteCombo =
        (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && key === 'v') ||
        (event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && key === 'insert') ||
        (isMac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === 'v')
      if (copyCombo) {
        event.preventDefault()
        if (term.hasSelection()) {
          const selected = term.getSelection()
          if (selected && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(selected).catch(() => {})
          }
        }
        return false
      }
      if (pasteCombo) {
        event.preventDefault()
        void navigator.clipboard?.readText?.().then((text) => {
          if (!disposed && text) term.paste(text)
        }).catch(() => {})
        return false
      }
      return true
    })

    term.writeln(`\x1b[2m── ${tab.name} · ${tab.cwd ?? ''} ──\x1b[0m`)

    let gotReady = false
    let processExited = false
    const lastSize = { cols: 0, rows: 0 }

    const fitAndResize = () => {
      if (disposed) return
      const rect = host.getBoundingClientRect()
      if (rect.width < 24 || rect.height < 24) return
      try {
        const proposed = fitAddon.proposeDimensions()
        if (!proposed || !Number.isFinite(proposed.cols) || proposed.cols < 2 || proposed.rows < 1) {
          return
        }
        fitAddon.fit()
      } catch {
        return
      }
      const ws = wsRef.current
      if (
        ws && ws.readyState === WebSocket.OPEN &&
        (lastSize.cols !== term.cols || lastSize.rows !== term.rows)
      ) {
        lastSize.cols = term.cols
        lastSize.rows = term.rows
        try {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }))
        } catch {
          // WS 正在关闭：忽略
        }
      }
    }
    fitAndResizeRef.current = fitAndResize

    const ws = new WebSocket(terminalWsUrl(sessionId))
    wsRef.current = ws

    ws.onopen = () => {
      if (disposed) return
      // 先按容器尺寸报一次 cols/rows，再等 ready 回放（ready 后还会再 fit 一次）。
      requestAnimationFrame(() => {
        if (disposed) return
        try { fitAddon.fit() } catch {}
        lastSize.cols = term.cols
        lastSize.rows = term.rows
        try {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }))
        } catch {}
      })
    }

    ws.onmessage = (event) => {
      if (disposed) return
      let msg: ServerMessage
      try {
        msg = JSON.parse(String(event.data)) as ServerMessage
      } catch {
        return
      }
      if (msg.type === 'ready') {
        gotReady = true
        if (typeof msg.buffer === 'string' && msg.buffer.length > 0) {
          term.write(msg.buffer)
        }
        if (msg.session && msg.session.alive === false) {
          processExited = true
          markTerminalTabExited(tab.id, msg.session.exitCode ?? 0)
        }
      } else if (msg.type === 'data') {
        if (typeof msg.data === 'string') term.write(msg.data)
      } else if (msg.type === 'exit') {
        processExited = true
        const code = typeof msg.exitCode === 'number' ? msg.exitCode : 0
        term.writeln(`\r\n\x1b[2m[会话结束 · 退出码 ${code}]\x1b[0m`)
        markTerminalTabExited(tab.id, code)
      } else if (msg.type === 'error') {
        processExited = true
        markTerminalTabError(tab.id, msg.message ?? '终端会话异常')
      }
    }

    ws.onerror = () => {
      if (disposed) return
      wsErrored = true
      if (!gotReady && !processExited) {
        markTerminalTabError(tab.id, '无法连接终端会话（WS 握手失败）')
      }
    }

    ws.onclose = () => {
      if (disposed) return
      if (!processExited && gotReady) {
        term.writeln('\r\n\x1b[2m[连接已断开]\x1b[0m')
        markTerminalTabError(tab.id, '终端连接已断开（会话可能已结束）')
      } else if (!processExited && !gotReady) {
        // 握手失败时 onerror 已经写过准确原因，不要在 onclose 再覆盖成
        // 「会话已结束或不存在」；顺手 DELETE 掉服务端可能已创建的会话，避免孤儿 PTY。
        if (!wsErrored) markTerminalTabError(tab.id, '终端会话已结束或不存在')
        void deleteTerminalSession(sessionId)
      }
    }

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'input', data }))
        } catch {
          // ignore
        }
      }
    })

    const observer = new ResizeObserver(() => fitAndResize())
    observer.observe(host)

    return () => {
      disposed = true
      try { searchResultsSub.dispose() } catch {}
      try { dataSub.dispose() } catch {}
      observer.disconnect()
      try { ws.onopen = null; ws.onmessage = null; ws.onerror = null; ws.onclose = null } catch {}
      try { ws.close() } catch {}
      wsRef.current = null
      try { term.dispose() } catch {}
      termRef.current = null
      fitRef.current = null
      searchAddonRef.current = null
      fitAndResizeRef.current = () => {}
      // 让 host 回到干净状态（xterm.open 追加的 DOM 已随 dispose 清掉）。
      host.innerHTML = ''
    }
  }, [sessionId, tab.id, tab.name, tab.cwd])

  // 激活 / 窗口展开后：重新量尺寸并聚焦（隐藏时 host 尺寸为 0，fit 要推迟到这里）。
  useEffect(() => {
    if (!active) return
    const raf = requestAnimationFrame(() => {
      fitAndResizeRef.current()
      termRef.current?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [active, sessionId, tab.status])

  return (
    <>
      <div
        ref={hostRef}
        className="ck12-term-xterm"
        data-testid={`cockpit-terminal-term-${tab.id}`}
      />
      {searchOpen && (
        <div
          className="ck12-term-search"
          role="search"
          aria-label="终端内搜索"
          data-testid="cockpit-terminal-search"
          data-escape-stop=""
          onKeyDown={onSearchKeyDown}
        >
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            placeholder="在终端中查找"
            aria-label="在终端中查找"
            spellCheck={false}
            autoComplete="off"
            data-testid="cockpit-terminal-search-input"
            onChange={(event) => onSearchQueryChange(event.target.value)}
          />
          <span
            className="ck12-term-search-count"
            aria-live="polite"
            data-testid="cockpit-terminal-search-count"
          >
            {searchCountText}
          </span>
          <button
            type="button"
            title="上一个（Shift+Enter）"
            aria-label="上一个匹配"
            data-testid="cockpit-terminal-search-prev"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => runSearch('prev', searchQuery)}
          >
            ↑
          </button>
          <button
            type="button"
            title="下一个（Enter）"
            aria-label="下一个匹配"
            data-testid="cockpit-terminal-search-next"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => runSearch('next', searchQuery)}
          >
            ↓
          </button>
          <button
            type="button"
            className="is-close"
            title="关闭（Esc）"
            aria-label="关闭搜索"
            data-testid="cockpit-terminal-search-close"
            onMouseDown={(event) => event.preventDefault()}
            onClick={closeSearch}
          >
            ×
          </button>
        </div>
      )}
    </>
  )
}
