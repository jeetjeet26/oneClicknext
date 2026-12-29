import { describe, expect, it, vi } from 'vitest'
vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: vi.fn() }))
import { buildBiReport, type BiFact, type BiSource } from '@/utils/analytics/report-data'
import { buildPortalTrend, buildSavedClientReport, isWebsiteAnalyticsChannel } from './server'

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
