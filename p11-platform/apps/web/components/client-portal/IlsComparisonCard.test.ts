import { load } from 'cheerio'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { ChannelUnitEconomicsRow, IlsComparisonSummary } from '@/utils/analytics/ils-comparison'
import { IlsComparisonCard } from './IlsComparisonCard'

const row = (change: Partial<ChannelUnitEconomicsRow> = {}): ChannelUnitEconomicsRow => ({
  key: 'apartments_com', label: 'Apartments.com', category: 'ils', spend: 1250, inquiries: 20, tours: 8, outcomes: 2,
  costPerInquiry: 62.5, costPerTour: 156.25, costPerOutcome: 625, ...change,
})
const google = row({
  key: 'google_ads', label: 'Google Ads', category: 'paid_media', spend: 5200.4, inquiries: 40, tours: 16, outcomes: 2,
  costPerInquiry: 130.01, costPerTour: 325.03, costPerOutcome: 2600.2,
})
const summary = (change: Partial<IlsComparisonSummary> = {}): IlsComparisonSummary => ({
  outcomeScope: 'rental', outcomeLabel: 'Leases', rows: [google, row()], totalAttributedOutcomes: 4,
  totalUnattributedOutcomes: 2, totalOutcomes: 6, verifiedSourceSharePct: 66.7, headlineComparisonHeld: false,
  holdReason: null, excludedNonLeadSources: [], periodDays: 30, ilsSpendProrated: false, ...change,
})
const render = (change: Partial<IlsComparisonSummary> = {}, className?: string) =>
  load(renderToStaticMarkup(createElement(IlsComparisonCard, { summary: summary(change), className })))
type Page = ReturnType<typeof render>
const text = ($: Page) => $('section').text().replace(/\s+/g, ' ')
const headers = ($: Page) => $('thead th').toArray().map(cell => $(cell).text())
const cells = ($: Page, label: string) => {
  const source = $('tbody tr').toArray().find(tr => $(tr).find('th[scope="row"]').text() === label)
  return $(source).find('td').toArray().map(cell => $(cell).text())
}

it('leads with the share of signed leases that have a verified source', () => {
  const $ = render({}, 'mt-6')
  expect(text($)).toContain('67% of signed leases with a verified source')
  expect(text($)).toContain('4 attributed · 2 unknown')
  expect($('section').attr('class')).toBe('console-panel mt-6')
})

it('names the unit costs after the community outcome', () => {
  const start = ['Source', 'Spend', 'Inquiries', 'Tours']
  expect(headers(render())).toEqual([...start, 'Leases', 'Cost / inquiry', 'Cost / tour', 'Cost / lease'])
  const sale = render({ outcomeScope: 'for_sale', outcomeLabel: 'Closings' })
  expect(headers(sale)).toEqual([...start, 'Closings', 'Cost / inquiry', 'Cost / tour', 'Cost / closing'])
  expect(text(sale)).toContain('67% of closings with a verified source')
  expect(text(sale)).not.toMatch(/lease/i)
  expect(headers(render({ outcomeScope: 'other', outcomeLabel: 'Outcomes' })).at(-1)).toBe('Cost / outcome')
})

it('groups sources and formats their costs', () => {
  const $ = render({ rows: [row(), google, row({ key: 'referral', label: 'Referral', category: 'organic_or_other' })] })
  expect($('th[scope="rowgroup"]').toArray().map(cell => $(cell).text()))
    .toEqual(['Paid media', 'Listing sites (ILS)', 'Organic & other'])
  expect(cells($, 'Apartments.com')).toEqual(['$1,250', '20', '8', '2', '$62.50', '$156.25', '$625'])
  expect(cells($, 'Google Ads')).toEqual(['$5,200', '40', '16', '2', '$130.01', '$325.03', '$2,600'])
  expect($('tbody').first().text()).toContain('Google Ads')
  expect(render()('th[scope="rowgroup"]')).toHaveLength(2)
})

it('shows unknown spend as not available, never as $0', () => {
  const $ = render({ rows: [row({ spend: null, costPerInquiry: null, costPerTour: null, costPerOutcome: null })] })
  const missing = '—Not available'
  expect(cells($, 'Apartments.com')).toEqual([missing, '20', '8', '2', missing, missing, missing])
  expect($('td [aria-hidden="true"]').first().text()).toBe('—')
  expect(text($)).not.toContain('$0')
})

it('keeps a confirmed zero apart from unknown spend', () => {
  const $ = render({ rows: [row({ spend: 0, costPerInquiry: 0 })] })
  expect(cells($, 'Apartments.com')[0]).toBe('$0')
})

it('explains when the comparison is on hold', () => {
  const holdReason = 'Comparison held because Zillow is missing days in the selected or prior period.'
  const $ = render({ headlineComparisonHeld: true, holdReason })
  expect($('[role="status"]').text()).toContain(holdReason)
  expect($('[role="status"]').attr('class')).toContain('bg-amber-50')
  expect($('[role="status"] svg')).toHaveLength(1)
  expect(render({ headlineComparisonHeld: true })('[role="status"]').text()).toContain('cannot be compared fairly')
  expect(render()('[role="status"]')).toHaveLength(0)
})

it('lists the interactions left out of lead counts', () => {
  const $ = render({ excludedNonLeadSources: ['direction_taps', 'ga4', 'gbp_directions', 'map_views'] })
  expect(text($)).toContain('Excluded from lead counts: direction taps, Google Analytics, map views')
  expect(text(render())).not.toContain('Excluded from lead counts')
})

it('never shows a percentage when there are no outcomes', () => {
  const $ = render({
    totalAttributedOutcomes: 0, totalUnattributedOutcomes: 0, totalOutcomes: 0, verifiedSourceSharePct: null,
    rows: [row({ outcomes: 0, costPerOutcome: null })],
  })
  expect(text($)).toContain('No recorded outcomes in this period')
  expect(text($)).not.toContain('%')
  expect(cells($, 'Apartments.com').at(-1)).toBe('—Not available')
})

it('does not round the verified share up to all or down to none', () => {
  expect(text(render({ verifiedSourceSharePct: 99.8 }))).toContain('Over 99% of signed leases')
  expect(text(render({ verifiedSourceSharePct: 0.2 }))).toContain('Under 1% of signed leases')
  expect(text(render({ verifiedSourceSharePct: 100, totalUnattributedOutcomes: 0 }))).toContain('100% of signed leases')
  expect(text(render({ verifiedSourceSharePct: 0, totalAttributedOutcomes: 0 }))).toContain('0% of signed leases')
})

it('says so when there are no sources to compare', () => {
  const $ = render({ rows: [] })
  expect($('table')).toHaveLength(0)
  expect($('.console-empty').text()).toContain('No sources to compare yet')
})

it('discloses listing site costs prorated from monthly packages', () => {
  expect(text(render({ ilsSpendProrated: true, periodDays: 7 })))
    .toContain('Listing site costs prorated from monthly packages to 7 days')
  expect(text(render({ ilsSpendProrated: true, periodDays: 1 }))).toContain('to 1 day')
  expect(text(render({ ilsSpendProrated: false, periodDays: 7 }))).not.toContain('prorated')
})
