import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ClientReport, PortalData } from '@/utils/client-portal/contracts'
import type { Funnel } from '@/utils/delivery/contracts'
import { ChannelOverview, ExecutiveBriefing, ReportDialog, Trend, executiveBriefing, reportCsv } from './ClientPortal'

vi.mock('next/navigation', () => ({
  usePathname: () => '/client',
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/auth/actions', () => ({ signOut: async () => {} }))

const funnel: Funnel = {
  definition: 'inquiry-cohort-v2', start: '2026-11-28', end: '2026-12-27',
  inquiries: 24, booked: 9, attended: 5, applications: 0, leases: 0, contracts: 0, closings: 0,
  reportedRecords: 0, lastOutcomeUpdate: null, limitations: '', sources: [],
}
const google = { channel: 'google_ads', spend: 5200, impressions: 9000, clicks: 410, conversions: 12, ctr: 4.5 }
const coverage = (days = 30, channel = 'google_ads') => ({
  propertyId: 'a', propertyName: 'Harbor House', requestedDays: 30, observedDays: days, latestDate: '2026-12-27',
  records: days, sources: [{ channel, days, previousDays: 30, latestDate: '2026-12-27' }],
})
const portal = (change: Partial<PortalData> = {}): PortalData => ({
  outcomeScope: 'rental', chatbotProperties: [], name: 'Client', hasLumaLeasing: false,
  properties: [], selectedProperty: null, period: { start: '2026-11-28', end: '2026-12-27', days: 30 },
  inquiries: 24, tours: 9, marketing: google, hasMarketingData: true, incompleteMarketingRows: 0,
  channels: [google], trend: [], reports: [], nextReportOffset: null, updatedAt: '2026-12-28T00:00:00Z',
  funnel, previousFunnel: { ...funnel, inquiries: 20 }, comparison: null, coverage: [coverage()], goals: [],
  ...change,
})
const labels = (items: { label: string }[]) => items.map(item => item.label)

describe('executive briefing', () => {
  it('summarizes complete results and keeps tracked, reported and unconfirmed figures apart', () => {
    const result = executiveBriefing(portal())
    expect(result.inquiries).toBe('24 new inquiries were recorded, including 9 with a tour booked. That is up from 20 in the previous 30 days.')
    expect(result.marketing).toBe('Ad platforms reported 410 clicks and $5,200 in ad spend, with records on every date.')
    expect(result.confidence).toBe('Marketing data on every date')
    expect(labels(result.tracked)).toEqual(['New inquiries', 'Tours booked', 'Tours attended'])
    expect(labels(result.reported)).toEqual(['Ad spend', 'Ad clicks', 'Conversions'])
    expect(labels(result.unavailable)).toEqual(['Applications and leases'])
  })

  it('never prints a zero when nothing was recorded or connected', () => {
    const none = { spend: 0, impressions: 0, clicks: 0, conversions: 0, ctr: null }
    const data = portal({
      inquiries: 0, tours: 0, marketing: none, channels: [], hasMarketingData: false,
      funnel: { ...funnel, inquiries: 0, booked: 0, attended: 0 }, coverage: [{ ...coverage(0), sources: [] }],
    })
    const html = renderToStaticMarkup(createElement(ExecutiveBriefing, { data }))
    expect(html).toContain('Marketing data unavailable')
    expect(html).toContain('No new inquiries are recorded for these dates.')
    expect(html).not.toMatch(/>\$?0</)
  })

  it('discloses missing dates and withheld records as possible undercounts', () => {
    const result = executiveBriefing(portal({ coverage: [coverage(24)], incompleteMarketingRows: 3 }))
    expect(result.confidence).toBe('Partial marketing data')
    expect(result.marketing).toContain('actual totals may be higher')
    expect(result.unavailable).toContainEqual({ label: 'Missing dates', note: 'Google Ads has records for 24 of 30 dates.' })
    expect(labels(result.unavailable)).toContain('Incomplete marketing records')
  })

  it('names properties that have no marketing data', () => {
    const empty = { ...coverage(0), propertyId: 'b', propertyName: 'Juniper Place', sources: [] }
    expect(executiveBriefing(portal({ coverage: [coverage(), empty] })).unavailable)
      .toContainEqual({ label: 'Properties without marketing data', note: 'Juniper Place' })
  })

  it('does not present analytics-only data as ad clicks or zero ad spend', () => {
    const ga4 = { channel: 'ga4', spend: 0, impressions: 900, clicks: 300, conversions: 4, ctr: null }
    const result = executiveBriefing(portal({ marketing: ga4, channels: [ga4], coverage: [coverage(30, 'ga4')] }))
    expect(result.marketing).toBe('No ad platform results are available for these dates.')
    // Sessions are stored as impressions. The 300 stored as clicks are visitors, not sessions.
    expect(result.reported).toEqual([
      { label: 'Website sessions', value: '900', note: 'From Google Analytics, separate from ad clicks' },
    ])
    expect(labels(result.unavailable)).toContain('Ad spend and clicks')
    const both = executiveBriefing(portal({ marketing: { ...google, clicks: 710 }, channels: [google, ga4] }))
    expect(both.marketing).toContain('410 clicks')
    expect(both.reported).toContainEqual({ label: 'Ad clicks', value: '410', note: 'From ad platforms' })
  })

  it('treats zero spend as unconfirmed only while records are missing', () => {
    const free = { ...google, spend: 0 }
    const partial = executiveBriefing(portal({ marketing: free, channels: [free], coverage: [coverage(24)] }))
    expect(labels(partial.reported)).not.toContain('Ad spend')
    expect(labels(partial.unavailable)).toContain('Ad spend')
    expect(executiveBriefing(portal({ marketing: free, channels: [free] })).reported)
      .toContainEqual({ label: 'Ad spend', value: '$0', note: 'From ad platforms' })
  })

  it('withholds spend when the currency is unknown', () => {
    const unknown = { ...google, spend: null }
    const result = executiveBriefing(portal({ marketing: unknown, channels: [unknown] }))
    expect(result.marketing).not.toContain('$')
    expect(result.unavailable).toContainEqual({ label: 'Ad spend', note: 'The currency is not confirmed for every account.' })
  })

  it('uses for-sale outcomes for new-home communities', () => {
    const result = executiveBriefing(portal({ outcomeScope: 'for_sale', funnel: { ...funnel, contracts: 2 } }))
    expect(result.inquiries).toContain('with an appointment booked')
    expect(result.reported).toContainEqual({ label: 'Contracts', value: '2', note: 'From these inquiries, as reported' })
    expect(labels(result.unavailable)).toContain('Closed sales')
    expect(JSON.stringify(result)).not.toContain('Leases')
  })
})

describe('website sessions and ad results', () => {
  const ga4 = { channel: 'ga4', spend: 0, impressions: 900, clicks: 300, conversions: 4, ctr: null }
  const trend = [{ date: '2026-12-01', clicks: 37, impressions: 88, spend: 5 }]
  const html = (component: typeof Trend, data: PortalData) => renderToStaticMarkup(createElement(component, { data }))

  it('lists sessions apart from the ad platforms in the channel overview', () => {
    const page = html(ChannelOverview, portal({ channels: [google, ga4] }))
    expect(page).toContain('410 ad clicks')
    expect(page).toContain('9,000 ad impressions')
    expect(page).toContain('900 sessions')
    expect(page.match(/ad clicks/g)).toHaveLength(1)
    // The only ad platform holds every ad click, whatever the website recorded.
    expect(page).toContain('width:100%')
  })

  it('names the daily chart after the sources it contains', () => {
    const ads = html(Trend, portal({ trend }))
    expect(ads).toContain('Ad clicks across 1 days')
    const website = html(Trend, portal({ trend, channels: [ga4] }))
    expect(website).toContain('Website sessions across 1 days')
    expect(website).toContain('<td>88</td>')
    expect(website).not.toMatch(/ad clicks|impressions|<td>37</i)
    const both = html(Trend, portal({ trend, channels: [google, ga4] }))
    expect(both).toContain('Combined ad clicks and website activity across 1 days')
    expect(both).not.toMatch(/<th>(Ad clicks|Clicks|Impressions|Ad impressions)<\/th>/)
  })
})

describe('saved reports', () => {
  const source = (channel: string) => ({
    channel, records: 30, days: 30, firstDate: '2026-11-01', lastDate: '2026-11-30', currencyKnown: true,
  })
  const report = (channels: string[], change: Partial<ClientReport> = {}): ClientReport => ({
    outcomeScope: 'rental', id: 'r', name: 'November', propertyName: 'Harbor House', createdAt: '2026-12-02T00:00:00Z',
    start: '2026-11-01', end: '2026-11-30', records: channels.length * 30, summary: 'Good month', nextSteps: 'Keep going',
    totals: { spend: 5200.5, impressions: 9900, clicks: 710, conversions: 12.5, ctr: null },
    evidence: null as unknown as ClientReport['evidence'], comparison: null,
    coverage: {
      records: channels.length * 30, previousRecords: 0, observedDays: 30, requestedDays: 30,
      unknownAccountRecords: 0, currencyKnown: true, sources: channels.map(source),
    },
    ...change,
  })
  const rows = (value: ClientReport) => reportCsv(value).split('\r\n').map(line => line.slice(1, -1).split('","'))
  const row = (value: ClientReport, metric: string) => rows(value).find(cells => cells[0] === metric)?.slice(1)

  it('exports the same metric names whichever sources reported', () => {
    const names = (value: ClientReport) => rows(value).map(cells => cells[0])
    const ads = names(report(['google_ads']))
    expect(rows(report(['google_ads']))[0]).toEqual(['Metric', 'Value', 'Availability'])
    for (const channels of [['ga4'], ['google_ads', 'ga4'], []]) expect(names(report(channels))).toEqual(ads)
    expect(ads).toEqual(expect.arrayContaining(['Ad clicks', 'Ad impressions', 'Website sessions']))
  })

  it('leaves missing values blank and says so in the availability column', () => {
    const none = report([])
    for (const metric of ['Ad spend (USD)', 'Ad clicks', 'Ad impressions', 'Website sessions', 'Reported conversions', 'Bookings made', 'Reported cohort leases'])
      expect(row(none, metric)).toEqual(['', 'not_available'])
    expect(row(none, 'Source records')).toEqual(['0', 'available'])
    expect(reportCsv(none)).not.toMatch(/Not available|Unavailable|null|undefined/)
    const unknownCurrency = report(['google_ads'], { totals: { ...report([]).totals, spend: null } })
    expect(row(unknownCurrency, 'Ad spend (USD)')).toEqual(['', 'not_available'])
  })

  it('never exports website sessions as ad results', () => {
    const ads = report(['google_ads', 'meta_ads'])
    expect(row(ads, 'Ad spend (USD)')).toEqual(['5200.5', 'available'])
    expect(row(ads, 'Ad clicks')).toEqual(['710', 'available'])
    expect(row(ads, 'Website sessions')).toEqual(['', 'not_available'])
    for (const channel of ['ga4', 'google_analytics']) {
      const website = report([channel])
      expect(row(website, 'Website sessions')).toEqual(['9900', 'available'])
      for (const metric of ['Ad clicks', 'Ad impressions', 'Ad spend (USD)'])
        expect(row(website, metric)).toEqual(['', 'not_available'])
    }
    const both = report(['google_ads', 'ga4'])
    for (const metric of ['Ad clicks', 'Ad impressions', 'Website sessions'])
      expect(row(both, metric)).toEqual(['', 'not_available'])
    expect(row(both, 'Ad clicks and website activity combined')).toEqual(['710', 'available'])
  })

  it('escapes quotes and spreadsheet formulas', () => {
    const csv = reportCsv(report(['google_ads'], { name: '=HYPERLINK("x")', summary: '+1', nextSteps: '\t=1' }))
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(csv).toContain(`"'+1"`)
    expect(csv).toContain(`"'\t=1"`)
  })

  it('labels saved totals by the sources they contain', () => {
    const page = (channels: string[]) =>
      renderToStaticMarkup(createElement(ReportDialog, { report: report(channels), close: () => {} }))
    expect(page(['google_ads'])).toContain('>Ad clicks<')
    expect(page(['ga4'])).toContain('>Website sessions<')
    expect(page(['ga4'])).not.toContain('Ad clicks')
    const both = page(['google_ads', 'ga4'])
    expect(both).toContain('>Ad clicks and website activity<')
    expect(both).toContain('cannot be shown separately')
    expect(both).not.toContain('>Ad clicks<')
  })
})
