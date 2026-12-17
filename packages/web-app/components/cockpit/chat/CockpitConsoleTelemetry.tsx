'use client'

// v21 二轮（原型 cockpit-v21.html · 通讯台头部遥测）：
//   MODEL <模型 · 思考档> │ CTX <占用K / 上限 · 占用% + 内部进度条> │ TOKEN <tok · ¥>
//   三枚都以芯片为中心向下展开，宽度 / 位置夹在通讯台内（prototype posDrop）。
//
// 数据全部真源：
//   · 模型 / 思考强度 / 上下文窗口 ← chat（composer 上报的进程级设置）
//   · 上下文构成 ← chat.contextUsage（classic ContextUsagePanel 单源）
//   · 本会话 token 账 ← chat.usage（classic SessionCostLedger 单源）
//   · 本舱按主体 ← useCabinUsage（30s 轮询，失败留上次值）
//
// 与右栏「消耗」划清：那里的面板 = 本舱账本（全域累计、只读）；
// 这里的下拉 = 本会话明细，底部有「本舱账本 →」入口。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { FIT_PRIORITY, fitAttrs } from './head-fit'
import { ContextUsagePanel } from '@/components/agent/chat/context-usage-panel'
import { AutoCompactControl } from '@/components/agent/chat/auto-compact-control'
import { SessionCostLedger } from '@/components/agent/chat/session-cost-ledger'
import { useBillingCurrency } from '@/lib/billing-currency'
import { formatCost, formatPercent, formatTokenCount } from '@/lib/format'
import {
  COMPOSER_CONTEXT_OPTIONS,
  DEFAULT_MODEL_PRESETS,
  autoCompactPointOf,
  contextWindowLabel,
  type ComposerContext,
  type ComposerEffort,
} from '@/lib/agent/composer-settings'
import { useCabinUsage } from '../bridge/use-cabin-usage'
import { useCockpitState } from '../state/CockpitStateProvider'
import type { CockpitChatApi } from '../state/cockpit-state'

/** Esc 顺序：遥测下拉（65）在通讯台（60）之上，先收下拉。 */
const TELEMETRY_LAYER_PRIORITY = 65

type DropKind = 'model' | 'ctx' | 'tok'

/**
 * 三枚芯片的「可收」声明 —— 四套窗头（主通讯台 / 线程窗 / 新会话窗 / 隧道窗）
 * 共用这一份，窗头侧只写 `fit={TELEMETRY_FIT}`。
 * 拆分理由：旧版把 MODEL/CTX/TOKEN 当一个整体收（要么全在要么全走），
 * 窄窗里连模型名与上下文占用都看不见；现在 TOKEN 先走，模型与 CTX 留到最后。
 */
export const TELEMETRY_FIT = {
  model: fitAttrs('model', FIT_PRIORITY.model, '模型', {
    glyph: '▤', hint: '模型 / 思考强度 / 压缩点', ghost: true,
  }),
  ctx: fitAttrs('ctx', FIT_PRIORITY.ctx, '上下文', {
    glyph: '◔', hint: '占用构成与压缩', ghost: true,
  }),
  token: fitAttrs('token', FIT_PRIORITY.token, '用量', {
    glyph: '∑', hint: '本次会话 token / 费用', ghost: true,
  }),
} as const

const MODELS = [
  { id: 'pro-max', desc: '最强 · 复杂重构与 Spec 共建', tag: '' },
  { id: 'pro', desc: '均衡 · 日常执行', tag: '默认' },
  { id: 'se', desc: '轻量 · 快，走查与轻任务', tag: '' },
] as const

const PROVIDERS = [
  { id: 'claude', label: 'Claude SDK' },
  { id: 'pi', label: 'Pi SDK' },
] as const

/** 原型 EFFORTS 文案（classic 的「中 / 最大」在舱里显示为「标准 / 极深」）。 */
const EFFORTS: Array<{ id: ComposerEffort; label: string }> = [
  { id: 'low', label: '低' },
  { id: 'medium', label: '标准' },
  { id: 'high', label: '高' },
  { id: 'max', label: '极深' },
]

const ROW_COLORS = [
  'var(--ck12-sky)',
  'var(--ck12-violet, #7B4DFF)',
  'var(--ck12-green)',
  'var(--ck12-hazard)',
  'var(--ck12-red)',
  'var(--ck12-pink)',
] as const

function effortLabelOf(effort: ComposerEffort | null | undefined): string {
  return EFFORTS.find((item) => item.id === effort)?.label ?? String(effort ?? '')
}

export function CockpitConsoleTelemetry({
  chat: chatFromProp,
  hostSelector = '.ck12-comms',
  scope = 'con',
  cabinId,
  fit,
}: {
  /** 外部遥测源（v22 #5 编队独立 chat 窗用它自己那一份）；缺省读 CockpitState.chat。 */
  chat?: CockpitChatApi | null
  /** 下拉定位的主机选择器：通讯台 / 独立窗（.ck12-cwin）。 */
  hostSelector?: string
  /** data-testid / 层栈 id 的域（con / win-w1 …），多实例同时挂时不互撞。 */
  scope?: string
  /** 本舱按主体 / 账本的舱 id；时空隧道窗传目标舱（缺省 = 入口舱）。 */
  cabinId?: string | null
  /**
   * v23-headfit：三枚芯片**各自独立**收进 ⋯（2026-12-11 用户第二轮：
   * 「主会话 chat 省略得有点多，在最小宽度模式，至少能看模型与 ctx」）。
   * 拆开后 TOKEN 先收、CTX/MODEL 最后收，窄窗里还能留下「模型名 + %」。
   * 属性要挂在**芯片本身**上 —— 幽灵收纳态要靠它保住浮层锚点。
   */
  fit?: Partial<Record<'model' | 'ctx' | 'token', Record<string, string | number>>>
} = {}) {
  const { chat: stateChat, entryCabinId, openPanel, layer } = useCockpitState()
  const chat = chatFromProp !== undefined ? chatFromProp : stateChat
  const { usage, stale } = useCabinUsage(cabinId ?? entryCabinId)
  const currency = useBillingCurrency()
  const tid = useCallback((part: string) => `cockpit-${scope}-${part}`, [scope])

  const [open, setOpen] = useState<DropKind | null>(null)
  const [geom, setGeom] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)

  const telemRef = useRef<HTMLSpanElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const chipRefs = useRef<Record<DropKind, HTMLButtonElement | null>>({
    model: null,
    ctx: null,
    tok: null,
  })

  const toggle = useCallback((kind: DropKind) => {
    setOpen((current) => (current === kind ? null : kind))
  }, [])
  const close = useCallback(() => setOpen(null), [])

  // 位置：以芯片为中心向下展开，夹在通讯台内（原型 posDrop）。
  useLayoutEffect(() => {
    if (!open) return
    const hostEl = telemRef.current?.closest<HTMLElement>(hostSelector)
    const chip = chipRefs.current[open]
    if (!hostEl || !chip) return
    const place = () => {
      const host = hostEl.getBoundingClientRect()
      const btn = chip.getBoundingClientRect()
      const width = Math.max(220, Math.min(380, host.width - 12))
      let left = btn.left + btn.width / 2 - width / 2
      left = Math.max(host.left + 6, Math.min(left, host.right - width - 6))
      const top = btn.bottom - host.top + 6
      const maxHeight = Math.max(120, Math.min(360, host.bottom - btn.bottom - 16))
      setGeom({ left: left - host.left, top, width, maxHeight })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, hostSelector])

  // 点外面收起。
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (telemRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  // Esc：先收下拉（层栈 65 > 通讯台 60）。
  useEffect(() => {
    if (!open) return
    return layer.register(`cockpit-telemetry-${scope}`, TELEMETRY_LAYER_PRIORITY, close)
  }, [open, layer, close, scope])

  // Escape 走层栈时不会到 React 的 onKeyDown；这里再兜一层 pointer 关不掉时的焦点场景。
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  const tokenTotal = chat?.usage?.totals.tokens ?? null
  const tokenLabel = tokenTotal == null ? '未就绪' : formatTokenCount(tokenTotal)
  const sessionCost = chat?.usage?.totals.cost.usd ?? null
  const sessionCostLabel = sessionCost == null
    ? '—'
    : formatCost(sessionCost, chat?.usage?.totals.cost.complete ?? true, currency)
  // 上下文芯片（2026-11-19 用户）：与 classic ContextUsageChip 同形 ——
  // `80.1K / 1M · 8.0%` + 芯片内进度条，不再只显示百分比。
  const ctx = chat?.contextUsage ?? null
  // 自动压缩点：设了就把 CTX 芯片分母换成压缩点（与 classic 角标同口径）。
  const compactionPoint = chat
    ? autoCompactPointOf({
        provider: (chat.pendingProvider ?? chat.provider ?? 'claude') === 'pi' ? 'pi' : 'claude',
        claudeWindow: chat.autoCompactWindow,
        piPercent: chat.autoCompactPercent,
        context: chat.contextWindow,
        modelWindow: chat.modelContextWindow,
      })
    : null
  const ctxDenominator = compactionPoint && compactionPoint > 0
    ? compactionPoint
    : (ctx?.maxTokens ?? null)
  const ctxPct = ctx == null
    ? null
    : compactionPoint && compactionPoint > 0
      ? Math.min(100, Math.max(0, (ctx.totalTokens / compactionPoint) * 100))
      : Math.min(100, Math.max(0, Number.isFinite(ctx.percentage) ? ctx.percentage : 0))
  const ctxTone = ctxPct == null ? 'ok' : ctxPct >= 85 ? 'hot' : ctxPct >= 60 ? 'warn' : 'ok'
  const ctxTokensLabel = ctx == null || ctxDenominator == null
    ? ''
    : `${formatTokenCount(ctx.totalTokens)} / ${formatTokenCount(ctxDenominator, 0)}`
  // 模型不支持思考强度时，第三段改显示模型自己的上下文窗口（pi 走 models.yaml）。
  const effortOrWindow = chat
    ? chat.modelSupportsEffort === false
      ? (chat.modelContextWindow ? contextWindowLabel(chat.modelContextWindow) : '—')
      : effortLabelOf(chat.effort)
    : ''
  const modelLabel = chat
    ? (chat.availableProviders && chat.availableProviders.length === 0
        ? '未配置模型'
        : `${chat.pendingProvider ?? chat.provider ?? 'claude'} · ${chat.modelDisplay ?? chat.model} · ${effortOrWindow}`)
    : '未就绪'
  const pendingProvider = chat?.pendingProvider ?? null

  const startLedger = useCallback(() => {
    setOpen(null)
    openPanel('ledger')
  }, [openPanel])

  // v23-headfit：下拉必须 portal 到窗本体 —— 窗头现在 overflow:hidden（收纳要裁），
  // 内联渲染会被窗头裁掉。几何本来就是相对宿主算的，portal 后位置不变。
  const hostEl = telemRef.current?.closest<HTMLElement>(hostSelector) ?? null

  return (
    <span className="ck12-telem" ref={telemRef}>
      <button
        ref={(node) => { chipRefs.current.model = node }}
        type="button"
        className="ck12-tc ck12-tcc is-model"
        aria-expanded={open === 'model'}
        title="模型设置 · 模型 / 思考强度 / 自动压缩点 / 模型窗口"
        data-testid={tid('model')}
        onClick={() => toggle('model')}
        {...(fit?.model ?? {})}
        /* 菜单行直接告诉你现在是哪个模型（收进 ⋯ 也不用再点开看）。 */
        data-fit-hint={modelLabel}
      >
        <i>MODEL</i>
        <b>{modelLabel}</b>
        {pendingProvider && (
          <span
            data-testid={tid('model-pending')}
            title="发送后先做上下文交接，再切到该引擎"
            style={{ marginLeft: 4, color: 'var(--ck12-hazard, #f5c451)', fontWeight: 700 }}
          >
            ⇄ {pendingProvider} 待生效
          </span>
        )}
      </button>
      <button
        ref={(node) => { chipRefs.current.ctx = node }}
        type="button"
        className="ck12-tc ck12-tcc is-ctx"
        data-tone={ctxTone}
        aria-expanded={open === 'ctx'}
        title={ctx
          ? `上下文占用 ${ctxTokensLabel} · 点击看构成与压缩`
          : '上下文占用 · 未就绪 · 点击看构成与压缩'}
        data-testid={tid('ctx')}
        onClick={() => toggle('ctx')}
        {...(fit?.ctx ?? {})}
        /* 与下面 CTX 主读数同源同量纲（ctxPct 是 0–100，formatPercent 吃 0–1） */
        data-fit-hint={ctx && ctxPct != null ? `${ctxTokensLabel} · ${formatPercent(ctxPct / 100, 1)}` : '未就绪'}
      >
        <i>CTX</i>
        {ctx && ctxPct != null ? (
          <b className="ck12-ctx-val" data-testid={tid('ctx-value')}>
            <span className="ck12-ctx-tok">{ctxTokensLabel}</span>
            <span className="ck12-ctx-pct">
              {ctx.estimated ? '~' : ''}
              {/* fmt-ok: 舰桥 CTX 读数，量纲 0–100（SDK context_usage），按原值展示 */}{ctxPct.toFixed(1)}%
            </span>
          </b>
        ) : (
          <b>未就绪</b>
        )}
        {ctx && ctxPct != null && (
          <>
            <span className="ck12-ctx-fill" aria-hidden="true" style={{ width: `${ctxPct}%` }} />
            <span className="ck12-ctx-bar" aria-hidden="true">
              <i style={{ width: `${ctxPct}%` }} />
            </span>
          </>
        )}
      </button>
      <button
        ref={(node) => { chipRefs.current.tok = node }}
        type="button"
        className="ck12-tc ck12-tcc is-tok"
        aria-expanded={open === 'tok'}
        title="本次会话 token / 费用 · 点击看明细（只读）"
        data-testid={tid('token')}
        onClick={() => toggle('tok')}
        {...(fit?.token ?? {})}
        data-fit-hint={`${tokenLabel} · ${sessionCostLabel}`}
      >
        <i>TOKEN</i>
        <b>{tokenLabel} · {sessionCostLabel}</b>
      </button>

      {open && geom && hostEl && createPortal(
        <div
          ref={panelRef}
          className="ck12-telemdrop"
          data-testid={tid(`drop-${open}`)}
          style={{
            left: geom.left,
            top: geom.top,
            width: geom.width,
            maxHeight: geom.maxHeight,
          }}
        >
          {open === 'model' && (
            <ModelDrop chat={chat} onClose={close} />
          )}
          {open === 'ctx' && (
            <CtxDrop
              chat={chat}
              usage={usage}
              stale={stale}
              currency={currency}
              compactionPoint={compactionPoint}
              onClose={close}
              onLedger={startLedger}
            />
          )}
          {open === 'tok' && (
            <TokDrop chat={chat} currency={currency} onClose={close} onLedger={startLedger} />
          )}
        </div>,
        hostEl,
      )}
    </span>
  )
}

function DropHead({
  title,
  note,
  onClose,
}: {
  title: string
  note: string
  onClose: () => void
}) {
  return (
    <div className="ck12-tp-h">
      <button type="button" className="ck12-tp-x" title="关闭" aria-label="关闭" onClick={onClose}>
        <X className="size-2.5" aria-hidden="true" />
      </button>
      <b>{title}</b>
      <span>{note}</span>
    </div>
  )
}

function ModelDrop({ chat, onClose }: { chat: CockpitChatApi | null; onClose: () => void }) {
  const reloadModels = chat?.reloadModels
  useEffect(() => { reloadModels?.() }, [reloadModels])
  if (!chat) {
    return (
      <>
        <DropHead title="模型设置" note="每个模型独立预设" onClose={onClose} />
        <div className="ck12-tp-empty">未就绪 · 主会话还没有接通</div>
      </>
    )
  }
  const presetOf = (id: string) =>
    chat.presets?.[id] ?? DEFAULT_MODEL_PRESETS[id] ?? DEFAULT_MODEL_PRESETS.pro
  // 只切模型；思考强度 / 上下文跟随该模型自己保存的预设（与 classic 弹层同口径）。
  const apply = (id: string) => chat.setModel(id)
  // 模型只支持部分档位时（DeepSeek = low/high/max），只给这几档。
  const effortOptions = chat.modelEfforts?.length
    ? EFFORTS.filter((item) => chat.modelEfforts!.includes(item.id))
    : EFFORTS
  // 自动压缩点（2026-12-11）：与 classic 弹层同一份设置、同一个控件。
  // 只影响对话、设备级记忆，不是会话本地状态。
  const activeProvider: 'claude' | 'pi' = (chat.pendingProvider ?? chat.provider ?? 'claude') === 'pi'
    ? 'pi'
    : 'claude'
  const catalogFiltered = chat.availableProviders !== undefined
  const providerOptions = catalogFiltered
    ? PROVIDERS.filter((p) => chat.availableProviders!.includes(p.id))
    : PROVIDERS
  const showProviderSection = !!chat.setProvider && (
    !catalogFiltered
    || providerOptions.length > 1
    || (providerOptions.length === 1 && !providerOptions.some((p) => p.id === activeProvider))
  )
  const modelRows = chat.modelOptions?.length
    ? chat.modelOptions.map((o) => ({ id: o.id, label: o.label, desc: o.id, tag: '' }))
    : (catalogFiltered ? [] : MODELS.map((m) => ({ id: m.id, label: m.id, desc: m.desc, tag: m.tag })))
  const noModels = catalogFiltered && modelRows.length === 0

  return (
    <>
      <DropHead title="模型设置" note="每个模型独立预设" onClose={onClose} />
      {showProviderSection && (
        <>
          <div className="ck12-mp-sect">
            <span>运行引擎</span>
            <small>{chat.pendingProvider ? '发送后生效' : '本会话'}</small>
          </div>
          <div className={`ck12-mp-seg${providerOptions.length > 1 ? ' is-two' : ''}`}>
            {providerOptions.map((p) => {
              const active = activeProvider === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`ck12-mp-opt${active ? ' is-on' : ''}`}
                  aria-pressed={active}
                  data-testid={`cockpit-provider-${p.id}`}
                  onClick={() => chat.setProvider?.(p.id)}
                >
                  {p.label}
                </button>
              )
            })}
          </div>
        </>
      )}
      {noModels ? (
        <div className="ck12-tp-empty" data-testid="cockpit-model-unconfigured" style={{ padding: '14px 10px' }}>
          还没有配置模型 · 去模型设置
        </div>
      ) : (
      <>
      <div className="ck12-mp-list">
        {modelRows.map((model) => {
          const preset = presetOf(model.id)
          const short = model.id.slice(model.id.lastIndexOf('/') + 1)
          const active = chat.model === model.id
            || short === (chat.modelDisplay ?? chat.model)
          const resolved = chat.modelTiers?.[model.id]
          const option = chat.modelOptions?.find((o) => o.id === model.id)
          const rowWindow = option?.contextWindow
          const allowedEfforts = option?.efforts && option.efforts.length > 0 ? option.efforts : null
          const shownEffort = option?.reasoning === false
            ? '无思考强度'
            : effortLabelOf(
                allowedEfforts && !allowedEfforts.includes(preset.effort)
                  ? (allowedEfforts.includes('high') ? 'high' : allowedEfforts[0]) as ComposerEffort
                  : preset.effort,
              )
          return (
            <button
              key={model.id}
              type="button"
              className={`ck12-mp-row${active ? ' is-on' : ''}`}
              aria-pressed={active}
              data-testid={`cockpit-model-${model.id}`}
              onClick={() => apply(model.id)}
            >
              <span className="ck12-mp-rad" aria-hidden="true" />
              <span className="ck12-mp-main">
                <b>
                  {resolved ?? model.label}
                  {(resolved || model.tag) && (
                    <span className="ck12-mp-tag">{resolved ? model.id : model.tag}</span>
                  )}
                </b>
                <span>{model.desc}</span>
              </span>
              <span className="ck12-mp-pre">
                {shownEffort}
                {' · '}
                {rowWindow ? contextWindowLabel(rowWindow) : (preset.context === '1m' ? '1M' : '200k')}
                <i>{active ? '当前' : '预设'}</i>
              </span>
            </button>
          )
        })}
      </div>

      <div className="ck12-mp-sect"><span>思考强度</span><small>{chat.modelDisplay ?? chat.model}</small></div>
      {chat.modelSupportsEffort === false ? (
        <div className="ck12-tp-empty" style={{ padding: '6px 10px' }}>
          该模型不支持思考强度（models.yaml reasoning: false）
        </div>
      ) : (
        <div className="ck12-mp-seg">
          {effortOptions.map((effort) => (
            <button
              key={effort.id}
              type="button"
              className={`ck12-mp-opt${chat.effort === effort.id ? ' is-on' : ''}`}
              aria-pressed={chat.effort === effort.id}
              data-testid={`cockpit-effort-${effort.id}`}
              onClick={() => chat.setEffort(effort.id)}
            >
              {effort.label}
            </button>
          ))}
        </div>
      )}

      <div className="ck12-mp-sect">
        <span>自动压缩点</span>
        <small>{activeProvider === 'pi' ? '钩子' : '原生'}</small>
      </div>
      <div style={{ padding: '2px 10px 8px' }} data-section="auto-compact">
        <AutoCompactControl
          provider={activeProvider}
          claudeWindow={chat.autoCompactWindow ?? null}
          piPercent={chat.autoCompactPercent ?? null}
          context={chat.contextWindow}
          modelWindow={chat.modelContextWindow}
          disabled={activeProvider === 'pi' ? !chat.modelContextWindow : chat.contextWindow !== '1m'}
          disabledHint={activeProvider === 'pi'
            ? '该模型没有可用的 context_window，无法按百分比设置压缩点。'
            : '该档位窗口 200K，没有可调空间。切到 1M 后可设 200K–800K。'}
          onClaudeWindowChange={(value) => chat.setAutoCompactWindow?.(value)}
          onPiPercentChange={(value) => chat.setAutoCompactPercent?.(value)}
        />
      </div>

      <div className="ck12-mp-sect">
        <span>模型窗口</span>
        <small>{chat.modelDisplay ?? chat.model}</small>
      </div>
      {chat.modelContextWindow ? (
        <div className="ck12-tp-empty" style={{ padding: '6px 10px' }}>
          {contextWindowLabel(chat.modelContextWindow)} · 由模型配置决定
        </div>
      ) : (
        <div className="ck12-mp-seg is-two">
          {COMPOSER_CONTEXT_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`ck12-mp-opt${chat.contextWindow === option.id ? ' is-on' : ''}`}
              aria-pressed={chat.contextWindow === option.id}
              data-testid={`cockpit-context-${option.id}`}
              onClick={() => chat.setContext(option.id as ComposerContext)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      <div className="ck12-tp-f">仅影响对话 · 切换模型将重建会话缓存</div>
      </>
      )}
    </>
  )
}

function CtxDrop({
  chat,
  usage,
  stale,
  currency,
  compactionPoint,
  onClose,
  onLedger,
}: {
  chat: CockpitChatApi | null
  usage: ReturnType<typeof useCabinUsage>['usage']
  stale: boolean
  currency: ReturnType<typeof useBillingCurrency>
  compactionPoint?: number | null
  onClose: () => void
  onLedger: () => void
}) {
  const rows = usage?.byJob ?? []
  const subagents = usage?.subagents ?? null
  const maxCost = Math.max(
    0,
    ...rows.map((row) => row.totals.cost.usd ?? 0),
    subagents?.cost.usd ?? 0,
  )
  const context = chat?.contextUsage ?? null

  const compact = () => {
    if (!chat) return
    chat.submit('/compact')
    toast.success('已请汐音压缩上下文')
    onClose()
  }

  return (
    <>
      <DropHead title="上下文与消耗" note="本会话 · 本轮" onClose={onClose} />
      <div className="ck12-tp-b">
        {context ? (
          <ContextUsagePanel contextUsage={context} compactionPoint={compactionPoint} />
        ) : (
          <div className="ck12-tp-empty">未就绪 · 这一轮还没有上下文数据</div>
        )}

        <div className="ck12-tp-sep" />
        <div className="ck12-tp-sub">本舱按主体<small>{stale ? '读取失败 · 上次值' : '30s 刷新'}</small></div>
        {rows.map((row, index) => {
          const usd = row.totals.cost.usd
          const width = usd != null && maxCost > 0 ? Math.max(3, (usd / maxCost) * 100) : 0
          const color = ROW_COLORS[index % ROW_COLORS.length]
          return (
            <div className="ck12-tp-row" key={row.job_id ?? `${row.kind}:${row.label}:${index}`}>
              <span className="nm">
                <i className="ck12-ct-dot" style={{ backgroundColor: color }} />
                <span title={row.label}>{row.label}</span>
              </span>
              <span className="ck12-tp-bar"><i style={{ width: `${width}%`, backgroundColor: color }} /></span>
              <b>{usd == null ? '—' : formatCost(usd, row.totals.cost.complete, currency)}</b>
            </div>
          )
        })}
        {subagents && subagents.count > 0 && (
          <div className="ck12-tp-row">
            <span className="nm">
              <i className="ck12-ct-dot" style={{ backgroundColor: 'var(--ck12-violet, #7B4DFF)' }} />
              子代理 · {subagents.count}
            </span>
            <span className="ck12-tp-bar">
              <i
                style={{
                  width: `${subagents.cost.usd != null && maxCost > 0 ? Math.max(3, (subagents.cost.usd / maxCost) * 100) : 0}%`,
                  backgroundColor: 'var(--ck12-violet, #7B4DFF)',
                }}
              />
            </span>
            <b>{subagents.cost.usd == null ? '—' : formatCost(subagents.cost.usd, subagents.cost.complete, currency)}</b>
          </div>
        )}
        {rows.length === 0 && (!subagents || subagents.count === 0) && (
          <div className="ck12-tp-row"><span className="nm">— · 本舱还没有用量</span></div>
        )}
      </div>
      <div className="ck12-tp-f">
        <button type="button" className="ck12-tp-btn" onClick={compact} disabled={!chat}>压缩上下文</button>
        <span className="ck12-tp-sp" />
        <button type="button" className="ck12-tp-btn is-go" onClick={onLedger}>本舱账本 →</button>
      </div>
    </>
  )
}

function TokDrop({
  chat,
  currency: _currency,
  onClose,
  onLedger,
}: {
  chat: CockpitChatApi | null
  currency: ReturnType<typeof useBillingCurrency>
  onClose: () => void
  onLedger: () => void
}) {
  const usage = chat?.usage ?? null
  return (
    <>
      <DropHead
        title="本会话 token 账"
        note={usage ? `${usage.totalCalls} 次请求` : '未就绪'}
        onClose={onClose}
      />
      <div className="ck12-tp-b">
        {usage ? (
          <SessionCostLedger usage={usage} contextUsage={chat?.contextUsage ?? null} hideFooter />
        ) : (
          <div className="ck12-tp-empty">未就绪 · 主会话还没有 token 账</div>
        )}
      </div>
      <div className="ck12-tp-f">
        <span>单价 = 每 1M token · 现算不落库</span>
        <span className="ck12-tp-sp" />
        <button type="button" className="ck12-tp-btn is-go" onClick={onLedger}>本舱账本 →</button>
      </div>
    </>
  )
}
