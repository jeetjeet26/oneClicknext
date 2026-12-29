import { describe, expect, it } from 'vitest'
import { evaluateInventoryFreshness, formatFreshnessPromptGuidance, undatedStaleFreshness, FRESH_MAX_AGE_MS, AGING_MAX_AGE_MS } from './freshness'

const now = '2026-12-28T18:00:00.000Z'
const ago = (ms: number) => new Date(Date.parse(now) - ms).toISOString()

describe('evaluateInventoryFreshness', () => {
  it('treats updates within 24 hours as fresh', () => {
    const result = evaluateInventoryFreshness({ sourceUpdatedAt: ago(FRESH_MAX_AGE_MS), now })
    expect(result.tier).toBe('fresh')
    expect(result.isExpiredSpecial).toBe(false)
    expect(result.asOfIso).toBe(ago(FRESH_MAX_AGE_MS))
    // Exactly 24 hours old is still fresh, but it is yesterday's calendar date.
    expect(result.voiceRule).toContain('"as of December 27, 2026"')
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: ago(60 * 60 * 1000), now }).voiceRule).toContain('"as of today"')
  })

  it('discloses the date for aging inventory', () => {
    const result = evaluateInventoryFreshness({ sourceUpdatedAt: ago(FRESH_MAX_AGE_MS + 1), now })
    expect(result.tier).toBe('aging')
    expect(result.asOfLabel).toBe('December 27, 2026')
    expect(result.chatRule).toContain('"as of December 27, 2026"')
    expect(result.voiceRule).toContain('text the live availability link')
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: ago(AGING_MAX_AGE_MS), now }).tier).toBe('aging')
  })

  it('withholds unprompted figures once inventory is older than 7 days', () => {
    const result = evaluateInventoryFreshness({ sourceUpdatedAt: ago(AGING_MAX_AGE_MS + 1), now })
    expect(result.tier).toBe('stale')
    expect(result.asOfLabel).toBe('December 21, 2026')
    expect(result.chatRule).toContain('Never volunteer')
    expect(result.chatRule).toContain('last published as of December 21, 2026')
    expect(result.voiceRule).toContain('warm handoff')
  })

  it.each([null, undefined, '', 'not-a-date', '2026-12-29T00:00:00.000Z', '2026-02-30', '2026-02-30T12:00:00Z', '2026-13-01', '2026-12-27T24:00:00Z', '2026-12-27T10:60:00Z', 'December 27, 2026', '2026-12-27T10:00:00+25:00'])('treats a missing, invalid or future update date as stale: %s', sourceUpdatedAt => {
    const result = evaluateInventoryFreshness({ sourceUpdatedAt, now })
    expect(result.tier).toBe('stale')
    expect(result.asOfIso).toBeNull()
    expect(result.asOfLabel).toBeNull()
    expect(result.chatRule).toContain('no reliable date')
  })

  it('marks a special expired when its end date has passed, even if freshly published', () => {
    const result = evaluateInventoryFreshness({ sourceUpdatedAt: ago(1000), expiresAt: now, now })
    expect(result.tier).toBe('expired')
    expect(result.isExpiredSpecial).toBe(true)
    expect(result.expiresAtIso).toBe(now)
    expect(result.asOfIso).toBe(ago(1000))
    expect(result.chatRule).toContain('Never present it as current')
  })

  it('ignores a future or invalid expiry date', () => {
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: ago(1000), expiresAt: '2027-01-15T00:00:00.000Z', now }))
      .toMatchObject({ tier: 'fresh', isExpiredSpecial: false, expiresAtIso: '2027-01-15T00:00:00.000Z' })
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: ago(1000), expiresAt: 'soon', now }))
      .toMatchObject({ tier: 'fresh', isExpiredSpecial: false, expiresAtIso: null })
  })

  it('accepts Date and epoch inputs and does not mutate them', () => {
    const updated = new Date(ago(3 * FRESH_MAX_AGE_MS))
    const before = updated.getTime()
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: updated, now: Date.parse(now) }).tier).toBe('aging')
    expect(updated.getTime()).toBe(before)
  })

  it('labels dates in the requested time zone', () => {
    const result = evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-26T03:00:00.000Z', now, timeZone: 'America/Los_Angeles' })
    expect(result.asOfLabel).toBe('December 25, 2026')
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-26T03:00:00.000Z', now, timeZone: 'Not/AZone' }).asOfLabel).toBe('December 26, 2026')
  })
})

describe('strict UTC date parsing', () => {
  it('rejects an impossible calendar date instead of rolling it over', () => {
    const feb30 = evaluateInventoryFreshness({ sourceUpdatedAt: '2026-02-30', now: '2026-03-02T12:00:00Z' })
    expect(feb30).toMatchObject({ tier: 'stale', asOfIso: null, asOfLabel: null })
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: '2026-03-02T00:00:00Z', expiresAt: '2026-02-30', now: '2026-03-02T12:00:00Z' }))
      .toMatchObject({ tier: 'fresh', isExpiredSpecial: false, expiresAtIso: null })
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: '2028-02-29', now: '2028-03-01T00:00:00Z' }).asOfIso).toBe('2028-02-29T00:00:00.000Z')
  })

  it('reads a date-only update as midnight UTC and labels the literal calendar date in any time zone', () => {
    const result = evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-24', now, timeZone: 'America/Los_Angeles' })
    expect(result.asOfIso).toBe('2026-12-24T00:00:00.000Z')
    expect(result.asOfLabel).toBe('December 24, 2026')
    expect(result.tier).toBe('aging')
  })

  it('treats a date-only expiry as running through the end of that UTC day', () => {
    const base = { sourceUpdatedAt: '2026-12-28T01:00:00Z', expiresAt: '2026-12-28' }
    expect(evaluateInventoryFreshness({ ...base, now: '2026-12-28T23:59:59.998Z' }))
      .toMatchObject({ isExpiredSpecial: false, expiresAtIso: '2026-12-28T23:59:59.999Z' })
    expect(evaluateInventoryFreshness({ ...base, now: '2026-12-29T00:00:00.000Z' })).toMatchObject({ tier: 'expired', isExpiredSpecial: true })
    expect(evaluateInventoryFreshness({ ...base, now: '2026-12-29T00:00:00Z', timeZone: 'Pacific/Kiritimati' }).chatRule).toContain('ended on December 28, 2026')
  })

  it('reads an offset-less date-time as UTC and honours explicit offsets', () => {
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-28T10:00:00', now }).asOfIso).toBe('2026-12-28T10:00:00.000Z')
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-28 10:00:00+00', now }).asOfIso).toBe('2026-12-28T10:00:00.000Z')
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-28T02:00:00-08:00', now }).asOfIso).toBe('2026-12-28T10:00:00.000Z')
    expect(evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-28T10:00:00.123456+0000', now }).asOfIso).toBe('2026-12-28T10:00:00.123Z')
  })
})

describe('fresh voice rule calendar day', () => {
  it('says "as of today" only when the update is on the current calendar day in the time zone', () => {
    // 23 hours old: 19:00Z on Dec 27 is yesterday in UTC.
    const crossMidnight = evaluateInventoryFreshness({ sourceUpdatedAt: ago(23 * 60 * 60 * 1000), now })
    expect(crossMidnight.tier).toBe('fresh')
    expect(crossMidnight.voiceRule).not.toContain('as of today')
    expect(crossMidnight.voiceRule).toContain('"as of December 27, 2026"')

    // Same instants in Los Angeles: 11:00 Dec 27 and 10:00 Dec 28 local, still different days.
    const la = evaluateInventoryFreshness({ sourceUpdatedAt: ago(23 * 60 * 60 * 1000), now, timeZone: 'America/Los_Angeles' })
    expect(la.voiceRule).toContain('"as of December 27, 2026"')

    // 10 hours old in Los Angeles: 00:00 local on Dec 28, same local day as now.
    const sameDay = evaluateInventoryFreshness({ sourceUpdatedAt: '2026-12-28T08:00:00Z', now, timeZone: 'America/Los_Angeles' })
    expect(sameDay.voiceRule).toContain('"as of today"')

    // 2 hours old in UTC but across local midnight in Tokyo (Dec 29 01:00 vs Dec 29 03:00): same day.
    const tokyo = evaluateInventoryFreshness({ sourceUpdatedAt: ago(2 * 60 * 60 * 1000), now, timeZone: 'Asia/Tokyo' })
    expect(tokyo.voiceRule).toContain('"as of today"')
    // 4 hours old: Dec 28 23:00 vs Dec 29 03:00 in Tokyo, different days.
    const tokyoYesterday = evaluateInventoryFreshness({ sourceUpdatedAt: ago(4 * 60 * 60 * 1000), now, timeZone: 'Asia/Tokyo' })
    expect(tokyoYesterday.voiceRule).toContain('"as of December 28, 2026"')
  })
})

describe('formatFreshnessPromptGuidance', () => {
  it('describes all four tiers without a snapshot', () => {
    const guidance = formatFreshnessPromptGuidance()
    for (const tier of ['Fresh', 'Aging', 'Stale', 'Expired']) expect(guidance).toContain(`- ${tier} (`)
    expect(guidance).toContain('Never claim a published price')
    expect(guidance).not.toContain('Current inventory snapshot')
  })

  it('adds the chat or voice rule for a snapshot', () => {
    const evaluation = evaluateInventoryFreshness({ sourceUpdatedAt: ago(2 * FRESH_MAX_AGE_MS), now })
    expect(formatFreshnessPromptGuidance(evaluation)).toContain(`Current inventory snapshot is aging (as of December 26, 2026): ${evaluation.chatRule}`)
    expect(formatFreshnessPromptGuidance(evaluation, { channel: 'voice' })).toContain(evaluation.voiceRule)
    expect(formatFreshnessPromptGuidance(evaluation)).not.toContain('Published specials:')
  })

  it('appends a separate offer rule when present', () => {
    const evaluation = { ...evaluateInventoryFreshness({ sourceUpdatedAt: ago(1000), now }), isExpiredSpecial: true, offerRule: 'This published special ended on December 20, 2026.' }
    const guidance = formatFreshnessPromptGuidance(evaluation)
    expect(guidance).toContain('Current inventory snapshot is fresh')
    expect(guidance).toContain('- Published specials: This published special ended on December 20, 2026.')
  })
})

describe('undatedStaleFreshness', () => {
  it('is a pure conservative stale result', () => {
    expect(undatedStaleFreshness()).toEqual(undatedStaleFreshness())
    expect(undatedStaleFreshness()).toMatchObject({ tier: 'stale', asOfIso: null, asOfLabel: null, expiresAtIso: null, isExpiredSpecial: false })
    expect(undatedStaleFreshness().chatRule).toContain('no reliable date')
  })
})
