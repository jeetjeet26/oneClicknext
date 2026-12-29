import { load } from 'cheerio'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildBiReport, type BiFact } from '@/utils/analytics/report-data'
import type { PortalData } from '@/utils/client-portal/contracts'
import { ClientProgress } from './ClientProgress'
import { groupChange, isWebsiteChannel } from './marketing-channels'

type Row = [channel: string, clicks: number, impressions: number, spend?: number]
const facts = (date: string, rows: Row[]): BiFact[] => rows.map(([channel, clicks, impressions, spend = 0]) => ({
  id: channel + date, date, channel_id: channel, source_account_id: channel, currency_code: 'USD',
  campaign_id: 'c', campaign_name: null, impressions, clicks, spend, conversions: 0,
}))
/** Runs the real report builder, so comparisons arrive in the shape and precision the portal receives. */
const portal = (current: Row[], previous: Row[], covered = true) => {
  const report = buildBiReport({
    version: 'bi-v1', propertyId: 'a', propertyName: 'Harbor House',
    filters: { startDate: '2026-12-02', endDate: '2026-12-02', compare: true, channel: null, account: null },
    currentRows: facts('2026-12-02', current), previousRows: facts('2026-12-01', previous),
    previousPeriod: { start: '2026-12-01', end: '2026-12-01' },
  })
  return {
    period: { start: '2026-12-02', end: '2026-12-02', days: 1 }, channels: report.channels, marketing: report.totals,
    comparison: covered && report.coverage.comparable ? report.comparison : null, goals: [],
  } as unknown as PortalData
}
const tiles = (data: PortalData) => {
  const $ = load(renderToStaticMarkup(createElement(ClientProgress, { data })))
  return Object.fromEntries($('.grid > div').toArray().map(tile => {
    const [label, value, note] = $(tile).find('p').toArray().map(p => $(p).text())
    return [label, { value, note }]
  }))
}

it('recognizes every stored name for Google Analytics', () => {
  for (const name of ['ga4', 'GA4', 'google_analytics', 'Google Analytics', 'google-analytics', 'google_analytics_4'])
    expect(isWebsiteChannel(name)).toBe(true)
  for (const name of ['google_ads', 'google', 'meta_ads', 'unknown']) expect(isWebsiteChannel(name)).toBe(false)
})

describe('period comparison', () => {
  it('compares ad results and website sessions separately in both periods', () => {
    // Added together, clicks would rise from 1,100 to 2,120 (+92.7%) even though ad clicks rose only 20%.
    const data = portal(
      [['google_ads', 120, 1000, 60], ['ga4', 2000, 3000]],
      [['google_ads', 100, 2000, 50], ['ga4', 1000, 4000]],
    )
    expect(data.comparison!.changes.clicks).toBeCloseTo(92.7, 1)
    expect(tiles(data)).toEqual({
      'Ad spend': { value: '+20.0%', note: 'Ad platforms, compared with the previous period' },
      'Ad clicks': { value: '+20.0%', note: 'Ad platforms, compared with the previous period' },
      'Ad impressions': { value: '-50.0%', note: 'Ad platforms, compared with the previous period' },
      'Website sessions': { value: '-25.0%', note: 'Google Analytics, compared with the previous period' },
    })
  })

  it('adds several ad platforms together without the website', () => {
    const data = portal(
      [['google_ads', 7, 11], ['meta_ads', 13, 17], ['google_analytics', 999, 997]],
      [['google_ads', 3, 19], ['meta_ads', 5, 23], ['google_analytics', 101, 103]],
    )
    expect(groupChange(data, 'ads', 'clicks')).toBeCloseTo(((20 - 8) / 8) * 100)
    expect(groupChange(data, 'ads', 'impressions')).toBeCloseTo(((28 - 42) / 42) * 100)
    expect(groupChange(data, 'website', 'impressions')).toBeCloseTo(((997 - 103) / 103) * 100)
  })

  it('shows no website comparison without Google Analytics', () => {
    const result = tiles(portal([['google_ads', 120, 1000, 60]], [['google_ads', 100, 2000, 50]]))
    expect(Object.keys(result)).toEqual(['Ad spend', 'Ad clicks', 'Ad impressions'])
    expect(result['Ad clicks'].value).toBe('+20.0%')
  })

  it('shows no ad change when only Google Analytics reported', () => {
    const result = tiles(portal([['ga4', 200, 300]], [['ga4', 100, 200]]))
    for (const label of ['Ad spend', 'Ad clicks', 'Ad impressions'])
      expect(result[label]).toEqual({ value: 'Not comparable', note: 'No ad platform records for these dates' })
    expect(result['Website sessions'].value).toBe('+50.0%')
  })

  it('compares nothing when either period lacks coverage', () => {
    const rows: Row[] = [['google_ads', 120, 1000, 60], ['ga4', 200, 300]]
    for (const data of [portal(rows, []), portal(rows, [['google_ads', 100, 900, 50]]), portal(rows, rows, false)])
      for (const tile of Object.values(tiles(data))) {
        expect(tile.value).toBe('Not comparable')
        expect(tile.note).toContain('Coverage is incomplete')
      }
  })

  it('handles falls to zero and earlier zeros', () => {
    const drop = portal([['google_ads', 0, 0], ['ga4', 50, 60]], [['google_ads', 40, 80], ['ga4', 25, 30]])
    expect(groupChange(drop, 'ads', 'clicks')).toBe(-100)
    expect(groupChange(drop, 'website', 'impressions')).toBe(100)
    const partial = portal([['google_ads', 0, 5], ['meta_ads', 30, 5], ['ga4', 50, 60]], [['google_ads', 40, 5], ['meta_ads', 20, 5], ['ga4', 25, 30]])
    expect(groupChange(partial, 'ads', 'clicks')).toBe(-50)
    const none = portal([['google_ads', 0, 0], ['ga4', 0, 0]], [['google_ads', 40, 80], ['ga4', 25, 30]])
    expect(groupChange(none, 'ads', 'clicks')).toBe(-100)
    const first = portal([['google_ads', 9, 9], ['ga4', 50, 60]], [['google_ads', 0, 0], ['ga4', 25, 30]])
    expect(groupChange(first, 'ads', 'clicks')).toBeNull()
    expect(tiles(first)['Ad clicks'].note).toBe('Previous value unavailable or zero')
  })

  it('withholds a change that does not add up to the previous total', () => {
    const data = portal([['google_ads', 12, 10], ['ga4', 50, 60]], [['google_ads', 10, 10], ['ga4', 25, 30]])
    data.comparison!.totals.clicks += 5
    expect(groupChange(data, 'ads', 'clicks')).toBeNull()
  })
})
