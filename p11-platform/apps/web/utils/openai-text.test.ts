import { describe, expect, it } from 'vitest'
import { chatOptions, textModel } from './openai-text'

describe('OpenAI text routing', () => {
  it.each([undefined, '', 'gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini',
    'gpt-4o-2024-08-06', 'gpt-4o-2024-11-20', 'gpt-4o-mini-2024-07-18',
    'gpt-4.1-2025-04-14', ' gpt-4.1-mini-2025-04-14 '])('selects Luna for %s', name => {
    expect(textModel(name)).toBe('gpt-6-luna')
  })
  it('respects gateway names, unrelated models, and configured defaults', () => {
    expect(textModel('openai/gpt-4o-mini')).toBe('openai/gpt-6-luna')
    expect(textModel(undefined, 'gpt-5.6-sol')).toBe('gpt-5.6-sol')
    for (const name of ['gpt-4o-mini-transcribe', 'gpt-4.1-nano', 'gpt-6.3-astra', 'gpt-5.4', 'other/gpt-4o']) {
      expect(textModel(name)).toBe(name)
    }
  })
  it('keeps output limits and sampling compatible with the selected chat endpoint', () => {
    for (const model of ['gpt-6-luna', 'openai/gpt-6-luna']) {
      expect(chatOptions(model, 150, 0)).toEqual({ max_completion_tokens: 150, reasoning_effort: 'none', temperature: 0 })
    }
    expect(chatOptions('gpt-5.4', 400, 0.3)).toEqual({ max_completion_tokens: 400 })
    expect(chatOptions('other/alternative', 400, 0.3)).toEqual({ max_tokens: 400, temperature: 0.3 })
  })
})
