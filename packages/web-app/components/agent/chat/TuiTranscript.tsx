'use client'

// TUI (claude-code 终端皮肤) 消息渲染 —— 任务草稿工作台专用（2026-09-24 TUI 改版）。
// 原型 = public/prototype/chat-tui.html：`❯` 用户行 / `✳` agent 行 /
// `◌ 过程（时间序）· N 步` 折叠 meta（对话完成后思考、步骤收起，沿用原交互）。

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AgentMessage, HandoffLive, HandoffMeta, MessageTimelineEntry, MoaRunPayload, ToolCallRecord } from '@/lib/agent/types'
import type { ChatMessage } from '@/lib/types'
import type { StreamTimelineItem } from '@/hooks/useAgentChat'
import { displayContentFor, showsAllTimelineTexts, proxyTurnOf } from '@/lib/agent/display-content'
import { AskUserQuestionCard } from '@/components/workspace/chat/ask-user-question-card'
import { formatCost, formatDuration, formatTokenCount } from '@/lib/format'
import { useBillingCurrency } from '@/lib/billing-currency'
import { THINKING_TONE, TOOL_TONE } from '@/lib/agent/chat-colors'
import type { TurnStats } from '@/lib/turn-stats'
import { TaskStatusCard } from './task-status-card'
import { WorkflowRunCard } from './workflow-run-card'
import { IncidentCard } from './incident-card'
import { AcceptanceCheckCard } from './acceptance-check-card'
import { ArchiveSummaryCard } from './archive-summary-card'
import { AuthorAskCard } from './author-ask-card'
import { CabinInitGateCard } from '@/components/cabin/CabinInitGateCard'
import { ChatImages, useChatMediaScope } from './chat-images'
import { AutoCompactNotice } from './auto-compact-notice'
import { openDoc } from '@/lib/open-doc'

/** 文档扩展名（与服务端 GET /api/cabins/:id/doc 同一张表）：命中才渲染成可点 chip。 */
const DOC_EXT_PATTERN = 'md|markdown|mdx|txt|json|jsonc|ya?ml|toml|ini|conf|csv|tsv|log|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|vue|svelte|py|go|rs|java|kt|kts|sh|bash|zsh|ps1|sql|graphql|proto|diff|patch|rst|adoc|png|jpe?g|gif|webp|avif|svg|bmp|ico|mp4|m4v|webm|ogv|mov|mp3|m4a|wav|ogg'

/** 绝对路径判定（行内 code 里的整段）：`C:\…\x.md` / `C:/…/x.md` / `/Users|home|tmp|…/x.md`。
 *  POSIX 只认常见家目录 / 临时根，避免把 `/api/x.md` 这类正文片段误判成产物。
 *  盘符后不允许紧跟第二个斜杠：否则 `https://x/y.html` 的 `s:/` 会被当成 S 盘。 */
const DOC_ABS_RE = new RegExp(
  `^(?:[A-Za-z]:(?:\\\\|/(?!/))|\\/(?:Users|home|tmp|var|opt|mnt|media|root)\\/).+\\.(?:${DOC_EXT_PATTERN})$`,
  'i',
)

/** 正文里的裸路径（不包 code）：盘符开头，或常见 POSIX 根（/Users、/home…）。
 *  与 DOC_ABS_RE 同一张家目录白名单，避免把 `/api/x.md` 这类正文片段误判成产物。
 *  2026-12-06 用户：macOS 上 MoA / 子代理产物的绝对路径是 `/Users/...`，原先只认
 *  盘符，正文里的路径没有可点开的按钮。 */
const DOC_PLAIN_RE = new RegExp(
  `((?:[A-Za-z]:(?:\\\\|/(?!/))|\\/(?:Users|home|tmp|var|opt|mnt|media|root)\\/)[^\\s\`<>"']+?\\.(?:${DOC_EXT_PATTERN}))(?=$|[\\s，。；：、)\\]】"'\`])`,
  'gi',
)

/** 文档路径（2026-11-19 用户 #4）：正文里的产物绝对路径 —— 路径本身是纯文本
 *  （可选中复制），只有右侧「↗」小按钮可点。2026-11-26 起全舱 / 桌面 / 经典舱都开：
 *  全舱由 CockpitDocWindow 接事件，桌面由 ChatDocWindow 按 sessionId 接。 */
function DocRef({ path }: { path: string }) {
  const scope = useChatMediaScope()
  return (
    <span className="doc-ref inline-flex max-w-full items-center gap-1 font-mono text-[10.5px]" data-doc-path={path}>
      <span aria-hidden="true" className="shrink-0">📄</span>
      <span className="doc-ref-path" title={path}>{path}</span>
      <button
        type="button"
        className="doc-ref-open shrink-0"
        title={`打开 · ${path}`}
        data-testid="chat-doc-chip"
        onClick={(event) => {
          event.stopPropagation()
          openDoc(path, scope?.sessionId ?? null)
        }}
      >
        ↗
      </button>
    </span>
  )
}

/** 一段纯文本里把盘符绝对路径切成 chip（其余原样）。 */
function withDocChips(text: string, keyBase: number): ReactNode {
  if (!text) return text
  const parts: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(DOC_PLAIN_RE)) {
    const path = match[1]
    const index = match.index ?? 0
    if (index > last) parts.push(text.slice(last, index))
    parts.push(<DocRef key={`doc-${keyBase}-${index}`} path={path} />)
    last = index + path.length
  }
  if (!parts.length) return text
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

/** 产物路径行：整行可点开只读文档窗（2026-12-06 用户：路径旁必须有点开的按钮）。
 *  用在本文件的结果卡与作业坞的子代理产物块 —— 不只右侧 ↗ 可点，路径本身就是按钮。 */
function ArtifactLink({ path, testId = 'moa-artifact' }: { path: string; testId?: string }) {
  const scope = useChatMediaScope()
  return (
    <button
      type="button"
      onClick={() => openDoc(path, scope?.sessionId ?? null)}
      title={`打开 · ${path}`}
      data-testid={testId}
      data-doc-path={path}
      className="group flex min-w-0 flex-1 items-start gap-1.5 text-left font-mono text-[9.5px] leading-[1.5] text-pop-cyan transition-colors hover:text-pop-cyan/80"
    >
      <span aria-hidden className="mt-[1px] shrink-0 opacity-70">▸</span>
      <span className="min-w-0 flex-1 whitespace-normal break-all underline decoration-dotted decoration-pop-cyan/40 underline-offset-2 group-hover:decoration-pop-cyan">
        {path}
      </span>
      <span aria-hidden className="shrink-0 opacity-70">↗</span>
    </button>
  )
}

/** mini-markdown：`**bold**` / `行内 code` / 行首 # 标题 —— 消灭字面星号。 */
function mdInline(text: string, docLinks = false): ReactNode {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((p, i) => {
    // 加粗里也可能整条是产物路径（agent 常把交付文件写成 **C:\\…\\报告.md**）：
    // 继续走一遍 inline 解析，否则 chip / 可点按钮会被 <strong> 吞掉。
    if (/^\*\*[^*]+\*\*$/.test(p)) {
      return <strong key={i} className="font-bold text-pop-pink">{mdInline(p.slice(2, -2), docLinks)}</strong>
    }
    if (/^`[^`]+`$/.test(p)) {
      const inner = p.slice(1, -1)
      // 2026-11-19 用户 #4：code 里是产物绝对路径 → 渲染成可点 chip（悬停给完整路径）。
      if (docLinks && DOC_ABS_RE.test(inner.trim())) return <DocRef key={i} path={inner.trim()} />
      return <code key={i} className="rounded-[3px] bg-pop-bd/50 px-1 text-pop-green">{inner}</code>
    }
    if (docLinks) return <Fragment key={i}>{withDocChips(p, i)}</Fragment>
    return p
  })
}

function mdLine(line: string, docLinks = false): ReactNode {
  const h = line.match(/^(#{1,4})\s+(.*)$/)
  if (h) return <span className="font-bold text-pop-ink">{mdInline(h[2], docLinks)}</span>
  return mdInline(line, docLinks)
}

/** 段首小 ✳：每段回复仅一个，缩小提亮（原型 v4.3 拍板）。 */
function TuiMark() {
  return <span aria-hidden data-tui-mark className="mr-1.5 align-baseline text-[11px] font-bold text-pop-pink/85">✳</span>
}

/** 工具行整行宽度预算（工具名 + 空格 + 参数）：工具名越长参数预算越小，
 *  右缘能对齐。2026-10-29 用户：各行长度尽量一致，超了才省略。 */
const TOOL_BRIEF_MAX = 76

/** 「路径类」参数名：首参不是路径、工具另带路径时（Grep/Glob 的 pattern + path），
 *  把目录附在简报尾部，否则只看到 pattern 不知道在哪儿搜。 */
const PATH_KEYS = ['file_path', 'notebook_path', 'path', 'directory', 'dir', 'cwd', 'root']

/** 像路径 = 带反斜杠，或带斜杠且不含空格（排除命令行 / 自然语言）。 */
function isPathLike(s: string): boolean {
  return s.includes('\\') || (s.includes('/') && !/\s/.test(s))
}

/** 头：从盘符开始按整段追加，最多占预算 35%——目录名永远不切断。 */
function takeHead(parts: string[], cap: number, sep: string): string[] {
  const head: string[] = []
  for (const p of parts) {
    if (head.length >= parts.length - 1) break
    const next = head.length ? `${head.join(sep)}${sep}${p}` : p
    if (next.length > cap) break
    head.push(p)
  }
  if (head.length === 0) head.push(parts[0])
  return head
}

/** 头 +「…」+ 从尾部尽量多的完整段；一段都放不下时只留文件名尾巴。 */
function joinBrief(headParts: string[], parts: string[], sep: string, max: number): string {
  const head = headParts.join(sep)
  const budget = max - head.length - 2 // 「…」+ 省略号后补的分隔符
  const tail: string[] = []
  for (let i = parts.length - 1; i >= headParts.length; i--) {
    const next = [parts[i], ...tail]
    if (next.join(sep).length > budget) break
    tail.unshift(parts[i])
  }
  if (tail.length === 0) {
    // 兜底：连文件名都放不下 → 截掉前缀，保扩展名
    const name = parts[parts.length - 1]
    const keep = Math.max(12, max - 2)
    return `…${sep}${name.length <= keep ? name : name.slice(-keep)}`
  }
  return `${head}…${sep}${tail.join(sep)}`
}

/** 长值简报：路径做「中段省略」——前几级目录 + 末几级目录/文件名都保留，
 *  中间变「…」；命令类保留开头截断。
 *  2026-10-29 用户两轮反馈：先别把文件名截掉；再是只剩末两级太短，
 *  前面要多留路径，各行长度尽量接近。 */
export function briefValue(value: string, max = 72): string {
  const oneLine = value.trim().split('\n')[0]
  if (oneLine.length <= max) return oneLine
  if (!isPathLike(oneLine)) return `${oneLine.slice(0, max - 1)}…`
  const sep = oneLine.includes('\\') ? '\\' : '/'
  const parts = oneLine.split(/[\\/]+/).filter(Boolean)
  if (parts.length < 2) return `${oneLine.slice(0, max - 1)}…`

  const headCap = Math.max(8, Math.floor(max * 0.35))
  let headParts = takeHead(parts, headCap, sep)
  let out = joinBrief(headParts, parts, sep, max)
  // 尾巴某一段太长、剩余预算吃不下时，退一级头再试（只在不浪费 >16 字符时）。
  while (headParts.length > 1 && out.length < max - 16) {
    const shorter = headParts.slice(0, -1)
    const next = joinBrief(shorter, parts, sep, max)
    if (next.length <= out.length) break
    headParts = shorter
    out = next
  }
  return out
}

/** 工具行一句话简报：工具名 + 主参数 —— 所有工具共用同一套压缩规则（不只 Read）。
 *  首参不是路径、但工具另带路径时，尾部再附一段目录（预算内才加）。 */
export function toolBrief(tc: { name: string; input?: unknown }): string {
  const inp = tc.input
  if (!inp || typeof inp !== 'object') return tc.name
  const entries = Object.entries(inp as Record<string, unknown>)
    .filter(([, v]) => typeof v === 'string' && (v as string).trim()) as [string, string][]
  if (entries.length === 0) return tc.name
  // 参数名大小写不敏感：claude 侧是 Read(`, `file_path`)，pi 侧是 `read` / `path`。
  // 归一化后两边共享同一套压缩规则（2026-12-08 用户：子代理工具行要跟 chat 一样）。
  const norm = (k: string) => k.toLowerCase()
  const pathKeys = PATH_KEYS.map(norm)
  const [firstKey, firstValue] = entries[0]
  const out = `${tc.name} ${briefValue(firstValue, Math.max(28, TOOL_BRIEF_MAX - tc.name.length - 1))}`
  // 首参本身就是路径参数（Read/Edit/Write 的 file_path）→ 不再附加。
  // 注意不能用「值像路径」判断：`**/*.tsx` 这类 glob 也带斜杠但没有空格。
  if (pathKeys.includes(norm(firstKey))) return out
  const pathEntry = entries.find(([k, v]) => k !== firstKey && pathKeys.includes(norm(k)) && isPathLike(v))
  if (!pathEntry) return out
  const dirBudget = TOOL_BRIEF_MAX - out.length - 3 // 「 · 」占 3
  if (dirBudget < 8) return out
  return `${out} · ${briefValue(pathEntry[1], dirBudget)}`
}

function toolStatusMark(status: string): { glyph: string; cls: string } {
  if (status === 'success' || status === 'result') return { glyph: '✓', cls: 'text-pop-green' }
  if (status === 'fail') return { glyph: '✗', cls: 'text-pop-red' }
  return { glyph: '…', cls: 'text-pop-dim' }
}

/** 工具载荷 → 可读文本：字符串原样，对象美化 JSON，异常兜底 String。 */
function fmtToolPayload(v: unknown): string {
  if (typeof v === 'string') return v
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

/** 工具调用行：默认一行简报（名+首参+状态）；点击 ▸/▾ 展开本工具**做了什么**——
 *  input 全量 + 到齐后的 result 全量（各自限高可滚，pre-wrap 不截行）。
 *  流式（TuiLive）与历史（TuiMeta）共用，2026-10-10 用户真机需求。 */
function ToolLine({ tc }: { tc: ToolCallRecord }) {
  const { glyph, cls } = toolStatusMark(tc.status)
  const [open, setOpen] = useState(false)
  const hasInput = tc.input !== undefined && tc.input !== null && tc.input !== ''
  const hasResult = tc.result !== undefined && tc.result !== null && tc.result !== ''
  // toolBrief 永远以工具名开头 → 拆开只给工具名上青，参数保持灰。
  const args = toolBrief(tc).slice(tc.name.length)
  return (
    <div className="text-pop-dim" data-tui-tool={open ? 'open' : 'closed'}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="block w-full select-none text-left transition-colors hover:text-pop-ink"
        title={open ? '收回工具详情' : '展开本工具 input/result 全文'}
      >
        <span className={TOOL_TONE.arrow}>{open ? '▾ ' : '▸ '}</span>
        <span className={TOOL_TONE.name}>{tc.name}</span>{args}{' '}
        <span className={cls}>[{glyph}]</span>
      </button>
      {open && (
        <div className="ml-3 mt-0.5 space-y-1.5 border-l border-pop-bd pl-2">
          <div>
            <div className="text-[10px] font-black text-pop-cyan">input · {tc.name}</div>
            <pre className="max-h-[30vh] overflow-y-auto whitespace-pre-wrap break-words">{hasInput ? fmtToolPayload(tc.input) : '（暂无输入）'}</pre>
          </div>
          {hasResult && (
            <div>
              <div className="text-[10px] font-black text-pop-green">result</div>
              <pre className="max-h-[30vh] overflow-y-auto whitespace-pre-wrap break-words">{fmtToolPayload(tc.result)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** 折叠的过程 meta：thinking / tool 按时间序（timeline 缺失时用字段兜底）。 */
type MetaRow = { key: string; node: 'think' | 'tool' | 'frag'; text?: string; tc?: ToolCallRecord }

function TuiMeta({ thinking, toolCalls, timeline, stats, interrupted, hideTextFrags, lead, trail }: {
  thinking?: string
  toolCalls?: ToolCallRecord[]
  timeline?: MessageTimelineEntry[]
  stats?: TurnStats
  /** 本轮被用户截断 → 状态词换成「已中断」。 */
  interrupted?: boolean
  /** 正文段已在 body 全量显示 → meta 展开时不再重复。 */
  hideTextFrags?: boolean
  /** 行头（全域座舱的 `✦ 汐音`）：跟统计挤同一行，不额外占一行。 */
  lead?: ReactNode
  /** 行尾（全域座舱的时间 + 复制）：同一行最右，常显。 */
  trail?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  // 费用按计费设置折算（默认 CNY / 7）：与任务看板、计费页同一枚 formatCost。
  const currency = useBillingCurrency()
  const rows = useMemo<MetaRow[]>(() => {
    // The server column can hand over a non-array (legacy "{}" rows) — treating
    // it as a list here would throw and blank the whole transcript.
    const toolList = Array.isArray(toolCalls) ? toolCalls : []
    const out: MetaRow[] = []
    if (timeline?.length) {
      for (const e of timeline) {
        if (e.kind === 'thinking' && e.text) out.push({ key: `th-${out.length}`, node: 'think', text: e.text })
        else if (e.kind === 'tool') {
          const tc = toolList.find((t) => t.id === e.id)
          if (tc) out.push({ key: `tc-${e.id}`, node: 'tool', tc })
        } else if (e.kind === 'text' && e.text) out.push({ key: `fx-${out.length}`, node: 'frag', text: e.text })
      }
    } else {
      if (thinking) out.push({ key: 'th-0', node: 'think', text: thinking })
      for (const tc of toolList) out.push({ key: `tc-${tc.id}`, node: 'tool', tc })
    }
    return out
  }, [thinking, toolCalls, timeline])

  const counts = useMemo(() => {
    let tools = 0
    let failed = 0
    let thinks = 0
    for (const r of rows) {
      if (r.node === 'tool') {
        tools++
        if (r.tc?.status === 'fail') failed++
      } else if (r.node === 'think') thinks++
    }
    return { tools, failed, thinks }
  }, [rows])

  // 纯统计行（无过程条目）：中断轮常在首个工具调用前被停，timeline / 工具
  // 一行都没有，但账本里有真实用量 —— 此时仍要渲染摘要，否则用户只看到
  // 「（本轮被截断）」却看不到这轮花了多少（2026-11-04 用户反馈）。
  const statsOnly = rows.length === 0
  if (statsOnly && !stats && !lead && !trail) return null

  const duration = stats?.durationMs != null && stats.durationMs > 0
    ? formatDuration(stats.durationMs)
    : null
  const tokens = stats && stats.tokens > 0 ? formatTokenCount(stats.tokens) : null
  const cost = stats && stats.costUsd != null
    ? formatCost(stats.costUsd, stats.costComplete, currency)
    : null
  // 整轮模型都没配价：显示「—」而不是留白（2026-10-29 用户看到「只有 token」以为丢了费用）。
  const unpriced = !!stats && stats.costUsd == null
  const status = interrupted
    ? { label: '已中断', cls: 'text-pop-red' }
    : { label: '已完成', cls: 'text-pop-green' }

  return (
    <div className="my-1" data-tui-meta-root>
      <div className="flex items-baseline gap-2">
        <button
          type="button"
          onClick={() => { if (!statsOnly) setOpen((v) => !v) }}
          className="flex min-w-0 flex-1 select-none flex-wrap items-center gap-x-1.5 gap-y-1 py-[2px] text-left text-pop-dim transition-colors hover:text-pop-ink"
          data-tui-meta={open ? 'open' : 'closed'}
          title={
            'turn = 一条用户消息 + 助手这一整段回复。步数 = 思考段 + 工具调用 + 正文段；时长 / token / 费用来自会话账本，旧轮没有账本行时只显示步数与次数。'
          }
        >
          {/* 收起 / 展开同一行摘要（2026-10-29 用户：展开不要重复上面的信息）。 */}
          {lead}
          <span className={`font-semibold ${status.cls}`} data-tui-status>{status.label}</span>
        {duration && (
          <>
            <span>·</span>
            <span className="text-pop-pink tabular-nums" data-tui-duration>{duration}</span>
          </>
        )}
        {!statsOnly && (
          <>
            <span>·</span>
            <span className="font-semibold text-pop-ink/85">{rows.length} 步</span>
            <span>·</span>
            <span className="text-pop-cyan" title={counts.failed > 0 ? `失败 ${counts.failed} 次` : '工具调用次数'}>
              工具 {counts.tools}
            </span>
            <span>·</span>
            <span className="text-pop-purple">思考 {counts.thinks}</span>
          </>
        )}
        {tokens && (
          <>
            <span>·</span>
            <span className="text-pop-green tabular-nums">{tokens} tok</span>
          </>
        )}
        {stats && (cost || unpriced) && (
          <>
            <span>·</span>
            <span
              className="text-pop-amber tabular-nums"
              title={unpriced
                ? '该轮模型还没配价（系统 → Token 计费 → 价格配置）；token 照常记账'
                : stats.costComplete
                  ? '账本价表估算（币种跟随计费设置）'
                  : '账本价表估算：含未定价模型，≈ = 已知部分和'}
              data-tui-cost={unpriced ? 'unpriced' : 'priced'}
            >
              {cost ?? '—'}
            </span>
          </>
        )}
        {/* 箭头紧跟最后一个数字（2026-10-29 用户：不要再被推到最右） */}
        {!statsOnly && <span aria-hidden>{open ? '▾' : '▸'}</span>}
        </button>
        {trail}
      </div>
      {!statsOnly && open && (
        <div className="mt-1" data-tui-meta-body>
          {/* 展开态只有步骤列表（2026-10-29 用户：输入/输出/缓存/模型这些明细不必再显示）。
              统计信息全在上面那一行，展开不重复。 */}
          <div className="ml-3 space-y-0.5 border-l border-pop-bd pl-3">
            {rows.map((r) => {
              // 正文段已全量进 body（ask 回合）：展开 meta 不再重复。
              if (r.node === 'frag' && hideTextFrags) return null
              return r.node === 'tool' && r.tc ? (
                <ToolLine key={r.key} tc={r.tc} />
              ) : r.node === 'frag' ? (
                <div key={r.key} className="whitespace-pre-wrap break-words text-pop-dim">✎ {r.text}</div>
              ) : (
                <div key={r.key} className="whitespace-pre-wrap break-words text-pop-dim">
                  <span className={THINKING_TONE.glyph} aria-hidden>◌</span> {r.text}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

/** Server-originated activity card (workflow approval/failure/completion, task
 *  terminal states). Append-only in the transcript; never mutates the system
 *  prompt, so the cached prefix stays intact. */
function ActivityEventCard({ message, compactEvent }: { message: AgentMessage; compactEvent?: boolean }) {
  const activity = message.activity
  // 作者提问卡（design 23 §2）：任务线程的问题被投到舱主会话，就地作答后由
  // 卡片转发回作者线程。必须排在通用状态卡之前（它也带 taskId/status）。
  if ((activity?.payload as { authorAsk?: boolean } | undefined)?.authorAsk) {
    return <AuthorAskCard message={message} />
  }
  // 回执（design 24 §5 / 25 §5.1）：答完 / 转达完各留一条单行，不占决策位。
  const receiptPayload = activity?.payload as {
    decisionReceipt?: { handle?: string; taskName?: string; choice?: string; relayed?: string }
    authorAskReceipt?: { handle?: string; taskName?: string; label?: string }
  } | undefined
  if (receiptPayload?.decisionReceipt) {
    const r = receiptPayload.decisionReceipt
    return (
      <div
        data-testid="decision-receipt"
        className="mb-2 flex items-center gap-2 rounded-md border border-pop-green/40 bg-pop-green-soft px-2.5 py-1 text-[11.5px] text-pop-ink"
      >
        <span className="text-pop-green">✓</span>
        <span className="font-mono text-[10.5px] font-bold text-pop-green">{r.handle ?? ''}</span>
        <span className="min-w-0 flex-1 truncate">
          {r.taskName ?? '作业'} · 按「{r.choice ?? ''}」
          {r.relayed === 'fallback' ? '直接转达（汐音未参与）' : '交代下去'}
        </span>
      </div>
    )
  }
  if (receiptPayload?.authorAskReceipt) {
    const r = receiptPayload.authorAskReceipt
    return (
      <div
        data-testid="decision-receipt"
        className="mb-2 flex items-center gap-2 rounded-md border border-pop-green/40 bg-pop-green-soft px-2.5 py-1 text-[11.5px] text-pop-ink"
      >
        <span className="text-pop-green">✓</span>
        <span className="font-mono text-[10.5px] font-bold text-pop-green">{r.handle ?? ''}</span>
        <span className="min-w-0 flex-1 truncate">
          已答 · {r.taskName ?? '作业'}：{r.label ?? ''}
        </span>
      </div>
    )
  }
  // 委派收尾（design 25 §11.9）：结论 + 产物引用，单行；不是验收、不建任务。
  const delegationDone = (activity?.payload as {
    delegationDone?: {
      handle?: string; title?: string; summary?: string; ok?: boolean
    }
  } | undefined)?.delegationDone
  if (delegationDone) {
    return (
      <div
        data-testid="delegation-done"
        className={`mb-2 flex items-center gap-2 rounded-md border px-2.5 py-1 text-[11.5px] ${
          delegationDone.ok === false
            ? 'border-pop-red/40 bg-pop-red-soft text-pop-ink'
            : 'border-pop-cyan/40 bg-pop-cyan-soft text-pop-ink'
        }`}
      >
        <span className={delegationDone.ok === false ? 'text-pop-red' : 'text-pop-cyan'}>
          {delegationDone.ok === false ? '✕' : '✓'}
        </span>
        <span className="font-mono text-[10.5px] font-bold">{delegationDone.handle ?? 'D?'}</span>
        <span className="min-w-0 flex-1 truncate">
          {delegationDone.title ?? '委派'} · {delegationDone.summary ?? ''}
        </span>
      </div>
    )
  }
  // 运行事件卡（2026-11-07）：runtime supervision 的 incident。必须在
  // WorkflowRunCard 之前 —— 两者都带 activity.executionId/status。
  if ((activity?.payload as { incident?: boolean } | undefined)?.incident) {
    return <IncidentCard message={message} />
  }
  // 通用工作流运行卡（2026-11-02）：执行层（含 task_id=NULL 的系统运行），
  // 必须在 TaskStatusCard 分支之前 —— 它同样带 activity.status/taskId。
  if ((activity?.payload as { workflowRun?: boolean } | undefined)?.workflowRun) {
    return <WorkflowRunCard message={message} />
  }
  // 验收项卡（2026-10-30）：信息完整版 —— 通过标准 / 怎么验 / 机器建议 / 证据。
  const isAcceptanceCard = !!(activity?.payload as { acceptanceCheck?: boolean } | undefined)?.acceptanceCheck
  // 归档总框（2026-10-31）：对话里唯一的归档卡；明细进作业坞只读窗口。
  const isArchiveSummary = !!(activity?.payload as { archiveSummary?: boolean } | undefined)?.archiveSummary
  if (isArchiveSummary) {
    return <ArchiveSummaryCard message={message} />
  }
  // 舱初始化门禁卡（Cabin P2）：7 项门禁 + 去修/重试，舱壳内读实时 initState。
  if ((activity?.payload as { cabinInit?: boolean } | undefined)?.cabinInit) {
    return <CabinInitGateCard message={message} />
  }
  // 任务状态卡（执行中 / 已暂停 / 收尾）交给运行卡组件：它自己走表、按需轮询
  // 执行详情，收尾后定格成只读（2026-10-30 用户定稿）。
  if (activity?.status && activity?.taskId && !isAcceptanceCard) {
    return <TaskStatusCard message={message} compact={compactEvent} />
  }
  const severity = activity?.severity
  // 决策卡选过就只读：所选按钮高亮，其余禁用；卡片整体降噪（与启动决策一致）。
  const decision = activity?.decision ?? null
  const decided = !!decision
  const tone =
    decided
      ? 'border-pop-bd/70 bg-white/[0.015] text-pop-dim'
      : severity === 'critical'
        ? 'border-pop-red/40 bg-pop-red/[0.06] text-pop-red'
        : severity === 'warn'
          ? 'border-pop-amber/40 bg-pop-amber/[0.06] text-pop-amber'
          : 'border-pop-cyan/35 bg-pop-cyan/[0.05] text-pop-cyan'
  const mark = severity === 'critical' ? '✕' : severity === 'warn' ? '!' : '✓'
  const summary = message.content.split('\n').slice(1).find((line) => line.trim() && !line.startsWith('请判断'))?.trim()
  const canOpenWorkflow = !!activity?.executionId && !!activity?.workspaceId

  // 2026-10-28 task-thread: the card's buttons are a protocol, not local logic:
  // ChatTab listens for these and owns the handlers (trigger/accept/archive…).
  // 2026-10-30: the click also carries the message id so the human's choice can
  // be persisted back onto this card (read-only afterwards).
  const actions = Array.isArray(activity?.actions) ? activity!.actions! : []
  const entries = (() => {
    const raw = (activity?.payload as { entries?: unknown } | undefined)?.entries
    return Array.isArray(raw)
      ? (raw as Array<{ id: string; title: string; target?: string }>)
      : []
  })()
  const fireAction = (actionId: string) => {
    window.dispatchEvent(new CustomEvent('octopus:task-card-action', {
      detail: { taskId: activity?.taskId ?? null, activity, actionId, messageId: message.id },
    }))
  }

  if (isAcceptanceCard) {
    return <AcceptanceCheckCard message={message} fireAction={fireAction} />
  }

  return (
    <div
      data-tui-msg="event"
      data-message-id={message.id}
      data-testid="activity-event-card"
      data-decision={decided ? 'set' : 'open'}
      className={`rounded-md border px-3 py-2 font-mono text-[11.5px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.03)] ${tone}`}
    >
      <div className="flex items-center gap-2">
        <span className="grid size-4 place-items-center rounded-full border border-current text-[9px]">
          {mark}
        </span>
        <span className={`min-w-0 flex-1 truncate font-semibold ${decided ? 'text-pop-ink/80' : ''}`}>
          {activity?.title ?? '活动通知'}
        </span>
        {decided && (
          <span className="shrink-0 text-[9px] text-pop-dim/70" data-testid="task-card-decision-stamp">
            已选{decision?.at ? ` · ${new Date(decision.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : ''}
          </span>
        )}
        {canOpenWorkflow && !decided && (
          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(new CustomEvent('octopus:open-workflow', {
                detail: {
                  workspaceId: activity?.workspaceId,
                  executionId: activity?.executionId,
                  title: activity?.title,
                },
              }))
            }
            className="shrink-0 rounded border border-current/30 px-1.5 py-0.5 text-[10px] opacity-80 transition-opacity hover:opacity-100"
          >
            打开 DAG
          </button>
        )}
      </div>
      {summary && <div className="mt-1 pl-6 text-pop-dim">{summary}</div>}
      {activity?.nodeId && <div className="mt-0.5 pl-6 text-[10px] text-pop-dim">node · {activity.nodeId}</div>}
      {entries.length > 0 && (
        <div className="mt-2 space-y-1 pl-6" data-testid="reflection-entries">
          {entries.map((entry) => {
            const pick = activity?.decisions?.[entry.id]
            return (
              <div key={entry.id} className="rounded border border-current/20 bg-black/10 px-2 py-1.5">
                <div className="text-[10.5px] font-semibold text-pop-ink">{entry.title}</div>
                {entry.target && <div className="text-[9px] text-pop-dim">{entry.target}</div>}
                <div className={`mt-0.5 text-[9px] font-bold ${pick ? 'text-pop-green' : 'text-pop-dim/70'}`}>
                  {pick?.id === 'ingest' ? '✓ 已落 wiki' : pick?.id === 'skip' ? '✓ 已跳过' : '未决 · 在对话里说「落 / 跳过」'}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {actions.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1 pl-6" data-testid="task-card-actions">
          {actions.map((action) => {
            const chosen = decision?.id === action.id
            return (
              <button
                key={action.id}
                type="button"
                disabled={decided}
                onClick={() => fireAction(action.id)}
                className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-default ${
                  chosen
                    ? 'border-pop-green/50 bg-pop-green/10 font-bold text-pop-green'
                    : 'border-current/30 bg-black/10 text-pop-ink hover:bg-white/[0.08] disabled:opacity-30 disabled:hover:bg-black/10'
                }`}
              >
                {chosen ? '✓ ' : ''}{action.label}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** 身份切换标记（v59）：一行 + 可折叠的岗位包全文。追加式，永不改写。 */
export function RoleSwitchCard({ payload }: { payload: NonNullable<AgentMessage['roleSwitch']> }) {
  const [open, setOpen] = useState(false)
  const isReset = payload.kind === 'reset'
  return (
    <div
      data-testid="role-switch-card"
      data-role-switch={payload.kind}
      className="rounded-md border border-pop-purple/35 bg-pop-purple-soft/20 px-3 py-1.5 font-mono text-[11.5px]"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={open ? '收起岗位包' : '查看岗位包全文'}
        className="flex w-full items-center gap-2 text-left transition-colors hover:text-pop-ink"
      >
        <span aria-hidden className="text-pop-purple">⬢</span>
        <span className="min-w-0 flex-1 truncate text-pop-dim">
          {isReset ? '已解除分身身份 · 回到基础角色' : `已切换分身身份 · ${payload.displayName}`}
          <span className="ml-1.5 text-pop-dim/60">rev {payload.revision}</span>
        </span>
        <span className="shrink-0 text-[10px] text-pop-dim/70">{open ? '▾ 收起' : '▸ 查看岗位包'}</span>
      </button>
      {open && (
        <pre className="mt-1.5 max-h-[40vh] overflow-y-auto whitespace-pre-wrap break-words border-l border-pop-purple/40 pl-2 text-[11px] leading-relaxed text-pop-dim">
          {payload.card}
        </pre>
      )}
    </div>
  )
}

/** 代理发言识别（design 25 §2）：doer 线程里的系统代述消息统一带方括号前缀。
 *  识别是**格式契约**，不是语义猜测 —— 改格式必须同时改这里与 cabin-brief。
 *
 *  `[决策 · …]` 有两种落点：主对话里人自己的决定（结构化用户消息，普通气泡），
 *  以及汐音代述到 doer 线程的转达。后者一定带 `用户回答了以下问题：` 兼容行
 *  （formatRelayMessage 的固定形状）—— 用它区分，避免把人自己的决定画成「代你」。
 *
 *  实现搬去 lib/agent/display-content（用户输入历史也要用），这里保留导出，
 *  现有 import 路径不变。 */
export { proxyTurnOf } from '@/lib/agent/display-content'

function ProxyTurnLine({ message, proxy }: {
  message: AgentMessage
  proxy: { kind: 'decision' | 'brief' | 'note'; verbatim?: string }
}) {
  return (
    <div
      data-tui-msg="proxy"
      data-proxy-kind={proxy.kind}
      data-message-id={message.id}
      className="scroll-mt-6 rounded-md border-l-[3px] border-pop-amber bg-pop-amber-soft/40 px-3 py-1.5 shadow-[inset_0_0_0_1px_var(--pop-bd)]"
    >
      <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-bold text-pop-amber">
        <span>{proxy.kind === 'note' ? '汐音 · 备注' : '汐音 · 代你'}</span>
        <span className="font-normal text-pop-dim/70">
          {proxy.kind === 'decision'
            ? '决策已逐字转达'
            : proxy.kind === 'note' ? '不授权 · 仅转达' : '意图已转达'}
        </span>
      </div>
      <div className="break-words whitespace-pre-wrap text-pop-ink/90">
        {message.content.split('\n').map((line, i) => (
          <span key={i} className={line.startsWith('（逐字）') ? 'font-semibold text-pop-ink' : undefined}>
            {i > 0 && '\n'}{line}
          </span>
        ))}
      </div>
    </div>
  )
}

/** 服务端唤醒的转达消息（displayType=event 但没有 activity）。已知前缀继续沿用
 *  代理发言样式；其余（舱就绪引导等）也整段显示，而不是退化成「活动通知」卡。 */
function WakeRelayLine({ message }: { message: AgentMessage }) {
  const proxy = proxyTurnOf(message.content)
  if (proxy) return <ProxyTurnLine message={message} proxy={proxy} />
  return (
    <div
      data-tui-msg="proxy"
      data-proxy-kind="relay"
      data-message-id={message.id}
      className="scroll-mt-6 rounded-md border-l-[3px] border-pop-amber bg-pop-amber-soft/40 px-3 py-1.5 shadow-[inset_0_0_0_1px_var(--pop-bd)]"
    >
      <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-bold text-pop-amber">
        <span>汐音 · 转达</span>
        <span className="font-normal text-pop-dim/70">服务端消息</span>
      </div>
      <div className="whitespace-pre-wrap break-words text-pop-ink/90">{message.content}</div>
    </div>
  )
}

/** 引擎交接行（displayType='handoff'，2026-12-03 用户）：旧引擎把上下文压成
 *  摘要后切到新引擎。与轮次统计行同款单行样式（状态 / 耗时 / token / 费用），
 *  摘要收在 ▸ 展开里 —— 不再铺大卡片与「条历史 / 缓存 / 摘要模型」脚注。 */
export function EngineHandoffCard({ payload }: { payload: HandoffMeta }) {
  const [open, setOpen] = useState(false)
  const currency = useBillingCurrency()
  const from = payload.from === 'pi' ? 'Pi SDK' : 'Claude SDK'
  const to = payload.to === 'pi' ? 'Pi SDK' : 'Claude SDK'
  const tok = payload.tokens
  const tokens = tok
    ? tok.inputTokens + tok.outputTokens + tok.cacheReadTokens + tok.cacheCreationTokens
    : 0
  const cost = payload.costUsd != null ? formatCost(payload.costUsd, true, currency) : null
  const status = payload.fallback
    ? { label: '旧引擎不可用', cls: 'text-pop-amber' }
    : { label: '已完成', cls: 'text-pop-green' }
  return (
    <div
      className="my-1"
      data-tui-msg="handoff"
      data-handoff={payload.fallback ? 'fallback' : 'ok'}
      data-tui-meta-root
    >
      <div className="flex items-baseline gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 select-none flex-wrap items-center gap-x-1.5 gap-y-1 py-[2px] text-left text-pop-dim transition-colors hover:text-pop-ink"
          data-tui-meta={open ? 'open' : 'closed'}
          title="旧引擎把此前上下文压成交接摘要后切到新引擎；点开看摘要。"
        >
          <span className="font-semibold text-pop-cyan">⇄ 上下文交接</span>
          <span>{from} → {to}</span>
          <span>·</span>
          <span className={`font-semibold ${status.cls}`} data-tui-status>{status.label}</span>
          {payload.durationMs > 0 && (
            <>
              <span>·</span>
              <span className="text-pop-pink tabular-nums" data-tui-duration>
                {formatDuration(payload.durationMs)}
              </span>
            </>
          )}
          {tokens > 0 && (
            <>
              <span>·</span>
              <span className="text-pop-green tabular-nums">{formatTokenCount(tokens)} tok</span>
            </>
          )}
          {cost && (
            <>
              <span>·</span>
              <span className="text-pop-amber tabular-nums" data-tui-cost>{cost}</span>
            </>
          )}
          <span aria-hidden>{open ? '▾' : '▸'}</span>
        </button>
      </div>
      {open && (
        <div className="mt-1 ml-3 border-l border-pop-bd pl-3" data-tui-meta-body>
          <div className="whitespace-pre-wrap break-words text-[12px] text-pop-dim">
            {payload.summary || '（没有可压缩的历史）'}
          </div>
        </div>
      )}
    </div>
  )
}

/** 交接进行中（handoff_start → handoff_done，2026-12-05 用户）：摘要要跑几秒，
 *  期间转录不能一动不动。先画运行行（⇄ 交接 · 整理上下文中 · Ns），压出的
 *  正文边到边显；完成后同一位置换成 EngineHandoffCard，最终形态与原来一致。 */
export function EngineHandoffLive({ state }: { state: HandoffLive }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((v) => v + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, Date.now() - state.startedAt)
  const from = state.from === 'pi' ? 'Pi SDK' : 'Claude SDK'
  const to = state.to === 'pi' ? 'Pi SDK' : 'Claude SDK'
  return (
    <div className="my-1" data-tui-msg="handoff" data-handoff="live" data-tui-meta-root>
      <div className="flex items-baseline gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 py-[2px] text-pop-dim">
          <span className="font-semibold text-pop-cyan">⇄ 上下文交接</span>
          <span>{from} → {to}</span>
          <span>·</span>
          <span className="animate-pulse font-semibold text-pop-amber" data-tui-status>整理上下文中</span>
          <span>·</span>
          <span className="text-pop-pink tabular-nums" data-tui-duration>{formatDuration(elapsed)}</span>
        </div>
      </div>
      {state.text ? (
        // 不设最大高度 / 内部滚动：边压边流就是正常往下长，转录容器跟随贴底；
        // 完成后这一行收成 EngineHandoffCard（▸ 展开），不会留下长块。
        <div className="mt-1 ml-3 border-l border-pop-bd pl-3">
          <div className="whitespace-pre-wrap break-words text-[12px] text-pop-dim">
            {state.text}
            <span aria-hidden className="ml-0.5 inline-block h-3 w-[6px] animate-pulse bg-pop-cyan/70 align-middle" />
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** 引擎切换分隔线（displayType='engine_switch'）。 */
export function EngineSwitchLine({ content }: { content: string }) {
  return (
    <div data-tui-msg="engine-switch" className="my-1 flex items-center gap-2 text-[10.5px] text-pop-cyan/80">
      <span className="h-px flex-1 bg-pop-cyan/20" />
      <span className="font-mono">{content}</span>
      <span className="h-px flex-1 bg-pop-cyan/20" />
    </div>
  )
}

/** 一条消息里最后一个 AskUserQuestion 调用 —— 就是这张待答卡的原问题体。
 *  持久化的提问只落在 tool_calls 里（metadata 不一定带 displayType），
 *  而作者可能在一轮里问过多次，取最后一次才是还挂着的那张。 */
export function lastAskCallOf(message: AgentMessage): ToolCallRecord | null {
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const call = calls[i]
    if (call?.name === 'AskUserQuestion' && call.input) return call
  }
  return null
}

/** 原问题体里的第一题（已答态用一行字回显）。 */
export function firstAskQuestionOf(input: unknown): string {
  const list = (input as { questions?: unknown } | null)?.questions
  const first = Array.isArray(list) ? list[0] as { question?: unknown } | undefined : undefined
  return typeof first?.question === 'string' ? first.question : ''
}

/** 答题绑定由宿主给（TuiMessage 只负责画）：宿主用 useAskSubmit 接决策管线。 */
export interface TuiAskBinding {
  onAnswer: (content: string) => void
  busy?: boolean
  /** 记录里后面已经有人回话：只留一行 ✓ 已答，不再铺可交互卡片。 */
  answered?: boolean
  error?: string | null
}

/** 把持久化消息里的 AskUserQuestion 调用翻成卡组件要的 ChatMessage。 */
function askCardMessage(message: AgentMessage, call: ToolCallRecord): ChatMessage {
  return {
    id: `${message.id}::ask`,
    sessionId: message.session_id,
    role: 'assistant',
    displayType: 'ask_user_question',
    content: '',
    timestamp: message.created_at,
    toolCallId: call.id,
    toolName: 'AskUserQuestion',
    toolInput: call.input,
    toolStatus: 'done',
  }
}

/** design 38 · 转录里的「收口计划卡」（displayType='compact_plan_done'）。
 *  2026-12-05 用户：计划开始时不在转录里展示计划卡（进度只看输入框上方）；
 *  全部步骤收口后，由服务端补一条完整计划卡作为回执 —— 三步全 ✓。 */
function CompactPlanCard({ message }: { message: AgentMessage }) {
  const steps = message.plan?.steps ?? []
  const done = steps.length
  return (
    <div
      data-tui-msg="compact-plan"
      className="my-1 overflow-hidden rounded-[12px] border border-[rgba(123,77,255,.38)] bg-[linear-gradient(180deg,rgba(123,77,255,.12),rgba(46,230,214,.04)_60%,rgba(10,8,24,.45))] shadow-[0_4px_16px_rgba(6,4,18,.28),inset_0_1px_0_rgba(255,255,255,.04)]"
    >
      <div className="border-b border-[rgba(53,199,240,.18)] px-2.5 py-[5px] text-[9px] font-extrabold tracking-[.08em] text-[#35C7F0]">
        ✦ 步骤计划 · {steps.length} 步 · 每步收轮后 ⛁ 压缩一次
      </div>
      {steps.map((s, i) => {
        const isDone = i < done
        return (
          <div key={`${s.n}:${s.title}`} className="flex items-center gap-2 border-t border-[rgba(185,179,217,.07)] px-2.5 py-1 text-[10.5px] text-[#A9A3C8]">
            <span className="shrink-0 font-mono text-[9px] font-extrabold text-[#35C7F0]">S{s.n}</span>
            <span className={'min-w-0 flex-1 truncate ' + (isDone ? 'text-[#8D86B8] line-through' : 'text-white')}>{s.title}</span>
            <span className="shrink-0 font-mono text-[8.5px] text-[#B79CFF]">◆ 完成后压缩</span>
            <span
              className={
                'shrink-0 rounded-[5px] px-[7px] text-[8px] font-extrabold leading-[15px] tracking-[.05em] ' +
                (isDone ? 'bg-[rgba(61,220,151,.16)] text-[#3DDC97]' : 'bg-[rgba(185,179,217,.1)] text-[#8D86B8]')
              }
            >
              {isDone ? '✓ 完成' : '· 等待'}
            </span>
          </div>
        )
      })}
    </div>
  )
}

/** `/moa` 结果卡的专家终态文案。 */
function moaStatusLabel(status: string): string {
  switch (status) {
    case 'completed': return '✓ 完成'
    case 'aborted': return '■ 已中断'
    case 'timeout': return '⏱ 超时'
    case 'artifact_missing': return '⚠ 无产物'
    case 'failed': return '✗ 失败'
    default: return status
  }
}

/** `/moa` 结果卡（displayType='moa_run'）。
 *  2026-12-06 用户实测：只看到 `mcp__octopus-moa__moa_run` 在调用、结束后也只有
 *  一段系统文本。这里把服务端落盘的结果渲染成卡：每位专家一行 + **全部产物
 *  完整绝对路径**（原样铺开，可复制）+ 合计 token（已计入本会话账本）。 */
function MoaRunCard({ payload }: { payload: MoaRunPayload }) {
  const experts = payload.experts ?? []
  const done = experts.filter((e) => e.status === 'completed').length
  const aborted = experts.some((e) => e.status === 'aborted')
  const elapsedMs = experts.reduce((max, e) => Math.max(max, e.durationMs || 0), 0)
  const tokens = experts.reduce(
    (sum, e) => sum + e.usage.input + e.usage.output + e.usage.cacheRead + e.usage.cacheWrite,
    0,
  )
  const tone = aborted ? '#FF7A9C' : done === experts.length ? '#3DDC97' : '#FFB454'

  return (
    <div
      data-tui-msg="moa-run"
      data-moa-run-id={payload.run_id}
      className="my-1.5 overflow-hidden rounded-[12px] border border-[rgba(123,77,255,.38)] bg-[linear-gradient(180deg,rgba(123,77,255,.13),rgba(46,230,214,.04)_58%,rgba(10,8,24,.5))] shadow-[0_4px_16px_rgba(6,4,18,.28),inset_0_1px_0_rgba(255,255,255,.04)]"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-[rgba(53,199,240,.18)] px-2.5 py-[6px] text-[10px]">
        <span className="font-extrabold tracking-[.04em] text-[#B79CFF]">
          {aborted ? '✸ MoA 已中断' : '✸ MoA 完成'}
        </span>
        <span className="font-mono text-[9px] text-[#8D86B8]">
          {done}/{experts.length} 位专家
        </span>
        {elapsedMs > 0 && (
          <span className="font-mono text-[9px] text-[#8D86B8]">{formatDuration(elapsedMs)}</span>
        )}
        <span className="font-mono text-[9px] text-[#8D86B8]" title={payload.run_id}>
          run {payload.run_id}
        </span>
        <span className="ml-auto rounded-[5px] bg-[rgba(185,179,217,.1)] px-[7px] text-[8.5px] font-extrabold leading-[15px] tabular-nums" style={{ color: tone }}>
          {tokens > 0 ? `合计 ${formatTokenCount(tokens)} tok` : '无用量'}
        </span>
      </div>

      {experts.map((expert) => {
        const expertTokens = expert.usage.input + expert.usage.output + expert.usage.cacheRead + expert.usage.cacheWrite
        const statusCls = expert.status === 'completed'
          ? 'bg-[rgba(61,220,151,.16)] text-[#3DDC97]'
          : expert.status === 'aborted' || expert.status === 'timeout'
            ? 'bg-[rgba(255,122,156,.14)] text-[#FF7A9C]'
            : 'bg-[rgba(255,180,84,.14)] text-[#FFB454]'
        return (
          <div key={`${expert.index}:${expert.model}`} className="border-t border-[rgba(185,179,217,.07)] px-2.5 py-1.5" data-moa-expert={expert.status}>
            <div className="flex items-center gap-2 text-[10.5px]">
              <span className="w-3 shrink-0 font-mono text-[9px] font-extrabold text-[#35C7F0]">{expert.index}</span>
              <span className="min-w-0 flex-1 truncate font-semibold text-white" title={expert.label}>
                {expert.label}
                {expert.role ? <span className="ml-1 font-normal text-[#A9A3C8]">· {expert.role}</span> : null}
              </span>
              <span className="hidden max-w-[36%] shrink-0 truncate font-mono text-[9px] text-[#8D86B8] sm:inline" title={expert.model}>
                {expert.model}
              </span>
              <span className="shrink-0 font-mono text-[9px] tabular-nums text-[#8D86B8]">
                {Math.round(expert.durationMs / 1000)}s · {expertTokens > 0 ? formatTokenCount(expertTokens) : '0'} tok
              </span>
              <span className={`shrink-0 rounded-[5px] px-[7px] text-[8px] font-extrabold leading-[15px] ${statusCls}`}>
                {moaStatusLabel(expert.status)}
              </span>
            </div>
            {expert.summary && (
              <div className="mt-0.5 whitespace-pre-wrap break-words pl-5 text-[10px] leading-[1.55] text-[#A9A3C8] line-clamp-3">
                {expert.summary}
              </div>
            )}
            {expert.artifacts.length > 0 && (
              <div className="mt-1 space-y-0.5 pl-5" data-moa-artifacts>
                {expert.artifacts.map((artifact) => (
                  <ArtifactLink key={artifact} path={artifact} />
                ))}
              </div>
            )}
            {expert.status !== 'completed' && expert.error && (
              <div className="mt-0.5 pl-5 text-[9.5px] text-[#FF7A9C]/85">状态：{expert.error}</div>
            )}
          </div>
        )
      })}

      <div className="flex items-center gap-2 border-t border-[rgba(53,199,240,.14)] px-2.5 py-1 text-[9px] text-[#8D86B8]">
        <span className="text-[#3DDC97]/85">已计入本会话账本</span>
        {aborted && <span className="text-[#FF7A9C]/85">· 已中断，已写产物保留</span>}
        <span className="ml-auto font-mono">{payload.run_dir}</span>
      </div>
    </div>
  )
}

/** design 38 · 检查点 / 停止 / 取消行。 */
function CompactPlanMarker({ message }: { message: AgentMessage }) {
  const kind = message.displayType
  const tone = kind === 'compact_plan_cancel'
    ? 'text-pop-red'
    : kind === 'compact_plan_halt' ? 'text-pop-amber' : 'text-pop-purple'
  return (
    <div className={`py-0.5 text-[11.5px] ${tone}`} data-tui-msg={kind}>
      <span className="break-words">{message.content}</span>
    </div>
  )
}

export function TuiMessage({ message, compactEvent, ask, docLinks = false, lead, trail, userLead }: {
  message: AgentMessage
  compactEvent?: boolean
  /** 传了才把消息里的 AskUserQuestion 画成可答卡片（详情/线程宿主接管线）。 */
  ask?: TuiAskBinding
  /** 正文里的产物绝对路径渲染成可点文档 chip（全舱 / 桌面 / 经典舱都传 true）。 */
  docLinks?: boolean
  /** 助手行头（全域座舱的 `✦ 汐音`）：与统计行同一行，不单独占行。 */
  lead?: ReactNode
  /** 助手行尾（全域座舱的时间 + 复制）：统计行最右，常显。 */
  trail?: ReactNode
  /** 用户行首（全域座舱的 `❯ YOU`）：取代默认的 `❯`，与正文同一行。 */
  userLead?: ReactNode
}) {
  const isUser = message.role === 'user'
  const timeline = !isUser ? message.timeline : undefined
  const hasTimeline = !!timeline && timeline.length > 0

  // 与 ChatBubble 同语义：timeline 的全部正文段按时间序进正文区，思考 / 工具
  // 收进折叠 meta。2026-11-02 ask 回合、2026-11-24 多 Agent 回合都验证过：
  // 只显最后一段会让流式期可见的正文（常含待用户回答的问题）在结束后消失。
  // Hooks must run before the early returns below — a message that flips between
  // roleSwitch / event / normal types across renders would otherwise change the
  // hook order (React: "Rendered fewer hooks than expected").
  const textsInBody = showsAllTimelineTexts(message)
  const displayContent = useMemo(() => displayContentFor(message), [message])
  const askCall = useMemo(() => lastAskCallOf(message), [message])

  if (message.roleSwitch) {
    return <RoleSwitchCard payload={message.roleSwitch} />
  }

  if (message.displayType === 'handoff' && message.handoff) {
    return <EngineHandoffCard payload={message.handoff} />
  }

  if (message.displayType === 'auto_compact' && message.autoCompact) {
    return <AutoCompactNotice payload={message.autoCompact} />
  }

  if (message.displayType === 'engine_switch') {
    return <EngineSwitchLine content={message.content} />
  }

  if (message.displayType === 'event') {
    // 服务端唤醒的「转达」消息没有 activity（汐音 · 派活 / 舱就绪引导）：不能当
    // 状态卡画 —— 标题会退化成「活动通知」、正文只剩一行摘要，真正的派活内容
    // 反而看不见（2026-12-01 用户）。按代理发言整段显示。
    if (!message.activity) return <WakeRelayLine message={message} />
    return <ActivityEventCard message={message} compactEvent={compactEvent} />
  }

  if (message.displayType === 'moa_run' && message.moa) {
    return <MoaRunCard payload={message.moa} />
  }

  if (message.displayType === 'compact_plan_done') {
    return <CompactPlanCard message={message} />
  }
  // 计划开始行只用于派生进度（输入框上方常驻卡），转录里不展示。
  if (message.displayType === 'compact_plan') return null
  if (
    message.displayType === 'compact_checkpoint'
    || message.displayType === 'compact_plan_halt'
    || message.displayType === 'compact_plan_cancel'
  ) {
    return <CompactPlanMarker message={message} />
  }

  if (isUser) {
    // 代理发言（design 25 §2 / §5.5）：doer 侧收到的每条 user 消息都要能看出
    // 「这是汐音代我说的」。样式可区分 + 逐字块保留，否则追溯时分不清谁是谁。
    const proxy = proxyTurnOf(message.content)
    if (proxy) return <ProxyTurnLine message={message} proxy={proxy} />
    return (
      <div
        className="scroll-mt-6 rounded-md bg-pop-paper px-3 py-1.5 shadow-[inset_0_0_0_1px_var(--pop-bd)]"
        data-tui-msg="user"
        data-message-id={message.id}
      >
        {userLead ? <>{userLead} </> : <span className="font-bold text-pop-pink">❯ </span>}
        <span className="break-words whitespace-pre-wrap">{message.content}</span>
        {message.pendingSend && (
          <span
            className="ck12-tui-via is-pending"
            data-testid="tui-pending-tag"
            title="发送时上一轮还没收尾 · 本轮结束会自动发出"
          >
            ⏳ 排队中 · 本轮收尾即发
          </span>
        )}
        {message.via === 'items' && message.items && message.items.length > 0 && (
          <span
            className="ck12-tui-via"
            title="从「事项」窗投递 · 来源写在消息 meta 里"
            data-testid="cockpit-items-via-tag"
          >
            ☑ 事项 ×{message.items.length}
          </span>
        )}
        {message.via === 'auto-continue' && (
          <span
            className="ml-1.5 rounded border border-pop-cyan/35 bg-pop-cyan/10 px-1 text-[9.5px] font-bold text-pop-cyan"
            title="服务端代发的续跑轮 · 计划模式下自动继续下一步"
            data-testid="cockpit-auto-continue-tag"
          >
            ⟳ 自动续跑
          </span>
        )}
      </div>
    )
  }

  const metaCount = (hasTimeline ? timeline!.length : 0) + (message.thinking && !hasTimeline ? 1 : 0)
  return (
    <div data-tui-msg="assistant" data-message-id={message.id}>
      <TuiMeta
        thinking={message.thinking}
        toolCalls={message.tool_calls}
        timeline={timeline}
        stats={message.turnStats}
        interrupted={message.interrupted}
        hideTextFrags={textsInBody}
        lead={lead}
        trail={trail}
      />
      {displayContent
        ? (
          <div className="break-words whitespace-pre-wrap">
            <TuiMark />
            {displayContent.split('\n').map((line, i) => (
              <span key={i}>{i > 0 && '\n'}{mdLine(line, docLinks)}</span>
            ))}
          </div>
        )
        : metaCount > 0 && <div className="text-pop-dim"><TuiMark />（未生成文本回复）</div>}
      {displayContent && <ChatImages text={displayContent} />}
      {ask && askCall && (
        ask.answered ? (
          <div
            className="mt-2 rounded-md border border-pop-bd/40 px-3 py-1.5 text-[11.5px] text-pop-dim"
            data-tui-ask="answered"
          >
            <span className="font-bold text-pop-green">✓ 已回答</span>
            {firstAskQuestionOf(askCall.input) && <span> · {firstAskQuestionOf(askCall.input)}</span>}
          </div>
        ) : (
          <div className="mt-2" data-tui-ask="open">
            <AskUserQuestionCard
              message={askCardMessage(message, askCall)}
              onAnswer={ask.onAnswer}
              disabled={!!ask.busy}
              hideChatAbout
            />
            {ask.error && <div className="text-[11px] text-pop-red">{ask.error}</div>}
          </div>
        )
      )}
      {message.interrupted && (
        <div className="text-pop-red" data-tui-interrupted>（本轮被截断）</div>
      )}
      {message.error && (
        <div className="text-pop-red" data-tui-error={message.error.code}>
          （本轮运行失败 [{message.error.code}] {message.error.message}）
        </div>
      )}
    </div>
  )
}

/** 流式 thinking 段：默认 3 行活窗口（旧行渐隐、行内截断）；
 *  点击标题展开 = 本段全文逐字（pre-wrap 不截行、限高可滚），再点收回。
 *  完成后历史态本就全量（TuiMeta），此处只补流式期的「看全」出口。 */
function LiveThinking({ item }: { item: Extract<StreamTimelineItem, { kind: 'thinking' }> }) {
  const [open, setOpen] = useState(false)
  const win = item.text.split('\n').slice(-3)
  return (
    <div data-tui-thinking className="text-pop-dim">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="select-none transition-colors hover:text-pop-ink"
        data-tui-thinking-expand={open ? 'open' : 'closed'}
        title={open ? '收回 3 行窗口' : '展开本段 thinking 全文'}
      >
        <span className={THINKING_TONE.label}>◌ thinking</span>
        {item.active && <span className={`ml-1 animate-pulse ${THINKING_TONE.glyph}`}>▊</span>}
        <span className="ml-1 text-[10px]">{open ? '▾ 全文' : '▸ 全文'}</span>
      </button>
      {open ? (
        <div className={`ml-3 max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words border-l ${THINKING_TONE.rail} pl-2`}>{item.text}</div>
      ) : (
        <div className={`ml-3 overflow-hidden border-l ${THINKING_TONE.railSoft} pl-2`}>
          {win.map((l, i) => (
            <div
              key={i}
              className={
                'truncate' +
                (win.length === 3 && i === 0 ? ' opacity-40' : win.length >= 2 && i === win.length - 2 ? ' opacity-70' : '')
              }
            >
              {l || ' '}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** 流式中的即时过程行（到达序），结束后由 TuiMessage 的折叠 meta 接管。 */
export function TuiLive({ items, toolCalls }: {
  items: StreamTimelineItem[]
  toolCalls: ToolCallRecord[]
}) {
  return (
    <div data-tui-live className="space-y-0.5">
      {items.map((item) => {
        if (item.kind === 'thinking') return <LiveThinking key={item.id} item={item} />
        if (item.kind === 'tool') {
          const tc = toolCalls.find((t) => t.id === item.id)
          return tc ? <ToolLine key={item.id} tc={tc} /> : null
        }
        // 后台等待期注入的用户消息（2026-12-01 用户）：按到达顺序画在流里，
        // 不再只留在历史区被上面的直播块顶出视口。历史区同 id 行由 ChatArea
        // 在直播期抑制 —— 这里带 data-message-id，右侧轮次跳转仍能命中。
        if (item.kind === 'inject') {
          return (
            <div
              key={item.id}
              data-tui-msg="user"
              data-tui-inject={item.id}
              data-message-id={item.id}
              className="mt-1 scroll-mt-6 rounded-md bg-pop-paper px-3 py-1.5 shadow-[inset_0_0_0_1px_var(--pop-bd)]"
            >
              <span className="font-bold text-pop-pink">❯ </span>
              <span className="break-words whitespace-pre-wrap">{item.text}</span>
              <span
                className="ck12-tui-via"
                title="后台等待期追加 · 已注入本轮同一条查询，回复接着往下走"
                data-testid="tui-inject-tag"
              >
                ⇢ 已注入本轮
              </span>
            </div>
          )
        }
        return (
          <div key={item.id} className="break-words whitespace-pre-wrap">
            <TuiMark />
            {item.text.split('\n').map((line, i) => (
              <span key={i}>{i > 0 && '\n'}{mdLine(line)}</span>
            ))}
            <span className="animate-pulse text-pop-pink">▊</span>
          </div>
        )
      })}
    </div>
  )
}
