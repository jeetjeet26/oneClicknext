import { describe, expect, it, vi } from 'vitest'
vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: vi.fn() }))
import { buildBiReport, type BiFact, type BiSource } from '@/utils/analytics/report-data'
import { aggregateIlsPackages, buildPortalTrend, buildSavedClientReport, isWebsiteAnalyticsChannel, readIlsPackages, sumAttributedSources } from './server'
import type { Funnel } from '@/utils/delivery/contracts'

const fact = (o: Partial<BiFact> = {}): BiFact => ({ id: crypto.randomUUID(), date: '2026-08-03', channel_id: 'google_ads', source_account_id: '1111111111', currency_code: 'USD', campaign_id: 'c', campaign_name: 'Campaign', impressions: 100, clicks: 10, spend: 10, conversions: 0, ...o })
const ga4 = (o: Partial<BiFact> = {}) => fact({ channel_id: 'ga4', source_account_id: 'properties/1', currency_code: null, spend: 0, clicks: 4, impressions: 250, ...o })
const source = (rows: BiFact[]): BiSource => ({ version: 'bi-v1', propertyId: '33333333-3333-3333-3333-333333333333', propertyName: 'Test', filters: { startDate: '2026-08-03', endDate: '2026-08-05', compare: false, channel: null, account: null }, currentRows: rows, previousRows: [], previousPeriod: null })
const trend = (rows: BiFact[]) => buildPortalTrend(buildBiReport(source(rows)))

describe('client portal trend separation', () => {
  it('recognizes website analytics channel variants', () => {
    for (const c of ['ga4', 'GA4', 'google_analytics', 'Google Analytics', 'google-analytics-4', 'googleanalytics']) expect(isWebsiteAnalyticsChannel(c)).toBe(true)
    for (const c of ['google_ads', 'google', 'meta', 'zillow', null]) expect(isWebsiteAnalyticsChannel(c)).toBe(false)
  })

  it('reports ads-only days without website sessions', () => {
    expect(trend([fact(), fact({ channel_id: 'meta', spend: 5.5, clicks: 2, impressions: 40 })])).toEqual([{
      date: '2026-08-03', impressions: 140, clicks: 12, spend: 15.5,
      adSpend: 15.5, adClicks: 12, adImpressions: 140, websiteSessions: 0, hasAds: true, hasWebsite: false,
    }])
  })

  it('reports GA4-only days as sessions with unknown ad spend', () => {
    expect(trend([ga4()])).toEqual([{
      date: '2026-08-03', impressions: 250, clicks: 4, spend: 0,
      adSpend: null, adClicks: 0, adImpressions: 0, websiteSessions: 250, hasAds: false, hasWebsite: true,
    }])
  })

  it('separates ads and GA4 on mixed days while keeping legacy totals', () => {
    const [day] = trend([fact({ spend: 12.34 }), ga4()])
    expect(day).toMatchObject({ impressions: 350, clicks: 14, spend: 12.34, adSpend: 12.34, adClicks: 10, adImpressions: 100, websiteSessions: 250, hasAds: true, hasWebsite: true })
    // Legacy spend keeps its existing currency rule (only the canonical ga4 id is exempt),
    // but a raw website-analytics label never blocks ad spend.
    const [raw] = trend([fact({ spend: 12.34 }), ga4({ channel_id: 'Google Analytics' })])
    expect(raw).toMatchObject({ spend: null, adSpend: 12.34, websiteSessions: 250, hasWebsite: true })
  })

  it('withholds ad spend when an ad channel currency is not confirmed', () => {
    const [day] = trend([fact(), fact({ channel_id: 'meta_ads', currency_code: 'EUR', spend: 3 }), ga4()])
    expect(day).toMatchObject({ spend: null, adSpend: null, adClicks: 20, adImpressions: 200, websiteSessions: 250 })
  })

  it('omits missing dates rather than inventing zero days', () => {
    const days = trend([fact({ date: '2026-08-03' }), ga4({ date: '2026-08-05' })])
    expect(days.map(d => d.date)).toEqual(['2026-08-03', '2026-08-05'])
  })

  it('sums ad spend with exact cent precision', () => {
    const [day] = trend([fact({ spend: 0.1 }), fact({ channel_id: 'meta_ads', spend: 0.2 })])
    expect(day.adSpend).toBe(0.3)
    expect(day.spend).toBe(0.3)
  })
})

describe('saved client reports', () => {
  it('includes per-channel totals', () => {
    const report = buildSavedClientReport({ id: 'r1', label: 'August', property_name: 'Test', published_at: '2026-09-01T00:00:00Z', source: source([fact(), fact({ channel_id: 'meta', spend: 4 }), ga4()]), summary: 's', next_steps: 'n', evidence: {} as never }, 'rental')
    expect(report).toMatchObject({ id: 'r1', name: 'August', outcomeScope: 'rental', start: '2026-08-03', end: '2026-08-05' })
    expect(report.channels?.map(c => [c.channel, c.spend, c.impressions])).toEqual([['ga4', 0, 250], ['google_ads', 10, 100], ['meta_ads', 4, 100]])
  })
})

const funnel = (attributedSources?: Funnel['attributedSources']): Funnel => ({
  definition: 'inquiry-cohort-v2', start: '2026-12-01', end: '2026-12-31', inquiries: 0, booked: 0, attended: 0,
  applications: 0, leases: 0, sources: [], reportedRecords: 0, lastOutcomeUpdate: null, limitations: '',
  ...(attributedSources ? { attributedSources } : {}),
})
const attr = (source: string, attributed: boolean, n: number, extra: Partial<NonNullable<Funnel['attributedSources']>[number]> = {}) =>
  ({ source, attributed, inquiries: n, booked: n, attended: n, applications: n, leases: n, contracts: n, closings: n, ...extra })

describe('sumAttributedSources', () => {
  it('merges duplicate sources across communities and sorts attributed first', () => {
    expect(sumAttributedSources([
      funnel([attr('zillow', true, 2), attr('unattributed', false, 1)]),
      funnel([attr('google', true, 1), attr('zillow', true, 3), attr('unattributed', false, 4)]),
    ])).toEqual([attr('google', true, 1), attr('zillow', true, 5), attr('unattributed', false, 5)])
  })
  it('keeps an attributed source distinct from the unattributed bucket of the same name', () => {
    const rows = sumAttributedSources([funnel([attr('unattributed', true, 1), attr('unattributed', false, 2)])])
    expect(rows?.map(r => [r.attributed, r.inquiries])).toEqual([[true, 1], [false, 2]])
  })
  it('returns undefined when no funnel carries attribution (legacy snapshots)', () => {
    expect(sumAttributedSources([funnel(), funnel()])).toBeUndefined()
    expect(sumAttributedSources([])).toBeUndefined()
  })
  it('returns undefined for a mixed portfolio rather than partial attribution', () => {
    expect(sumAttributedSources([funnel([attr('zillow', true, 2)]), funnel()])).toBeUndefined()
  })
  it('treats an empty attribution list as complete zero attribution', () => {
    expect(sumAttributedSources([funnel([]), funnel([attr('zillow', true, 1)])])).toEqual([attr('zillow', true, 1)])
  })
  it('merges mixed-case attributed sources across communities', () => {
    expect(sumAttributedSources([
      funnel([attr('Google_Ads', true, 2)]),
      funnel([attr('google_ads', true, 3), attr(' GOOGLE_ADS ', true, 1)]),
    ])).toEqual([attr('google_ads', true, 6)])
  })
  it('folds a blank source into the unattributed bucket', () => {
    expect(sumAttributedSources([funnel([attr('  ', false, 1), attr('unattributed', false, 2)])])).toEqual([attr('unattributed', false, 3)])
  })
  it('omits contracts and closings once any contributing row lacks them', () => {
    const [row] = sumAttributedSources([
      funnel([attr('zillow', true, 1, { contracts: undefined, closings: undefined })]),
      funnel([attr('zillow', true, 1)]),
    ])!
    expect(row).toEqual({ source: 'zillow', attributed: true, inquiries: 2, booked: 2, attended: 2, applications: 2, leases: 2 })
  })
})

describe('aggregateIlsPackages', () => {
  const nov = { start: '2026-11-01', end: '2026-11-30' }
  const pkg = (source: string, label: string, monthly_spend: number | string | null, effective_start = '2026-11-01', effective_end: string | null = null) =>
    ({ source, label, monthly_spend, effective_start, effective_end })
  it('reports a full 30-day package at its monthly spend without proration', () => {
    expect(aggregateIlsPackages([pkg('zillow', 'Zillow Premium', 900)], nov))
      .toEqual([{ source: 'zillow', label: 'Zillow Premium', periodSpend: 900, monthlySpend: 900, prorated: false }])
  })
  it('prorates a one-day overlap by inclusive calendar days', () => {
    expect(aggregateIlsPackages([pkg('zillow', 'Z', 900, '2026-10-01', '2026-11-01')], nov))
      .toEqual([{ source: 'zillow', label: 'Z', periodSpend: 30, monthlySpend: 900, prorated: true }])
    expect(aggregateIlsPackages([pkg('zillow', 'Z', 900, '2026-11-30', null)], nov)[0].periodSpend).toBe(30)
  })
  it('sums consecutive 15-day replacement packages', () => {
    const [row] = aggregateIlsPackages([
      pkg('zillow', 'Zillow Basic', 900, '2026-06-01', '2026-11-15'),
      pkg('zillow', 'Zillow Premium', '1200.00', '2026-11-16', null),
    ], nov)
    expect(row).toEqual({ source: 'zillow', label: 'Zillow Premium', periodSpend: 1050, monthlySpend: 2100, prorated: true })
  })
  it('skips packages that do not overlap the period', () => {
    expect(aggregateIlsPackages([
      pkg('zillow', 'Old', 500, '2026-09-01', '2026-10-31'),
      pkg('zumper', 'Future', 500, '2026-12-01', null),
    ], nov)).toEqual([])
  })
  it('keeps spend unknown when any overlapping package has no spend', () => {
    expect(aggregateIlsPackages([pkg('zillow', 'Zillow', 500), pkg('zillow', 'Zillow add-on', null)], nov))
      .toEqual([{ source: 'zillow', label: 'Zillow', periodSpend: null, monthlySpend: null, prorated: false }])
    expect(aggregateIlsPackages([pkg('zumper', 'Z', null)], nov)[0]).toMatchObject({ periodSpend: null, monthlySpend: null })
  })
  it.each([['abc'], [''], ['-1'], [-5], [Number.POSITIVE_INFINITY], [Number.NaN]])('treats invalid spend %s as unknown, never $0', (value) => {
    expect(aggregateIlsPackages([pkg('zillow', 'Z', value as number | string)], nov)[0]).toMatchObject({ periodSpend: null, monthlySpend: null })
  })
  it('keeps a real zero spend', () => {
    expect(aggregateIlsPackages([pkg('zillow', 'Free', '0')], nov)[0]).toMatchObject({ periodSpend: 0, monthlySpend: 0 })
  })
  it('sums with exact cent precision', () => {
    expect(aggregateIlsPackages([pkg('zillow', 'A', 0.1), pkg('Zillow', 'B', '0.20')], nov)[0]).toMatchObject({ periodSpend: 0.3, monthlySpend: 0.3 })
  })
  it('prorates a 31-day period against a 30-day month equivalent', () => {
    expect(aggregateIlsPackages([pkg('zillow', 'Z', 900, '2026-12-01')], { start: '2026-12-01', end: '2026-12-31' })[0])
      .toMatchObject({ periodSpend: 930, monthlySpend: 900, prorated: true })
  })
  it('normalizes aliases, spacing and hyphens', () => {
    expect(aggregateIlsPackages([
      pkg(' Apartments.com ', 'Apartments.com Gold', 100),
      pkg('apartments_com', 'Other', 25.5),
      pkg('Realtor-com', 'Realtor', 1),
      pkg('apartment list', 'AL', 2),
    ], nov).map(r => [r.source, r.label, r.periodSpend])).toEqual([
      ['apartment_list', 'AL', 2],
      ['apartments_com', 'Apartments.com Gold', 125.5],
      ['realtor_com', 'Realtor', 1],
    ])
  })
  it('chooses labels and sorts deterministically regardless of row order', () => {
    const rows = [pkg('zumper', '  ', 1), pkg('zumper', 'Zumper Plus', 1), pkg('hotpads', 'HotPads', 1), pkg('hotpads', 'Alpha', 1)]
    expect(aggregateIlsPackages(rows, nov)).toEqual(aggregateIlsPackages([...rows].reverse(), nov))
    expect(aggregateIlsPackages(rows, nov).map(r => [r.source, r.label])).toEqual([['hotpads', 'Alpha'], ['zumper', 'Zumper Plus']])
  })
})

describe('readIlsPackages', () => {
  type Page = { data: unknown[] | null; error: unknown; count?: number | null }
  const chain = (pages: Page[]) => {
    const calls: unknown[][] = []
    let index = 0
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'lte', 'or', 'order']) q[m] = (...a: unknown[]) => { calls.push([m, ...a]); return q }
    q.range = (...a: unknown[]) => { calls.push(['range', ...a]); return Promise.resolve(pages[index++] ?? { data: null, error: { message: 'no page' } }) }
    return { db: { from: (t: string) => { calls.push(['from', t]); return q } }, calls }
  }
  const input = { orgId: 'org', propertyIds: ['p1'], start: '2026-11-01', end: '2026-11-30' }
  const rowAt = (i: number) => ({ id: `id-${String(i).padStart(5, '0')}`, source: 'zillow', label: 'Z', monthly_spend: 1, effective_start: '2026-11-01', effective_end: null })
  it('scopes the overlap query by organization, community and period with an exact count', async () => {
    const { db, calls } = chain([{ data: [rowAt(1)], error: null, count: 1 }])
    expect(await readIlsPackages(db, input)).toEqual([{ source: 'zillow', label: 'Z', periodSpend: 1, monthlySpend: 1, prorated: false }])
    expect(calls).toEqual([
      ['from', 'community_ils_packages'], ['select', 'id,source,label,monthly_spend,effective_start,effective_end', { count: 'exact' }], ['eq', 'org_id', 'org'],
      ['in', 'property_id', ['p1']], ['lte', 'effective_start', '2026-11-30'], ['or', 'effective_end.is.null,effective_end.gte.2026-11-01'],
      ['order', 'id', { ascending: true }], ['range', 0, 499],
    ])
  })
  it('reads every page past 500 rows', async () => {
    const all = Array.from({ length: 1203 }, (_, i) => rowAt(i))
    const { db, calls } = chain([
      { data: all.slice(0, 500), error: null, count: 1203 },
      { data: all.slice(500, 1000), error: null, count: 1203 },
      { data: all.slice(1000), error: null, count: 1203 },
    ])
    expect(await readIlsPackages(db, input)).toEqual([{ source: 'zillow', label: 'Z', periodSpend: 1203, monthlySpend: 1203, prorated: false }])
    expect(calls.filter(c => c[0] === 'range')).toEqual([['range', 0, 499], ['range', 500, 999], ['range', 1000, 1499]])
    expect(calls.filter(c => c[0] === 'select').map(c => c[2])).toEqual([{ count: 'exact' }, { count: 'exact' }, { count: 'exact' }])
  })
  it('returns an empty list only for a confirmed zero count', async () => {
    expect(await readIlsPackages(chain([{ data: [], error: null, count: 0 }]).db, input)).toEqual([])
  })
  describe('reports unavailable spend instead of a partial or empty list', () => {
    const spy = () => vi.spyOn(console, 'error').mockImplementation(() => {})
    it('on a read failure', async () => {
      const s = spy()
      expect(await readIlsPackages(chain([{ data: null, error: { message: 'missing' } }]).db, input)).toBeUndefined()
      s.mockRestore()
    })
    it('on a count mismatch (short read)', async () => {
      const s = spy()
      const all = Array.from({ length: 600 }, (_, i) => rowAt(i))
      expect(await readIlsPackages(chain([
        { data: all.slice(0, 500), error: null, count: 700 },
        { data: all.slice(500), error: null, count: 700 },
      ]).db, input)).toBeUndefined()
      s.mockRestore()
    })
    it('when rows exceed the count', async () => {
      const s = spy()
      expect(await readIlsPackages(chain([{ data: [rowAt(1), rowAt(2)], error: null, count: 1 }]).db, input)).toBeUndefined()
      s.mockRestore()
    })
    it('on a missing count', async () => {
      const s = spy()
      expect(await readIlsPackages(chain([{ data: [rowAt(1)], error: null, count: null }]).db, input)).toBeUndefined()
      s.mockRestore()
    })
    it('on duplicate ids across pages', async () => {
      const s = spy()
      const first = Array.from({ length: 500 }, (_, i) => rowAt(i))
      expect(await readIlsPackages(chain([
        { data: first, error: null, count: 501 },
        { data: [rowAt(0)], error: null, count: 501 },
      ]).db, input)).toBeUndefined()
      s.mockRestore()
    })
    it('when a package is inserted while paging (count grows from 1000 to 1001)', async () => {
      const s = spy()
      // Astra's case: 1,000 $1 rows; a $500 package lands on page 2 between reads.
      const all = Array.from({ length: 1000 }, (_, i) => rowAt(i))
      const inserted = { ...rowAt(500), id: 'id-00499z', monthly_spend: 500 }
      expect(await readIlsPackages(chain([
        { data: all.slice(0, 500), error: null, count: 1000 },
        { data: [inserted, ...all.slice(500, 999)], error: null, count: 1001 },
        { data: all.slice(999), error: null, count: 1001 },
      ]).db, input)).toBeUndefined()
      s.mockRestore()
    })
    it('when the count shrinks between pages', async () => {
      const s = spy()
      const all = Array.from({ length: 1000 }, (_, i) => rowAt(i))
      expect(await readIlsPackages(chain([
        { data: all.slice(0, 500), error: null, count: 1000 },
        { data: all.slice(500, 999), error: null, count: 999 },
      ]).db, input)).toBeUndefined()
      s.mockRestore()
    })
    it.each([['null', null], ['missing', undefined], ['negative', -1], ['non-finite', Number.POSITIVE_INFINITY], ['fractional', 1000.5]])(
      'when a later page count is %s', async (_, count) => {
        const s = spy()
        const all = Array.from({ length: 1000 }, (_, i) => rowAt(i))
        const second: Page = { data: all.slice(500), error: null }
        if (count !== undefined) second.count = count
        expect(await readIlsPackages(chain([{ data: all.slice(0, 500), error: null, count: 1000 }, second]).db, input)).toBeUndefined()
        s.mockRestore()
      })
    it('on a later page failure', async () => {
      const s = spy()
      const first = Array.from({ length: 500 }, (_, i) => rowAt(i))
      expect(await readIlsPackages(chain([{ data: first, error: null, count: 900 }, { data: null, error: { message: 'down' } }]).db, input)).toBeUndefined()
      s.mockRestore()
    })
  })
  it('skips the query when no community is selected', async () => {
    const { db, calls } = chain([])
    expect(await readIlsPackages(db, { ...input, propertyIds: [] })).toEqual([])
    expect(calls).toEqual([])
  })
})
