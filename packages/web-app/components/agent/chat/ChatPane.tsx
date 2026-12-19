'use client'

// 单个对话栏。分屏（左右两栏）时同一组件渲染两次：每栏有独立的 hook 状态
// （useAgentChat / 消息 / 任务 / 作业坞窗口），共享的只有侧栏、会话与任务列表。
//
// 2026-11-08 从 ChatTab 拆出：ChatTab 变成「侧栏 + 分屏壳」，这里只负责一栏的
// 转录、composer、作业坞与任务模块窗口。

import {
  useState, useEffect, useCallback, useMemo, useRef,
  type Dispatch, type SetStateAction,
} from 'react'
import { createPortal } from 'react-dom'
import { Folder, Menu } from 'lucide-react'
import { toast } from 'sonner'
import { useAgentChat, type UseAgentChatApiOverride, type ChatSubagentRef, type ChatSendOptions } from '@/hooks/useAgentChat'
import { buildSlashCommands } from './SlashCommandAutocomplete'
import { useSessionLedger } from '@/hooks/useSessionLedger'
import { useTaskUsage } from '@/hooks/useTaskUsage'
import { rememberComposerSessionModel, useComposerSettings } from '@/hooks/useComposerSettings'
import { readComposerProvider, writeComposerProvider, pickConfiguredProvider } from '@/lib/agent/composer-provider'
import { fetchResolvedModelTiers, fetchAvailableModels, configuredProvidersOf, type ResolvedModelTiers, type AvailableModels } from '@/lib/model-config-api'
import { useKcFeed } from '@/hooks/use-kc-feed'
import { useKcFindings } from '@/hooks/use-kc-findings'
import { useSessionIdentity } from '@/hooks/use-session-identity'
import * as agentApi from '@/lib/agent/api'
import type { AgentSession, AgentMessage, ChatSendMeta, ChatSeedMeta } from '@/lib/agent/types'
import { CockpitItemReceipt } from '@/components/cockpit/items/CockpitItemReceipt'
import type { RunningAgentSession } from '@/lib/agent/api'
import { CwdPicker, type CwdChoice } from './cwd-picker'
import { ChatArea, type ChatComposerBridge } from './ChatArea'
import { ComposerModelPopover } from './composer-model-popover'
import { ComposerIdentityPicker } from './composer-identity-picker'
import { isCabinMainThread, isCabinTaskThread } from '@/lib/agent/cabin-thread'
import { TaskModulesLayer } from '@/components/chat-workbench/task-modules-layer'
import { TriggerDialog } from '@/components/tasks/trigger-dialog'
import type { RunTarget, SubagentTarget, TaskModule, TaskWindowMap, YamlTarget } from '@/components/chat-workbench/task-window-types'
import { useTaskModuleSurface } from '@/lib/task-module-surface'
import { TaskProjectChip } from '@/components/chat-workbench/task-project-chip'
import { ChatMediaProvider } from './chat-images'
import { ChatDocWindow } from './chat-doc-window'
import { WorkspaceExplorerDock, type CabinDockModule } from '@/components/workspace/workspace-explorer-dock'
import { useActivitySnapshot } from '@/components/chat-workbench/inspector-activity'
import { WorkflowWindow } from '@/components/chat-workbench/workflow-window'
import { WorkflowYamlWindow } from '@/components/chat-workbench/workflow-yaml-window'
import { runTitle } from '@/components/chat-workbench/run-picker'
import {
  createTask, getTask, readyTask, TaskReadyGateError, updateTask, deleteTask, abortTask,
  triggerTask, pauseTask, resumeTask, reopenTask, duplicateTask, postArchiveRetry,
  postAcceptance, recordAcceptanceCheck, regenerateAcceptancePlan,
  type TaskView,
} from '@/lib/tasks-api'
import { rememberTaskOrg } from '@/lib/task-org'
import { NEW_CLONE_TASK_NAME, NEW_TASK_NAME, NEW_WORKFLOW_TASK_NAME, taskNameFromMessage } from '@/lib/task-name'
import { buildTurnStats } from '@/lib/turn-stats'
import { writeLastChatContext } from '@/lib/last-chat-context'
import { subscribeSSE } from '@/lib/sse-manager'
import { TASK_ACCEPTANCE_CHECK_EVENT, TASK_EXECUTION_EVENT, TASK_STATUS_EVENT } from '@octopus/shared'
import { getServerUrl } from '@/lib/server-config'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/agent/shared/ConfirmDialog'
import type { ComposerIdentityDisplay } from './composer-identity-chip'
import { KcCard, type KcCardActionCtx } from '@/components/knowledge-center/cards/registry'
import {
  parseKcCardBlocks,
  type KcCardEvent,
  type KcCompileDiffCardData,
  type KcFindingCardData,
  type KcIngestCardData,
} from '@/lib/knowledge-center/card-protocol'
import { ChatPanePicker } from './chat-pane-picker'
import type { CockpitChatApi } from '@/components/cockpit/state/cockpit-state'
import { useChatTelemetry } from '@/components/cockpit/chat/use-chat-telemetry'
import { CABIN_MAIN_IDENTITY } from '@/components/cabin/cabin-meta'

export type ChatPaneSide = 'left' | 'right'

export interface PendingTaskSession {
  org: string
  title: string
  projectIds: string[]
  /** workflow-dev / clone-dev task kinds (2026-11-06 / 2026-11-25). */
  kind?: 'workflow-dev' | 'clone-dev'
  /** clone-dev 编辑既有分身时预置的目标（由分身详情「编辑分身」带入）。 */
  presetClone?: { name: string; type: 'built-in' | 'user' }
}

export interface ChatPaneWorkspaceOption {
  id: string
  name: string
}

/** 两栏共享的数据（由 ChatTab 壳统一取数，避免每栏各拉一遍）。 */
export interface ChatPaneShared {
  sessions: AgentSession[]
  sessionsLoading: boolean
  createNewSession: (opts?: {
    cwd?: string
    workspace_id?: string
    identity_clone?: string
    /** 'claude'（默认）或 'pi' —— 运行本会话的 agent provider。 */
    provider?: 'claude' | 'pi'
  }) => Promise<AgentSession | null>
  updateSessionTitle: (id: string, title: string) => void
  refreshSessions: () => Promise<void>
  chatTasks: TaskView[]
  chatTasksLoading: boolean
  refreshChatTasks: () => Promise<void>
  runningAgents: RunningAgentSession[]
  appOrgs: string[]
  workspaces: ChatPaneWorkspaceOption[]
  preferredOrg: string
  /** 侧栏宽度（折叠时 0）—— 作业坞编辑器面板按它让位。 */
  sidebarWidth: number
}

/** 壳 → 栏的一次性指令（选择会话 / 任务、新建）。nonce 保证重复点击也会执行。 */
export type ChatPaneAction =
  | { type: 'select-session'; sessionId: string }
  | { type: 'select-task'; task: TaskView; module?: TaskModule }
  | { type: 'rename-task'; task: TaskView }
  | { type: 'delete-task'; task: TaskView }
  | { type: 'new-session' }
  | { type: 'new-task'; kind?: 'workflow-dev' | 'clone-dev'; presetClone?: { name: string; type: 'built-in' | 'user' } }

export type ChatPaneCommand = ChatPaneAction & { nonce: number }

export interface ChatPaneProps {
  pane: ChatPaneSide
  /** 是否处于分屏（壳决定）。 */
  split: boolean
  /** 是否为焦点栏。 */
  focused: boolean
  /** 右栏（分屏里新开的那一栏）：空态显示「选择会话」选择器而不是新对话 hero。 */
  secondary: boolean
  sessionId: string | null
  setSessionId: (id: string | null) => void
  activeTask: TaskView | null
  setActiveTask: Dispatch<SetStateAction<TaskView | null>>
  pendingTaskSession: PendingTaskSession | null
  setPendingTaskSession: Dispatch<SetStateAction<PendingTaskSession | null>>
  command: ChatPaneCommand | null
  /** 任务模块窗的挂载点：整个聊天区（可跨分屏线），由壳提供。 */
  layerRoot: HTMLElement | null
  /** 另一栏正在显示的会话/任务：选择器里标出来，点它 = 聚焦另一栏，不重复打开。 */
  otherSessionId: string | null
  otherTaskId: string | null
  /** 选择器里点会话 → 壳统一去重/路由（可能落到另一栏）。 */
  onOpenSession: (sessionId: string) => void
  shared: ChatPaneShared
  onFocus: () => void
  onStreamingChange: (sessionId: string | null) => void
  onOpenSidebar: () => void
  onExitSplit: () => void
  onSwapPanes: () => void
  canSwap: boolean
  /** 舱壳注入的 dock 舱模块段（Cabin P2）；桌面缺省不传。
   *  只在舱主对话上给：舱内点开任务线程时由舱壳传 undefined，坞退回原样。 */
  dockCabinModules?: CabinDockModule[]
  dockCabinMoreModules?: CabinDockModule[]
  /** 舱只读面段（classic-v7）：文件之后插入的常驻入口（变更 = 本舱 cwd 改动）。 */
  dockCabinResources?: CabinDockModule[]
  /** 文件入口显示名：classic 舱传「目录」。 */
  dockFilesLabel?: string
  /** 舱壳：坞层级压在舱浮窗层之上（舱内任何线程都成立，与坞内容无关）。 */
  dockElevated?: boolean
  /** 舱壳注入：舱上下文（items 回执 / 舱主判定 / SSE 订阅兜底）。
   *  2026-12-14 起**不参与**任务创建绑定 —— 菜单建任务一律舱外，舱内归属只由汐音建立。 */
  cabinId?: string | null
  cabinWorkspaceId?: string | null
  /** 全域座舱（S5）：composer 搬到全域底栏时的 portal 目标；缺省 = 行内 composer。 */
  composerSlot?: HTMLElement | null
  /** 全域座舱：隐藏已搬到舰桥的模型/上下文读数（其余交互不变）。 */
  composerVariant?: 'full' | 'cockpit'
  /** 全域座舱：把这一栏的对话能力上报给 CockpitState（值变化才上报）。 */
  onTelemetry?: (api: CockpitChatApi | null) => void
  /** 全域座舱独立窗：把当前会话身份（分身名 / 基础身份）上报给窗头 chip。 */
  onIdentityChange?: (identity: { activeName: string | null; label: string | null }) => void
  /** 全域座舱：隐藏右侧竖排作业坞（浮窗里只留 transcript，坞的功能在作业面上）。 */
  hideDock?: boolean
  /** /rewind：打开回溯能力（v1 只开全舱主对话）。 */
  rewindEnabled?: boolean
  /** 舱主会话 id（CockpitChatHost 注入）。当前看的是任务线程时，顶部常驻
   *  「← 回主对话」——用户从任务对话里答完题后不用再绕作业面找入口。 */
  cabinMainSessionId?: string | null
  /** 直连切换到主会话（缺省退回 octopus:cabin-main-chat 事件）。 */
  onBackToCabinMain?: () => void
  /** v22 #5：编队独立 chat 窗 —— 直接跟这一行的 agent 对话（用户口径：
   *  「跟主 chat 一样的对话框，直接在那里回复，有流式输出，身份对应」）。
   *  给定时：composer 恒可用（不走只读兜底）、顶部不出「回主对话」条、
   *  身份贴纸与助手行头都用这个标签。undefined = 既有行为逐字不变。 */
  directThreadIdentity?: string | null
  /** 独立窗：对话索引 / 星核挂载都在窗内自渲染，不 portal 进主通讯台头部
   *  （chat-slots 是单槽位，多个 ChatPane 同时挂会互相抢）。 */
  chromeInline?: boolean
  /** v22 #5 独立窗：任务工作区的兜底来源 —— 窗口不持 activeTask，不补这一层
   *  就会退到舱工作区，跨工作区的唤醒流（服务端补的卡片 / 尾随流）收不到。 */
  workspaceIdOverride?: string | null
  /** 独立窗自己的「对话索引」槽（窗头 ≡ N 轮）；给定时替代通讯台槽。 */
  indexSlot?: HTMLElement | null
  /** 舱对话浮窗：没有真人输入轮次时，历史索引退回 user 行锚点。 */
  timelineThreadFallback?: boolean
  /** 独立窗自己的「星核」挂载槽（窗头左上角，与主通讯台同位）；给定时
   *  星核按钮 portal 进窗头，而不是留在输入行 ⏎ 左边。 */
  attachSlot?: HTMLElement | null
  /** 索引面板定位主机：通讯台 = .ck12-comms（缺省），独立窗 = .ck12-cwin。 */
  chromeHostSelector?: string
  /** v23（2026-11-27 用户）：全舱「新会话」草稿窗 —— hero 第二行给 classic 同款的
   *  工作区 / 模型 / 分身三件套（cockpitVariant 平时把模型与身份藏进舰桥，这里补回来）。 */
  newSessionOptions?: boolean
  /** v23：草稿窗的第一条消息创建会话后回调 —— 宿主把窗原地绑成正式会话
   *  （窗口不重开；编队同时落一行）。 */
  onSessionCreated?: (
    session: AgentSession,
    info: { clone: string | null; cloneLabel: string | null; firstMessage: string },
  ) => void
  /** v23：新会话草稿的默认工作区（全舱 = 舱自己的工作空间），缺省 = Main Agent cwd。
   *  只在还没有会话时生效；用户手动选过目录后不再覆盖。 */
  defaultCwd?: CwdChoice
}

/** 决策卡上「选择即写回卡片」的按钮 id。其余按钮（打开规格/运行窗…）只是导航，
 *  schedule / keep_editing 各自在分支里处理（定时要等对话框真正排上）。 */
const DECISION_ACTION_IDS = new Set([
  'launch_now', 'enqueue', 'confirm_action',
  // 2026-10-30 验收引导：逐项判定同样写回卡片（只读留痕）。
  'acceptance_pass', 'acceptance_fail', 'acceptance_skip',
])

/** 去掉 provider 前缀：gzmiyuan/deepseek-v4-flash → deepseek-v4-flash */
function shortModelId(id: string): string {
  return id.slice(id.lastIndexOf('/') + 1)
}

/** 稳定的空数组：`?? []` 每次渲染都造新引用，会让遥测 useMemo 失控成循环 setState。 */
const EMPTY_MODEL_OPTIONS: AvailableModels[string] = []

/** 把当前模型映射到目标 provider 的某个真实模型 id。优先同名模型，
 *  其次该 provider 的 pro 档位解析结果，最后退回第一个。 */
function modelForProvider(
  provider: 'claude' | 'pi',
  current: string,
  available: AvailableModels,
  tiers: ResolvedModelTiers,
): string {
  const options = available[provider] ?? []
  if (!options.length) return current
  const currentShort = tiers[provider]?.[current] ?? shortModelId(current)
  const exact = options.find((o) => shortModelId(o.id) === currentShort)
  if (exact) return exact.id
  const proShort = tiers[provider]?.pro
  const preferred = proShort ? options.find((o) => shortModelId(o.id) === proShort) : undefined
  return (preferred ?? options[0]).id
}

/** 抓取卡的编译镜像按终态 diff 快照回填 —— 入投喂消息里的卡否则永远停在「排队中」。 */
function hydrateLaneAIngestCompile(
  event: KcCardEvent,
  latestDiffByTask: ReadonlyMap<string, KcCompileDiffCardData>,
): KcCardEvent {
  if (event.kind !== 'ingest') return event
  const d = event.data as KcIngestCardData
  if (!d.compile) return event
  const diff = latestDiffByTask.get(d.compile.taskId)
  if (!diff) return event
  const compile: NonNullable<KcIngestCardData['compile']> = {
    ...d.compile,
    status: diff.status,
    position: diff.position ?? null,
  }
  if (diff.error) compile.error = diff.error
  else delete compile.error
  return { ...event, data: { ...d, compile } }
}

export function ChatPane({
  pane,
  split,
  focused,
  secondary,
  sessionId,
  setSessionId,
  activeTask,
  setActiveTask,
  pendingTaskSession,
  setPendingTaskSession,
  command,
  layerRoot,
  otherSessionId,
  otherTaskId,
  onOpenSession,
  shared,
  onFocus,
  onStreamingChange,
  onOpenSidebar,
  onExitSplit,
  onSwapPanes,
  canSwap,
  dockCabinModules,
  dockCabinMoreModules,
  dockCabinResources,
  dockFilesLabel,
  dockElevated,
  cabinId,
  cabinWorkspaceId,
  composerSlot,
  composerVariant,
  onTelemetry,
  onIdentityChange,
  hideDock,
  cabinMainSessionId,
  onBackToCabinMain,
  directThreadIdentity,
  chromeInline,
  workspaceIdOverride,
  indexSlot,
  timelineThreadFallback,
  attachSlot,
  chromeHostSelector,
  rewindEnabled = false,
  newSessionOptions,
  onSessionCreated,
  defaultCwd,
}: ChatPaneProps) {
  const {
    sessions, sessionsLoading, createNewSession, updateSessionTitle,
    refreshSessions, chatTasks, chatTasksLoading, refreshChatTasks,
    runningAgents, appOrgs, workspaces, preferredOrg, sidebarWidth,
  } = shared

  const [creatingTask, setCreatingTask] = useState(false)
  // 对话图片缩略图（2026-11-26 用户）：会话 id 下发给渲染层，图片接口按会话解析白名单。
  const mediaScope = useMemo(() => ({ sessionId: sessionId ?? null }), [sessionId])
  const [taskModuleRequest, setTaskModuleRequest] = useState<{ module: TaskModule; nonce: number; runTarget?: RunTarget | null; subagentTarget?: SubagentTarget | null } | null>(null)
  // 全舱宿主提供 → 规格/运行/验收开舱系浮窗；桌面（null）→ 回落 TaskModulesLayer。
  const moduleSurface = useTaskModuleSurface()
  const openModuleVia = useCallback((module: 'plan' | 'run' | 'acceptance', taskId: string | null, runTarget: RunTarget | null = null): boolean => {
    if (!moduleSurface) return false
    moduleSurface.open({ module, taskId, runTarget })
    return true
  }, [moduleSurface])
  const [yamlTarget, setYamlTarget] = useState<YamlTarget | null>(null)
  const [taskWindows, setTaskWindows] = useState<Record<string, TaskWindowMap>>({})
  // 2026-10-31 消耗窗通用化：纯会话（无任务）也有一扇消耗窗，窗口 id 与任务窗
  // 共用 'usage'，但几何状态独立（不跟着任务切换复用/串位）。
  const [sessionUsageWindows, setSessionUsageWindows] = useState<TaskWindowMap>({})
  const [renameTarget, setRenameTarget] = useState<TaskView | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [taskBusy, setTaskBusy] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<TaskView | null>(null)
  // 2026-10-28 task-thread: card actions (one confirm gate for destructive ones).
  const [scheduleTaskId, setScheduleTaskId] = useState<string | null>(null)
  const [cardConfirm, setCardConfirm] = useState<{
    taskId: string
    action: string
    activity?: AgentMessage['activity']
    messageId?: string
  } | null>(null)
  const [cardBusy, setCardBusy] = useState(false)
  // 验收引导（2026-10-30）：✕/⊘ 必须先写原因 —— 卡片上弹一个小输入框。
  const [acceptNote, setAcceptNote] = useState<{
    taskId: string
    itemId: string
    decision: 'fail' | 'skip'
    actionId: string
    messageId?: string
    label?: string
    title?: string
  } | null>(null)
  const [acceptNoteText, setAcceptNoteText] = useState('')
  const [acceptNoteBusy, setAcceptNoteBusy] = useState(false)
  // v23：全舱新会话的默认工作区 = 舱自己的工作空间（宿主经 defaultCwd 传入）。
  // 用户手动选过就锁住 —— 舱详情晚到 / 重渲染不再把它改回去。
  const [mainCwd, setMainCwd] = useState<CwdChoice>(
    () => defaultCwd ?? { kind: 'default', label: 'Main Agent 工作区' },
  )
  const mainCwdTouchedRef = useRef(false)
  const chooseMainCwd = useCallback((choice: CwdChoice) => {
    mainCwdTouchedRef.current = true
    setMainCwd(choice)
  }, [])
  useEffect(() => {
    if (!defaultCwd || mainCwdTouchedRef.current) return
    setMainCwd(defaultCwd)
  }, [defaultCwd])
  const [taskCwd, setTaskCwd] = useState<CwdChoice>({ kind: 'default', label: '新建工作空间' })
  const [workflowWindow, setWorkflowWindow] = useState<{
    workspaceId: string
    executionId: string
    title?: string
  } | null>(null)

  /**
   * 2026-10-28 task-thread: the MAIN chat is the task's only conversation.
   * `draftScope` only drives copy/lead chrome — it never swaps the chat engine
   * or renders a second workbench. Identity is server-derived from the task
   * state (role card + per-turn profile).
   */
  // 服务端 listSessions 不返回舱主会话 / 任务线程会话，时空隧道窗与任务线程直接按
  // sessionId 打开时列表里找不到 —— provider 会静默回落 claude，发送即触发引擎交接
  // （2026-12-07 用户实测：隧道里打开的 pi 会话被切成 claude）。按 id 补一次元数据。
  const listedSession = sessions.find((session) => session.id === sessionId)
  const [fetchedSession, setFetchedSession] = useState<AgentSession | null>(null)
  useEffect(() => {
    setFetchedSession(null)
    if (!sessionId || listedSession) return
    let cancelled = false
    agentApi.getSession(sessionId)
      .then((detail) => { if (!cancelled) setFetchedSession(detail) })
      .catch(() => { if (!cancelled) setFetchedSession(null) })
    return () => { cancelled = true }
  }, [sessionId, listedSession])
  const activeSession = listedSession
    ?? (fetchedSession?.id === sessionId ? fetchedSession : undefined)
  const draftScope = pendingTaskSession !== null || activeTask?.status === 'draft'
  const workflowDraft =
    pendingTaskSession?.kind === 'workflow-dev' || activeTask?.task_spec?.kind === 'workflow-dev'
  const cloneDraft =
    pendingTaskSession?.kind === 'clone-dev' || activeTask?.task_spec?.kind === 'clone-dev'

  // 会话长期身份（v59 分身）：主对话用 agent 作用域，交给 ChatArea 的 ＋ 面板。
  // 任务线程的基础身份由服务端按任务状态派生（角色卡），这里只保留手动分身切换。
  const identity = useSessionIdentity({ kind: 'agent', sessionId })
  // 新建会话的身份是「建会话后才写卡」：写卡完补读一次，输入框下方贴纸
  // 才不会停在「主 Agent」。identity 每次渲染换引用，进 effect deps 会让
  // 首发消息重复触发，所以走 ref。
  const identityRefreshRef = useRef(identity.refresh)
  identityRefreshRef.current = identity.refresh
  // 独立窗头（CockpitPopWindows）：把当前身份同步给窗头 chip ——
  // 用户在星环面板切换分身 / 建会话后写角色卡，窗头要立刻跟着变。
  const onIdentityChangeRef = useRef(onIdentityChange)
  onIdentityChangeRef.current = onIdentityChange
  useEffect(() => {
    onIdentityChangeRef.current?.({ activeName: identity.activeName, label: identity.label })
  }, [identity.activeName, identity.label])
  // 停靠态只在「工作区不是默认 main-agent」时显示名字；默认值整个 chip 不渲染。
  const sessionWorkspace = activeSession?.workspace_id && Array.isArray(workspaces)
    ? workspaces.find((ws) => ws.id === activeSession.workspace_id)
    : undefined
  const workspaceLabel = sessionWorkspace && sessionWorkspace.name !== 'main-agent'
    ? sessionWorkspace.name
    // 分身工作区不落 workspace 行（~/.octopus 归目录选择策略黑名单），所以这里
    // 按身份显示：会话自带 cwd、没绑过工作区、且带着分身角色卡 → 它跑在该分身
    // 自己的目录（v58 前的老会话 cwd 为空，不会误报）。
    : (identity.activeName && identity.label && !activeSession?.workspace_id && activeSession?.cwd
      ? `${identity.label} 工作区`
      : null)

  // Callback to update session title in sidebar when server auto-generates one
  const handleTitleUpdate = useCallback((sid: string, title: string) => {
    updateSessionTitle(sid, title)
  }, [updateSessionTitle])

  const handleQuickEditCommit = useCallback((data: { repo: string; commit: string; message: string }) => {
    toast.success(`已提交 ${data.repo} · ${data.message}`)
  }, [])

  const mainChatApi = useMemo<UseAgentChatApiOverride>(() => ({
    checkRunning: agentApi.getSessionRunning,
    injectChat: agentApi.injectChat,
  }), [])

  const {
    messages, streaming, streamContent, streamThinking, streamTimeline, isThinking, toolCalls, pendingConfirm,
    error: chatError, statusMessage, backgroundTasks, waitPhase, interject, contextUsage, slashCommands,
    handoffLive,
    sendMessage: rawSendMessage, stopGenerate, handleConfirm, loadMessages, dismissCompactPlan,
    hasMoreMessages, loadingOlderMessages, loadOlderMessages,
    hasNewerMessages, backToLatest, loadAround, turnTotal,
    steer, steeringRef, resumeStreaming, checkAndResume, streamingSessionId, turnStartedAt,
  } = useAgentChat(sessionId, {
    onTitleUpdate: handleTitleUpdate,
    api: mainChatApi,
    onQuickEditCommit: handleQuickEditCommit,
    // The main chat route emits a heartbeat every 15s, so 60s of complete
    // silence means the socket is dead — settle instead of spinning forever.
    stallMs: 60_000,
  })
  // 对话索引的分页取页器（≡ N 轮面板）。会话换了就换函数体 —— ChatTimeline
  // 以 turnsKey 区分已取的页。
  const fetchTurns = useMemo(
    () => (sessionId
      ? (q?: { limit?: number; cursor?: string; cursorId?: string }) => agentApi.listSessionTurns(sessionId, q)
      : null),
    [sessionId],
  )
  // Composer `/` menu — the CLI's advertised set (skills included), rebuilt
  // into grouped rows. Empty until the first turn of this server process.
  // /rewind 是客户端命令（不经过 CLI），开启时固定补在最前。
  const slashCommandList = useMemo(() => {
    const list = buildSlashCommands(slashCommands)
    if (!rewindEnabled || list.some((cmd) => cmd.name === 'rewind')) return list
    return [
      { name: 'rewind', description: '回溯到之前的某条消息（只改上下文，历史保留）', kind: 'builtin' as const },
      ...list,
    ]
  }, [slashCommands, rewindEnabled])

  // /rewind：服务端换上下文指针后重载转录（历史行仍在，只是归档渲染）。
  const handleRewind = useCallback(async (messageId: string) => {
    if (!sessionId) return false
    try {
      await agentApi.rewindSession(sessionId, messageId)
      await loadMessages()
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '回溯失败')
      return false
    }
  }, [sessionId, loadMessages])

  const handleUndoRewind = useCallback(async (markerId: string) => {
    if (!sessionId) return
    try {
      await agentApi.undoRewind(sessionId, markerId)
      await loadMessages()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '撤销回溯失败')
    }
  }, [sessionId, loadMessages])
  // One ledger fetch serves both the composer token chip (aggregates) and the
  // per-turn timing/token stats in the transcript (calls).
  const { aggregates: sessionUsage, calls: sessionLedgerCalls } = useSessionLedger(sessionId, streaming)
  // Task thread: the composer chip shows the WHOLE task ledger (chat + every
  // round). Refetched on turn end and on task status/version changes.
  const taskUsage = useTaskUsage(
    activeTask?.id,
    `${activeTask?.version ?? ''}:${activeTask?.status ?? ''}:${streaming ? '1' : '0'}`,
  )

  // 分屏徽标：这一栏的流式状态报给壳（侧栏「运行中」药丸与窗口总览共用）。
  useEffect(() => {
    onStreamingChange(streaming && streamingSessionId ? streamingSessionId : null)
  }, [streaming, streamingSessionId, onStreamingChange])

  // The task-author autosave renames the draft at turn-end (and the LLM title
  // refinement may land shortly after). Refresh the task list on stream end so
  // the task row adopts the smart title without waiting for the 30s poll.
  const wasStreamingRef = useRef(false)
  useEffect(() => {
    if (wasStreamingRef.current && !streaming) {
      wasStreamingRef.current = false
      void refreshChatTasks()
      // 任务名的 AI 总结是轮末异步起的（haiku，1–2s 才回）→ 再补一次晚刷新。
      const timers = [1_800, 6_000].map((ms) => window.setTimeout(() => void refreshChatTasks(), ms))
      return () => { for (const t of timers) window.clearTimeout(t) }
    }
    wasStreamingRef.current = streaming
  }, [streaming, refreshChatTasks])

  // Keep the active task object in sync with list refreshes (name/status/
  // version/projects) so the task overview and authoring surface never show a
  // stale title.
  useEffect(() => {
    if (!activeTask) return
    const fresh = chatTasks.find((task) => task.id === activeTask.id)
    if (!fresh) return
    const sameProjects =
      (fresh.project_ids ?? []).join(',') === (activeTask.project_ids ?? []).join(',')
    // workspace_id drives the session_updated subscription (task threads have no
    // session row to fall back on) — refresh it even when nothing else changed.
    const sameWorkspace = (fresh.workspace_id ?? null) === (activeTask.workspace_id ?? null)
    if (
      fresh.name !== activeTask.name ||
      fresh.status !== activeTask.status ||
      fresh.version !== activeTask.version ||
      !sameProjects ||
      !sameWorkspace
    ) {
      setActiveTask(fresh)
    }
  }, [chatTasks, activeTask, setActiveTask])
  // Agent provider：新会话在创建时选（'claude' 默认 / 'pi'），已存在的会话
  // 以服务端 sessions.provider 为准。中途切换走「待生效 → 发送后交接」：
  // 选了别的引擎先记 pending（只在 UI 上标出来），真正切发生在下一次发送时
  // （服务端先做交接摘要再换引擎，2026-12-03 用户）。
  // 草稿的引擎本机记忆（2026-12-04）：不存的话每次重开都回落 claude。
  const [provider, setProvider] = useState<'claude' | 'pi'>(readComposerProvider)
  useEffect(() => { writeComposerProvider(provider) }, [provider])
  const catalogAliveRef = useRef(true)
  const [providerOverride, setProviderOverride] = useState<'claude' | 'pi' | null>(null)
  const [pendingProvider, setPendingProvider] = useState<'claude' | 'pi' | null>(null)
  const serverProvider: 'claude' | 'pi' = activeSession?.provider === 'pi' ? 'pi' : 'claude'
  const currentProvider: 'claude' | 'pi' = sessionId ? (providerOverride ?? serverProvider) : provider
  // 切会话：一次性覆盖与待生效都作废（新会话重新从服务端读）。
  useEffect(() => {
    setProviderOverride(null)
    setPendingProvider(null)
  }, [sessionId])
  // 对话里的模型选择：claude 列 opus/sonnet/haiku 等真实模型，pi 列 models.yaml
  // 里的自定义模型。pro-max/pro/se 档位只留给 workflow-engine。
  const [resolvedTiers, setResolvedTiers] = useState<ResolvedModelTiers>({})
  const [availableModels, setAvailableModels] = useState<AvailableModels>({})
  const reloadModelCatalog = useCallback(() => {
    void Promise.all([fetchResolvedModelTiers(), fetchAvailableModels()]).then(([tiers, available]) => {
      if (!catalogAliveRef.current) return
      setResolvedTiers(tiers)
      setAvailableModels(available)
    })
  }, [])
  useEffect(() => {
    catalogAliveRef.current = true
    reloadModelCatalog()
    // 设置页保存 models.yaml 后广播；Pi 模型列表实时重拉，不轮询。
    const onModelsChanged = () => reloadModelCatalog()
    window.addEventListener('octopus:models-changed', onModelsChanged)
    return () => {
      catalogAliveRef.current = false
      window.removeEventListener('octopus:models-changed', onModelsChanged)
    }
  }, [reloadModelCatalog])
  // 有配置的引擎（undefined = 模型目录尚未加载/请求失败，保持旧行为不隐藏）。
  const configuredProviders = useMemo(
    () => configuredProvidersOf(availableModels),
    [availableModels],
  )
  // 没配置的引擎不显示；本机记住的偏好若指向未配置引擎，自动落到已配置的（Pi 优先）。
  useEffect(() => {
    if (!configuredProviders) return
    setProvider((prev) => pickConfiguredProvider(prev, configuredProviders))
  }, [configuredProviders])
  // 选择器里的「当前引擎」= 待生效优先。用户点了 Pi 但还没发送时，模型列表要
  // 立刻换成 Pi 的真实模型（否则看起来两个引擎的模型完全一样）；真正切换仍
  // 发生在下一次发送（服务端先交接再换引擎）。
  const pickerProvider: 'claude' | 'pi' = pendingProvider ?? currentProvider
  const modelOptions = availableModels[pickerProvider] ?? EMPTY_MODEL_OPTIONS
  // 模型别名 / 思考强度 / 最大上下文 —— 与任务草稿共用同一份本机设置。
  // 按 pickerProvider 取各自引擎记住的模型，切换引擎不会顶掉另一边的选择。
  const {
    model, setModel,
    effort, setEffort,
    context: maxContext, setContext: setMaxContext,
    autoCompactWindow, setAutoCompactWindow,
    autoCompactPercent, setAutoCompactPercent,
    presets: modelPresets,
  } = useComposerSettings(pickerProvider, sessionId)

  // 自动压缩点随每次发送带上：Claude 只在 1M 档位且勾选时给绝对值；Pi 勾选时给
  // 窗口百分比（服务端换算成 reserveTokens）。未设置 = 字段缺省，不覆盖默认。
  const claudeAutoCompact = pickerProvider === 'claude' && maxContext === '1m'
    ? (autoCompactWindow ?? undefined)
    : undefined
  const piAutoCompactPercent = pickerProvider === 'pi'
    ? (autoCompactPercent ?? undefined)
    : undefined
  // 所有发送路径统一注入自动压缩点（各调用点仍可显式覆盖）。
  const sendMessage = useCallback(
    (message: string, opts?: Parameters<typeof rawSendMessage>[1]) =>
      rawSendMessage(message, {
        ...opts,
        autoCompact: opts?.autoCompact !== undefined
          ? opts.autoCompact
          : (claudeAutoCompact ?? null),
        autoCompactPercent: opts?.autoCompactPercent !== undefined
          ? opts.autoCompactPercent
          : (piAutoCompactPercent ?? null),
      }),
    [rawSendMessage, claudeAutoCompact, piAutoCompactPercent],
  )
  const displayModel = resolvedTiers[pickerProvider]?.[model] ?? shortModelId(model)
  // 思考强度 / 上下文是模型能力，不是全局开关：pi 模型照 models.yaml 走
  // （reasoning / context_window），claude 仍用 SDK 的 effort 与 200K/1M 变体。
  const selectedOption = modelOptions.find((option) => option.id === model)
    ?? modelOptions.find((option) => shortModelId(option.id) === shortModelId(model))
  const modelSupportsEffort = pickerProvider === 'claude'
    ? true
    : (selectedOption?.reasoning ?? true)
  const modelContextWindow = pickerProvider === 'claude' ? undefined : selectedOption?.contextWindow
  const modelEfforts = selectedOption?.efforts
  // 模型只支持部分档位时（DeepSeek: low/high/max），把存量的 medium 等收拢到可选档。
  useEffect(() => {
    if (!modelEfforts?.length) return
    if (modelEfforts.includes(effort)) return
    const next = (modelEfforts.includes('high') ? 'high' : modelEfforts[0]) as typeof effort
    setEffort(next)
  }, [modelEfforts, effort, setEffort])
  // 存的模型若已不在当前引擎的选项里（档位别名 / models.yaml 删了模型），在
  // **该引擎内**回落到 pro 档。2026-12-04 前这里会跨引擎改写：重开时恢复的
  // 会话引擎和上次选择不一致，就会把用户的选择顶成另一个引擎的默认模型。
  useEffect(() => {
    if (!modelOptions.length) return
    const known = modelOptions.some(
      (option) => option.id === model || shortModelId(option.id) === shortModelId(model),
    )
    if (known) return
    const mapped = modelForProvider(pickerProvider, model, availableModels, resolvedTiers)
    if (mapped !== model) setModel(mapped)
  }, [modelOptions, pickerProvider, model, availableModels, resolvedTiers, setModel])

  const pickProvider = useCallback((next: 'claude' | 'pi') => {
    // 各引擎各记各的模型：切引擎只换当前选择，不动存储里的另一份。
    if (!sessionId) {
      // 新会话：创建时直接带上，不需要 pending。
      setProvider(next)
      return
    }
    if (next === currentProvider) setPendingProvider(null)
    else setPendingProvider(next)
  }, [sessionId, currentProvider])

  // ── 全域座舱 telemetry（S5）────────────────────────────────────────────
  // 只读地把这一栏的对话能力交给 CockpitState。三条纪律：
  //   1. 值变化才上报（telemetry 对象 useMemo，依赖都是原始值/稳定回调）；
  //   2. 所有函数入口都走 ref 稳定，绝不把每次渲染新建的 setter 放进 deps ——
  //      否则 reportChat → Provider 重渲染 → 本组件重渲染 → 新 telemetry → 再上报；
  //   3. submit 走 ChatArea 暴露的 composer bridge（同一条提交管线）。
  const composerBridgeRef = useRef<ChatComposerBridge | null>(null)
  const [queueDepth, setQueueDepth] = useState(0)
  const composerApiRef = useRef({ setModel, setEffort, setMaxContext, setAutoCompactWindow, setAutoCompactPercent, stopGenerate })
  useEffect(() => {
    composerApiRef.current = { setModel, setEffort, setMaxContext, setAutoCompactWindow, setAutoCompactPercent, stopGenerate }
  })
  const submitFromComposer = useCallback((text: string, meta?: ChatSendMeta) => {
    composerBridgeRef.current?.submit(text, meta)
  }, [])
  const seedFromComposer = useCallback((text: string, meta?: ChatSeedMeta) => {
    composerBridgeRef.current?.seed(text, meta)
  }, [])
  const focusComposer = useCallback(() => {
    composerBridgeRef.current?.focus()
  }, [])
  const stopFromComposer = useCallback(() => {
    void composerApiRef.current.stopGenerate()
  }, [])
  const setModelStable = useCallback((id: string) => {
    composerApiRef.current.setModel(id)
  }, [])
  const setEffortStable = useCallback((next: CockpitChatApi['effort']) => {
    composerApiRef.current.setEffort(next)
  }, [])
  const setContextStable = useCallback((next: CockpitChatApi['contextWindow']) => {
    composerApiRef.current.setMaxContext(next)
  }, [])
  const setAutoCompactWindowStable = useCallback((next: number | null) => {
    composerApiRef.current.setAutoCompactWindow(next)
  }, [])
  const setAutoCompactPercentStable = useCallback((next: number | null) => {
    composerApiRef.current.setAutoCompactPercent(next)
  }, [])
  const reportQueueDepth = useCallback((depth: number) => setQueueDepth(depth), [])
  const chatTelemetry = useMemo<CockpitChatApi>(() => ({
    model,
    modelDisplay: displayModel,
    modelTiers: resolvedTiers[pickerProvider],
    modelOptions,
    availableProviders: configuredProviders,
    reloadModels: reloadModelCatalog,
    modelSupportsEffort,
    modelContextWindow,
    modelEfforts,
    effort,
    contextWindow: maxContext,
    autoCompactWindow,
    autoCompactPercent,
    presets: modelPresets,
    provider: currentProvider,
    pendingProvider,
    streaming,
    queueDepth,
    canSend: !!sessionId,
    contextUsage: contextUsage ?? null,
    usage: sessionUsage ?? null,
    // 舰桥的身份读真值（2026-12-06）：舱主会话才固定汐音；舱内其它会话 / 新建
    // 草稿是普通会话（主 Agent 或它自己的分身），不再被写死。
    identity: (() => {
      const fixed = isCabinMainThread({
        cabinId, cabinMainSessionId, sessionId,
        taskThread: !!draftScope || !!activeTask,
      })
      return {
        label: fixed
          ? CABIN_MAIN_IDENTITY
          : identity.label ?? identity.activeName ?? '主 Agent',
        fixed,
      }
    })(),
    submit: submitFromComposer,
    seed: seedFromComposer,
    focus: focusComposer,
    stop: stopFromComposer,
    setModel: setModelStable,
    setEffort: setEffortStable,
    setContext: setContextStable,
    setProvider: pickProvider,
    setAutoCompactWindow: setAutoCompactWindowStable,
    setAutoCompactPercent: setAutoCompactPercentStable,
  }), [
    model, displayModel, resolvedTiers, modelOptions, modelSupportsEffort, modelContextWindow, modelEfforts,
    configuredProviders, reloadModelCatalog,
    effort, maxContext, modelPresets, currentProvider, pickerProvider, pendingProvider, pickProvider,
    autoCompactWindow, autoCompactPercent,
    streaming, queueDepth, sessionId, contextUsage, sessionUsage,
    // 身份变化（会话自己的角色卡 / 是否舱主会话）也要上报，否则舰桥停在旧身份。
    cabinId, cabinMainSessionId, identity.label, identity.activeName, draftScope, activeTask,
    submitFromComposer, seedFromComposer, focusComposer, stopFromComposer, setModelStable, setEffortStable, setContextStable,
    setAutoCompactWindowStable, setAutoCompactPercentStable,
  ])
  useChatTelemetry(chatTelemetry, onTelemetry)

  // ── 票10 投喂泛化：会话策展卡回流呈现 ──
  // 卡片回流原会话的普通侧宿主：Lane A fenced 块剥块渲染（注册表复用=零新卡类），
  // Lane B 覆盖层 store 直接复用 useKcFeed（开放点裁定：钮点击即时态由既有 hook
  // 承载，不新建基建）。动作钮链与知识中心同一套 REST（revert/retry=上下文无关）。
  const feed = useKcFeed({})
  // 2026-11-03：知识库窗口只读后，编译出的 conflict finding 卡回流到发起会话。
  // 这里只借 useKcFindings 的 adopt/ignore + 轮询态，不拉全库收件箱（autoLoad:false）。
  const findingOps = useKcFindings({ autoLoad: false })
  const [composerSeed, setComposerSeed] = useState('')

  // Per-turn timing / token stats live on the message objects (not persisted on
  // the row) so TuiTranscript can render the process meta without new plumbing.
  const turnStatsByMessage = useMemo(
    () => buildTurnStats(messages, sessionLedgerCalls),
    [messages, sessionLedgerCalls],
  )

  const { viewMessages, laneAByMsgId, laneAIds, laneAIngestById } = useMemo(() => {
    // 服务端「同 id 重发终态卡」（入队快照 queued → 落定终态）会在转录里留两份同 id
    // 快照 —— 只在最后出现的消息上渲染；否则前面那张「排队中 #1」永远不变状态。
    const parsed = messages.map((m) => {
      const stats = turnStatsByMessage.get(m.id)
      const base: AgentMessage = stats ? { ...m, turnStats: stats } : m
      if (!m.content || !m.content.includes('kc-card')) {
        return { msg: m, base, events: [] as KcCardEvent[], rest: m.content }
      }
      const { events, rest } = parseKcCardBlocks(m.content)
      return { msg: m, base, events, rest }
    })
    const lastAtIndex = new Map<string, number>()
    const latestDiffByTask = new Map<string, KcCompileDiffCardData>()
    parsed.forEach(({ events }, i) => {
      for (const e of events) {
        lastAtIndex.set(e.id, i)
        if (e.kind === 'compile-diff') {
          const d = e.data as KcCompileDiffCardData
          if (d.taskId) latestDiffByTask.set(d.taskId, d)
        }
      }
    })
    const byMsgId = new Map<string, KcCardEvent[]>()
    const ids = new Set<string>()
    const ingestById = new Map<string, KcCardEvent>()
    const vm = parsed.map(({ msg, base, events, rest }, i): AgentMessage => {
      if (events.length === 0) return base
      for (const e of events) ids.add(e.id)
      const kept: KcCardEvent[] = []
      const seen = new Set<string>()
      for (let k = events.length - 1; k >= 0; k -= 1) {
        const e = events[k]
        if (lastAtIndex.get(e.id) !== i || seen.has(e.id)) continue
        seen.add(e.id)
        kept.unshift(hydrateLaneAIngestCompile(e, latestDiffByTask))
      }
      if (kept.length === 0) return { ...base, content: rest }
      byMsgId.set(msg.id, kept)
      for (const e of kept) if (e.kind === 'ingest') ingestById.set(e.id, e)
      return { ...base, content: rest }
    })
    return { viewMessages: vm, laneAByMsgId: byMsgId, laneAIds: ids, laneAIngestById: ingestById }
  }, [messages, turnStatsByMessage])

  // 2026-11-10：Lane A finding 卡是编译时的沉淀快照（status 恒为创建时 open）。
  // 刷新/重进会话时按卡上 id 向服务端要活状态，终态卡才能显示「已修订 / 已忽略」。
  // 依赖用拼接串：流式 token 会不断重建 messages，按内容变化才触发回填。
  const findingCardIdKey = useMemo(() => {
    const ids = new Set<string>()
    for (const events of laneAByMsgId.values()) {
      for (const e of events) if (e.kind === 'finding') ids.add((e.data as KcFindingCardData).findingId)
    }
    return [...ids].sort().join(',')
  }, [laneAByMsgId])
  const hydrateFindingStatuses = findingOps.hydrateStatuses
  useEffect(() => {
    if (findingCardIdKey) void hydrateFindingStatuses(findingCardIdKey.split(','))
  }, [findingCardIdKey, hydrateFindingStatuses])

  // Lane B 覆盖层回灌 Lane A 沉淀卡（与 curator-drawer withCardStates 同构的普通会话最小子集：
  // revert 态按 commit 匹配；ingest 重试后的编译镜像按同 id 取 store 新态）
  const withCardStates = useCallback((e: KcCardEvent): KcCardEvent => {
    if (e.kind === 'compile-diff') {
      const d = e.data as KcCompileDiffCardData
      if (!d.commit || d.revert || !feed.revertStates[d.commit]) return e
      return { ...e, data: { ...d, revert: feed.revertStates[d.commit] } }
    }
    if (e.kind === 'ingest') {
      const live = feed.cards.find(c => c.id === e.id)
      const lc = live?.kind === 'ingest' ? (live.data as KcIngestCardData).compile : undefined
      if (!lc) return e
      return { ...e, data: { ...(e.data as KcIngestCardData), compile: lc } }
    }
    if (e.kind === 'finding') {
      const d = e.data as KcFindingCardData
      const status = findingOps.findingStatus[d.findingId]
      const fix = findingOps.fixStates[d.findingId]
      if (!status && !fix) return e
      return {
        ...e,
        data: {
          ...d,
          ...(status ? { status } : {}),
          ...(fix ? { fix } : {}),
        },
      }
    }
    return e
  }, [feed.revertStates, feed.cards, findingOps.findingStatus, findingOps.fixStates])

  const ctx: KcCardActionCtx = useMemo(() => ({
    // 普通会话无 KC 右栏布局：开页/看 raw 类布局动作降级为无操作（回流链只产
    // ingest/compile-diff/source-summary/finding 等卡；其余动作钮在本宿主不可达）。
    openPage: () => {},
    openFullPage: () => {},
    openRaw: () => {},
    revert: commit => void feed.revert(commit),
    retryCompile: (cardId, rawPath) => {
      // Lane A 卡先入 store（retryCompile 需按 id 找底座；编译镜像回灌原卡）
      const ev = laneAIngestById.get(cardId)
      if (ev) feed.restore([ev])
      void feed.retryCompile(cardId, rawPath)
    },
    sayToCurator: text => setComposerSeed(text),
    adoptFinding: (findingId: string) => { void findingOps.adopt(findingId) },
    ignoreFinding: (findingId: string) => { void findingOps.ignore(findingId) },
    backfillWiki: () => {},
    dismissBackfill: () => {},
    recompilePack: () => {},
    retireCase: () => {},
  }), [feed.revert, feed.retryCompile, feed.restore, laneAIngestById, findingOps.adopt, findingOps.ignore])

  // 尾挂 = Lane B 新卡（重试新任务等），同 id Lane A 优先（协议两车道契约）
  const tailEvents = useMemo(
    () => feed.cards
      .filter(e => !laneAIds.has(e.id))
      .sort((a, b) => a.ts.localeCompare(b.ts))
      .map(withCardStates),
    [feed.cards, laneAIds, withCardStates],
  )

  const extras = useCallback((msg: AgentMessage) => {
    const events = laneAByMsgId.get(msg.id)
    // 2026-11-24 用户：事项投递的关项回执卡 —— 挂在那条带 via='items' 的 user 消息后。
    const receipt = cabinId && msg.role === 'user' && msg.via === 'items' && msg.items && msg.items.length > 0
      ? <CockpitItemReceipt cabinId={cabinId} message={msg} messages={messages} />
      : null
    if ((!events || events.length === 0) && !receipt) return null
    return (
      <>
        {receipt}
        {events?.map(e => <KcCard key={e.id} event={withCardStates(e)} ctx={ctx} />)}
      </>
    )
  }, [laneAByMsgId, ctx, withCardStates, cabinId, messages])

  const tail = tailEvents.length > 0
    ? <div data-testid="chat-tab-card-tail">{tailEvents.map(e => <KcCard key={e.id} event={e} ctx={ctx} />)}</div>
    : null

  // Pending message when auto-creating a session (carries + panel clone consult)
  const pendingMessageRef = useRef<{
    message: string
    subagents?: ChatSubagentRef[]
    meta?: ChatSendMeta
    /** 发这条首消息时使用的引擎 / 模型（调用时传入；不落库）。 */
    provider?: 'claude' | 'pi'
    model?: string
    effort?: ChatSendOptions['effort']
    maxContext?: ChatSendOptions['maxContext']
  } | null>(null)
  // Task-thread first message (bug 2026-10-29): a task's first turn must wait
  // until the task row exists (server derives the task-author identity from
  // task state). The plain "session ready → send pending" effect would fire the
  // moment createNewSession pushes activeSessionId — too early — and the direct
  // send it tried instead captured a null sessionId (stale closure), so the turn
  // never left the client. Queue it in state and let the effect below send once
  // the session is actually the hook's current one.
  // 2026-10-30: 定时触发是从决策卡进来的 —— 对话框真正排上后才把「定时」写回卡片。
  const pendingScheduleDecisionRef = useRef<{ messageId: string; label?: string } | null>(null)
  const taskSendPendingRef = useRef(false)
  const [pendingTaskSend, setPendingTaskSend] = useState<{
    sessionId: string
    message: string
    subagents?: ChatSubagentRef[]
    meta?: ChatSendMeta
    provider?: 'claude' | 'pi'
    model?: string
    effort?: ChatSendOptions['effort']
    maxContext?: ChatSendOptions['maxContext']
  } | null>(null)
  // 新会话（hero）里选的身份：还没有 session 可写角色卡，先存在本地，
  // 第一条消息创建会话后立刻写入，再发消息（否则第一轮会用基础身份）。
  const [pendingIdentity, setPendingIdentity] = useState<{ name: string; label: string } | null>(null)
  const pendingIdentityRef = useRef<{ name: string; label: string } | null>(null)
  const choosePendingIdentity = useCallback((name: string | null, label?: string | null) => {
    const next = name ? { name, label: label ?? name } : null
    pendingIdentityRef.current = next
    setPendingIdentity(next)
  }, [])

  useEffect(() => {
    if (!sessionId) return
    // New session with pending message — server has 0 messages, skip load
    // to avoid wiping the optimistically-added user message
    if (pendingMessageRef.current) return
    // Always reload on switch: the hook resets the transcript, and the API
    // route (main vs task-author clone) is selected per session.
    loadMessages()
  }, [sessionId, loadMessages])

  // When a session is created and there's a pending message, send it — after
  // applying the identity picked in the hero: the role card must land before
  // the first turn, otherwise that turn starts as the base identity.
  useEffect(() => {
    if (!sessionId || !pendingMessageRef.current) return
    // Task first message: the session is up but the task row isn't — hold until
    // the pendingTaskSend effect below fires (identity must resolve as author).
    if (taskSendPendingRef.current) return
    const pending = pendingMessageRef.current
    pendingMessageRef.current = null
    const identityToApply = pendingIdentityRef.current
    pendingIdentityRef.current = null
    setPendingIdentity(null)
    const fire = () => requestAnimationFrame(() => sendMessage(pending.message, {
      model: pending.model ?? model,
      effort: pending.effort ?? effort,
      maxContext: pending.maxContext ?? maxContext,
      provider: pending.provider,
      subagents: pending.subagents,
      meta: pending.meta,
    }))
    if (!identityToApply) {
      fire()
      return
    }
    // 角色卡写失败不挡首发消息（错误提示由 useSessionIdentity 统一出）。
    // 写卡成功后补读一次身份：hook 的首次 GET 可能先于这次 PUT 返回 null。
    void agentApi.setSessionRole(sessionId, identityToApply.name)
      .catch(() => {})
      .finally(() => {
        void identityRefreshRef.current()
        fire()
      })
  }, [sessionId, sendMessage, model, effort, maxContext])

  // Task first message: fires in the render that already sees the created
  // session (so `sendMessage` is bound to it), after the hook's session-switch
  // effect has cleared the old transcript.
  useEffect(() => {
    const pending = pendingTaskSend
    if (!pending || sessionId !== pending.sessionId) return
    taskSendPendingRef.current = false
    pendingMessageRef.current = null
    setPendingTaskSend(null)
    sendMessage(pending.message, {
      model: pending.model ?? model,
      effort: pending.effort ?? effort,
      maxContext: pending.maxContext ?? maxContext,
      provider: pending.provider,
      subagents: pending.subagents,
      meta: pending.meta,
    })
  }, [pendingTaskSend, sessionId, sendMessage, model, effort, maxContext])

  const handleSendMessage = useCallback((message: string, opts?: { subagents?: ChatSubagentRef[]; meta?: ChatSendMeta }) => {
    if (!pendingTaskSession) {
      if (sessionId) {
        // 有待生效的引擎 → 本轮带上；服务端检测到差异会先交接再切。
        const providerForSend = pendingProvider ?? currentProvider
        sendMessage(message, {
          model, effort, maxContext, provider: providerForSend,
          subagents: opts?.subagents, meta: opts?.meta,
        })
        if (pendingProvider) {
          setProviderOverride(pendingProvider)
          setPendingProvider(null)
        }
      } else {
        // First prompt creates the session (lazy). cwd/workspace is chosen here,
        // not when the empty "+" tab was opened.
        const providerForNew = pickerProvider
        const pendingModelForNew = model
        pendingMessageRef.current = {
          message,
          subagents: opts?.subagents,
          meta: opts?.meta,
          provider: providerForNew,
          model,
          effort,
          maxContext,
        }
        // 没手动挑目录时把身份带下去：服务端把 cwd 落在该分身自己的工作区，
        // 而不是所有分身都挤在 Main Agent 的目录里。
        const identityClone = pendingIdentityRef.current?.name
        const identityCloneLabel = pendingIdentityRef.current?.label ?? null
        const cwdOpts = mainCwd.kind === 'default'
          ? identityClone ? { identity_clone: identityClone } : undefined
          : { workspace_id: mainCwd.workspaceId, cwd: mainCwd.path }
        // activate:false —— 分屏时新会话归这一栏，别把另一栏的会话顶掉。
        void createNewSession({ ...(cwdOpts ?? {}), provider: providerForNew }).then((created) => {
          if (!created) {
            pendingMessageRef.current = null
            return
          }
          writeLastChatContext({ kind: 'session', sessionId: created.id })
          // v23：草稿窗原地升级成正式会话（宿主绑窗 + 编队落行）。
          onSessionCreated?.(created, {
            clone: identityClone ?? null,
            cloneLabel: identityCloneLabel,
            firstMessage: message,
          })
          // 草稿里选的模型钉到刚建好的会话上（否则切到新会话会回落默认模型）。
          rememberComposerSessionModel(created.id, providerForNew, pendingModelForNew)
          setSessionId(created.id)
        })
      }
      return
    }

    // First message of a task thread: create ONE fresh main session, create the
    // draft on it, then send the message through the normal chat route. The
    // server resolves the task-author identity from the task's state.
    if (creatingTask) return
    const session = pendingTaskSession
    setCreatingTask(true)
    const providerForTask = pickerProvider
    const modelForTask = model
    const effortForTask = effort
    const maxContextForTask = maxContext
    void (async () => {
      try {
        // Hold the plain send-effect and the transcript reload: this message
        // belongs to the task thread and needs the task row in place first.
        taskSendPendingRef.current = true
        pendingMessageRef.current = {
          message,
          subagents: opts?.subagents,
          meta: opts?.meta,
          provider: providerForTask,
          model: modelForTask,
          effort: effortForTask,
          maxContext: maxContextForTask,
        }
        const created = await createNewSession({
          ...(taskCwd.kind === 'default'
            ? {}
            : { workspace_id: taskCwd.workspaceId, cwd: taskCwd.path }),
          provider: providerForTask,
        })
        const sid = created?.id ?? ''
        if (!sid) throw new Error('无法创建任务会话')
        const task = await createTask({
          repo_group: session.org || undefined,
          name: taskNameFromMessage(message),
          source_chat_session_id: sid,
          task_spec: {
            format: 'v4',
            ...(session.kind ? { kind: session.kind } : {}),
            ...(session.kind === 'clone-dev' && session.presetClone
              ? {
                  clone_dev: {
                    mode: 'edit',
                    clone_name: session.presetClone.name,
                    clone_type: session.presetClone.type,
                    stage: 'draft',
                  },
                }
              : {}),
          },
          project_ids: session.projectIds,
          // 菜单建任务一律舱外（2026-12-14 用户口径）：舱内归属只由汐音派发建立。
          // 也不能借用舱 workspace —— 同舱不变量会把它认领回舱（tasks-service.bindWorkspaceCabin）。
          ...(taskCwd.kind === 'default'
            ? {}
            : { workspace_id: taskCwd.workspaceId, cwd: taskCwd.path }),
        })
        // The org this task landed in is the user's working org — reuse it for
        // the next new task instead of falling back to a sorted-first guess.
        rememberTaskOrg(task.repo_group ?? '')
        writeLastChatContext({ kind: 'task', taskId: task.id })
        setPendingTaskSession(null)
        setActiveTask(task)
        void refreshChatTasks()
        void refreshSessions()
        rememberComposerSessionModel(sid, providerForTask, modelForTask)
        setSessionId(sid)
        // Send from the render that has `sid` as the hook's session — the
        // closure captured here still holds the pre-create null id (2026-10-29
        // bug: the turn silently never started, only a refresh showed it).
        setPendingTaskSend({
          sessionId: sid,
          message,
          subagents: opts?.subagents,
          meta: opts?.meta,
          provider: providerForTask,
          model: modelForTask,
          effort: effortForTask,
          maxContext: maxContextForTask,
        })
      } catch (err: unknown) {
        taskSendPendingRef.current = false
        pendingMessageRef.current = null
        toast.error(err instanceof Error ? err.message : '创建任务失败')
      } finally {
        setCreatingTask(false)
      }
    })()
  }, [
    pendingTaskSession, creatingTask, sessionId, setSessionId, sendMessage, createNewSession,
    model, effort, maxContext, pendingProvider, currentProvider, pickerProvider,
    refreshChatTasks, refreshSessions, mainCwd, taskCwd, setActiveTask, setPendingTaskSession,
    onSessionCreated,
  ])

  const handleSelectSession = useCallback((id: string) => {
    taskSendPendingRef.current = false
    setPendingTaskSend(null)
    setActiveTask(null)
    setPendingTaskSession(null)
    setTaskModuleRequest(null)
    setSessionId(id)
    writeLastChatContext({ kind: 'session', sessionId: id })
  }, [setActiveTask, setPendingTaskSession, setSessionId])

  const handleSelectTask = useCallback((task: TaskView, opts?: { module?: TaskModule }) => {
    setTaskModuleRequest(opts?.module ? { module: opts.module, nonce: Date.now() } : null)
    if (!task.source_chat_session_id) {
      toast.error('该任务没有关联的主会话')
      return
    }
    setPendingTaskSession(null)
    setActiveTask(task)
    setSessionId(task.source_chat_session_id)
    writeLastChatContext({ kind: 'task', taskId: task.id })
  }, [setActiveTask, setPendingTaskSession, setSessionId])

  /** 会话消耗窗里的工作流行 → 打开对应任务（列表里没有就现取一次）。 */
  const openLinkedTask = useCallback((taskId: string) => {
    if (taskId === otherTaskId) {
      toast.message('该任务已在另一栏打开')
      return
    }
    const known = chatTasks.find((task) => task.id === taskId)
    if (known) {
      handleSelectTask(known)
      return
    }
    getTask(taskId)
      .then((task) => handleSelectTask(task))
      .catch(() => { toast.error('该任务已不存在') })
  }, [chatTasks, handleSelectTask, otherTaskId])

  const openTaskRename = useCallback((task: TaskView) => {
    setRenameTarget(task)
    setRenameValue(task.name)
  }, [])

  const confirmTaskRename = async () => {
    if (!renameTarget || taskBusy) return
    const name = renameValue.trim()
    if (!name) return
    setTaskBusy(true)
    try {
      const fresh = await getTask(renameTarget.id)
      const updated = await updateTask(renameTarget.id, { name }, fresh.version)
      setActiveTask((prev) => (prev?.id === updated.id ? updated : prev))
      setRenameTarget(null)
      void refreshChatTasks()
      void refreshSessions()
      toast.success('任务已重命名')
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : '重命名失败')
    } finally {
      setTaskBusy(false)
    }
  }

  const confirmTaskDelete = async () => {
    if (!deleteTarget || taskBusy) return
    setTaskBusy(true)
    try {
      if (deleteTarget.status === 'running') {
        await abortTask(deleteTarget.id)
      }
      await deleteTask(deleteTarget.id)
      if (activeTask?.id === deleteTarget.id) {
        setActiveTask(null)
        setSessionId(null)
        writeLastChatContext(null)
      }
      setDeleteTarget(null)
      void refreshChatTasks()
      void refreshSessions()
      toast.success('任务已删除')
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : '删除失败')
    } finally {
      setTaskBusy(false)
    }
  }

  const handleCreateSession = useCallback(() => {
    // 显式「新建对话」= 用户已经离开选择器，直接进 hero。
    setPickerBypassed(true)
    taskSendPendingRef.current = false
    setPendingTaskSend(null)
    setActiveTask(null)
    setPendingTaskSession(null)
    setTaskModuleRequest(null)
    // Lazy: the DB session is created on the first prompt, after cwd selection.
    setSessionId(null)
    setMainCwd({ kind: 'default', label: 'Main Agent 工作区' })
    choosePendingIdentity(null)
    writeLastChatContext(null)
  }, [choosePendingIdentity, setActiveTask, setPendingTaskSession, setSessionId])

  const handleCreateTask = useCallback(async (
    kind?: 'workflow-dev' | 'clone-dev',
    presetClone?: { name: string; type: 'built-in' | 'user' },
  ) => {
    if (creatingTask) return
    // 2026-11-09 用户反馈：从「自由会话」点新建开发任务没有进入新任务界面 ——
    // 旧逻辑会复用当前会话，于是界面停留在旧对话（只有侧栏多一条草稿行）。
    // 「新建」一律开全新线程（和「当前是任务」同款）：清掉会话 → 任务 hero；
    // 第一句话落盘时才创建会话并把 source_chat_session_id 绑到它。
    taskSendPendingRef.current = false
    setPendingTaskSend(null)
    setActiveTask(null)
    setPendingTaskSession({
      org: preferredOrg,
      title:
        kind === 'workflow-dev'
          ? NEW_WORKFLOW_TASK_NAME
          : kind === 'clone-dev'
            ? NEW_CLONE_TASK_NAME
            : NEW_TASK_NAME,
      projectIds: [],
      ...(kind ? { kind } : {}),
      ...(presetClone ? { presetClone } : {}),
    })
    setSessionId(null)
    writeLastChatContext(null)
    setTaskCwd({ kind: 'default', label: '新建工作空间' })
    setTaskModuleRequest(null)
    choosePendingIdentity(null)
  }, [creatingTask, preferredOrg, choosePendingIdentity, setActiveTask, setPendingTaskSession, setSessionId])

  // ── 2026-10-28 task-thread: transcript card actions ─────────────────
  const applyTaskResult = useCallback((updated: TaskView) => {
    setActiveTask((prev) => (prev?.id === updated.id ? updated : prev))
    void refreshChatTasks()
    void refreshSessions()
  }, [refreshChatTasks, refreshSessions, setActiveTask])

  /** 决策卡的选择写回卡片消息（服务端 metadata）——卡片随即「所选高亮 + 只读」。 */
  const recordDecision = useCallback(async (
    messageId: string | undefined,
    actionId: string,
    extra?: { label?: string; entryId?: string },
  ) => {
    if (!messageId) return
    try {
      await agentApi.recordCardDecision(messageId, {
        actionId,
        ...(extra?.label ? { label: extra.label } : {}),
        ...(extra?.entryId ? { entryId: extra.entryId } : {}),
      })
      // 以服务端为准重拉实录：卡片从可点变成只读，刷新前就已经一致。
      await loadMessages()
    } catch {
      /* 落库失败不阻断动作本身；下次刷新卡片仍是可选态，用户可再点一次 */
    }
  }, [loadMessages])

  const executeTaskAction = useCallback(async (
    taskId: string,
    actionId: string,
    activity?: AgentMessage['activity'],
    messageId?: string,
  ) => {
    if (!taskId || cardBusy) return
    const payload = (activity?.payload ?? {}) as Record<string, unknown>
    const action = actionId === 'confirm_action' ? String(payload.action ?? '') : actionId
    const clickedLabel = (activity?.actions ?? []).find((a) => a.id === actionId)?.label
    if (actionId === 'cancel_action') {
      void recordDecision(messageId, actionId, { label: clickedLabel })
      toast.message('已取消')
      return
    }
    if (action === 'abort') {
      setCardConfirm({ taskId, action, activity, messageId })
      return
    }
    setCardBusy(true)
    try {
      let updated: TaskView | null = null
      switch (action) {
        case 'trigger':
          updated = await triggerTask(taskId)
          break
        case 'launch_now':
          // 「立即执行」：入列与触发是一体的 —— silent_card 让服务端跳过
          // 「已入列 · 待触发」事件卡，只留「任务开始执行」卡（2026-10-28）。
          await readyTask(taskId, { silentCard: true })
          updated = await triggerTask(taskId)
          break
        case 'enqueue':
          updated = await readyTask(taskId)
          toast.success('已入列 · 等你手动触发')
          break
        case 'schedule':
          // 定时要走对话框：选择等真正排上之后再写回卡片（取消对话框 = 没决定）。
          pendingScheduleDecisionRef.current = messageId
            ? { messageId, label: clickedLabel }
            : null
          setScheduleTaskId(taskId)
          return
        case 'pause':
          updated = await pauseTask(taskId)
          break
        case 'resume':
          updated = await resumeTask(taskId)
          break
        case 'inject': {
          const intervention = typeof payload.intervention === 'string' ? payload.intervention : undefined
          await pauseTask(taskId)
          updated = await resumeTask(taskId, intervention)
          break
        }
        case 'reopen':
          updated = await reopenTask(taskId)
          break
        case 'retry_archive':
          await postArchiveRetry(taskId)
          updated = await getTask(taskId)
          toast.success('归档续跑已触发')
          break
        case 'duplicate': {
          const result = await duplicateTask(taskId)
          updated = result.task
          break
        }
        case 'open_task': {
          // 跟进任务卡：服务端已创建任务+会话，这里直接切过去。
          const nextTaskId = String(payload.followupTaskId ?? '')
          if (!nextTaskId) return
          const nextTask = await getTask(nextTaskId)
          void refreshChatTasks()
          void refreshSessions()
          handleSelectTask(nextTask)
          return
        }
        case 'open_spec':
          if (!openModuleVia('plan', taskId)) setTaskModuleRequest({ module: 'plan', nonce: Date.now() })
          return
        case 'open_changes':
          setTaskModuleRequest({ module: 'changes', nonce: Date.now() })
          return
        case 'open_acceptance':
          if (!openModuleVia('acceptance', taskId)) setTaskModuleRequest({ module: 'acceptance', nonce: Date.now() })
          return
        case 'open_run':
          if (!openModuleVia('run', taskId)) setTaskModuleRequest({ module: 'run', nonce: Date.now() })
          return
        case 'open_archive':
          setTaskModuleRequest({ module: 'archive', nonce: Date.now() })
          return
        case 'open_usage':
          setTaskModuleRequest({ module: 'usage', nonce: Date.now() })
          return
        case 'new_task':
          void handleCreateTask()
          return
        case 'keep_editing':
          void recordDecision(messageId, actionId, { label: clickedLabel })
          toast.message('继续改规格')
          return
        // ── 验收引导（2026-10-30 AI-native）──────────────────────────────
        case 'acceptance_pass': {
          const itemId = String(payload.itemId ?? '')
          if (!itemId) return
          await recordAcceptanceCheck(taskId, { item_id: itemId, decision: 'pass' })
          const title = String(payload.title ?? itemId)
          toast.success(`已记通过：${title}`)
          sendMessage(`[验收] ✓ 通过「${title}」—— 继续下一项。`, { model, effort, maxContext })
          break
        }
        case 'acceptance_fail':
        case 'acceptance_skip': {
          const itemId = String(payload.itemId ?? '')
          if (!itemId) return
          setAcceptNoteText('')
          setAcceptNote({
            taskId,
            itemId,
            decision: action === 'acceptance_fail' ? 'fail' : 'skip',
            actionId,
            messageId,
            label: clickedLabel,
            title: typeof payload.title === 'string' ? payload.title : itemId,
          })
          return // 等用户在弹框里写原因
        }
        case 'acceptance_regenerate': {
          const r = await regenerateAcceptancePlan(taskId)
          toast[r.ok ? 'success' : 'error'](r.ok ? '已重新生成验收方案' : `重生成被拒：${r.reason ?? '未知原因'}`)
          return
        }
        case 'acceptance_open_window':
          setTaskModuleRequest({ module: 'acceptance', nonce: Date.now() })
          return
        default:
          return
      }
      // 决策卡上的选择：动作成功后写回卡片 → 所选高亮、其余只读。
      if (DECISION_ACTION_IDS.has(actionId)) {
        void recordDecision(messageId, actionId, { label: clickedLabel })
      }
      if (updated) applyTaskResult(updated)
    } catch (err: unknown) {
      if (err instanceof TaskReadyGateError) {
        toast.error(`入列被拒：缺少 ${err.missing.join('、')}`)
        setTaskModuleRequest({ module: 'plan', nonce: Date.now() })
      } else {
        toast.error(err instanceof Error ? err.message : '任务操作失败')
      }
    } finally {
      setCardBusy(false)
    }
  }, [cardBusy, applyTaskResult, handleCreateTask, handleSelectTask, refreshChatTasks, refreshSessions, recordDecision, sendMessage, model, effort, maxContext, openModuleVia])

  const confirmDestructiveCardAction = useCallback(async () => {
    if (!cardConfirm || cardBusy) return
    setCardBusy(true)
    try {
      const updated = await abortTask(cardConfirm.taskId)
      applyTaskResult(updated)
      if (cardConfirm.messageId) {
        void recordDecision(cardConfirm.messageId, 'confirm_action', { label: '确认执行' })
      }
      toast.success('已中止任务')
      setCardConfirm(null)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : '中止失败')
    } finally {
      setCardBusy(false)
    }
  }, [cardConfirm, cardBusy, applyTaskResult, recordDecision])

  /** 验收 ✕/⊘ 的原因确认：写进 checks（进退回反馈 + 下轮 carryover），并让
   *  Agent 接着引导（不通过 → 自己规划、在工作区原地修）。 */
  const confirmAcceptNote = useCallback(async () => {
    if (!acceptNote || acceptNoteBusy) return
    const note = acceptNoteText.trim()
    if (!note) return
    setAcceptNoteBusy(true)
    try {
      await recordAcceptanceCheck(acceptNote.taskId, {
        item_id: acceptNote.itemId,
        decision: acceptNote.decision,
        note,
      })
      void recordDecision(acceptNote.messageId, acceptNote.actionId, { label: acceptNote.label })
      const mark = acceptNote.decision === 'fail' ? '✕ 不通过' : '⊘ 跳过'
      toast.success(`已记录：${mark}「${acceptNote.title}」`)
      sendMessage(
        `[验收] ${mark}「${acceptNote.title}」：${note}\n` +
          '请按验收引导处理：不通过就自己规划修复（直接在工作区改相关代码，不限文件数、不改 spec），'
          + '改完跑验证再按场景确认；修不完或要动规格就开票留档并说明原因。',
        { model, effort, maxContext },
      )
      setAcceptNote(null)
      setAcceptNoteText('')
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : '核对写入失败')
    } finally {
      setAcceptNoteBusy(false)
    }
  }, [acceptNote, acceptNoteText, acceptNoteBusy, recordDecision, sendMessage, model, effort, maxContext])

  // 分屏后两栏都会挂监听：只让「这张卡所属的那一栏」处理（taskId 对上当前任务）。
  useEffect(() => {
    const onAction = (event: Event) => {
      const detail = (event as CustomEvent<{
        taskId?: string | null
        actionId?: string
        activity?: AgentMessage['activity']
        messageId?: string
      }>).detail
      if (!detail?.taskId || !detail.actionId) return
      if (!activeTask || detail.taskId !== activeTask.id) return
      void executeTaskAction(detail.taskId, detail.actionId, detail.activity, detail.messageId)
    }
    window.addEventListener('octopus:task-card-action', onAction)
    return () => {
      window.removeEventListener('octopus:task-card-action', onAction)
    }
  }, [executeTaskAction, activeTask])

  // 运行事件卡的人选 → 回给 owner Agent，由它调 resolve_incident（决策权在
  // Agent，确认权在人）。卡片本身不改执行状态。点击卡片会先把该栏设为焦点，
  // 所以只有焦点栏回话（两栏都挂监听时不会重复发送）。
  const focusedRef = useRef(focused)
  focusedRef.current = focused
  useEffect(() => {
    const onIncidentChoice = (event: Event) => {
      if (!focusedRef.current) return
      const detail = (event as CustomEvent<{
        incidentId?: string
        option?: string
      }>).detail
      if (!detail?.incidentId || !detail.option) return
      sendMessage(
        `[incident ${detail.incidentId}] 我选择：${detail.option}。` +
          '请据此调用 resolve_incident 继续处理，并用一句话说明结果；如果这个选择还需要补充信息，先问我。',
        { model, effort, maxContext },
      )
    }
    window.addEventListener('octopus:incident-choice', onIncidentChoice)
    return () => {
      window.removeEventListener('octopus:incident-choice', onIncidentChoice)
    }
  }, [sendMessage, model, effort, maxContext])

  // Task status/execution events reload the transcript (silent cards are
  // inserted server-side; draft/ready threads have no workspace SSE channel).
  useEffect(() => {
    if (!activeTask?.id) return
    const url = `${getServerUrl()}/api/tasks/events`
    const onTask = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data) as { task_id?: string }
        if (data.task_id !== activeTask.id) return
        void loadMessages()
        void refreshChatTasks()
        // 任务事件也可能来自运行窗外的手工动作（例如运行窗里点「继续运行」后的
        // 暂停→运行转场）：把 activeTask 详情一并刷新，任务头/状态卡不会停在旧态。
        const id = activeTask.id
        void getTask(id)
          .then((next) => { setActiveTask((prev) => (prev?.id === next.id ? next : prev)) })
          .catch(() => { /* 详情刷新失败不阻断事件处理 */ })
      } catch {
        /* malformed frame */
      }
    }
    const offs = [
      subscribeSSE(url, TASK_STATUS_EVENT, onTask),
      subscribeSSE(url, TASK_EXECUTION_EVENT, onTask),
      // 验收项写入（窗口点 / Agent 按口语记录）→ 重拉实录，让卡片的「已选」立刻对上。
      subscribeSSE(url, TASK_ACCEPTANCE_CHECK_EVENT, onTask),
    ]
    return () => offs.forEach((off) => off())
  }, [activeTask?.id, loadMessages, refreshChatTasks, setActiveTask])

  // 运行窗（YAML / DAG）是栏内浮层：只有焦点栏响应（点击来源先聚焦该栏；
  // 顶栏「运行中 Agent」也落到焦点栏）。新建/打开任务的全局入口在 ChatTab 壳里。
  useEffect(() => {
    const onOpenWorkflow = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId?: string; executionId?: string; title?: string }>).detail
      if (!detail?.workspaceId || !detail?.executionId) return
      // 全舱：同一扇舱系运行窗（DAG + 日志 + YAML），不再开 classic Dialog。
      if (moduleSurface) {
        moduleSurface.open({
          module: 'run',
          taskId: activeTask?.id ?? null,
          runTarget: {
            executionId: detail.executionId,
            workspaceId: detail.workspaceId,
            title: detail.title ?? '工作流执行',
          },
        })
        return
      }
      if (!focusedRef.current) return
      setWorkflowWindow({
        workspaceId: detail.workspaceId,
        executionId: detail.executionId,
        title: detail.title,
      })
    }
    window.addEventListener('octopus:open-workflow', onOpenWorkflow)
    return () => window.removeEventListener('octopus:open-workflow', onOpenWorkflow)
  }, [moduleSurface, activeTask?.id])

  // 作业详情「打开运行 →」：开作业坞同款运行窗（RunWindow：DAG + 日志 + YAML），
  // 与作业坞运行列表点进来的那条路径同一个模块窗，不另做只给 DAG 的弹层。
  useEffect(() => {
    const onOpenRunWindow = (event: Event) => {
      const detail = (event as CustomEvent<RunTarget>).detail
      if (!detail?.workspaceId || !detail?.executionId) return
      // 全舱：作业详情「打开运行 →」也开舱系浮窗（与 chat 状态卡同一扇窗）。
      if (moduleSurface) {
        moduleSurface.open({
          module: 'run',
          taskId: detail.taskId ?? activeTask?.id ?? null,
          runTarget: detail,
        })
        return
      }
      setTaskModuleRequest({ module: 'run', nonce: Date.now(), runTarget: detail })
    }
    window.addEventListener('octopus:open-run-window', onOpenRunWindow)
    return () => window.removeEventListener('octopus:open-run-window', onOpenRunWindow)
  }, [moduleSurface, activeTask?.id])

  // 项目绑定入口（2026-10-28 用户定稿：项目是任务维度资产）：
  //   · pending（任务未落盘）——作业坞尚不存在（无 workspaceId），留在 composer
  //     hero 第二行/停靠 ctrlbar；
  //   · 已落盘 —— 挪到作业坞「项目」图标（dockProject），composer 保持纯净。
  // workflow-dev 任务例外（2026-11-06 用户）：不绑定项目，需要时由 Agent 的
  // add_workspace_projects 工具按需引入仓库，不挂手动入口。
  const draftControls = (hero: boolean) =>
    pendingTaskSession?.kind === 'workflow-dev' ? undefined : (
      <TaskProjectChip
        hero={hero}
        org={pendingTaskSession?.org ?? preferredOrg}
        orgs={appOrgs}
        onOrgChange={(next) => {
          rememberTaskOrg(next)
          setPendingTaskSession((prev) => (prev ? { ...prev, org: next, projectIds: [] } : prev))
        }}
        projectIds={pendingTaskSession?.projectIds ?? []}
        onSaved={(ids) => {
          if (pendingTaskSession) {
            setPendingTaskSession({ ...pendingTaskSession, projectIds: ids })
          }
        }}
      />
    )

  const draftLead = pendingTaskSession ? draftControls(false) : undefined

  const dockProject = activeTask && activeTask.task_spec?.kind !== 'workflow-dev' ? (
    <TaskProjectChip
      dock
      org={activeTask.repo_group ?? preferredOrg}
      projectIds={activeTask.project_ids ?? []}
      taskId={activeTask.id}
      onSaved={(_ids, updated) => {
        if (updated) {
          setActiveTask(updated)
          void refreshChatTasks()
        }
      }}
    />
  ) : undefined

  // 任务线程 = 草稿期 + 已落盘任务（2026-10-28）：composer 第二行两种状态同构 ——
  // 不显示工作区名与分身身份（工作区/身份归侧栏任务行与作业坞承载；运行态身份
  // 由服务端按状态解析，用户选不了也不用选）。
  const taskThread = draftScope || !!activeTask

  // 「舱主对话」≠「在舱里」（2026-12-06 用户实机）：以前用 `cabinId` 判断，而舱壳
  // 对**任何**会话都传 cabinId，于是舱内点「开启新对话」拿到的新会话也被当成舱主
  // 对话 —— 身份被钉成汐音舰长只读、切换选择器整块不传、placeholder 还写「问汐音
  // 舰长…」，用户只能看到一把锁。真正的判据只有一个：sessionId === main_session_id。
  // 舱内其它会话（含新建草稿）都是普通会话：默认主 Agent，可切分身。
  const cabinMainThread = isCabinMainThread({ cabinId, cabinMainSessionId, sessionId, taskThread })

  // 停靠态主对话：只有「自定义工作区」才留下名字；默认 main-agent 工作区
  // 不渲染任何字（需求 1）。身份由 ＋ 面板接管，不再单占一个文字 chip。
  // 作战舱（classic-v3）：舱主对话的身份固定为汐音舰长、目录归左栏舱行承载，
  // 输入框下方不再重复目录名与可选身份。
  const mainLead = !taskThread && !cabinId && sessionId && workspaceLabel ? (
    <span
      data-session-workspace
      title={`工作区：${workspaceLabel}`}
      className="flex h-[22px] items-center gap-1 rounded-[7px] px-1.5 text-[10.5px] text-pop-dim"
    >
      <Folder className="size-3" />
      <span className="max-w-[140px] truncate">{workspaceLabel}</span>
    </span>
  ) : undefined

  // 2026-10-28 新建开发任务向新建对话看齐：pendingTask 空态同样走 hero ——
  // composer 居中、cwd/项目控件挪到第二行；已有实录或草稿已落盘追问时回落到
  // 停靠态。判定与 ChatArea 的 heroMode 对齐（空消息 + 非流式）。
  const heroActive = (draftScope ? !!pendingTaskSession : !sessionId)
    && !streaming && viewMessages.length === 0

  // 输入框控件条的「当前身份」贴纸（2026-10-30 用户定稿）：
  //   · 任务线程：身份由服务端按任务状态派生（草稿=作者 → 执行/验收=执行者 →
  //     终态=主 Agent），用户不能主动切身份 → 只读（锁形，无 ✕）；
  //   · 普通会话：显示当前分身身份，悬停 ✕ 清除回主身份；
  //   · hero 新会话：身份由下方单选选择器承担，不重复挂贴纸。
  const identityDisplay: ComposerIdentityDisplay | undefined = (() => {
    // v22 #5：编队独立 chat 窗 —— 直接跟该线程的 agent 对话；身份按任务/作业
    // 状态派生（与任务线程同一口径），只读不可切。
    if (directThreadIdentity) {
      return {
        label: directThreadIdentity,
        active: directThreadIdentity !== '主 Agent',
        readOnly: true,
        title: '这是该编队线程的 agent 身份，就在这里直接对话（由任务状态自动派生，不可切换）',
      }
    }
    // 作战舱（classic-v3）：**舱主对话**只有一个身份 —— 汐音舰长，只读（不可切）。
    // 舱内其它会话不是舱主对话（cabinMainThread），走下面的普通会话分支：
    // 默认主 Agent、可切分身。舱内打开的任务线程仍走按任务状态派生的只读身份。
    if (cabinMainThread && !taskThread) {
      return {
        label: CABIN_MAIN_IDENTITY,
        active: true,
        readOnly: true,
        title: `舱主对话身份固定为${CABIN_MAIN_IDENTITY}，不可切换`,
      }
    }
    if (taskThread) {
      const status = activeTask?.status
      if (pendingTaskSession || status === 'draft') {
        return {
          label: workflowDraft
            ? '工作流开发者 · workflow-author'
            : cloneDraft
              ? '铸分身者 · clone-author'
              : '作者 · task-author',
          active: true,
          readOnly: true,
          title: '任务对话的身份由任务状态自动派生，不可手动切换',
        }
      }
      if (status === 'done' || status === 'aborted' || status === 'failed') {
        return { label: '主 Agent', active: false, readOnly: true, title: '任务已结束，对话回到主身份（只读）' }
      }
      return {
        label: workflowDraft
          ? '工作流开发者 · workflow-author'
          : cloneDraft
            ? '铸分身者 · clone-author'
            : '执行者 · task-doer',
        active: true,
        readOnly: true,
        title: '任务对话的身份由任务状态自动派生，不可手动切换',
      }
    }
    // 身份取数窗口内先不渲染，避免先闪一下「主 Agent」再变成分身。
    if (heroActive || !identity.loaded) return undefined
    return identity.activeName
      ? {
          label: identity.label ?? identity.activeName,
          active: true,
          onClear: () => { void identity.switchTo(null) },
          title: `当前身份：${identity.label ?? identity.activeName}（悬停 ✕ 清除，回到主身份）`,
        }
      : { label: '主 Agent', active: false, title: '当前为主身份（主 Agent）' }
  })()

  // v23（2026-11-27 用户）：全舱「新会话」草稿窗的 hero 第二行 —— 与 classic
  // 新建会话同口径：工作区（含系统目录浏览）/ 模型 / 分身，一行排开。
  // cockpitVariant 平时把模型与身份藏进舰桥，草稿阶段这里补回来；创建后自动消失。
  const newSessionFooter = newSessionOptions && heroActive ? (
    <div className="ck12-nw-opts" data-testid="cockpit-new-session-options">
      <CwdPicker
        mode="main"
        org={preferredOrg}
        value={mainCwd}
        onChange={chooseMainCwd}
        hero
        // 选了身份 → 默认档不再是 Main Agent，而是该分身自己的工作区。
        defaultLabel={pendingIdentity ? `${pendingIdentity.label} 工作区` : undefined}
        defaultHint={pendingIdentity ? '该分身自己的目录' : undefined}
      />
      <ComposerModelPopover
        currentModel={model}
        displayModel={displayModel}
        resolvedTiers={resolvedTiers[provider]}
        modelOptions={availableModels[provider] ?? EMPTY_MODEL_OPTIONS}
        supportsEffort={modelSupportsEffort}
        contextWindowSize={modelContextWindow}
        efforts={modelEfforts}
        onModelChange={setModel}
        effort={effort}
        onEffortChange={setEffort}
        context={maxContext}
        onContextChange={setMaxContext}
        autoCompactWindow={autoCompactWindow}
        autoCompactPercent={autoCompactPercent}
        onAutoCompactWindowChange={setAutoCompactWindow}
        onAutoCompactPercentChange={setAutoCompactPercent}
        modelPresets={modelPresets}
        showProvider
        provider={provider}
        onProviderChange={setProvider}
        availableProviders={configuredProviders}
        onOpenChange={(open) => { if (open) reloadModelCatalog() }}
      />
      <ComposerIdentityPicker
        activeName={pendingIdentity?.name ?? null}
        label={pendingIdentity?.label ?? null}
        onSelect={choosePendingIdentity}
      />
    </div>
  ) : null

  const explorerWorkspaceId =
    activeTask?.workspace_id ??
    activeSession?.workspace_id ??
    (draftScope ? taskCwd.workspaceId : mainCwd.workspaceId) ??
    null
  const explorerWorkspaceName =
    activeTask?.name ?? activeSession?.title ?? (draftScope ? taskCwd.label : mainCwd.label)
  const activitySnapshot = useActivitySnapshot(explorerWorkspaceId, chatTasks, runningAgents, toolCalls)

  // ＋ 面板的「工作区自带」层：把当前工作区（任务 / 会话 / 待发送 cwd）传下去。
  // 名称优先用本地的 cwd chip 文案；会话自带 workspace 没有本地文案时用泛称。
  const composerWorkspaceContext = explorerWorkspaceId
    ? {
        id: explorerWorkspaceId,
        label:
          activeTask?.workspace_id === explorerWorkspaceId
            ? activeTask.name
            : (draftScope ? taskCwd.workspaceId : mainCwd.workspaceId) === explorerWorkspaceId
              ? (draftScope ? taskCwd.label : mainCwd.label)
              : '当前工作区',
      }
    : null

  // Server-originated wake turns (workflow/task events → ChatEventBridge) have
  // no client SSE. The workspace channel tells the open chat to tail them.
  // Task threads are excluded from the session list (one task = one main thread,
  // reached via the task row), so `activeSession` is undefined there — fall back
  // to the task's workspace. Without it the chat never subscribes to
  // `session_updated`, and server-appended cards (run / completion / acceptance
  // failure) only appear after F5 (2026-11-02 user bug).
  // 舱主对话不在会话列表里时，`activeSession` 可能晚一拍才由 shared.sessions
  // 补上；舱壳已经知道 workspace，直接兜底，避免 session_updated 订阅短暂缺失。
  const activeWorkspaceId = activeTask?.workspace_id ?? activeSession?.workspace_id
    ?? workspaceIdOverride ?? cabinWorkspaceId ?? null
  useEffect(() => {
    if (!activeWorkspaceId || !sessionId) return
    const off = subscribeSSE(
      `${getServerUrl()}/api/workspaces/${activeWorkspaceId}/events`,
      'session_updated',
      (event) => {
        try {
          const data = JSON.parse(event.data) as { sessionId?: string; wake?: boolean; phase?: string }
          if (data.sessionId !== sessionId) return
          // 自动标题定稿（含 LLM 精炼）：只刷新标题，不重拉转录。
          if (data.phase === 'title') {
            void refreshSessions()
            return
          }
          if (data.wake && data.phase === 'started') {
            void checkAndResume(sessionId)
          } else {
            void loadMessages()
          }
          void refreshSessions()
        } catch {
          /* malformed frame — ignore */
        }
      },
    )
    return off
  }, [activeWorkspaceId, sessionId, checkAndResume, loadMessages, refreshSessions])

  // 2026-11-30 用户（全舱「消息没在排队、等 agent 干完才冒出来」）：本实例既没
  // 拿到这一轮的 SSE、也没收到 wake 事件时（汐音被服务端唤醒 / 另一扇窗里起的
  // 回合 / 舱主对话不在会话列表导致 workspace 订阅错位），composer 会误判空闲
  // —— 用户一发就被服务端 409 弹回，消息直到本轮收尾才补发。
  // `runningAgents` 是 2s 轮询的**服务端真相**（此前只用来点状态灯）：看到本会话
  // 在跑而本地空闲，就立刻开始尾随，恢复实时输出 + 正常的排队/注入语义。
  // 依赖用快照里的那条记录（每 2s 新对象）：探测失败时会自愈重试，直到接上。
  const sessionRunning = sessionId
    ? runningAgents.find((agent) => agent.id === sessionId)
    : undefined
  useEffect(() => {
    if (!sessionId || streaming || !sessionRunning) return
    void checkAndResume(sessionId)
  }, [sessionId, streaming, sessionRunning, checkAndResume])

  // ── 壳 → 栏的指令（选择会话 / 任务、新建）──────────────────────────
  // 侧栏与顶栏只跟「壳」打交道；壳不持有栏内的 handler，用 nonce 指令下发。
  const lastCommandRef = useRef(0)
  useEffect(() => {
    if (!command || command.nonce === lastCommandRef.current) return
    lastCommandRef.current = command.nonce
    if (command.type === 'select-session') handleSelectSession(command.sessionId)
    else if (command.type === 'select-task') {
      handleSelectTask(command.task, command.module ? { module: command.module } : undefined)
    } else if (command.type === 'rename-task') openTaskRename(command.task)
    else if (command.type === 'delete-task') setDeleteTarget(command.task)
    else if (command.type === 'new-session') handleCreateSession()
    else if (command.type === 'new-task') void handleCreateTask(command.kind, command.presetClone)
    // handlers are recreated per render; nonce guard keeps this one-shot.
  }, [command, handleCreateTask, handleSelectTask, handleSelectSession, handleCreateSession, openTaskRename])

  // 右栏空态：先给「选一个会话」的选择器，而不是直接开一页新对话。
  const [pickerBypassed, setPickerBypassed] = useState(false)
  const showPicker = secondary && !pickerBypassed && !sessionId && !pendingTaskSession && !activeTask
  const startNewFromPicker = () => {
    setPickerBypassed(true)
    handleCreateSession()
  }

  const paneRunning = streaming || (!!sessionId && runningAgents.some((agent) => agent.id === sessionId))
  const paneTitle = activeTask?.name ?? activeSession?.title ?? pendingTaskSession?.title
    ?? (showPicker ? '选择一个会话' : '新对话')
  // 工作区名与标题同名时不重复显示（任务线程两者常常就是同一个名字）。
  const paneWorkspace = explorerWorkspaceId && explorerWorkspaceName && explorerWorkspaceName !== paneTitle
    ? explorerWorkspaceName
    : ''

  // 任务线程 → 主对话：直接可见的回头路（2026-11-16 用户反馈：从任务对话里
  // 答完题后没有入口回汐音）。缺省回调时退回作业面同一条事件。
  // v22 #5：编队独立窗里不存在「回主对话」—— 这扇窗就是跟该 agent 的直聊。
  // 2026-12-14 用户实机：这条**只是导航**，不再把 composer 收成只读 ——
  // 任务线（含汐音派发的）与舱内普通会话都有自己的输入框。
  const showTaskBackBar = isCabinTaskThread({
    cabinId,
    cabinMainSessionId,
    sessionId,
    taskThread,
    directThreadIdentity,
  })
  const backToMain = () => {
    if (onBackToCabinMain) onBackToCabinMain()
    else window.dispatchEvent(new CustomEvent('octopus:cabin-main-chat'))
  }

  return (
    <div
      data-chat-pane={pane}
      data-focused={focused ? 'true' : undefined}
      onPointerDownCapture={onFocus}
      className={cn(
        'relative flex min-w-0 flex-1 flex-col',
        split && 'overflow-hidden bg-pop-bg',
        split && !focused && 'opacity-[0.985]',
      )}
    >
      {/* 分屏标 / 焦点 + 栏操作：只占 34px 顶带，不挤压转录 */}
      {split && (
        <>
          <div
            data-testid={`pane-chip-${pane}`}
            title={`${paneTitle}${paneWorkspace ? ` · ${paneWorkspace}` : ''}`}
            className={cn(
              'absolute left-2.5 top-2 z-30 flex h-[26px] max-w-[calc(100%_-_130px)] items-center gap-1.5 rounded-full border bg-pop-paper/85 px-2.5 text-[11px] shadow-pop-sm backdrop-blur-xl transition-colors',
              focused
                ? 'border-white/[0.16] text-pop-ink'
                : 'border-white/[0.08] text-pop-dim',
            )}
          >
            <span
              className={cn(
                'grid size-4 shrink-0 place-items-center rounded-[4px] border font-mono text-[9px] font-semibold leading-none',
                focused
                  ? 'border-pop-yellow/50 bg-pop-yellow/[0.14] text-pop-yellow'
                  : 'border-white/[0.10] text-pop-dim',
              )}
            >
              {pane === 'left' ? 'L' : 'R'}
            </span>
            <span
              aria-hidden
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                paneRunning ? 'bg-pop-green shadow-[0_0_6px_var(--pop-green)]' : sessionId ? 'bg-pop-dim' : 'bg-pop-dim/40',
              )}
            />
            <span className="min-w-0 flex-1 truncate font-medium">{paneTitle}</span>
            {paneWorkspace && (
              <span className="shrink-0 border-l border-white/[0.08] pl-1.5 font-mono text-[9.5px] text-pop-dim/60">
                {paneWorkspace}
              </span>
            )}
          </div>
          <div className="absolute right-2.5 top-2 z-30 flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-pop-paper/85 p-0.5 shadow-pop-sm backdrop-blur-xl">
            {canSwap && pane === 'left' && (
              <button
                type="button"
                aria-label="交换左右两栏"
                title="交换左右两栏"
                onClick={onSwapPanes}
                className="grid size-5 place-items-center rounded text-pop-dim transition-colors hover:bg-white/[0.08] hover:text-pop-ink"
              >
                <SwapGlyph />
              </button>
            )}
            <button
              type="button"
              aria-label="退出分屏（保留当前焦点栏）"
              title="退出分屏（保留当前焦点栏）"
              onClick={onExitSplit}
              className="grid size-5 place-items-center rounded text-pop-dim transition-colors hover:bg-white/[0.08] hover:text-pop-red"
            >
              <span className="text-[13px] leading-none">×</span>
            </button>
          </div>
        </>
      )}

      <button
        type="button"
        aria-label="打开会话列表"
        title="打开会话列表"
        onClick={onOpenSidebar}
        className="absolute left-3 top-2.5 z-30 grid size-7 place-items-center rounded-md border border-white/10 bg-pop-paper/80 text-pop-dim backdrop-blur transition-colors hover:text-pop-ink md:hidden"
      >
        <Menu className="size-3.5" />
      </button>

      <div className={cn('flex min-h-0 flex-1 flex-col', split && 'pt-[34px]')}>
        {showTaskBackBar && (
          <div
            data-testid="chat-back-main-bar"
            className="flex shrink-0 items-center gap-2 border-b border-pop-bd/60 bg-pop-amber-soft/60 px-3 py-1.5 text-[11px]"
          >
            <span className="min-w-0 truncate font-semibold text-pop-ink">{paneTitle}</span>
            <span className="shrink-0 text-pop-dim/70">任务线程</span>
            <span className="hidden min-w-0 flex-1 truncate text-[10.5px] text-pop-dim/60 sm:block">
              也可以在这里直接对话
            </span>
            <span className="flex-1 sm:hidden" />
            <button
              type="button"
              data-testid="chat-back-to-main"
              onClick={backToMain}
              className="shrink-0 rounded-full border border-pop-cyan/40 bg-pop-cyan/10 px-2 py-0.5 font-bold text-pop-cyan transition-colors hover:bg-pop-cyan/20"
            >
              ← 回主对话
            </button>
          </div>
        )}
        {/* 顶部状态条已移除（2026-10-28 用户定稿）：状态/身份/工作区信息
            由侧栏任务行与作业坞承载，对话区保持纯净转录。 */}
        {showPicker ? (
          <ChatPanePicker
            sessions={sessions}
            loading={sessionsLoading}
            runningAgents={runningAgents}
            occupiedId={otherSessionId}
            occupiedMark={pane === 'right' ? 'L' : 'R'}
            onPick={onOpenSession}
            onNew={startNewFromPicker}
          />
        ) : (
          <ChatMediaProvider value={mediaScope}>
          <ChatArea
            messages={viewMessages}
            hasMoreMessages={hasMoreMessages}
            loadingOlderMessages={loadingOlderMessages}
            onLoadOlder={loadOlderMessages}
            // 对话索引：权威轮数 + 分页取页 + 锚定跳转（未载入的轮按锚拉一屏）。
            totalTurns={turnTotal}
            fetchTurns={fetchTurns}
            turnsKey={sessionId}
            onLoadAround={loadAround}
            hasNewerMessages={hasNewerMessages}
            onBackToLatest={backToLatest}
            // v22 #9（2026-11-23 用户）：输入框上方的「待你定」浮条整体退役 ——
            // 全舱与 classic 都不再挂；提问统一进 inbox / 会话里的提问卡。
            streaming={streaming}
            streamContent={streamContent}
            streamThinking={streamThinking}
            streamTimeline={streamTimeline}
            handoffLive={handoffLive}
            turnStartedAt={turnStartedAt}
            isThinking={isThinking}
            toolCalls={toolCalls}
            pendingConfirm={pendingConfirm}
            error={chatError}
            statusMessage={statusMessage}
            backgroundTasks={backgroundTasks}
            // v22 #8（2026-11-23 用户）：后台服务还在跑、模型空闲等唤醒时，
            // 输入不锁 —— ⏎ 注进同一条查询，不打断后台任务。
            canInterject={streaming && waitPhase === 'background-wait'}
            onInterject={(message, opts) => interject(message, opts)}
            commands={slashCommandList}
            onSend={handleSendMessage}
            onStop={stopGenerate}
            onConfirm={handleConfirm}
            hasSession={!!sessionId}
            onDismissCompactPlan={dismissCompactPlan}
            moaSessionId={sessionId}
            provider={pendingProvider ?? currentProvider}
            onProviderChange={pickProvider}
            availableProviders={configuredProviders}
            onModelPopoverOpenChange={(open) => { if (open) reloadModelCatalog() }}
            contextUsage={contextUsage}
            sessionUsage={sessionUsage}
            taskUsage={activeTask ? taskUsage : undefined}
            currentModel={model}
            displayModel={displayModel}
            modelTiers={resolvedTiers[pickerProvider]}
            modelOptions={modelOptions}
            modelSupportsEffort={modelSupportsEffort}
            modelContextWindow={modelContextWindow}
            modelEfforts={modelEfforts}
            onModelChange={setModel}
            effort={effort}
            onEffortChange={setEffort}
            maxContext={maxContext}
            onMaxContextChange={setMaxContext}
            autoCompactWindow={autoCompactWindow}
            autoCompactPercent={autoCompactPercent}
            onAutoCompactWindowChange={setAutoCompactWindow}
            onAutoCompactPercentChange={setAutoCompactPercent}
            modelPresets={modelPresets}
            showUsagePlaceholders
            showComposerAttach
            tui
            onSteer={(message, opts) => void steer(message, {
              model, effort, maxContext, subagents: opts?.subagents,
            })}
            steerActiveRef={steeringRef}
            resumeTailing={resumeStreaming}
            emptyStateTitle={
              draftScope
                ? workflowDraft
                  ? '描述要开发的工作流'
                  : cloneDraft
                    ? '描述你要的分身'
                    : '描述要开发的任务'
                : undefined
            }
            emptyStateDescription={draftScope
              ? workflowDraft
                ? '第一句话会成为工作流开发任务的标题；后续对话用于澄清需求、确认设计并生成可运行的 YAML。'
                : cloneDraft
                  ? '第一句话会成为分身任务的标题；铸分身者会一次一问地确认代号、人格与工具，验证通过后等你确认合入。'
                  : '第一句话会成为任务草稿的标题，后续对话用于澄清与拆分 Phase。'
              : undefined}
            composerLeading={draftScope && !heroActive ? draftLead : mainLead}
            composerPlaceholder={directThreadIdentity
              ? `回应 ${directThreadIdentity} / 下指令…（⏎ 发送 · ⇧⏎ 换行）`
              : draftScope
              ? (workflowDraft
                ? '描述要开发或修改的工作流…　⏎ 发送'
                : cloneDraft
                  ? '描述你要的分身…（做什么、什么时候用）　⏎ 发送'
                  : '描述要开发的任务…　⏎ 发送')
              : cabinMainThread && !taskThread
                // classic-v3：**舱主对话**固定问汐音舰长（不再露出「主 Agent」）。
                // 全域座舱（v21 三轮）：逐字用原型 .con-in 的 placeholder。
                ? composerVariant === 'cockpit'
                  ? '回应汐音 / 下达新指令…（⏎ 发送 · ⇧⏎ 换行）'
                  : `问${CABIN_MAIN_IDENTITY}…\u3000⏎ 发送 · ⇧⏎ 换行 · Alt⏎ 换行`
                : '问主 Agent…　⏎ 发送 · ⇧⏎ 换行 · Alt⏎ 换行'}
            // hero：新建对话 = 空主会话；新建开发任务 = 未落盘的 pendingTask（同一套
            // 居中 composer + 第二行控件，2026-10-28 看齐）。
            heroEmpty={heroActive}
            composerHeroFooter={!heroActive ? undefined : newSessionOptions ? newSessionFooter : draftScope ? draftControls(true) : (
              <CwdPicker
                mode="main"
                org={preferredOrg}
                value={mainCwd}
                onChange={chooseMainCwd}
                hero
                // 选了身份 → 默认档不再是 Main Agent，而是该分身自己的工作区。
                defaultLabel={pendingIdentity ? `${pendingIdentity.label} 工作区` : undefined}
                defaultHint={pendingIdentity ? '该分身自己的目录' : undefined}
              />
            )}
            workspaceContext={composerWorkspaceContext}
            identityDisplay={identityDisplay}
            identity={newSessionOptions ? undefined : !taskThread && !cabinMainThread ? (
              sessionId
                ? {
                    activeName: identity.activeName,
                    label: identity.label,
                    onSwitch: (cloneName) => { void identity.switchTo(cloneName) },
                  }
                : {
                    // 新会话：身份先选着，第一条消息创建 session 后立刻写角色卡。
                    activeName: pendingIdentity?.name ?? null,
                    label: pendingIdentity?.label ?? null,
                    onSwitch: choosePendingIdentity,
                  }
            ) : undefined}
            composerSeed={composerSeed}
            messageExtras={extras}
            transcriptTail={tail}
            timelineClearDock={!!explorerWorkspaceId}
            timelineThreadFallback={timelineThreadFallback}
            dockGutter={split}
            composerSlot={composerSlot}
            composerVariant={composerVariant}
            assistantLabel={directThreadIdentity ?? undefined}
            inlineChrome={chromeInline}
            indexSlot={indexSlot}
            attachSlot={attachSlot}
            chromeHostSelector={chromeHostSelector}
            rewindEnabled={rewindEnabled}
            onRewind={handleRewind}
            onUndoRewind={handleUndoRewind}
            onQueueDepthChange={reportQueueDepth}
            composerBridgeRef={composerBridgeRef}
          />
          </ChatMediaProvider>
        )}
      </div>

      {/* 2026-11-26 用户：桌面 / 经典舱的文档 chip 点开 → 会话级只读窗。
          全舱已有 CockpitDocWindow（舱级白名单），这里只补非全舱表面。 */}
      {composerVariant !== 'cockpit' && <ChatDocWindow sessionId={sessionId} />}

      {/* One main chat for every task state. Task modules float over the whole
          chat region (portaled to ChatTab's region) so split-mode windows can
          cross the divider; z-order follows the focused pane.
          2026-10-31 消耗窗通用化：这一层在没有任务时也挂载，只承载会话账本。 */}
      {layerRoot && !moduleSurface && createPortal(
        <TaskModulesLayer
          task={activeTask}
          sessionId={activeTask ? null : sessionId}
          chatSessionId={sessionId}
          debugRefreshKey={`${messages.length}:${streaming ? '1' : '0'}`}
          sessionTitle={activeSession?.title ?? null}
          windows={activeTask ? (taskWindows[activeTask.id] ?? {}) : sessionUsageWindows}
          onTaskAction={activeTask ? (action) => { void executeTaskAction(activeTask.id, action) } : undefined}
          onWindowsChange={(next) => {
            if (activeTask) {
              setTaskWindows((prev) => ({ ...prev, [activeTask.id]: next }))
            } else {
              setSessionUsageWindows(next)
            }
          }}
          onMutated={() => {
            void refreshChatTasks()
            void refreshSessions()
          }}
          openModule={taskModuleRequest}
          onOpenLinkedTask={openLinkedTask}
          onOpenYaml={setYamlTarget}
          className={focused ? 'z-[61]' : 'z-[60]'}
        />,
        layerRoot,
      )}

      {!hideDock && (
      <WorkspaceExplorerDock
        workspaceId={explorerWorkspaceId}
        workspaceName={explorerWorkspaceName}
        task={activeTask}
        taskProject={dockProject}
        cabinModules={dockCabinModules}
        cabinMoreModules={dockCabinMoreModules}
        cabinResources={dockCabinResources}
        filesLabel={dockFilesLabel}
        elevated={dockElevated}
        taskWindows={activeTask ? (taskWindows[activeTask.id] ?? {}) : {}}
        usageWindow={activeTask ? (taskWindows[activeTask.id]?.usage ?? null) : (sessionUsageWindows.usage ?? null)}
        onOpenUsage={() => setTaskModuleRequest({ module: 'usage', nonce: Date.now() })}
        debugWindow={activeTask ? (taskWindows[activeTask.id]?.debug ?? null) : (sessionUsageWindows.debug ?? null)}
        onOpenDebug={() => setTaskModuleRequest({ module: 'debug', nonce: Date.now() })}
        debugSessionId={sessionId}
        debugRefreshKey={`${messages.length}:${streaming ? '1' : '0'}`}
        subagentSessionId={sessionId}
        subagentWindow={activeTask ? (taskWindows[activeTask.id]?.subagents ?? null) : (sessionUsageWindows.subagents ?? null)}
        onOpenSubagent={(run) => {
          setTaskModuleRequest({
            module: 'subagents',
            nonce: Date.now(),
            subagentTarget: {
              id: run.id,
              title: run.description ?? run.agent_type ?? run.id,
            },
          })
        }}
        onOpenTaskModule={(module) => setTaskModuleRequest({ module, nonce: Date.now() })}
        onOpenRun={(run) => {
          // 作业坞运行列表 → 指定执行（可能是验收规划这种 task_id=NULL 的系统运行）。
          setTaskModuleRequest({
            module: 'run',
            nonce: Date.now(),
            runTarget: {
              executionId: run.id,
              workspaceId: run.workspaceId,
              title: runTitle(run),
              workflowRef: run.workflowRef,
              phaseIndex: run.phaseIndex,
              roundIndex: run.roundIndex,
              status: run.status,
              taskId: run.taskId,
              system: run.isSystem,
            },
          })
        }}
        onOpenYaml={(run) => {
          // 行尾 </> —— 不切走运行窗，直接看这次执行的 YAML 快照。
          setYamlTarget({
            workspaceId: run.workspaceId,
            executionId: run.id,
            workflowRef: run.workflowRef,
            title: runTitle(run),
            phaseIndex: run.phaseIndex,
            roundIndex: run.roundIndex,
            status: run.status,
            from: 'dock',
          })
        }}
        onTaskAction={(action) => { if (activeTask) void executeTaskAction(activeTask.id, action) }}
        activity={activitySnapshot}
        sidebarWidth={sidebarWidth}
        compact={split}
      />
      )}

      {yamlTarget && (
        <WorkflowYamlWindow target={yamlTarget} onClose={() => setYamlTarget(null)} />
      )}

      <Dialog open={!!renameTarget} onOpenChange={(open) => { if (!open) setRenameTarget(null) }}>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="ui-font w-[420px] max-w-[calc(100vw_-_32px)] rounded-2xl border border-white/[0.10] bg-pop-bg p-4"
        >
          <DialogTitle className="text-[14px] font-semibold text-pop-ink">重命名任务</DialogTitle>
          <Input
            autoFocus
            value={renameValue}
            maxLength={200}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void confirmTaskRename()
              if (event.key === 'Escape') setRenameTarget(null)
            }}
            className="mt-3"
            placeholder="任务名称"
          />
          <div className="mt-4 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setRenameTarget(null)}>取消</Button>
            <Button size="sm" variant="pop" disabled={!renameValue.trim() || taskBusy} onClick={() => void confirmTaskRename()}>
              {taskBusy ? '保存中…' : '保存'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}
        title={deleteTarget?.status === 'running' ? '中止并删除任务？' : '删除任务？'}
        description={
          deleteTarget?.status === 'running'
            ? `「${deleteTarget.name}」正在运行。删除会先中止当前执行，然后移除任务与工作区记录。`
            : `「${deleteTarget?.name ?? ''}」将被删除，此操作不可撤销。`
        }
        confirmLabel={deleteTarget?.status === 'running' ? '中止并删除' : '删除'}
        variant="destructive"
        onConfirm={() => void confirmTaskDelete()}
      />

      <ConfirmDialog
        open={!!cardConfirm}
        onOpenChange={(open) => { if (!open) setCardConfirm(null) }}
        title="确认中止任务？"
        description="会停止当前轮并清理工作区，此操作不可撤销。"
        confirmLabel="确认中止"
        variant="destructive"
        loading={cardBusy}
        onConfirm={() => void confirmDestructiveCardAction()}
      />

      {/* 验收 ✕/⊘ 原因（必填）—— 写进 checks，并交给 Agent 继续引导 */}
      <Dialog open={!!acceptNote} onOpenChange={(open) => { if (!open && !acceptNoteBusy) setAcceptNote(null) }}>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="ui-font w-[440px] max-w-[calc(100vw_-_32px)] rounded-2xl border border-white/[0.10] bg-pop-bg p-4"
        >
          <DialogTitle className="text-[14px] font-semibold text-pop-ink">
            {acceptNote?.decision === 'fail' ? '哪里不对？' : '为什么这次可以不验？'}
            <span className="ml-2 text-[11px] font-normal text-pop-dim">{acceptNote?.title}</span>
          </DialogTitle>
          <textarea
            autoFocus
            rows={4}
            value={acceptNoteText}
            onChange={(e) => setAcceptNoteText(e.target.value)}
            placeholder={acceptNote?.decision === 'fail'
              ? '实际现象 / 期望结果 —— 会进退回反馈，并重开对应票'
              : '再豁免一次需要新原因 —— 下轮仍会问'}
            className="mt-3 w-full resize-y rounded-lg border border-pop-bd bg-pop-paper px-3 py-2 font-mono text-[11.5px] text-pop-ink outline-none focus:border-pop-pink/60"
            data-testid="acceptance-note-input"
          />
          <div className="mt-4 flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={acceptNoteBusy} onClick={() => setAcceptNote(null)}>取消</Button>
            <Button
              size="sm"
              variant="pop"
              disabled={!acceptNoteText.trim() || acceptNoteBusy}
              onClick={() => void confirmAcceptNote()}
              data-testid="acceptance-note-confirm"
            >
              {acceptNoteBusy ? '记录中…' : acceptNote?.decision === 'fail' ? '确认不通过' : '确认跳过'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <TriggerDialog
        open={!!scheduleTaskId}
        onOpenChange={(open) => {
          if (!open) {
            setScheduleTaskId(null)
            pendingScheduleDecisionRef.current = null // 关掉对话框 = 没做决定
          }
        }}
        task={
          (activeTask && activeTask.id === scheduleTaskId
            ? activeTask
            : chatTasks.find((task) => task.id === scheduleTaskId)) ?? null
        }
        onTriggered={() => {
          const pending = pendingScheduleDecisionRef.current
          pendingScheduleDecisionRef.current = null
          if (pending) {
            void recordDecision(pending.messageId, 'schedule', { label: pending.label })
          }
          setScheduleTaskId(null)
          void refreshChatTasks()
          void refreshSessions()
        }}
      />

      {workflowWindow && (
        <WorkflowWindow
          workspaceId={workflowWindow.workspaceId}
          executionId={workflowWindow.executionId}
          title={workflowWindow.title}
          onClose={() => setWorkflowWindow(null)}
        />
      )}
    </div>
  )
}

function SwapGlyph() {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 5h9l-2.2-2.2" />
      <path d="M13 11H4l2.2 2.2" />
    </svg>
  )
}
