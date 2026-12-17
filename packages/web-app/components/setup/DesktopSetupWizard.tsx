'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  completeSetup,
  fetchSetupStatus,
  type SetupAgentId,
  type SetupAgentInfo,
  type SetupAgentStatus,
  type SetupStatusResponse,
} from '@/lib/setup-api'
import {
  buildClaudePrompt,
  buildModelsYaml,
  buildPiPrompt,
  type SetupPromptTarget,
} from './setup-prompts'
import './desktop-setup.css'

interface DesktopSetupWizardProps {
  initialStatus: SetupStatusResponse
  onFinished: (result: { skipped: boolean; preferredAgent: 'pi' | 'claude' }) => void
}

function fallbackAgent(id: SetupAgentId): SetupAgentInfo {
  return {
    id,
    label: id === 'pi' ? 'Pi' : 'Claude Code',
    status: 'not_configured',
    detected: false,
    detail: id === 'pi' ? '未找到 ~/.octopus/models.yaml' : '未发现 Claude 登录态 / API Key',
    source: '无',
  }
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function statusLabel(id: SetupAgentId, status: SetupAgentStatus): string {
  if (status === 'ready') return id === 'claude' ? '已自动检测' : '已就绪'
  if (status === 'needs_env') return '缺少变量'
  if (status === 'invalid') return '配置有误'
  if (status === 'error') return '检测失败'
  return id === 'claude' ? '未检测到' : '未配置'
}

function statusTone(status: SetupAgentStatus): 'ok' | 'warn' | 'bad' | 'err' {
  if (status === 'ready') return 'ok'
  if (status === 'needs_env' || status === 'invalid') return 'warn'
  if (status === 'error') return 'err'
  return 'bad'
}

function extractEnvKey(detail: string): string | null {
  const match = detail.match(/\b[A-Z][A-Z0-9_]{3,}\b/g)
  if (!match) return null
  return match.find((item) => item.includes('_')) ?? null
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to execCommand
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

export function DesktopSetupWizard({ initialStatus, onFinished }: DesktopSetupWizardProps) {
  const [status, setStatus] = useState<SetupStatusResponse>(initialStatus)
  const [step, setStep] = useState(1)
  const [scanning, setScanning] = useState(true)
  const [selected, setSelected] = useState<'pi' | 'claude'>('pi')
  const [promptTarget, setPromptTarget] = useState<SetupPromptTarget>('claude')
  const [form, setForm] = useState({ baseUrl: '', modelId: '', envKey: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<'prompt' | 'claude' | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [skipped, setSkipped] = useState(false)
  const [showReadyPrompt, setShowReadyPrompt] = useState(false)

  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const pi = status.agents.find((a) => a.id === 'pi') ?? fallbackAgent('pi')
  const claude = status.agents.find((a) => a.id === 'claude') ?? fallbackAgent('claude')
  const selectedAgent = selected === 'pi' ? pi : claude

  useEffect(() => {
    setScanning(true)
    const delay = prefersReducedMotion() ? 0 : 520
    scanTimer.current = setTimeout(() => setScanning(false), delay)
    return () => {
      if (scanTimer.current) clearTimeout(scanTimer.current)
      if (copiedTimer.current) clearTimeout(copiedTimer.current)
      if (toastTimer.current) clearTimeout(toastTimer.current)
    }
  }, [])

  function showToast(message: string) {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 2400)
  }

  async function rescan() {
    setError(null)
    if (scanTimer.current) clearTimeout(scanTimer.current)
    setScanning(true)
    const started = Date.now()
    try {
      const next = await fetchSetupStatus()
      setStatus(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    const remain = prefersReducedMotion() ? 0 : Math.max(0, 520 - (Date.now() - started))
    scanTimer.current = setTimeout(() => setScanning(false), remain)
  }

  async function redetectFromConfig() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await fetchSetupStatus()
      setStatus(next)
      showToast('检测已刷新')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  function copyPrompt(text: string, kind: 'prompt' | 'claude') {
    void writeClipboard(text).then((ok) => {
      if (ok) {
        setCopied(kind)
        showToast('已复制到剪贴板')
        if (copiedTimer.current) clearTimeout(copiedTimer.current)
        copiedTimer.current = setTimeout(() => setCopied(null), 1700)
      } else {
        setError('复制失败，请手动选中文本复制')
        showToast('复制失败，请手动选中文本复制')
      }
    })
  }

  async function finish(action: 'completed' | 'skipped', preferred: 'pi' | 'claude' = selected) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await completeSetup({ action, preferredAgent: preferred })
    } catch {
      // 不阻塞用户进入：状态写失败只会在下次启动再弹一次
    } finally {
      setBusy(false)
      onFinished({ skipped: action === 'skipped', preferredAgent: preferred })
    }
  }

  async function handleManualEdit() {
    if (busy) return
    setBusy(true)
    try {
      await completeSetup({ action: 'skipped', preferredAgent: selected })
    } catch {
      // ignore
    } finally {
      setBusy(false)
      window.location.assign('/system/models')
    }
  }

  function revealConfigPath(path: string | undefined) {
    if (!path) return
    const desktop = (window as unknown as {
      octopusDesktop?: { revealPath?: (target: string) => Promise<boolean> }
    }).octopusDesktop
    if (desktop?.revealPath) {
      void desktop.revealPath(path).then((ok) => {
        if (!ok) showToast(`配置文件位置：${path}`)
      }).catch(() => showToast(`配置文件位置：${path}`))
    } else {
      showToast(`配置文件位置：${path}`)
    }
  }

  function currentPrompt(): string {
    if (selected === 'claude') return buildClaudePrompt()
    if (promptTarget === 'yaml') return buildModelsYaml(form)
    if (promptTarget === 'pi') return buildPiPrompt('pi', form)
    return buildPiPrompt('claude', form)
  }

  // ── 渲染辅助 ──

  function renderScanRows() {
    const rows = [
      { ico: 'π', label: 'Pi 模型配置', done: stateRowText('pi') },
      { ico: 'C', label: 'Claude Code', done: stateRowText('claude') },
      { ico: '◈', label: '本地服务', done: '运行中' },
    ]
    return (
      <div className={`ck-setup-scanbox${scanning ? '' : ' is-done'}`}>
        {rows.map((row) => (
          <div className="ck-setup-scanrow" key={row.label}>
            <span className="ck-setup-scanico">{row.ico}</span>
            <span className="ck-setup-scanlbl">{row.label}</span>
            <span className="ck-setup-scanbar"><i /></span>
            <span className="ck-setup-scanst">{scanning ? '检查中' : row.done}</span>
          </div>
        ))}
      </div>
    )
  }

  function stateRowText(id: SetupAgentId): string {
    const a = id === 'pi' ? pi : claude
    if (a.status === 'ready') return '已就绪'
    if (a.status === 'needs_env') return '缺少变量'
    if (a.status === 'invalid') return '配置有误'
    if (a.status === 'error') return '检测失败'
    return id === 'claude' ? '未检测到' : '未配置'
  }

  function renderRecommendation() {
    if (pi.status === 'ready') {
      return (
        <div className="ck-setup-recommend" role="note">
          <span className="ck-setup-ri">✦</span>
          <div>
            <b>主推 Pi：Pi 已配置就绪，推荐直接开始。</b>
            <span className="ck-setup-sub">
              {claude.status === 'ready'
                ? '同时也自动检测到 Claude Code，可在下一步或之后切换；默认仍推荐 Pi。'
                : '下一步确认默认 Coding Agent，然后完成向导。'}
            </span>
          </div>
        </div>
      )
    }
    if (claude.status === 'ready') {
      return (
        <div className="ck-setup-recommend" role="note">
          <span className="ck-setup-ri">✦</span>
          <div>
            <b>主推 Pi：推荐先配置 Pi（自定义多模型 / MoA 更顺手）。</b>
            <span className="ck-setup-sub">
              已自动检测到 Claude Code，也可以直接使用；如果暂时不想配 Pi，下一步可改选 Claude。
            </span>
          </div>
        </div>
      )
    }
    return (
      <div className="ck-setup-recommend is-warn" role="note">
        <span className="ck-setup-ri">!</span>
        <div>
          <b>主推 Pi：未检测到 Claude Code，推荐先配置 Pi（只需一份配置文件）。</b>
          <span className="ck-setup-sub">
            向导会生成可复制的信息与完整 <code>models.yaml</code> 样例（含 MoA），发给你的 coding agent，
            让它帮你写 <code>~/.octopus/models.yaml</code> 并设置环境变量。
          </span>
        </div>
      </div>
    )
  }

  function renderStep1() {
    return (
      <div className="ck-setup-panel" data-testid="setup-step-1">
        <div className="ck-setup-eyebrow">STEP 01 · ENVIRONMENT</div>
        <h2 className="ck-setup-title">{scanning ? '正在检查本机环境…' : '环境检测完成'}</h2>
        <p className="ck-setup-lead">
          <b style={{ color: 'var(--ck-setup-ink)' }}>主推 Pi</b>：支持自定义多模型与 MoA。
          向导会自动检测 Pi 的模型配置，以及 Claude Code 的登录态（作为备选）。检测只读本机文件，不会修改任何内容。
        </p>
        {renderScanRows()}
        {!scanning && (
          <>
            <div className="ck-setup-agent-grid">
              <div className="ck-setup-agent-card is-recommended" data-testid="setup-detect-pi">
                <div className="ck-setup-agent-head">
                  <span className="ck-setup-agent-ico is-pi">π</span>
                  <span className="ck-setup-agent-name">
                    <b>Pi</b>
                    <em>Pi Coding Agent SDK · 主推</em>
                  </span>
                  <span className={`ck-setup-status is-${statusTone(pi.status)}`}>
                    {statusLabel('pi', pi.status)}
                  </span>
                </div>
                <p className="ck-setup-agent-desc">{pi.detail}</p>
                <div className="ck-setup-agent-meta">
                  <div className="ck-setup-meta-row">
                    <span>配置文件</span>
                    <code>~/.octopus/models.yaml</code>
                  </div>
                  <div className="ck-setup-meta-row">
                    <span>密钥变量</span>
                    <code>
                      {pi.missingEnvKey
                        ? `${pi.missingEnvKey} · 未设置`
                        : pi.status === 'ready'
                          ? `${extractEnvKey(pi.detail) ?? '环境变量'} · 已设置`
                          : '环境变量'}
                    </code>
                  </div>
                </div>
              </div>

              <div className="ck-setup-agent-card" data-testid="setup-detect-claude">
                <div className="ck-setup-agent-head">
                  <span className="ck-setup-agent-ico is-claude">C</span>
                  <span className="ck-setup-agent-name">
                    <b>Claude Code</b>
                    <em>Claude Agent SDK · 备选</em>
                  </span>
                  <span className={`ck-setup-status is-${statusTone(claude.status)}`}>
                    {statusLabel('claude', claude.status)}
                  </span>
                </div>
                <p className="ck-setup-agent-desc">{claude.detail}</p>
                <div className="ck-setup-agent-meta">
                  <div className="ck-setup-meta-row">
                    <span>检测方式</span>
                    <code className="is-auto">自动检测（无需手填）</code>
                  </div>
                  <div className="ck-setup-meta-row">
                    <span>配置来源</span>
                    <code>{claude.source ?? '无'}</code>
                  </div>
                </div>
              </div>
            </div>
            {renderRecommendation()}
          </>
        )}
      </div>
    )
  }

  function renderAgentCard(id: 'pi' | 'claude') {
    const a = id === 'pi' ? pi : claude
    const isSelected = selected === id
    const isRecommended = id === 'pi'
    return (
      <button
        type="button"
        className={`ck-setup-agent-card is-button${isSelected ? ' is-selected' : ''}${isRecommended ? ' is-recommended' : ''}`}
        data-agent={id}
        data-testid={`setup-agent-${id}`}
        role="radio"
        aria-checked={isSelected}
        onClick={() => setSelected(id)}
      >
        <div className="ck-setup-agent-head">
          <span className={`ck-setup-agent-ico is-${id}`}>{id === 'pi' ? 'π' : 'C'}</span>
          <span className="ck-setup-agent-name">
            <b>{id === 'pi' ? 'Pi' : 'Claude Code'}</b>
            <em>{id === 'pi' ? 'Pi Coding Agent SDK · 主推' : 'Claude Agent SDK · 备选'}</em>
          </span>
          <span className={`ck-setup-status is-${statusTone(a.status)}`}>
            {statusLabel(id, a.status)}
          </span>
        </div>
        <p className="ck-setup-agent-desc">
          {id === 'pi'
            ? '主推：支持自定义多模型与 MoA；使用 ~/.octopus/models.yaml + 环境变量。'
            : '自动读取本机 Claude 登录态 / API Key，无需手动填写路径；可作为备选。'}
        </p>
        <div className="ck-setup-agent-meta">
          {id === 'pi' ? (
            <>
              <div className="ck-setup-meta-row">
                <span>能力</span>
                <code>自定义多模型 + MoA</code>
              </div>
              <div className="ck-setup-meta-row">
                <span>配置文件</span>
                <code>~/.octopus/models.yaml</code>
              </div>
              <div className="ck-setup-meta-row">
                <span>密钥变量</span>
                <code>
                  {a.missingEnvKey
                    ? `${a.missingEnvKey} · 未设置`
                    : a.status === 'ready'
                      ? `${extractEnvKey(a.detail) ?? '环境变量'} · 已设置`
                      : '环境变量'}
                </code>
              </div>
            </>
          ) : (
            <>
              <div className="ck-setup-meta-row">
                <span>检测方式</span>
                <code className="is-auto">自动检测（无需手填）</code>
              </div>
              <div className="ck-setup-meta-row">
                <span>配置来源</span>
                <code>{a.source ?? '无'}</code>
              </div>
            </>
          )}
        </div>
        <span className="ck-setup-tick">✓</span>
      </button>
    )
  }

  function renderStep2() {
    return (
      <div className="ck-setup-panel" data-testid="setup-step-2">
        <div className="ck-setup-eyebrow">STEP 02 · AGENT</div>
        <h2 className="ck-setup-title">默认用哪个 Coding Agent？</h2>
        <p className="ck-setup-lead">
          主推 Pi：支持自定义多模型与 MoA。
          {claude.status === 'ready' ? ' Claude 已自动检测，可作为备选；' : ''}
          之后随时可以在对话窗或设置里切换。
        </p>
        <div className="ck-setup-agent-grid" role="radiogroup" aria-label="默认 Coding Agent">
          {renderAgentCard('pi')}
          {renderAgentCard('claude')}
        </div>
        <div className={`ck-setup-recommend${selectedAgent.status === 'ready' ? '' : ' is-warn'}`} role="note">
          <span className="ck-setup-ri">{selectedAgent.status === 'ready' ? '✦' : '!'}</span>
          <div>
            {selectedAgent.status === 'ready' ? (
              <>
                <b>
                  {selected === 'claude'
                    ? 'Claude Code 已自动检测，下一步无需配置（备选）。'
                    : 'Pi 已配置就绪，下一步无需配置（主推）。'}
                </b>
                <span className="ck-setup-sub">
                  {selected === 'claude'
                    ? '仍推荐 Pi：支持多模型与 MoA；也可先继续用 Claude。'
                    : '点击「下一步」确认；之后可在设置里继续添加 Claude 作为备选。'}
                </span>
              </>
            ) : (
              <>
                <b>{selected === 'claude' ? 'Claude Code 尚未就绪。' : 'Pi 尚未配置（主推）。'}</b>
                <span className="ck-setup-sub">
                  {selected === 'claude'
                    ? '通常 Claude 会自动检测本机登录态；如果没检测到，下一步会给出可复制的修复信息。'
                    : '下一步会生成可复制的信息与完整 models.yaml 样例（含 MoA），交给你的 coding agent 写文件并设置环境变量。'}
                </span>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  function renderReadyPanel(opts: { title: string; desc: ReactNode; children?: ReactNode }) {
    return (
      <>
        <div className="ck-setup-ready-panel">
          <div className="ck-setup-ready-big">✓</div>
          <div>
            <b>{opts.title}</b>
            <p>{opts.desc}</p>
          </div>
        </div>
        {opts.children}
      </>
    )
  }

  function renderPromptBlock(opts: {
    text: string
    copyKind: 'prompt' | 'claude'
    headerLeft?: ReactNode
  }) {
    return (
      <div className="ck-setup-prompt-box">
        <div className="ck-setup-prompt-head">
          {opts.headerLeft ?? (
            <div className="ck-setup-prompt-tabs" role="tablist" aria-label="复制文案格式">
              <button
                type="button"
                className={`ck-setup-ptab${promptTarget === 'claude' ? ' is-on' : ''}`}
                data-testid="setup-tab-claude"
                onClick={() => setPromptTarget('claude')}
              >
                发给 Claude Code
              </button>
              <button
                type="button"
                className={`ck-setup-ptab${promptTarget === 'pi' ? ' is-on' : ''}`}
                data-testid="setup-tab-pi"
                onClick={() => setPromptTarget('pi')}
              >
                发给 Pi
              </button>
              <button
                type="button"
                className={`ck-setup-ptab${promptTarget === 'yaml' ? ' is-on' : ''}`}
                data-testid="setup-tab-yaml"
                onClick={() => setPromptTarget('yaml')}
              >
                完整 YAML 样例
              </button>
            </div>
          )}
          <span className="ck-setup-sp" />
          <button
            type="button"
            className={`ck-setup-copybtn${copied === opts.copyKind ? ' is-copied' : ''}`}
            data-testid={opts.copyKind === 'claude' ? 'setup-copy-claude' : 'setup-copy'}
            onClick={() => copyPrompt(opts.text, opts.copyKind)}
          >
            {copied === opts.copyKind ? '✓ 已复制' : '⧉ 复制文案'}
          </button>
        </div>
        <pre className="ck-setup-prompt-code" data-testid="setup-prompt-text">{opts.text}</pre>
        <div className="ck-setup-prompt-foot">
          文案不含任何真实 API Key；样例里的网关地址 / 模型 ID / env_key 是示例值，由 coding agent 替换。
        </div>
      </div>
    )
  }

  function renderPiConfig() {
    const ready = pi.status === 'ready'
    if (ready && !showReadyPrompt) {
      return (
        <>
          {renderReadyPanel({
            title: 'Pi 已配置就绪，无需额外操作',
            desc: (
              <>
                已从 <code>~/.octopus/models.yaml</code> 读到 {pi.models ?? 0} 个模型：
                {' '}{pi.detail}。
              </>
            ),
          })}
          <ul className="ck-setup-checklist">
            <li>默认 Agent：<b>Pi</b></li>
            <li>模型列表来自 <code>~/.octopus/models.yaml</code> 的 <code>custom_providers</code> / <code>providers.pi</code></li>
            <li>想微调模型或网关地址，可直接打开模型配置页</li>
          </ul>
          <div className="ck-setup-inline-links">
            <button type="button" className="ck-setup-linkbtn" data-testid="setup-manual-edit" onClick={() => void handleManualEdit()}>
              打开模型配置页 →
            </button>
            <button type="button" className="ck-setup-linkbtn" onClick={() => setShowReadyPrompt(true)}>
              仍要查看 / 复制配置说明 →
            </button>
            {pi.configPath && (
              <button type="button" className="ck-setup-linkbtn" onClick={() => revealConfigPath(pi.configPath)}>
                打开文件位置
              </button>
            )}
          </div>
        </>
      )
    }

    const missingEnv = pi.status === 'needs_env'
    return (
      <>
        {missingEnv && (
          <div className="ck-setup-recommend is-warn" role="note">
            <span className="ck-setup-ri">!</span>
            <div>
              <b>已找到 Pi 配置，但缺少环境变量 {pi.missingEnvKey ?? '（未知变量）'}</b>
              <span className="ck-setup-sub">
                配置文件已被读取，但桌面端需要该环境变量才能调用模型。设置后重启 Octopus 再点「重新检测」。
              </span>
            </div>
          </div>
        )}
        {pi.status === 'invalid' && (
          <div className="ck-setup-recommend is-warn" role="note">
            <span className="ck-setup-ri">!</span>
            <div>
              <b>~/.octopus/models.yaml 配置有误</b>
              <span className="ck-setup-sub">{pi.detail}。可以手动编辑修复，或按下面的文案让 coding agent 重写。</span>
            </div>
          </div>
        )}
        <div className="ck-setup-cfg-head">
          <span className="ck-setup-ct">把下面这段发给你的 coding agent（含完整 models.yaml 样例 + MoA）</span>
          <span className="ck-setup-cs">它会帮你改 ~/.octopus/models.yaml</span>
        </div>
        <div className="ck-setup-fields">
          <label>
            网关地址（可选）
            <input
              type="text"
              data-testid="setup-input-base"
              placeholder="https://your-gateway.example/v1"
              value={form.baseUrl}
              onChange={(e) => setForm((prev) => ({ ...prev, baseUrl: e.target.value }))}
            />
          </label>
          <label>
            模型 ID（可选）
            <input
              type="text"
              data-testid="setup-input-model"
              placeholder="deepseek-v4-flash"
              value={form.modelId}
              onChange={(e) => setForm((prev) => ({ ...prev, modelId: e.target.value }))}
            />
          </label>
          <label>
            环境变量名（可选）
            <input
              type="text"
              data-testid="setup-input-env"
              placeholder="MY_GATEWAY_API_KEY"
              value={form.envKey}
              onChange={(e) => setForm((prev) => ({ ...prev, envKey: e.target.value }))}
            />
          </label>
        </div>
        <p className="ck-setup-field-note">
          留空也可以：文案里会保留示例值，coding agent 会在动手前问你。这里填的内容只用于生成复制文本，不会被保存或发送。
        </p>
        {renderPromptBlock({
          text: currentPrompt(),
          copyKind: 'prompt',
        })}
        <div className="ck-setup-inline-links">
          <button type="button" className="ck-setup-linkbtn" onClick={() => void handleManualEdit()}>
            手动编辑 models.yaml →
          </button>
          {pi.configPath && (
            <button type="button" className="ck-setup-linkbtn" onClick={() => revealConfigPath(pi.configPath)}>
              打开文件位置
            </button>
          )}
          <span className="ck-setup-muted-note">配好后点右下角「我配好了，重新检测」。</span>
        </div>
      </>
    )
  }

  function renderClaudeConfig() {
    if (claude.status === 'ready') {
      return renderReadyPanel({
        title: 'Claude Code 已自动检测，无需额外配置',
        desc: (
          <>
            检测来源：<code>{claude.source ?? '~/.claude 登录态'}</code>。Octopus 会直接使用本机 Claude 登录态运行
            Claude Agent SDK，不需要你填写路径或粘贴 Key。仍推荐优先使用 Pi。
          </>
        ),
        children: (
          <ul className="ck-setup-checklist">
            <li>默认 Agent：<b>Claude Code</b>（备选）</li>
            <li>可在「设置 → 模型管理」查看和编辑 <code>models.yaml</code> 里的模型别名</li>
            <li>之后若想改用 Pi，可在对话窗右上角切换，或重新打开本向导配置 Pi</li>
          </ul>
        ),
      })
    }
    const claudePrompt = buildClaudePrompt()
    return (
      <>
        <div className="ck-setup-recommend is-warn" role="note">
          <span className="ck-setup-ri">!</span>
          <div>
            <b>没有自动检测到 Claude Code 登录态</b>
            <span className="ck-setup-sub">
              Claude 一般会自动检测；若你确实想用 Claude，可以把下面这段发给 Claude Code / coding agent 帮你检查登录态。
            </span>
          </div>
        </div>
        {renderPromptBlock({
          text: claudePrompt,
          copyKind: 'claude',
          headerLeft: (
            <div className="ck-setup-prompt-tabs">
              <span className="ck-setup-ptab is-on">修复 Claude 检测</span>
            </div>
          ),
        })}
        <div className="ck-setup-inline-links">
          <button type="button" className="ck-setup-linkbtn" onClick={() => void handleManualEdit()}>
            打开模型配置页 →
          </button>
          <span className="ck-setup-muted-note">也可以直接跳过，稍后在设置里再配。</span>
        </div>
      </>
    )
  }

  function renderStep3() {
    const isPi = selected === 'pi'
    return (
      <div className="ck-setup-panel" data-testid="setup-step-3">
        <div className="ck-setup-eyebrow">STEP 03 · CONFIGURE</div>
        <h2 className="ck-setup-title">{isPi ? '配置 Pi 模型（主推）' : '确认 Claude Code（备选）'}</h2>
        <p className="ck-setup-lead">
          {isPi
            ? 'Octopus 的 Pi 运行时读取 ~/.octopus/models.yaml，API Key 通过环境变量注入——最简单的方式是把下面这段（含完整 YAML 样例与 moa 段）发给你的 coding agent，让它来写。'
            : 'Claude Code 由本机登录态自动识别，通常不需要额外配置；仍推荐优先使用 Pi。'}
        </p>
        {isPi ? renderPiConfig() : renderClaudeConfig()}
      </div>
    )
  }

  function renderStep4() {
    const isPi = selected === 'pi'
    const a = selectedAgent
    const ready = a.status === 'ready'
    const sourceText = isPi
      ? (ready ? '~/.octopus/models.yaml' : '尚未配置')
      : (ready ? (claude.source ?? '~/.claude 登录态') : '尚未配置')
    return (
      <div className="ck-setup-panel ck-setup-finish" data-testid="setup-step-4">
        <div className="ck-setup-finish-hero">
          <div className="ck-setup-finish-orbit">✓</div>
          <div>
            <h2>{skipped ? '已跳过向导' : '准备就绪，可以开始了'}</h2>
            <p>
              {skipped
                ? '之后可以在「设置 → 模型管理」里重新打开向导或配置模型。'
                : (isPi ? 'Pi 已选为默认 Coding Agent。' : 'Claude Code 已选为默认 Coding Agent。')}
            </p>
          </div>
        </div>
        <div className="ck-setup-summary-grid">
          <div className="ck-setup-sum-card">
            <div className="ck-setup-sk">DEFAULT AGENT</div>
            <div className="ck-setup-sv">{isPi ? 'Pi' : 'Claude Code'}</div>
            <div className="ck-setup-ss">{isPi ? 'Pi Coding Agent SDK' : 'Claude Agent SDK'}</div>
          </div>
          <div className="ck-setup-sum-card">
            <div className="ck-setup-sk">CONFIG SOURCE</div>
            <div className="ck-setup-sv">{ready ? '已就绪' : '待配置'}</div>
            <div className="ck-setup-ss"><code>{sourceText}</code></div>
          </div>
          <div className="ck-setup-sum-card">
            <div className="ck-setup-sk">DETECTION</div>
            <div className="ck-setup-sv">{statusLabel(selected, a.status)}</div>
            <div className="ck-setup-ss">
              {isPi && ready ? `${a.models ?? 0} 个模型可用` : a.detail}
            </div>
          </div>
        </div>
        <ul className="ck-setup-checklist">
          <li>默认 Coding Agent：<b>{isPi ? 'Pi' : 'Claude Code'}</b>，可在对话窗随时切换</li>
          <li>模型配置：<code>{isPi ? '~/.octopus/models.yaml' : '~/.claude/settings.json / 环境变量'}</code></li>
          <li>之后想改配置：主界面「设置 → 模型管理」；也可以重新打开本向导</li>
          {!ready && <li>当前仍是「待配置」状态：你仍可进入，但在配置完成前对话可能无法调用模型</li>}
        </ul>
      </div>
    )
  }

  const crumbs: Record<number, string> = {
    1: '01 ENVIRONMENT',
    2: '02 AGENT',
    3: '03 CONFIGURE',
    4: '04 READY',
  }

  function renderFooter() {
    if (step === 1) {
      return (
        <>
          <div className="ck-setup-hint">
            检测只读本机配置：<b>~/.claude/*</b>、<b>~/.octopus/models.yaml</b> 与环境变量。
          </div>
          <div className="ck-setup-actions">
            <button type="button" className="ck-setup-btn is-ghost" data-testid="setup-rescan" onClick={() => void rescan()} disabled={busy}>
              ↻ 重新检测
            </button>
            <button
              type="button"
              className="ck-setup-btn is-primary"
              data-testid="setup-next"
              disabled={scanning || busy}
              onClick={() => {
                setSelected('pi')
                setStep(2)
              }}
            >
              下一步 <span className="ck-setup-arr">→</span>
            </button>
          </div>
        </>
      )
    }
    if (step === 2) {
      return (
        <>
          <div className="ck-setup-hint">
            {selected === 'claude'
              ? 'Claude 会自动读取本机登录态，作为备选；Claude 无需手填路径或 Key。'
              : '主推 Pi：~/.octopus/models.yaml + 环境变量；支持多模型与 MoA。'}
          </div>
          <div className="ck-setup-actions">
            <button type="button" className="ck-setup-btn is-ghost" onClick={() => setStep(1)}>
              ← 上一步
            </button>
            <button type="button" className="ck-setup-btn is-primary" data-testid="setup-next" onClick={() => setStep(3)}>
              下一步 <span className="ck-setup-arr">→</span>
            </button>
          </div>
        </>
      )
    }
    if (step === 3) {
      const ready = selectedAgent.status === 'ready'
      return (
        <>
          <div className="ck-setup-hint">
            {selected === 'pi'
              ? (ready ? '检测通过；点击下一步完成向导。' : '复制文案发给 coding agent；它完成后回到这里点「重新检测」。')
              : (claude.status === 'ready' ? 'Claude Code 已自动检测，无需操作。' : '若没有 Claude 登录态，可以稍后配置或改用 Pi。')}
          </div>
          <div className="ck-setup-actions">
            <button type="button" className="ck-setup-btn is-ghost" onClick={() => setStep(2)}>
              ← 上一步
            </button>
            {!ready && (
              <button
                type="button"
                className="ck-setup-btn is-ghost"
                data-testid="setup-redetect"
                disabled={busy}
                onClick={() => void redetectFromConfig()}
              >
                ↻ 我配好了，重新检测
              </button>
            )}
            <button
              type="button"
              className="ck-setup-btn is-primary"
              data-testid="setup-next"
              disabled={busy}
              onClick={() => {
                setSkipped(!ready)
                setStep(4)
              }}
            >
              {ready ? '下一步' : '稍后配置，继续'} <span className="ck-setup-arr">→</span>
            </button>
          </div>
        </>
      )
    }
    return (
      <>
        <div className="ck-setup-hint">
          {selectedAgent.status === 'ready' ? '一切就绪。现在可以进入 Octopus 开始对话。' : '当前还有配置未完成；进入后可在设置里继续配置。'}
        </div>
        <div className="ck-setup-actions">
          <button type="button" className="ck-setup-btn is-ghost" onClick={() => { setSkipped(false); setStep(3) }}>
            ← 返回检查
          </button>
          <button
            type="button"
            className="ck-setup-btn is-primary"
            data-testid="setup-enter"
            disabled={busy}
            onClick={() => void finish(skipped ? 'skipped' : 'completed')}
          >
            进入 Octopus <span className="ck-setup-arr">→</span>
          </button>
        </div>
      </>
    )
  }

  return (
    <div className="ck-setup-stage" data-testid="desktop-setup-wizard">
      <div className="ck-setup-scene" aria-hidden="true" />
      <div className="ck-setup-center">
        <main className="ck-setup-wizard" role="dialog" aria-modal="true" aria-labelledby="ck-setup-title">
          <aside className="ck-setup-rail">
            <div className="ck-setup-brand">
              <img
                src="/cabin/xiyin-avatar.png"
                alt=""
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
              />
              <div>
                <div className="ck-setup-bn">OCTOPUS</div>
                <div className="ck-setup-bs">FIRST-RUN SETUP · 首次启动</div>
              </div>
            </div>
            <h1 className="ck-setup-rail-title" id="ck-setup-title">
              先选一个<br /><em>Coding Agent</em>
            </h1>
            <p className="ck-setup-rail-sub">
              让它帮你把本机环境配好。检测只读本机配置，不改动任何文件。
            </p>
            <ol className="ck-setup-steps">
              {[
                { n: 1, label: '环境检测', sub: '自动识别 Claude / Pi' },
                { n: 2, label: '选择 Agent', sub: '决定默认执行引擎' },
                { n: 3, label: '配置 / 复制信息', sub: '交给你的 coding agent' },
                { n: 4, label: '准备就绪', sub: '进入 Octopus' },
              ].map((item) => (
                <li key={item.n} className={`ck-setup-step${step === item.n ? ' is-active' : ''}${item.n < step ? ' is-done' : ''}`}>
                  <span className="ck-setup-step-no">{String(item.n).padStart(2, '0')}</span>
                  <div className="ck-setup-step-text">
                    <b>{item.label}</b>
                    <em>{item.sub}</em>
                  </div>
                </li>
              ))}
            </ol>
            <div className="ck-setup-rail-foot">
              <div className="ck-setup-dotline"><i /> 本地运行 · 数据只在本机</div>
              <div>检测结果与密钥只留在本机；API Key 只从环境变量读取，不写入配置或上传。</div>
            </div>
          </aside>

          <section className="ck-setup-main">
            <header className="ck-setup-top">
              <div className="ck-setup-crumb">SETUP / <b>{crumbs[step]}</b></div>
              <span className="ck-setup-sp" />
              {step < 4 && (
                <button
                  type="button"
                  className="ck-setup-skip"
                  data-testid="setup-skip"
                  disabled={busy}
                  onClick={() => void finish('skipped')}
                >
                  稍后配置
                </button>
              )}
            </header>
            <div className="ck-setup-content" aria-live="polite">
              {step === 1 && renderStep1()}
              {step === 2 && renderStep2()}
              {step === 3 && renderStep3()}
              {step === 4 && renderStep4()}
              {error && (
                <div className="ck-setup-error" role="alert">
                  {error}
                </div>
              )}
            </div>
            <footer className="ck-setup-foot">{renderFooter()}</footer>
          </section>
        </main>
      </div>
      {toast && (
        <div className="ck-setup-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  )
}
