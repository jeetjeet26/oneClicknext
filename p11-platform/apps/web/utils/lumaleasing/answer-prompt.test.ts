import { describe, expect, it } from 'vitest'
import { getPropertyTypeConfig } from '@/utils/property-types'
import { evaluateInventoryFreshness } from '@/utils/real-estate/freshness'
import { FRESHNESS_SECTION_HEADING, lumaAnswerPrompt } from './answer-prompt'

const base = {
  config: { widget_name: 'Luma' },
  propertyName: 'Acacia',
  propertyTypeConfig: getPropertyTypeConfig('multifamily'),
  generatedContext: { contextMarkdown: 'Two-bedroom homes from $2,400 per month.' },
  leadId: null,
  wantsTour: false,
  sharedContactInfo: false,
}

describe('lumaAnswerPrompt freshness', () => {
  const supplied = () => evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-10T00:00:00.000Z', now: '2026-12-28T00:00:00.000Z' })

  it.each([
    ['omitted', base],
    ['undefined', { ...base, inventoryFreshness: undefined }],
    ['null', { ...base, inventoryFreshness: null }],
  ])('emits no freshness section when inventoryFreshness is %s (legacy prompt)', (_label, params) => {
    const prompt = lumaAnswerPrompt(params)
    expect(prompt).toContain('Answer questions based ONLY on the knowledge base above')
    expect(prompt).toContain('high-risk facts')
    expect(prompt).toContain('HOUSING QUESTIONS')
    expect(prompt).not.toContain(FRESHNESS_SECTION_HEADING)
    expect(prompt).not.toContain('FRESHNESS')
    for (const tier of ['Fresh (', 'Aging (', 'Stale (', 'Expired (']) expect(prompt).not.toContain(tier)
    expect(prompt).not.toContain('Current inventory snapshot')
    expect(prompt).not.toContain('carry no date of their own')
    // Legacy layout: guideline 9 is followed directly by the conditional tour/contact blocks.
    expect(prompt).toContain('Redirect them to property-related questions.\n\n\n\n\n\n\nLEAD CAPTURE:')
  })

  it('differs from the legacy prompt only by the inserted freshness section', () => {
    const legacy = lumaAnswerPrompt(base)
    const withFreshness = lumaAnswerPrompt({ ...base, inventoryFreshness: supplied() })
    const start = withFreshness.indexOf(FRESHNESS_SECTION_HEADING)
    expect(start).toBeGreaterThan(0)
    const end = withFreshness.indexOf('\n\n', withFreshness.indexOf('Current inventory snapshot', start)) + 2
    expect(withFreshness.slice(0, start) + withFreshness.slice(end)).toBe(legacy)
  })

  it('adds the four disclosure tiers and the active snapshot rule when inventoryFreshness is supplied', () => {
    const prompt = lumaAnswerPrompt({ ...base, inventoryFreshness: supplied() })
    expect(prompt).toContain(FRESHNESS_SECTION_HEADING)
    for (const tier of ['Fresh (', 'Aging (', 'Stale (', 'Expired (']) expect(prompt).toContain(tier)
    expect(prompt).toContain('freshness never permits stating a fact that is not in the knowledge base')
    expect(prompt).toContain('Never claim a published price')
    expect(prompt).toContain('Two-bedroom homes from $2,400 per month.')
    expect(prompt).toContain('Current inventory snapshot is stale (as of December 10, 2026)')
    expect(prompt).toContain('last published as of December 10, 2026')
    expect(prompt).toContain('carry no date of their own')
    expect(prompt.indexOf(FRESHNESS_SECTION_HEADING)).toBeGreaterThan(prompt.indexOf('RESPONSE GUIDELINES:'))
    expect(prompt.indexOf(FRESHNESS_SECTION_HEADING)).toBeLessThan(prompt.indexOf('LEAD CAPTURE:'))
  })

  it('flags an expired special', () => {
    const inventoryFreshness = evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-27T20:00:00.000Z', expiresAt: '2026-12-27T23:59:59.000Z', now: '2026-12-28T00:00:00.000Z' })
    expect(lumaAnswerPrompt({ ...base, inventoryFreshness })).toContain('Current inventory snapshot is expired')
  })
})
