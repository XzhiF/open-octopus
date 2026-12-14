export { ClaudeSDKProvider } from './claude/provider'
export {
  guardIdle,
  withSoftTimeout,
  IdleTimeoutError,
  IDLE_TIMEOUT_CODE,
  DEFAULT_FIRST_EVENT_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_BACKGROUND_WAIT_TIMEOUT_MS,
  DEFAULT_TOOL_WAIT_TIMEOUT_MS,
  TOOL_WAIT_MAX_MS,
  resolveToolWaitMs,
  ToolActivityTracker,
} from './idle-watchdog'
export type { GuardIdleOptions } from './idle-watchdog'
export { createSdkMcpServer } from './mcp-server'
export { tool, listSubagents, getSubagentMessages } from '@anthropic-ai/claude-agent-sdk'
export type { IAgentProvider, SendQueryOptions, MessageChunk, SystemPromptInput, SystemPromptPreset, ContextUsageData, GoalTerminalReason, ActiveGoalChunk, BackgroundTaskInfo, BackgroundTaskOutput, BackgroundTaskControl, BackgroundTaskEnded, SubagentEvent, SubagentLogBlock } from './types'
export { registerProvider, getProvider, getProviderAsync, listProviders, resetProviderInstances } from './registry'
export { LLMCallTracker } from './llm-call-tracker'
export type { LLMCallRecord } from './llm-call-tracker'
// 注意：TokenUsage / ModelUsage / TokenUsageDelta 一律从 @octopus/shared 导入（C1 口径统一），
// providers 包不再 re-export 任何 token 形状。

// Pi Provider
export { PiAgentProvider } from './pi/provider'
// Commands Pi answers itself (/clear, /compact) — hosts must not wrap them in
// transient reminders, or they reach the model as plain text.
export { parseLocalCommand, PI_LOCAL_COMMAND_NAMES } from './pi/local-commands'
export type { PiLocalCommand } from './pi/local-commands'
export { classifyProviderError, sanitizeErrorMessage } from './errors'
export { buildSessionEnv } from './pi/security'
export type { ProviderError } from './errors'
export type { OctopusAgentDef, ProviderPolicy } from './types'
export { testConnectivity } from './connectivity'
export type { ConnectivityResult } from './connectivity'

// 07 (SG11): prompt-enhancer — resurrected from dead code. Used by
// TaskAuthorSessionAugmenter (server) to format authoring_resources[]
// SKILL.md content into the task-author session's systemPrompt.append.
export { enhancePromptWithSkills } from './pi/prompt-enhancer'

// 对话 MoA（/moa）：并行拉起 2–5 个 Pi 专家会话，各自隔离目录写产物。
export { runMoa } from './pi/moa/runner'
export { createMoaIsolationGuard } from './pi/moa/isolation-guard'
export { scanArtifacts, sumUsage, slugifyModel } from './pi/moa/artifacts'
export type { ArtifactFile, UsageSum } from './pi/moa/artifacts'
export {
  buildExpertSystemPrompt,
  buildExpertUserPrompt,
  MISSING_ARTIFACT_RETRY_PROMPT,
  DEFAULT_ARTIFACT_CONTRACT,
} from './pi/moa/prompt'
export type {
  MoaRunOptions,
  MoaRunResult,
  MoaExpertSpec,
  MoaExpertResult,
  MoaExpertStatus,
  MoaExpertEvent,
  MoaRunnerDeps,
} from './pi/moa/runner'
export { effortToThinkingLevel } from './pi/effort'
// efforts → pi thinkingLevelMap 的收敛规则：给测试 / 诊断脚本 / 未来的模型自检用。
export { effortsToThinkingLevelMap } from './pi/pi-sdk-adapter'
