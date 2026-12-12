import { describe, expect, it } from 'vitest'
import { completedPeriod } from '@/utils/analytics/reporting-period'
import { costPerLead, portfolioDate, rankTasks, recentPortfolio, summarizeAds, tasksFor, type CommunityRow } from './attention'

const period = completedPeriod(30, new Date('2026-12-11T18:00:00Z'))
const base: CommunityRow = {
  id: 'one',
  name: 'Community',
  city: null,
  goal: 'for_sale',
  spend: 910,
  leads: 0,
  previousLeads: 8,
  coverage: 'partial',
  sources: [],
  newLeads: { count: 0, oldest: null },
  replies: { count: 0, oldest: null },
  aiReplies: null,
  aiTokens: null,
}
const fact = {
  date: '2026-12-10',
  channel_id: 'google',
  source_account_id: '123',
  currency_code: 'USD',
  spend: 80,
}
describe('returning to portfolio tasks', () => {
  const checkedAt = '2026-12-11T18:00:00Z'
  const snapshot = { period, checkedAt, communities: [base], costPerMillionTokens: null }
  it('only reuses a recent view for the same community list and reporting window', () => {
    const now = new Date('2026-12-11T18:01:00Z')
    expect(recentPortfolio(snapshot, [base], now)).toBe(snapshot)
    expect(recentPortfolio(snapshot, [{id:'other'}], now)).toBeNull()
    expect(recentPortfolio(snapshot, [base, {id:'other'}], now)).toBeNull()
    expect(recentPortfolio(snapshot, [], now)).toBeNull()
    expect(recentPortfolio({...snapshot, period: {...period, end:'2026-12-09'}}, [base], now)).toBeNull()
  })
  it('rejects expired, future or unverified data', () => {
    expect(recentPortfolio(snapshot, [base], new Date('2026-12-11T18:02:00Z'))).toBeNull()
    expect(recentPortfolio(snapshot, [base], new Date('2026-12-11T17:59:00Z'))).toBeNull()
    expect(recentPortfolio({...snapshot, checkedAt: 'invalid'}, [base], new Date(checkedAt))).toBeNull()
  })
  it('distinguishes prior years and handles offsets at midnight in UTC', () => {
    expect(portfolioDate('2025-12-10T04:19:00Z')).toBe('Dec 10, 2025')
    expect(portfolioDate('2025-12-31T20:00:00-08:00')).toBe('Jan 1, 2026')
    expect(portfolioDate('bad')).toBe('Date unavailable')
  })
})
const link = {
  platform: 'meta_ads',
  account_id: '987',
  last_error: null,
  last_synced_at: null,
  error_count: 0,
  is_active: true,
}
describe('portfolio decisions', () => {
  it('keeps provider gaps separate and distinguishes missing dates from failure', () => {
    const result = summarizeAds([fact, { ...fact, date: '2026-12-09' }], [link], 2)
    expect(result.coverage).toBe('partial')
    expect(result.sources.map((s) => s.days).sort()).toEqual([0, 2])
    expect(summarizeAds([fact], [{ ...link, is_active: false }], 1).coverage).toBe('observed')
    const rejected = summarizeAds([], [{ ...link, last_error: 'private provider detail' }])
    expect(rejected.coverage).toBe('failed')
    expect(JSON.stringify(rejected)).not.toContain('private provider detail')
    expect(JSON.stringify(rejected)).not.toContain('987')
  })
  it('withholds mixed currencies, incomplete costs, and unavailable reads', () => {
    expect(summarizeAds([fact, { ...fact, currency_code: 'CAD' }], [])).toMatchObject({
      coverage: 'currency',
      spend: null,
    })
    expect(summarizeAds(null, [])).toMatchObject({ coverage: 'unavailable', spend: null })
    expect(summarizeAds([{ ...fact, channel_id: 'ga4' }], [])).toMatchObject({ coverage: 'missing', spend: null })
    expect(costPerLead({ ...base, leads: 5 })).toBeNull()
    expect(costPerLead({ ...base, leads: 5, coverage: 'observed' })).toBe(182)
  })
  it('does not recommend changing spend or duplicate a tracking check as a decline', () => {
    expect(tasksFor(base, period)).toHaveLength(1)
    expect(tasksFor(base, period)[0]).toMatchObject({
      kind: 'tracking',
      href: '/dashboard/pipelines?propertyId=one#connections',
    })
    expect(tasksFor(base, period)[0].detail).toContain('closings')
    expect(tasksFor({ ...base, goal: 'rental' }, period)[0].detail).toContain('leases')
    expect(tasksFor({ ...base, leads: null }, period)[0].kind).toBe('data')
  })
  it('orders live follow-up before analysis and preserves dates and community on drilldown', () => {
    const tasks = rankTasks(
      [
        base,
        {
          ...base,
          id: 'two',
          leads: 6,
          newLeads: { count: 3, oldest: null },
          replies: { count: 1, oldest: null },
        },
      ],
      period,
    )
    expect(tasks.map((t) => t.kind)).toEqual(['inquiry', 'tracking', 'reply', 'decline'])
    expect(tasks[3].href).toContain('propertyId=two&start=2026-11-11&end=2026-12-10')
  })
})
it('matches provider display formats without folding two accounts together', () => {
  const result = summarizeAds(
    [{ ...fact, channel_id: 'meta', source_account_id: '987' }],
    [{ ...link, account_id:'act_987' }],
    1,
  )
  expect(result.sources).toHaveLength(1)
  expect(result.sources[0]).toMatchObject({linked: true, days:1})
  expect(result.coverage).toBe('observed')
})
