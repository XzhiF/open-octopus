'use client'

// 自动压缩点控件（2026-12-11 用户原型）：
//   ☑ 启用 | ──────●────── 400K
// 开关与滑块同一行、勾选后滑块才出现（收起更紧凑）；点数值停 1 秒后可手输。
//
// 两种引擎共用这一个控件，只是量纲不同：
//   - Claude：绝对 token 数（200K–800K），阈值 = 值 − 33K（CLI 预留）。
//   - Pi：模型窗口百分比（20–maxPct），换算成 reserveTokens = 窗口 − 压缩点。
// 数值始终显示「真实换算结果」——1M 的 40% 是 419K，不写 400K 这种伪算术。

import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatTokenCount } from '@/lib/format'
import {
  CLAUDE_AUTO_COMPACT_DEFAULT,
  CLAUDE_AUTO_COMPACT_HEADROOM,
  CLAUDE_AUTO_COMPACT_MAX,
  CLAUDE_AUTO_COMPACT_MIN,
  CLAUDE_AUTO_COMPACT_STEP,
  PI_AUTO_COMPACT_DEFAULT_PCT,
  PI_AUTO_COMPACT_MIN_PCT,
  PI_DEFAULT_COMPACT_RESERVE,
  clampClaudeAutoCompactWindow,
  clampPiAutoCompactPercent,
  contextWindowLabel,
  percentToTokens,
  piAutoCompactMaxPercent,
  tokensToPercent,
} from '@/lib/agent/composer-settings'

export type AutoCompactProvider = 'claude' | 'pi'

interface AutoCompactControlProps {
  provider: AutoCompactProvider
  /** Claude：绝对压缩点；null = 跟随默认（不传 env）。 */
  claudeWindow: number | null
  /** Pi：窗口百分比；null = 跟随默认（不覆盖 reserveTokens）。 */
  piPercent: number | null
  /** Claude 当前档位（200K 时禁用，必须先切 1M）。 */
  context: '200k' | '1m'
  /** Pi 的模型窗口（来自 models.yaml）；Claude 不传。 */
  modelWindow?: number
  onClaudeWindowChange: (value: number | null) => void
  onPiPercentChange: (value: number | null) => void
  /** 控件是否禁用（200K 档位）。 */
  disabled?: boolean
  disabledHint?: string
}

/** 输入解析：Claude 认 500K / 500000 / 裸 500；Pi 认 40% / 40 / 400K / 400000。 */
function parseClaudeInput(raw: string): number | null {
  const text = raw.trim().replace(/[,，\s]/g, '')
  if (!text) return null
  const m = /^(\d+(?:\.\d+)?)([kKmM])?$/.exec(text)
  if (!m) return null
  let value = Number(m[1])
  const unit = m[2]?.toLowerCase()
  if (unit === 'k') value *= 1_000
  else if (unit === 'm') value *= 1_000_000
  else if (value < 10_000) value *= 1_000 // 裸 500 = 500K
  return clampClaudeAutoCompactWindow(value)
}

function parsePiInput(raw: string, window: number | undefined): number | null {
  const text = raw.trim().replace(/[,，\s]/g, '')
  if (!text) return null
  if (text.endsWith('%')) {
    const n = Number(text.slice(0, -1))
    return Number.isFinite(n) ? clampPiAutoCompactPercent(n, window) : null
  }
  const m = /^(\d+(?:\.\d+)?)([kKmM])?$/.exec(text)
  if (!m) return null
  let value = Number(m[1])
  const unit = m[2]?.toLowerCase()
  if (unit === 'k') value *= 1_000
  else if (unit === 'm') value *= 1_000_000
  if (!unit && value <= 100) return clampPiAutoCompactPercent(value, window) // 裸 40 = 40%
  if (!unit && value <= 10_000) value *= 1_000 // 裸 400 = 400K
  // 裸 400000 直接当 token 数
  return tokensToPercent(value, window) ?? null
}

export function AutoCompactControl({
  provider,
  claudeWindow,
  piPercent,
  context,
  modelWindow,
  onClaudeWindowChange,
  onPiPercentChange,
  disabled: disabledProp = false,
  disabledHint,
}: AutoCompactControlProps) {
  const isClaude = provider === 'claude'
  // Claude 只有 1M 档位有可调空间：200K 档位即使调用方忘了传 disabled 也必须禁用。
  const disabled = disabledProp || (isClaude && context !== '1m')
  const enabled = isClaude ? claudeWindow != null : piPercent != null

  // 点数值后 1 秒才变输入框 —— 给「我只是想拖一下」留出反悔时间。
  const [editing, setEditing] = useState(false)
  const [armed, setArmed] = useState(false)
  const [draft, setDraft] = useState('')
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => () => {
    if (armTimer.current) clearTimeout(armTimer.current)
  }, [])

  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  const maxPercent = piAutoCompactMaxPercent(modelWindow)
  // 当前值（未启用时用默认值画滑块位置）。
  const claudeValue = claudeWindow ?? CLAUDE_AUTO_COMPACT_DEFAULT
  const piValue = piPercent ?? PI_AUTO_COMPACT_DEFAULT_PCT
  const pointTokens = isClaude ? claudeValue : percentToTokens(piValue, modelWindow ?? 0)
  // Claude 实际触发点：设定值 − 33K（不低于 0）。
  const triggerTokens = isClaude
    ? Math.max(0, claudeValue - CLAUDE_AUTO_COMPACT_HEADROOM)
    : pointTokens

  const valueText = isClaude
    ? formatTokenCount(claudeValue, 0)
    : `${piValue}% · ${formatTokenCount(pointTokens, 0)}`
  // 编辑态用 K 为单位（400000 → 400），人不用数零；解析端仍认 400 / 400K / 400000。
  const editValue = isClaude ? String(Math.round(claudeValue / 1_000)) : `${piValue}%`
  const editUnit = isClaude ? 'K' : '%'

  const chipDisabled = disabled

  const startArming = () => {
    if (chipDisabled || editing) return
    setArmed(true)
    // 200ms：既要给「我只是想拖一下」留反悔时间，又不能点完等一秒才有反应。
    armTimer.current = setTimeout(() => {
      setArmed(false)
      setDraft(editValue)
      setEditing(true)
    }, 200)
  }
  const cancelArming = () => {
    if (editing) return
    if (armTimer.current) clearTimeout(armTimer.current)
    armTimer.current = null
    setArmed(false)
  }
  const commitEdit = () => {
    const parsed = isClaude
      ? parseClaudeInput(draft)
      : parsePiInput(draft, modelWindow)
    if (parsed != null) {
      if (isClaude) onClaudeWindowChange(parsed)
      else onPiPercentChange(parsed)
    }
    setEditing(false)
    setArmed(false)
  }
  const cancelEdit = () => {
    setEditing(false)
    setArmed(false)
  }

  const onSlider = (raw: string) => {
    const n = Number(raw)
    if (!Number.isFinite(n)) return
    if (isClaude) onClaudeWindowChange(clampClaudeAutoCompactWindow(n))
    else onPiPercentChange(clampPiAutoCompactPercent(n, modelWindow))
  }

  const toggle = () => {
    if (disabled) return
    if (isClaude) {
      onClaudeWindowChange(enabled ? null : CLAUDE_AUTO_COMPACT_DEFAULT)
    } else {
      onPiPercentChange(enabled ? null : PI_AUTO_COMPACT_DEFAULT_PCT)
    }
  }

  const subline = isClaude
    ? (context === '200k'
        ? '该档位窗口 200K，没有可调空间。切到 1M 后可设 200K–800K。'
        : enabled
          ? `到 ${formatTokenCount(claudeValue, 0)} 自动摘要历史；CLI 预留约 33K，实际触发 ≈ ${formatTokenCount(triggerTokens, 0)}。`
          : '不设置：由 CLI 自己决定；1M 模型默认接近满窗才压（≈ 967K）。')
    : (enabled
        ? `到 ${formatTokenCount(pointTokens, 0)} 自动摘要历史（窗口 ${contextWindowLabel(modelWindow ?? 0)} 的 ${piValue}%）；轮次结束后由钩子检查。`
        : `不设置：Pi 用默认余量 ${formatTokenCount(PI_DEFAULT_COMPACT_RESERVE, 0)}（窗口 ${contextWindowLabel(modelWindow ?? 0)} 约 ${formatTokenCount((modelWindow ?? 0) - PI_DEFAULT_COMPACT_RESERVE, 0)} 才压，几乎等于不压）。`)

  return (
    <div
      className="flex flex-col gap-1.5"
      data-auto-compact={provider}
      // 座舱浮窗/通讯台的窗口拖拽挂在容器冒泡上（整窗可拖）。滑块与开关必须
      // 自己拦住 pointerdown，否则拖滑块会变成拖整扇窗。
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="flex min-w-0 items-center gap-2">
        {/* ☑ 启用：禁用态（200K 档位）灰化并给出「先切到 1M」。 */}
        <button
          type="button"
          role="checkbox"
          aria-checked={enabled}
          aria-label="启用自动压缩点"
          aria-disabled={disabled}
          disabled={disabled}
          onClick={toggle}
          className={cn(
            'flex h-[24px] shrink-0 items-center gap-1.5 rounded-[7px] border px-2 text-[11px] transition-colors',
            disabled
              ? 'cursor-not-allowed border-pop-bd/50 text-pop-dim/40'
              : enabled
                ? 'border-pop-cyan bg-pop-cyan-soft font-bold text-pop-cyan'
                : 'border-pop-bd bg-pop-bg/40 text-pop-dim hover:border-pop-cyan/50 hover:text-pop-ink',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'grid size-[13px] place-items-center rounded-[3px] border text-[9px] leading-none',
              disabled ? 'border-pop-bd/50' : enabled ? 'border-pop-cyan bg-pop-cyan text-pop-bg' : 'border-pop-bd',
            )}
          >
            {enabled ? '✓' : ''}
          </span>
          启用
        </button>

        {/* 滑块与开关同一行；勾选后才出现（取消勾选直接收起，不留灰条）。 */}
        {enabled && !disabled ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <input
              type="range"
              aria-label="自动压缩点"
              // touch-action: none —— 移动端/触控板上拖动时不让浏览器抢去做页面滚动，
              // 否则会出现「拖不动滑块、整条跟着跑」的手感。
              style={{ touchAction: 'none' }}
              className="h-[18px] min-w-0 flex-1 cursor-pointer accent-pop-cyan"
              min={isClaude ? CLAUDE_AUTO_COMPACT_MIN : PI_AUTO_COMPACT_MIN_PCT}
              max={isClaude ? CLAUDE_AUTO_COMPACT_MAX : maxPercent}
              step={isClaude ? CLAUDE_AUTO_COMPACT_STEP : 1}
              value={isClaude ? claudeValue : piValue}
              onChange={(e) => onSlider(e.target.value)}
            />
            {editing ? (
              <span className="relative h-[24px] shrink-0" style={{ width: isClaude ? 58 : 46 }}>
                <input
                  ref={inputRef}
                  value={draft}
                  aria-label="输入自动压缩点"
                  inputMode="decimal"
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitEdit()
                    else if (e.key === 'Escape') cancelEdit()
                  }}
                  onBlur={commitEdit}
                  className="h-[24px] w-full rounded-[6px] border border-pop-cyan bg-pop-bg pl-1.5 text-center font-mono text-[10.5px] text-pop-ink outline-none"
                  style={isClaude ? { paddingRight: 14 } : undefined}
                />
                {isClaude && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 font-mono text-[9px] text-pop-dim"
                  >
                    {editUnit}
                  </span>
                )}
              </span>
            ) : (
              <button
                type="button"
                onClick={startArming}
                onBlur={cancelArming}
                title="点一下可直接输入（Claude 以 K 为单位，如 400 = 400K）"
                aria-label="点此输入自动压缩点"
                className={cn(
                  // 固定宽度：数值文本长短不能让滑块伸缩 —— 否则拖一下就像整条在乱跑。
                  'h-[24px] shrink-0 overflow-hidden whitespace-nowrap rounded-[6px] border px-1 text-center font-mono text-[10.5px] tabular-nums transition-colors',
                  isClaude ? 'w-[58px]' : 'w-[74px]',
                  armed
                    ? 'animate-pulse border-pop-cyan text-pop-cyan'
                    : 'border-pop-bd bg-pop-bg/40 text-pop-ink hover:border-pop-cyan/60',
                )}
              >
                {valueText}
              </button>
            )}
          </div>
        ) : disabled ? (
          <span className="shrink-0 font-mono text-[9.5px] text-pop-dim/70">
            {isClaude ? '先切到 1M' : '窗口未知'}
          </span>
        ) : null}
      </div>
      <p className="text-[9px] leading-relaxed text-pop-dim/60">
        {disabled && disabledHint ? disabledHint : subline}
      </p>
    </div>
  )
}
