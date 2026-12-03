/**
 * Pi interaction tools — parity for Claude's built-in `AskUserQuestion` and
 * `complete_interaction`.
 *
 * Claude's SDK ships both as interaction-session tools and lets the host
 * intercept them (deny + capture) so the turn ends and the UI shows a question
 * card. Pi has no such tools, so a `provider=pi` session had no way to ask a
 * question or finish an interaction node.
 *
 * Pi's agent loop honours `AgentToolResult.terminate`: after a tool batch whose
 * finalized results all set `terminate`, the loop stops without a follow-up
 * model turn (pi-agent-core `agent-loop.js` → `shouldTerminateToolBatch`). So
 * each tool here pushes an out-of-band chunk and returns `terminate: true` —
 * the model never gets a chance to hallucinate an answer, exactly like Claude's
 * deny path.
 */

/** Callbacks that surface the interaction chunks onto the provider's stream. */
export type EmitAskUserQuestion = (toolCallId: string, questions: unknown) => void
export type EmitCompleteInteraction = (
  toolCallId: string,
  payload: { summary: string; vars_update?: Record<string, unknown> },
) => void

const ASK_DENY_TEXT =
  'STOP. The question has been displayed to the user. The user has NOT answered yet. ' +
  'Do NOT output any text or guess any answer. Your turn is over — wait for the next user message.'

const COMPLETE_DENY_TEXT =
  'Interaction completion has been captured and forwarded to the workflow engine. ' +
  'The interaction is now complete. Do not output anything else.'

/** JSON Schema for Claude's AskUserQuestion input (`{ questions: [...] }`). */
const ASK_PARAMETERS = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      description: 'Questions to ask the user (1-4).',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The complete question to ask the user.' },
          header: { type: 'string', description: 'Very short label (max ~12 chars).' },
          multiSelect: { type: 'boolean', description: 'Allow more than one option to be selected.' },
          options: {
            type: 'array',
            description: 'Available choices (2-4). The user may also type a custom answer.',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string', description: 'Short option label (1-5 words).' },
                description: { type: 'string', description: 'Explain what this option means or implies.' },
              },
              required: ['label', 'description'],
            },
          },
        },
        required: ['question', 'header', 'multiSelect', 'options'],
      },
    },
  },
  required: ['questions'],
} as const

const COMPLETE_PARAMETERS = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Conclusion / summary of the interaction.' },
    vars_update: {
      type: 'object',
      description: 'Variables to merge into the workflow VarPool.',
      additionalProperties: true,
    },
  },
  required: ['summary'],
} as const

function createAskUserQuestionTool(onAsk: EmitAskUserQuestion): any {
  return {
    name: 'AskUserQuestion',
    label: 'AskUserQuestion',
    description:
      'Ask the user one or more structured questions when a decision or clarification is needed. ' +
      'The turn pauses until the user answers.',
    promptSnippet: 'Ask the user a structured question (pauses the turn until they answer).',
    promptGuidelines: [
      'Use AskUserQuestion when you need a decision or clarification from the user and the answer changes what you do next. Do not ask when a sensible default lets you proceed.',
      'Every question must have 2-4 options; the user may also type a custom answer.',
    ],
    parameters: ASK_PARAMETERS,
    execute: async (toolCallId: string, params: { questions?: unknown }) => {
      onAsk(toolCallId, { questions: params?.questions ?? [] })
      return {
        content: [{ type: 'text', text: ASK_DENY_TEXT }],
        details: {},
        terminate: true,
      }
    },
  }
}

function createCompleteInteractionTool(onComplete: EmitCompleteInteraction): any {
  return {
    name: 'complete_interaction',
    label: 'complete_interaction',
    description:
      'Mark the current interaction as complete and hand a summary back to the workflow engine. ' +
      'Call this once the interaction goal is reached.',
    promptSnippet: 'Finish the interaction and return a summary to the workflow engine.',
    parameters: COMPLETE_PARAMETERS,
    execute: async (
      toolCallId: string,
      params: { summary?: string; vars_update?: Record<string, unknown> },
    ) => {
      onComplete(toolCallId, {
        summary: params?.summary ?? '',
        ...(params?.vars_update ? { vars_update: params.vars_update } : {}),
      })
      return {
        content: [{ type: 'text', text: COMPLETE_DENY_TEXT }],
        details: {},
        terminate: true,
      }
    },
  }
}

/**
 * Build the interaction tools for a single turn. Register only when the caller
 * requested an interaction session — mirrors Claude's `interactionSession`
 * switch (which, there, intercepts the SDK's built-in tools).
 */
export function createInteractionTools(
  onAsk: EmitAskUserQuestion,
  onComplete: EmitCompleteInteraction,
): any[] {
  return [createAskUserQuestionTool(onAsk), createCompleteInteractionTool(onComplete)]
}
