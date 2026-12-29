import { load } from 'cheerio'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ClientReport, PortalData } from '@/utils/client-portal/contracts'
import type { Funnel } from '@/utils/delivery/contracts'
import {
  ChannelOverview, ClientPortal, CoveragePanel, ExecutiveBriefing, PortalFooter, ReportDialog, Trend,
  executiveBriefing, pageTitles, portalIlsComparison, reportCsv, reportFilename, trendSeries,
} from './ClientPortal'

vi.mock('next/navigation', () => ({
  usePathname: () => '/client',
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/auth/actions', () => ({ signOut: async () => {} }))
/** Static rendering never runs effects, so a test can stand in for the portal's finished request here. */
const request = vi.hoisted(() => ({ response: null as unknown }))
vi.mock('react', async original => {
  const react = await original<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => {
      const response = initial === null ? request.response : null
      if (response) request.response = null
      return react.useState(response ?? initial)
    },
  }
})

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
    expect(both).not.toContain('aria-pressed')
  })

  describe('with separate daily figures', () => {
    const days: PortalData['trend'] = [
      { date: '2026-12-01', clicks: 337, impressions: 988, spend: 5, adSpend: 5, adClicks: 37, adImpressions: 88, websiteSessions: 900, hasAds: true, hasWebsite: true },
      { date: '2026-12-02', clicks: 41, impressions: 92, spend: 6, adSpend: 6, adClicks: 41, adImpressions: 92, websiteSessions: 0, hasAds: true, hasWebsite: false },
      { date: '2026-12-03', clicks: 200, impressions: 650, spend: 0, adSpend: null, adClicks: 0, adImpressions: 0, websiteSessions: 650, hasAds: false, hasWebsite: true },
    ]
    const page = (data: PortalData) => load(html(Trend, data))
    const table = ($: ReturnType<typeof page>) =>
      $('tr').toArray().map(tr => $(tr).find('th,td').toArray().map(cell => $(cell).text()))

    it('offers ad clicks and website sessions as separate views', () => {
      const $ = page(portal({ trend: days, channels: [google, ga4] }))
      expect($('button').toArray().map(b => [$(b).text(), $(b).attr('aria-pressed')]))
        .toEqual([['Ad clicks', 'true'], ['Website sessions', 'false']])
      expect($('svg[role="img"]').attr('aria-label')).toBe('Ad clicks across 2 days with recorded data')
      expect($('section').text()).not.toMatch(/combined|added together/i)
      expect(table($)).toEqual([
        ['Date', 'Ad clicks', 'Ad impressions', 'Website sessions'],
        ['Dec 1, 2026', '37', '88', '900'],
        ['Dec 2, 2026', '41', '92', '—'],
        ['Dec 3, 2026', '—', '—', '650'],
      ])
    })

    it('plots one source at a time and leaves out days without it', () => {
      const data = portal({ trend: days, channels: [google, ga4] })
      expect(trendSeries(data).points).toEqual([{ date: '2026-12-01', value: 37 }, { date: '2026-12-02', value: 41 }])
      expect(trendSeries(data, 'website').points)
        .toEqual([{ date: '2026-12-01', value: 900 }, { date: '2026-12-03', value: 650 }])
    })

    const adDay = (day: number, adClicks: number | undefined = day * 10): PortalData['trend'][number] => ({
      date: `2026-12-0${day}`, clicks: 999, impressions: 999, spend: 5, adClicks, adImpressions: 90, hasAds: true, hasWebsite: false,
    })
    const december = { start: '2026-12-01', end: '2026-12-07', days: 7 }

    it('marks isolated days without a line across the missing date', () => {
      const $ = page(portal({ trend: [adDay(1), adDay(3)], period: december }))
      expect($('circle')).toHaveLength(2)
      expect($('circle').toArray().map(c => [$(c).attr('cx'), $(c).attr('r')])).toEqual([['0', '4'], ['240', '4']])
      expect($('svg[role="img"] polyline, svg[role="img"] polygon')).toHaveLength(0)
    })

    it('draws each run of consecutive days as its own line and fill', () => {
      const $ = page(portal({ trend: [adDay(1), adDay(2), adDay(4), adDay(5)], period: december }))
      const xs = (shape: string) => $(shape).toArray()
        .map(el => $(el).attr('points')!.split(' ').map(pair => Number(pair.split(',')[0])))
      expect(xs('polyline')).toEqual([[0, 120], [360, 480]])
      expect(xs('polygon')).toEqual([[0, 0, 120, 120], [360, 360, 480, 480]])
      expect($('circle')).toHaveLength(0)
    })

    it('never plots an absent figure as zero', () => {
      const missing = { ...adDay(2), adClicks: undefined }
      const data = portal({ trend: [adDay(1), missing, adDay(3, 0)], period: december })
      // A recorded zero stays. Only the day without a figure is left out.
      expect(trendSeries(data).points).toEqual([{ date: '2026-12-01', value: 10 }, { date: '2026-12-03', value: 0 }])
      const $ = page(data)
      expect($('polyline')).toHaveLength(0)
      expect(table($)[2]).toEqual(['Dec 2, 2026', '—', '90'])
    })

    it('also leaves gaps in older combined figures', () => {
      const old = [1, 2, 4].map(day => ({ date: `2026-12-0${day}`, clicks: day, impressions: 9, spend: 1 }))
      const $ = page(portal({ trend: old, period: december }))
      expect($('polyline')).toHaveLength(1)
      expect($('circle')).toHaveLength(1)
    })

    it('shows a single source without a switch', () => {
      const ads = page(portal({ trend: [days[1]] }))
      expect(ads('button')).toHaveLength(0)
      expect(table(ads)).toEqual([['Date', 'Ad clicks', 'Ad impressions'], ['Dec 2, 2026', '41', '92']])
      const website = page(portal({ trend: [days[2]], channels: [ga4] }))
      expect(website('button')).toHaveLength(0)
      expect(website('svg[role="img"]').attr('aria-label')).toContain('Website sessions across 1 days')
      expect(table(website)).toEqual([['Date', 'Website sessions'], ['Dec 3, 2026', '650']])
    })

    it('uses the channel list when the daily source flags are absent', () => {
      const bare = [{ date: '2026-12-01', clicks: 337, impressions: 988, spend: 5, adClicks: 37, adImpressions: 88, websiteSessions: 900 }]
      expect(trendSeries(portal({ trend: bare, channels: [google, ga4] })).canSwitch).toBe(true)
      expect(trendSeries(portal({ trend: bare })).canSwitch).toBe(false)
      expect(trendSeries(portal({ trend: bare, channels: [ga4] })).points).toEqual([{ date: '2026-12-01', value: 900 }])
    })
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

  it('exports exact figures for each source when the report kept its channels', () => {
    const ga4 = { channel: 'ga4', spend: 0, impressions: 900, clicks: 300, conversions: 4, ctr: null }
    const both = report(['google_ads', 'ga4'], { channels: [google, ga4] })
    expect(row(both, 'Ad spend (USD)')).toEqual(['5200', 'available'])
    expect(row(both, 'Ad impressions')).toEqual(['9000', 'available'])
    expect(row(both, 'Ad clicks')).toEqual(['410', 'available'])
    expect(row(both, 'Website sessions')).toEqual(['900', 'available'])
    expect(row(both, 'Reported conversions')).toEqual(['12', 'available'])
    expect(row(both, 'Ad impressions and website sessions combined')).toEqual(['9900', 'available'])
    expect(row(both, 'Ad clicks and website activity combined')).toEqual(['710', 'available'])
    const page = renderToStaticMarkup(createElement(ReportDialog, { report: both, close: () => {} }))
    for (const label of ['Ad impressions', 'Ad clicks', 'Website sessions']) expect(page).toContain(`>${label}<`)
    expect(page).not.toContain('cannot be shown separately')

    const unknown = report(['google_ads', 'meta_ads'], { channels: [google, { ...google, channel: 'meta_ads', spend: null }] })
    expect(row(unknown, 'Ad spend (USD)')).toEqual(['', 'not_available'])
    expect(row(unknown, 'Ad clicks')).toEqual(['820', 'available'])
    const website = report(['ga4'], { channels: [ga4] })
    expect(row(website, 'Website sessions')).toEqual(['900', 'available'])
    expect(row(website, 'Ad spend (USD)')).toEqual(['', 'not_available'])
    // An empty channel list says nothing, so the older fallback still applies.
    expect(reportCsv(report(['google_ads', 'ga4'], { channels: [] }))).toBe(reportCsv(report(['google_ads', 'ga4'])))
  })

  it('names the download after the agency using safe characters', () => {
    const name = (brand?: string | null) => reportFilename(report([]), brand)
    for (const brand of [undefined, null, ' ', 'P11', '///', '日本']) expect(name(brand)).toBe('P11-report-2026-11-01.csv')
    expect(name(' Northline & Co. ')).toBe('northline-co-report-2026-11-01.csv')
    expect(name('../../Café\\"x"\r\n')).toBe('cafe-x-report-2026-11-01.csv')
    expect(name('a'.repeat(500))).toBe('a'.repeat(60) + '-report-2026-11-01.csv')
  })

  it('escapes quotes and spreadsheet formulas', () => {
    const csv = reportCsv(report(['google_ads'], { name: '=HYPERLINK("x")', summary: '+1', nextSteps: '\t=1' }))
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(csv).toContain(`"'+1"`)
    expect(csv).toContain(`"'\t=1"`)
  })

  it('escapes formulas behind leading whitespace or control characters', () => {
    for (const value of ['\n=cmd', '\r+1', '  =SUM(A1:A2)', '\t@foo', '-1+1', '\u00A0=1', '\r\n text'])
      expect(reportCsv(report(['google_ads'], { summary: value }))).toContain(`"Client summary","'${value}"`)
    for (const value of ['  Good month', 'Up 5% = good', "'=1"])
      expect(reportCsv(report(['google_ads'], { summary: value }))).toContain(`"Client summary","${value}"`)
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

type Attributed = NonNullable<Funnel['attributedSources']>[number]
const source = (name: string, attributed: boolean, change: Partial<Attributed> = {}): Attributed => ({
  source: name, attributed, inquiries: 0, booked: 0, attended: 0, applications: 0, leases: 0, ...change,
})
const listing = { source: 'apartments_com', label: 'Apartments.com Gold', periodSpend: 291.67, monthlySpend: 1250, prorated: true }
const week = { ...coverage(7), requestedDays: 7, sources: [{ channel: 'google_ads', days: 7, previousDays: 7, latestDate: '2026-12-27' }] }
const compared = (change: Partial<PortalData> = {}) => portal({
  period: { start: '2026-12-21', end: '2026-12-27', days: 7 }, coverage: [week], ilsPackages: [listing],
  funnel: {
    ...funnel,
    // Contact points, which must never be mistaken for acquisition sources.
    sources: [{ source: 'zillow', inquiries: 99, booked: 99, attended: 0, applications: 0, leases: 99 }],
    attributedSources: [
      source('google_ads', true, { inquiries: 20, booked: 8, leases: 2 }),
      source('apartments_com', true, { inquiries: 10, booked: 4, leases: 2 }),
      source('unknown', false, { inquiries: 5, booked: 1, leases: 1 }),
    ],
  },
  ...change,
})
const loaded = (view: string, data: PortalData, brand: { brandName?: string; brandLogoUrl?: string } = {}) => {
  const properties = [{ id: 'a', name: 'Harbor House', address: { street: null, city: null, state: null, zip: null } }]
  request.response = { key: JSON.stringify(['', '30', '0', 0]), data: { ...data, properties }, error: '' }
  return load(renderToStaticMarkup(createElement(ClientPortal, { view, products: ['reporting'], ...brand })))
}
const card = 'section[aria-label="Listing sites compared with paid media"]'

describe('listing sites compared with paid media', () => {
  const withSources = (attributedSources: Attributed[], change: Partial<PortalData> = {}) =>
    portalIlsComparison(compared({ funnel: { ...funnel, attributedSources }, ...change }))

  it('works out unit costs from acquisition sources and prorated package spend', () => {
    const summary = portalIlsComparison(compared())!
    expect(summary.rows.map(row => [row.key, row.category, row.spend, row.costPerInquiry, row.costPerTour, row.costPerOutcome])).toEqual([
      ['google_ads', 'paid_media', 5200, 260, 650, 2600],
      ['apartments_com', 'ils', 291.67, 29.17, 72.92, 145.84],
      ['unknown', 'organic_or_other', null, null, null, null],
    ])
    expect(summary).toMatchObject({
      outcomeScope: 'rental', periodDays: 7, ilsSpendProrated: true, headlineComparisonHeld: false,
      totalAttributedOutcomes: 4, totalUnattributedOutcomes: 1, verifiedSourceSharePct: 80,
    })
  })

  it('shows the card in the performance view only', () => {
    const $ = loaded('performance', compared())
    expect($(card)).toHaveLength(1)
    const text = $(card).text().replace(/\s+/g, ' ')
    expect(text).toContain('80% of signed leases with a verified source')
    expect(text).toContain('4 attributed · 1 unknown')
    expect(text).toContain('Listing site costs prorated from monthly packages to 7 days')
    expect($(card).find('tbody tr').toArray().map(tr => $(tr).children().toArray().map(cell => $(cell).text())))
      .toContainEqual(['Apartments.com Gold', '$291.67', '10', '4', '2', '$29.17', '$72.92', '$145.84'])
    expect(loaded('overview', compared())(card)).toHaveLength(0)
  })

  it('withholds the card from data saved without acquisition sources', () => {
    const contact = (name: string) => ({ source: name, inquiries: 9, booked: 4, attended: 2, applications: 1, leases: 3 })
    const legacy = portal({ funnel: { ...funnel, sources: [contact('apartments_com'), contact('google_ads')] } })
    expect(portalIlsComparison(legacy)).toBeNull()
    expect(portalIlsComparison({ ...legacy, ilsPackages: [] })).toBeNull()
    const $ = loaded('performance', legacy)
    expect($('h2').text()).toContain('Interest over time')
    expect($(card)).toHaveLength(0)
  })

  it('withholds the card without acquisition sources even when packages exist', () => {
    // These leases are real, so "No recorded outcomes" would be wrong.
    const contact = { source: 'apartments_com', inquiries: 9, booked: 4, attended: 2, applications: 1, leases: 3 }
    const legacy = compared({ funnel: { ...funnel, leases: 3, sources: [contact] } })
    expect(legacy.ilsPackages).toHaveLength(1)
    expect(portalIlsComparison(legacy)).toBeNull()
    expect(loaded('performance', legacy)(card)).toHaveLength(0)
  })

  it('tells packages that could not be read apart from confirmed empty ones', () => {
    const unread = compared({ ilsPackages: undefined })
    expect(portalIlsComparison(unread)).toBeNull()
    expect(loaded('performance', unread)(card)).toHaveLength(0)
    expect(portalIlsComparison(compared({ ilsPackages: [] }))!.rows.find(row => row.key === 'apartments_com'))
      .toMatchObject({ spend: null, inquiries: 10, costPerInquiry: null })
  })

  it('uses the exact spend for the dates a package was active and discloses it', () => {
    // Active for 12 of 30 days: the period length alone would never reveal the proration.
    const month = { period: portal().period, coverage: [coverage()] }
    const partial = compared({ ...month, ilsPackages: [{ ...listing, periodSpend: 500, prorated: true }] })
    expect(portalIlsComparison(partial)).toMatchObject({ ilsSpendProrated: true, periodDays: 30, headlineComparisonHeld: false })
    const $ = loaded('performance', partial)
    expect($(card).find('tbody tr').toArray().map(tr => $(tr).children().toArray().map(cell => $(cell).text())))
      .toContainEqual(['Apartments.com Gold', '$500', '10', '4', '2', '$50', '$125', '$250'])
    expect($(card).text()).toContain('prorated from monthly packages to 30 days, counting only the days each package was active')
    const full = compared({ ...month, ilsPackages: [{ ...listing, periodSpend: 1250, prorated: false }] })
    expect(portalIlsComparison(full)!.ilsSpendProrated).toBe(false)
    expect(loaded('performance', full)(card).text()).not.toContain('prorated')
  })

  it('keeps unknown package spend unknown instead of falling back to the monthly price', () => {
    const summary = portalIlsComparison(compared({ ilsPackages: [{ ...listing, periodSpend: null }] }))!
    expect(summary.rows.find(row => row.key === 'apartments_com')).toMatchObject({ spend: null, costPerInquiry: null })
  })

  it('handles source names that match built-in object properties', () => {
    for (const name of ['constructor', '__proto__', 'toString']) {
      const data = compared({ funnel: { ...funnel, attributedSources: [source(name, true, { inquiries: 3, leases: 1 })] } })
      expect(portalIlsComparison(data)).toMatchObject({ totalOutcomes: 1, totalAttributedOutcomes: 0 })
      expect(loaded('performance', data)(card)).toHaveLength(1)
    }
  })

  it('never counts a contact point or placeholder as a verified source', () => {
    for (const name of ['website', 'phone', 'not set'])
      expect(withSources([source(name, true, { inquiries: 4, leases: 2 })]))
        .toMatchObject({ totalAttributedOutcomes: 0, totalUnattributedOutcomes: 2, verifiedSourceSharePct: 0 })
    expect(withSources([source('google_ads', false, { leases: 2 })])!.verifiedSourceSharePct).toBe(0)
  })

  it('treats zero ad spend as unknown only while records are missing', () => {
    const free = { channels: [{ ...google, spend: 0 }] }
    const spend = (change: Partial<PortalData>) =>
      portalIlsComparison(compared({ ...free, ...change }))!.rows.find(row => row.key === 'google_ads')
    expect(spend({})).toMatchObject({ spend: 0, costPerInquiry: 0 })
    for (const change of [{ coverage: [] }, { incompleteMarketingRows: 1 }, { coverage: [{ ...week, sources: [{ ...week.sources[0], days: 5 }] }] }])
      expect(spend(change)).toMatchObject({ spend: null, costPerInquiry: null })
  })

  it('holds the comparison while marketing records are incomplete', () => {
    expect(portalIlsComparison(compared({ incompleteMarketingRows: 2 }))).toMatchObject({
      headlineComparisonHeld: true,
      holdReason: 'Comparison held because some marketing records for this period are incomplete.',
    })
    const gap = (channel: string, days: number, previousDays: number) => ({ ...week, sources: [{ ...week.sources[0], channel, days, previousDays }] })
    for (const row of [gap('google_ads', 5, 7), gap('google_ads', 7, 5)])
      expect(portalIlsComparison(compared({ coverage: [row], incompleteMarketingRows: 2 }))!.holdReason).toContain('Google Ads is missing days')
    // Website analytics is not a lead source, and a row without requested days says nothing.
    for (const row of [gap('ga4', 1, 0), { ...gap('google_ads', 0, 0), requestedDays: 0 }])
      expect(portalIlsComparison(compared({ coverage: [row] }))!.headlineComparisonHeld).toBe(false)
  })

  it('holds the comparison when marketing coverage is missing', () => {
    const missing = {
      headlineComparisonHeld: true,
      holdReason: 'Comparison held because marketing source coverage is missing for this period.',
    }
    const unreported = { ...week, propertyId: 'b', propertyName: 'Mill Yard', sources: [] }
    for (const coverage of [[], [unreported], [week, unreported]])
      expect(portalIlsComparison(compared({ coverage }))).toMatchObject(missing)
    expect(loaded('performance', compared({ coverage: [] }))(card).find('[role="status"]').text()).toContain(missing.holdReason)
    expect(portalIlsComparison(compared({ coverage: [], incompleteMarketingRows: 1 }))!.holdReason).toContain('records for this period are incomplete')
    const website = { ...week.sources[0], channel: 'ga4', days: 1, previousDays: 0 }
    expect(portalIlsComparison(compared({ coverage: [{ ...week, sources: [...week.sources, website] }] })))
      .toMatchObject({ headlineComparisonHeld: false, holdReason: null })
  })

  it('leaves website analytics out of paid media', () => {
    const ga4 = { channel: 'ga4', spend: 0, impressions: 900, clicks: 300, conversions: 4, ctr: null }
    expect(portalIlsComparison(compared({ channels: [google, ga4] }))!.rows.map(row => row.key)).not.toContain('ga4')
  })

  it('uses the outcome that fits the community', () => {
    const sold = [source('google_ads', true, { leases: 5, closings: 3 })]
    expect(withSources(sold, { outcomeScope: 'for_sale' })).toMatchObject({ outcomeLabel: 'Closings', totalOutcomes: 3 })
    expect(withSources(sold, { outcomeScope: 'commercial_lease' })).toMatchObject({ outcomeLabel: 'Leases', totalOutcomes: 5 })
    expect(withSources(sold, { outcomeScope: 'mixed' })).toMatchObject({ outcomeLabel: 'Outcomes', totalOutcomes: 8 })
  })

  it('withholds the card when there is nothing to compare or a figure is invalid', () => {
    expect(withSources([], { channels: [], ilsPackages: [] })).toBeNull()
    const invalid = compared({ ilsPackages: [{ ...listing, periodSpend: -1 }] })
    expect(portalIlsComparison(invalid)).toBeNull()
    expect(portalIlsComparison(compared({ channels: [{ ...google, spend: -5 }] }))).toBeNull()
    expect(loaded('performance', invalid)(card)).toHaveLength(0)
  })
})

describe('agency branding', () => {
  const quiet = portal({ inquiries: 0, coverage: [coverage(24)] })
  const copy = (brandName?: string) => [
    renderToStaticMarkup(createElement(ClientPortal, { view: 'properties', products: ['reporting'], brandName })),
    renderToStaticMarkup(createElement(ExecutiveBriefing, { data: quiet, brandName })),
    renderToStaticMarkup(createElement(CoveragePanel, { data: quiet, brandName })),
    renderToStaticMarkup(createElement(PortalFooter, { updatedAt: quiet.updatedAt, brandName })),
    JSON.stringify(pageTitles(brandName)),
  ]

  it('replaces P11 across the header, helper text and footer', () => {
    for (const html of copy('Northline')) {
      expect(html).toContain('Northline')
      expect(html).not.toContain('P11')
    }
  })

  it('passes the agency logo to the header', () => {
    const page = (brandLogoUrl: string) => load(renderToStaticMarkup(createElement(ClientPortal, {
      view: 'overview', products: ['reporting'], brandName: 'Northline', brandLogoUrl,
    })))
    expect(page('/brand/logo.svg')('.console-brand img').attr('src')).toBe('/brand/logo.svg')
    expect(page('javascript:alert(1)')('.console-brand img')).toHaveLength(0)
  })

  it('uses the branding returned with the results, or the page branding without it', () => {
    const page = { brandName: 'Northline', brandLogoUrl: '/brand/northline.svg' }
    const $ = loaded('performance', portal({ brandName: 'Southbank', brandLogoUrl: '/brand/southbank.svg' }), page)
    expect($('.console-brand strong').text()).toBe('Southbank')
    expect($('.console-brand img').attr('src')).toBe('/brand/southbank.svg')
    expect($('.portal-footer').text()).toContain('Southbank · Real estate marketing')
    expect($.html()).not.toMatch(/Northline|P11/)
    const kept = loaded('performance', portal({ brandName: null }), page)
    expect(kept('.console-brand strong').text()).toBe('Northline')
    expect(kept('.console-brand img').attr('src')).toBe('/brand/northline.svg')
  })

  it('keeps the page branding when the results return blank values', () => {
    for (const blank of ['', '   ']) {
      const $ = loaded('performance', portal({ brandName: blank, brandLogoUrl: blank }), { brandName: 'Northline', brandLogoUrl: '/brand/northline.svg' })
      expect($('.console-brand strong').text()).toBe('Northline')
      expect($('.console-brand img').attr('src')).toBe('/brand/northline.svg')
      expect($('.portal-footer').text()).toContain('Northline · Real estate marketing')
      expect($.html()).not.toContain('P11')
    }
  })

  it('keeps the P11 wording when no agency is supplied', () => {
    const [page, briefing, coverageText, footer] = copy()
    expect(page).toContain('P11 client home')
    expect(page).toContain('The properties your P11 team is looking after.')
    expect(briefing).toContain('Your P11 team can confirm whether every inquiry source is connected.')
    expect(coverageText).toContain('P11 can check the source connections.')
    expect(footer).toContain('P11 · Real estate marketing. Amplified.')
  })
})
