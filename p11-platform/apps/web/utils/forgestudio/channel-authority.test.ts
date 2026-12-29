import { describe, expect, it } from 'vitest'
import {
  CHANNEL_AUTHORITY_CHANNELS,
  channelAuthorityInputSchema,
  resolveChannelAuthority,
  toDateKey,
  type ChannelAuthorityRecord,
} from './channel-authority'

const rec = (overrides: Partial<ChannelAuthorityRecord>): ChannelAuthorityRecord => ({
  channel: 'instagram',
  action: 'publish',
  authorityHolder: 'other_agency',
  p11Capability: 'suggest_only',
  effectiveStart: '2026-01-01',
  effectiveEnd: null,
  ...overrides,
})

describe('resolveChannelAuthority', () => {
  it('is default-on when no record exists', () => {
    expect(resolveChannelAuthority({ records: [], channel: 'facebook', action: 'publish', onDate: '2026-12-28' })).toEqual({
      holder: 'p11',
      capability: 'publish',
      canPublish: true,
      actionLabel: 'Publish',
      restricted: false,
    })
  })

  it('handles Alexan West End split authority per channel', () => {
    const records = [
      rec({ channel: 'instagram', authorityHolder: 'other_agency', p11Capability: 'suggest_only' }),
      rec({ channel: 'facebook', authorityHolder: 'client', p11Capability: 'view_only' }),
      rec({ channel: 'linkedin', authorityHolder: 'p11', p11Capability: 'publish' }),
    ]
    const at = (channel: string) => resolveChannelAuthority({ records, channel, action: 'publish', onDate: '2026-12-28' })
    expect(at('instagram')).toEqual({
      holder: 'other_agency',
      capability: 'suggest_only',
      canPublish: false,
      actionLabel: 'Send suggestion',
      restricted: true,
    })
    expect(at('facebook')).toEqual({
      holder: 'client',
      capability: 'view_only',
      canPublish: false,
      actionLabel: 'View only',
      restricted: true,
    })
    expect(at('linkedin')).toMatchObject({ holder: 'p11', canPublish: true, restricted: false })
    expect(at('tiktok')).toMatchObject({ holder: 'p11', canPublish: true, actionLabel: 'Publish' })
  })

  it('scopes records to the requested action', () => {
    const records = [rec({ action: 'review_reply', p11Capability: 'view_only' })]
    expect(resolveChannelAuthority({ records, channel: 'instagram', action: 'publish', onDate: '2026-06-01' }).canPublish).toBe(true)
    expect(resolveChannelAuthority({ records, channel: 'instagram', action: 'review_reply', onDate: '2026-06-01' }).restricted).toBe(true)
  })

  it('ignores expired and future records and treats both bounds as inclusive', () => {
    const records = [
      rec({ effectiveStart: '2025-01-01', effectiveEnd: '2025-12-31', p11Capability: 'view_only' }),
      rec({ effectiveStart: '2027-01-01', p11Capability: 'view_only' }),
    ]
    expect(resolveChannelAuthority({ records, channel: 'instagram', action: 'publish', onDate: '2026-12-28' }).canPublish).toBe(true)
    expect(resolveChannelAuthority({ records, channel: 'instagram', action: 'publish', onDate: '2025-12-31' }).canPublish).toBe(false)
    expect(resolveChannelAuthority({ records, channel: 'instagram', action: 'publish', onDate: '2027-01-01' }).canPublish).toBe(false)
    expect(resolveChannelAuthority({ records, channel: 'instagram', action: 'publish', onDate: new Date('2026-12-28T12:00:00Z') }).canPublish).toBe(true)
  })

  it('lets the most restrictive overlapping record win', () => {
    const records = [
      rec({ authorityHolder: 'p11', p11Capability: 'publish' }),
      rec({ authorityHolder: 'shared', p11Capability: 'suggest_only' }),
      rec({ authorityHolder: 'client', p11Capability: 'view_only', effectiveStart: '2026-06-01' }),
    ]
    expect(resolveChannelAuthority({ records, channel: 'instagram', action: 'publish', onDate: '2026-03-01' })).toMatchObject({
      holder: 'shared',
      capability: 'suggest_only',
    })
    expect(resolveChannelAuthority({ records, channel: 'instagram', action: 'publish', onDate: '2026-07-01' })).toMatchObject({
      holder: 'client',
      capability: 'view_only',
      actionLabel: 'View only',
    })
  })

  it("normalizes 'twitter' to 'x' on both the query and stored records", () => {
    const records = [rec({ channel: 'x', p11Capability: 'view_only' })]
    expect(resolveChannelAuthority({ records, channel: 'Twitter', action: 'publish', onDate: '2026-12-28' }).restricted).toBe(true)
    expect(
      resolveChannelAuthority({ records: [rec({ channel: 'twitter' })], channel: 'x', action: 'publish', onDate: '2026-12-28' }).capability,
    ).toBe('suggest_only')
  })
})

describe('destination time zone', () => {
  // A Dec 31 Los Angeles restriction ends before the UTC calendar does.
  const records = [rec({ effectiveStart: '2026-12-01', effectiveEnd: '2026-12-31', p11Capability: 'view_only' })]
  const at = (onDate: string | Date, timeZone?: string) =>
    resolveChannelAuthority({ records, channel: 'instagram', action: 'publish', onDate, timeZone })

  it('keeps literal calendar dates exact regardless of zone', () => {
    expect(toDateKey('2026-12-31', 'Pacific/Kiritimati')).toBe('2026-12-31')
    expect(at('2026-12-31', 'America/Los_Angeles').restricted).toBe(true)
    expect(at('2027-01-01', 'America/Los_Angeles').restricted).toBe(false)
  })

  it('derives the Los Angeles day for timestamps that are already Jan 1 in UTC', () => {
    expect(toDateKey('2026-12-31T23:30:00Z', 'America/Los_Angeles')).toBe('2026-12-31')
    expect(toDateKey('2027-01-01T02:00:00Z', 'America/Los_Angeles')).toBe('2026-12-31')
    expect(toDateKey(new Date('2027-01-01T02:00:00Z'), 'America/Los_Angeles')).toBe('2026-12-31')
    expect(at('2026-12-31T23:30:00Z', 'America/Los_Angeles').restricted).toBe(true)
    expect(at('2027-01-01T02:00:00Z', 'America/Los_Angeles').restricted).toBe(true)
    expect(at(new Date('2027-01-01T02:00:00Z'), 'America/Los_Angeles').restricted).toBe(true)
    // The same instant in UTC (the default) is already Jan 1 and outside the window.
    expect(at('2027-01-01T02:00:00Z').restricted).toBe(false)
    expect(at(new Date('2027-01-01T02:00:00Z'), 'UTC').restricted).toBe(false)
  })

  it('rejects invalid zones and timestamps clearly', () => {
    expect(() => toDateKey('2027-01-01T02:00:00Z', 'Mars/Olympus_Mons')).toThrow(RangeError)
    expect(() => toDateKey('not a date', 'UTC')).toThrow(RangeError)
  })
})

describe('channelAuthorityInputSchema', () => {
  const base = {
    propertyId: 'bebd2761-8fcc-4a26-80a1-4233e167938d',
    channel: 'twitter',
    action: 'publish',
    authorityHolder: 'other_agency',
    p11Capability: 'suggest_only',
    effectiveStart: '2026-12-01',
  }
  it('accepts a valid payload and normalizes the channel', () => {
    const parsed = channelAuthorityInputSchema.parse(base)
    expect(parsed.channel).toBe('x')
    expect(CHANNEL_AUTHORITY_CHANNELS).toContain(parsed.channel)
  })
  it('rejects inverted or invalid dates and unknown keys', () => {
    expect(channelAuthorityInputSchema.safeParse({ ...base, effectiveEnd: '2026-11-30' }).success).toBe(false)
    expect(channelAuthorityInputSchema.safeParse({ ...base, effectiveStart: '2026-02-30' }).success).toBe(false)
    expect(channelAuthorityInputSchema.safeParse({ ...base, orgId: base.propertyId }).success).toBe(false)
    expect(channelAuthorityInputSchema.safeParse({ ...base, channel: 'myspace' }).success).toBe(false)
  })
})
