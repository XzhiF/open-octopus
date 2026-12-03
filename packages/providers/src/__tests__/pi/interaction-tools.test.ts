import { describe, it, expect, vi } from 'vitest'
import { createInteractionTools } from '../../pi/interaction-tools'

// Claude ships AskUserQuestion / complete_interaction; Pi does not. These tools
// give a provider=pi session the same behaviour: emit the interaction chunk and
// terminate the turn (so the model cannot hallucinate an answer).

const questions = [
  {
    question: 'Which engine?',
    header: 'Engine',
    multiSelect: false,
    options: [
      { label: 'Claude', description: 'Anthropic SDK' },
      { label: 'Pi', description: 'Pi SDK' },
    ],
  },
]

describe('createInteractionTools', () => {
  it('exposes AskUserQuestion + complete_interaction', () => {
    const [ask, complete] = createInteractionTools(vi.fn(), vi.fn())
    expect(ask.name).toBe('AskUserQuestion')
    expect(complete.name).toBe('complete_interaction')
  })

  it('AskUserQuestion emits the payload and terminates the turn', async () => {
    const onAsk = vi.fn()
    const [ask] = createInteractionTools(onAsk, vi.fn())

    const res = await ask.execute('call-1', { questions })

    expect(onAsk).toHaveBeenCalledTimes(1)
    expect(onAsk).toHaveBeenCalledWith('call-1', { questions })
    expect(res.terminate).toBe(true)
    expect(res.content[0].type).toBe('text')
    expect(res.content[0].text).toContain('STOP')
  })

  it('AskUserQuestion defaults to an empty question list', async () => {
    const onAsk = vi.fn()
    const [ask] = createInteractionTools(onAsk, vi.fn())
    await ask.execute('call-2', {})
    expect(onAsk).toHaveBeenCalledWith('call-2', { questions: [] })
  })

  it('complete_interaction forwards summary + vars_update and terminates', async () => {
    const onComplete = vi.fn()
    const [, complete] = createInteractionTools(vi.fn(), onComplete)

    const res = await complete.execute('call-3', {
      summary: 'done',
      vars_update: { answer: 42 },
    })

    expect(onComplete).toHaveBeenCalledWith('call-3', {
      summary: 'done',
      vars_update: { answer: 42 },
    })
    expect(res.terminate).toBe(true)
  })

  it('complete_interaction omits vars_update when absent', async () => {
    const onComplete = vi.fn()
    const [, complete] = createInteractionTools(vi.fn(), onComplete)
    await complete.execute('call-4', { summary: 'ok' })
    expect(onComplete).toHaveBeenCalledWith('call-4', { summary: 'ok' })
  })

  it('declares JSON-Schema parameters the agent loop can validate', () => {
    const [ask, complete] = createInteractionTools(vi.fn(), vi.fn())
    expect(ask.parameters).toMatchObject({
      type: 'object',
      properties: { questions: { type: 'array' } },
      required: ['questions'],
    })
    expect(complete.parameters).toMatchObject({
      type: 'object',
      properties: { summary: { type: 'string' } },
      required: ['summary'],
    })
  })
})
