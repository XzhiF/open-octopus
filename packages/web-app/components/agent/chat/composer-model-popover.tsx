'use client'

// 原型 cmp-bar 的 model 弹层：模型别名 + 每个模型自己的思考强度/上下文预设。
// 选择模型只切换当前项，不收起弹层；下方控件随之显示该模型的 preset。
// Claude Agent SDK：effort 直接传选项；1M 上下文通过模型名 `[1m]` 变体启用。

import { useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import {
  COMPOSER_CONTEXT_OPTIONS,
  COMPOSER_EFFORT_OPTIONS,
  contextLabel,
  contextWindowLabel,
  effortLabel,
  modelPreset,
  type ComposerContext,
  type ComposerEffort,
  type ModelPreset,
} from '@/lib/agent/composer-settings'
import { AutoCompactControl } from './auto-compact-control'

const MODELS = [
  { id: 'pro-max', name: 'pro-max', desc: '最强 · 复杂重构与 Spec 共建', tag: '' },
  { id: 'pro', name: 'pro', desc: '均衡 · 日常执行', tag: '默认' },
  { id: 'se', name: 'se', desc: '轻量 · 快，走查与轻任务', tag: '' },
]

const PROVIDER_OPTIONS = [
  { id: 'claude' as const, label: 'Claude SDK', hint: '完整' },
  { id: 'pi' as const, label: 'Pi SDK', hint: '实验' },
]

interface ModelRow {
  id: string
  name: string
  desc: string
  tag: string
  reasoning?: boolean
  efforts?: string[]
  contextWindow?: number
}

interface ComposerModelPopoverProps {
  currentModel: string
  /** 显示用模型名：pi 下是别名解析出的真实模型（如 deepseek-v4-flash）。 */
  displayModel?: string
  /** 当前 provider 的 tier→真实模型映射；有值时列表直接显示真实模型名。 */
  resolvedTiers?: Record<string, string>
  /** 当前 provider 的真实模型列表（提供时替换掉 pro-max/pro/se 档位列表）。 */
  modelOptions?: Array<{
    id: string
    label: string
    provider?: string
    reasoning?: boolean
    efforts?: string[]
    contextWindow?: number
  }>
  /** 选中模型是否接受思考强度；false → 只说明，不给按钮（pi reasoning=false）。 */
  supportsEffort?: boolean
  /** 该模型支持的思考强度档位（如 DeepSeek = low/high/max）；缺省四档全给。 */
  efforts?: string[]
  /** 模型自己的上下文窗口（给定时替代 200K/1M 选择，只读展示）。 */
  contextWindowSize?: number
  onModelChange: (model: string) => void
  effort: ComposerEffort
  onEffortChange: (effort: ComposerEffort) => void
  context: ComposerContext
  onContextChange: (context: ComposerContext) => void
  /** 所有模型各自保存的 preset（列表里直接展示，方便对比）。 */
  modelPresets?: Record<string, ModelPreset>
  /** SSE context_usage 回报的实际运行模型（网关可能把别名映射成真实模型名）。 */
  effectiveModel?: string
  /** 仅在「新建会话」草稿窗展示：运行本会话的 agent provider 选择。 */
  showProvider?: boolean
  provider?: 'claude' | 'pi'
  onProviderChange?: (provider: 'claude' | 'pi') => void
  /** 有配置的引擎列表（来自 /models/available）。undefined = 未加载/旧行为，不隐藏。 */
  availableProviders?: Array<'claude' | 'pi'>
  /** 弹层开合回调（打开时重拉实时模型列表用）。 */
  onOpenChange?: (open: boolean) => void
  /** Claude：自动压缩点绝对值；null = 跟随默认。 */
  autoCompactWindow?: number | null
  /** Pi：自动压缩点窗口百分比；null = 跟随默认。 */
  autoCompactPercent?: number | null
  onAutoCompactWindowChange?: (value: number | null) => void
  onAutoCompactPercentChange?: (value: number | null) => void
  /** 触发器文案（缺省 model；新建作战舱等复用场景可改成「模型」）。 */
  triggerLabel?: string
  /** 触发器自定义样式（传了就替换缺省的 composer 细条样式）。 */
  triggerClassName?: string
  triggerTestId?: string
}

export function ComposerModelPopover({
  currentModel,
  displayModel,
  resolvedTiers,
  modelOptions,
  supportsEffort = true,
  efforts,
  contextWindowSize,
  onModelChange,
  effort,
  onEffortChange,
  context,
  onContextChange,
  modelPresets,
  effectiveModel,
  showProvider,
  provider,
  onProviderChange,
  availableProviders,
  onOpenChange,
  autoCompactWindow,
  autoCompactPercent,
  onAutoCompactWindowChange,
  onAutoCompactPercentChange,
  triggerLabel = 'model',
  triggerClassName,
  triggerTestId,
}: ComposerModelPopoverProps) {
  const [open, setOpen] = useState(false)
  const shownModel = displayModel ?? currentModel
  const effectiveShort = effectiveModel
    ? effectiveModel.slice(effectiveModel.lastIndexOf('/') + 1)
    : undefined
  const shortId = (id: string) => id.slice(id.lastIndexOf('/') + 1)
  // 有真实模型列表时（claude / pi 都是），不再展示 pro-max/pro/se 档位别名。
  const catalogFiltered = availableProviders !== undefined
  // catalog 已加载但当前引擎没有模型 → 不回落假档位，显示「未配置模型」。
  const noModels = catalogFiltered && (!modelOptions || modelOptions.length === 0)
  const modelRows: ModelRow[] = modelOptions && modelOptions.length > 0
    ? modelOptions.map((o) => ({
        id: o.id,
        name: o.label,
        desc: o.id,
        tag: '',
        reasoning: o.reasoning,
        efforts: o.efforts,
        contextWindow: o.contextWindow,
      }))
    : (catalogFiltered ? [] : MODELS)
  const providerOptions = availableProviders === undefined
    ? PROVIDER_OPTIONS
    : PROVIDER_OPTIONS.filter((opt) => availableProviders.includes(opt.id))
  // 已配置引擎只有一个时不显示切换；但当前会话引擎已不在配置里时仍显示可切目标。
  const showProviderSection = showProvider && !!provider && (
    availableProviders === undefined
      || providerOptions.length > 1
      || (providerOptions.length === 1 && !providerOptions.some((opt) => opt.id === provider))
  )
  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    onOpenChange?.(next)
  }
  // 模型只支持部分档位时（DeepSeek = low/high/max），只给这几档按钮。
  const effortOptions = efforts && efforts.length > 0
    ? COMPOSER_EFFORT_OPTIONS.filter((option) => efforts.includes(option.id))
    : COMPOSER_EFFORT_OPTIONS

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="模型"
          title="模型设置"
          data-testid={triggerTestId}
          className={triggerClassName ?? cn(
            'flex h-[22px] shrink-0 items-center gap-1 rounded-[7px] border border-transparent px-1.5 text-[11px] transition-colors hover:bg-pop-paper hover:text-pop-ink',
            open ? 'border-pop-bd bg-pop-paper text-pop-ink' : 'text-pop-dim',
          )}
        >
          <span>{triggerLabel}</span>
          <span className="font-mono text-pop-green">{noModels ? '未配置模型' : shownModel}</span>
          {!noModels && context === '1m' && <span className="text-[9px] font-bold text-pop-cyan">1M</span>}
          <span aria-hidden className="text-[8px] text-pop-dim">▾</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="max-h-[70vh] w-80 overflow-y-auto rounded-[14px] border-[1.5px] border-pop-bd bg-pop-paper p-0 shadow-pop"
      >
        <div className="flex items-center gap-2 border-b border-pop-bd/60 px-3 py-2.5">
          <span className="text-[12px] font-bold text-pop-ink">模型设置</span>
          <span className="text-[10px] text-pop-dim">每个模型独立预设</span>
          {effectiveShort && effectiveShort !== shownModel && (
            <span className="ml-auto truncate font-mono text-[9.5px] text-pop-dim" title={`实际运行模型：${effectiveModel}`}>
              运行 {effectiveShort}
            </span>
          )}
        </div>

        {showProviderSection && (
          <div className="border-b border-pop-bd/60 px-3 py-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[10px] font-bold tracking-[0.12em] text-pop-dim">运行引擎</span>
              <span className="font-mono text-[9px] text-pop-dim">发送后生效</span>
            </div>
            <div className={cn('grid gap-1', providerOptions.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
              {providerOptions.map((opt) => {
                const active = opt.id === provider
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onProviderChange?.(opt.id)}
                    className={cn(
                      'flex h-[28px] items-center justify-center gap-1.5 rounded-[7px] border text-[11px] transition-colors',
                      active
                        ? 'border-pop-cyan bg-pop-cyan-soft font-bold text-pop-cyan'
                        : 'border-pop-bd bg-pop-bg/40 text-pop-dim hover:border-pop-cyan/50 hover:text-pop-ink',
                    )}
                  >
                    {opt.label}
                    <span className="font-sans text-[9px] font-normal opacity-70">{opt.hint}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {noModels ? (
          <div className="px-3 py-4 text-center" data-testid="composer-model-unconfigured">
            <p className="text-[11px] text-pop-ink">还没有配置模型</p>
            <p className="mt-1 text-[10px] leading-relaxed text-pop-dim">
              在模型设置里配置 Pi 或 Claude 后，这里会自动出现。
            </p>
            <button
              type="button"
              onClick={() => { window.location.assign('/system/models') }}
              className="mt-2.5 rounded-md border border-pop-bd px-2.5 py-1 text-[10px] text-pop-ink transition-colors hover:border-pop-cyan hover:text-pop-cyan"
            >
              去模型设置
            </button>
          </div>
        ) : (
        <>
        <div className="p-1.5">
          {modelRows.map((m) => {
            const active = m.id === currentModel || shortId(m.id) === shownModel
            const preset = modelPreset(m.id, modelPresets)
            const resolved = resolvedTiers?.[m.id]
            const rowEffort = m.reasoning === false
              ? '无思考强度'
              : effortLabel(
                  m.efforts && m.efforts.length > 0 && !m.efforts.includes(preset.effort)
                    ? (m.efforts.includes('high') ? 'high' : m.efforts[0]) as ComposerEffort
                    : preset.effort,
                )
            const rowWindow = m.contextWindow ? contextWindowLabel(m.contextWindow) : contextLabel(preset.context)
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onModelChange(m.id)}
                aria-pressed={active}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left transition-colors hover:bg-pop-bd/20',
                  active && 'bg-pop-cyan-soft/60',
                )}
              >
                <span className={cn(
                  'grid size-[15px] shrink-0 place-items-center rounded-full border-[1.5px] transition-colors',
                  active ? 'border-pop-cyan' : 'border-pop-bd',
                )}>
                  {active && <span className="size-[7px] rounded-full bg-pop-cyan" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono text-[12px] text-pop-ink">{resolved ?? m.name}</span>
                    {resolved && (
                      <span className="shrink-0 rounded-full border border-pop-bd px-1.5 py-0.5 font-mono text-[9px] text-pop-dim">
                        {m.id}
                      </span>
                    )}
                    {m.tag && (
                      <span className="shrink-0 rounded-full border border-pop-green/40 bg-pop-green-soft px-1.5 py-0.5 text-[9px] font-bold text-pop-green">
                        {m.tag}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-[10.5px] text-pop-dim">{m.desc}</span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-mono text-[9.5px] text-pop-dim">
                    {rowEffort} · {rowWindow}
                  </span>
                  <span className="block text-[9px] text-pop-dim/60">{active ? '当前' : '预设'}</span>
                </span>
              </button>
            )
          })}
        </div>

        <div className="border-t border-pop-bd/60 px-3 py-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[10px] font-bold tracking-[0.12em] text-pop-dim">思考强度</span>
            <span className="font-mono text-[9px] text-pop-dim">{shownModel}</span>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {supportsEffort ? effortOptions.map((option) => {
              const active = option.id === effort
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => onEffortChange(option.id)}
                  aria-pressed={active}
                  className={cn(
                    'h-[26px] rounded-[7px] border text-[11px] transition-colors',
                    active
                      ? 'border-pop-cyan bg-pop-cyan-soft font-bold text-pop-cyan'
                      : 'border-pop-bd bg-pop-bg/40 text-pop-dim hover:border-pop-cyan/50 hover:text-pop-ink',
                  )}
                >
                  {option.label}
                </button>
              )
            }) : (
              <p className="col-span-4 rounded-[7px] border border-dashed border-pop-bd px-2 py-1.5 text-[10px] leading-relaxed text-pop-dim/80">
                该模型不支持思考强度（models.yaml 里 reasoning: false），强度设置不会生效。
              </p>
            )}
          </div>
        </div>

        <div className="border-t border-pop-bd/60 px-3 py-2.5" data-section="auto-compact">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-[0.12em] text-pop-dim">
              自动压缩点
              <span className={cn(
                'rounded-full border px-1.5 py-0.5 font-mono text-[8.5px] font-bold tracking-normal',
                provider === 'pi'
                  ? 'border-pop-amber/50 text-pop-amber'
                  : 'border-pop-cyan/50 text-pop-cyan',
              )}>
                {provider === 'pi' ? '钩子' : '原生'}
              </span>
            </span>
            <span className="font-mono text-[9px] text-pop-dim">{shownModel}</span>
          </div>
          <AutoCompactControl
            provider={provider === 'pi' ? 'pi' : 'claude'}
            claudeWindow={autoCompactWindow ?? null}
            piPercent={autoCompactPercent ?? null}
            context={context}
            modelWindow={contextWindowSize}
            disabled={provider === 'pi' ? !contextWindowSize : context !== '1m'}
            disabledHint={provider === 'pi'
              ? '该模型没有可用的 context_window，无法按百分比设置压缩点。'
              : '该档位窗口 200K，没有可调空间。切到 1M 后可设 200K–800K。'}
            onClaudeWindowChange={(value) => onAutoCompactWindowChange?.(value)}
            onPiPercentChange={(value) => onAutoCompactPercentChange?.(value)}
          />
        </div>

        <div className="border-t border-pop-bd/60 px-3 py-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[10px] font-bold tracking-[0.12em] text-pop-dim">模型窗口</span>
            <span className="font-mono text-[9px] text-pop-dim">{shownModel}</span>
          </div>
          {contextWindowSize ? (
            <>
              <div className="flex h-[28px] items-center justify-between rounded-[7px] border border-pop-bd bg-pop-bg/40 px-2.5">
                <span className="font-mono text-[11px] text-pop-ink">{contextWindowLabel(contextWindowSize)}</span>
                <span className="text-[9px] text-pop-dim">模型配置</span>
              </div>
              <p className="mt-1.5 text-[9px] text-pop-dim/60">上下文窗口由该模型的 models.yaml 配置决定，不可在对话里改写。</p>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-1">
                {COMPOSER_CONTEXT_OPTIONS.map((option) => {
                  const active = option.id === context
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => onContextChange(option.id)}
                      aria-pressed={active}
                      title={option.hint}
                      className={cn(
                        'flex h-[28px] items-center justify-center gap-1.5 rounded-[7px] border font-mono text-[11px] transition-colors',
                        active
                          ? 'border-pop-cyan bg-pop-cyan-soft font-bold text-pop-cyan'
                          : 'border-pop-bd bg-pop-bg/40 text-pop-dim hover:border-pop-cyan/50 hover:text-pop-ink',
                      )}
                    >
                      {option.label}
                      <span className="font-sans text-[9px] font-normal opacity-70">{option.hint}</span>
                    </button>
                  )
                })}
              </div>
              <p className="mt-1.5 text-[9px] text-pop-dim/60">1M 通过模型变体 [1m] 启用，需模型/网关支持。</p>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-pop-bd/60 px-3 py-2">
          <span className="text-[10px] text-pop-dim">切换模型会显示它自己的预设</span>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="ml-auto rounded-md border border-pop-bd px-2 py-0.5 text-[10px] text-pop-ink transition-colors hover:border-pop-cyan hover:text-pop-cyan"
          >
            完成
          </button>
        </div>
        </>
        )}
      </PopoverContent>
    </Popover>
  )
}
