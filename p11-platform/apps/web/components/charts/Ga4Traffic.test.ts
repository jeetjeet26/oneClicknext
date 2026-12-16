import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReportScope } from '@/utils/analytics/reporting-period'
import type { Traffic } from '@/utils/analytics/traffic-analysis'
import { Ga4TrafficReport, loadTraffic } from './Ga4Traffic'

const scope: ReportScope = {
  propertyId: 'community', start: '2024-03-01', end: '2024-03-02', channel: 'ga4', account: '123', compare: true,
}
const current: Traffic = {
  accountId: '123', name: 'Example website', days: 2, active: true,
  timeZone: 'America/Los_Angeles', lastSyncedAt: '2024-03-04T00:00:00Z',
  channels: [
    { channel: 'Organic Search', sessions: 300, engaged: 210, keyEvents: 30 },
    { channel: 'Paid Search', sessions: 100, engaged: 40, keyEvents: 2 },
  ],
}
const previous: Traffic = {
  ...current, channels: [{ channel: 'Paid Search', sessions: 200, engaged: 120, keyEvents: 20 }],
}
const render = (props: Partial<Parameters<typeof Ga4TrafficReport>[0]> = {}) =>
  renderToStaticMarkup(createElement(Ga4TrafficReport, { scope, traffic: current, previous, ...props }))

describe('Website traffic requests', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  const signal = new AbortController().signal
  const response = (data: object = {}) => Response.json({
    propertyId: scope.propertyId, start: scope.start, end: scope.end, traffic: current, ...data,
  })

  it('loads adjacent windows from the authorized route and skips the second read when comparison is off', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response()).mockResolvedValueOnce(response({
      start: '2024-02-28', end: '2024-02-29', traffic: previous,
    }))
    vi.stubGlobal('fetch', fetch)
    expect(await loadTraffic(scope, signal)).toEqual({ traffic: current, previous })
    expect(fetch.mock.calls).toEqual([
      ['/api/analytics/traffic?propertyId=community&start=2024-03-01&end=2024-03-02', { cache: 'no-store', signal }],
      ['/api/analytics/traffic?propertyId=community&start=2024-02-28&end=2024-02-29', { cache: 'no-store', signal }],
    ])
    fetch.mockClear().mockResolvedValueOnce(response())
    expect(await loadTraffic({ ...scope, compare: false }, signal)).toEqual({ traffic: current, previous: null })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('retains current records after a prior-only failure or a response for another range', async () => {
    for (const prior of [new Response(null, { status: 503 }), response()]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response()).mockResolvedValueOnce(prior))
      expect(await loadTraffic(scope, signal)).toEqual({ traffic: current, previous: null })
    }
  })

  it('rejects mismatched or malformed current records and missing scope for a shared property', async () => {
    for (const body of [
      { propertyId: 'other' }, { start: '2024-02-29' }, { traffic: { ...current, days: 3 } },
      { traffic: { ...current, channels: [{}] } }, { traffic: { ...current, accountId: '123:' + 'a'.repeat(32) } },
    ]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(body)))
      await expect(loadTraffic({ ...scope, compare: false }, signal)).rejects.toThrow()
    }
  })
})

describe('Website traffic report', () => {
  it('labels the units of each change, shows measured diagnostics and opens all-channel AI for the selected dates', () => {
    const html = render()
    expect(html).toContain('Changes from 2024-02-28 to 2024-02-29')
    expect(html).toContain('62.5%')
    expect(html).toContain('+2.5 pp')
    expect(html).toContain('-2 per 100')
    expect(html).toContain('Paid minus organic')
    expect(html).toContain('-30 percentage points in engagement')
    expect(html).toContain('-8 key events per 100 sessions')
    expect(html).toContain('Lower engagement in Paid Search')
    expect(html).toContain('Check event names')
    expect(html).toContain('Google Ads or Meta conversions')
    expect(html).toContain('section=decisions&amp;propertyId=community&amp;start=2024-03-01&amp;end=2024-03-02')
    expect(html).not.toContain('channel=ga4')
  })

  it('shows the hostname and exact landing path prefixes for planner and other scoped sites', () => {
    const accountId = '123:' + 'a'.repeat(32)
    for (const host of ['www.ifloorplanner.com', 'properties.example.com']) {
      const traffic = { ...current, accountId, scope: { host, paths: ['/west/', '/east/'] } }
      const html = render({ traffic, scope: { ...scope, account: accountId } })
      expect(html).toContain(host)
      expect(html).toContain('/west/, /east/')
      expect(html).toContain(host === 'www.ifloorplanner.com' ? 'iFloorPlanner landing sessions only' : 'Selected landing pages only')
      expect(html).not.toContain('Changes from')
    }
  })

  it('keeps current records on partial imports and withholds unsupported changes, contrasts and diagnostics', () => {
    for (const traffic of [{ ...current, days: 1 }, { ...current, active: false }]) {
      const html = render({ traffic })
      expect(html).toContain('Organic Search')
      expect(html).toContain('62.5%')
      expect(html).toContain(traffic.active ? 'Missing days are unknown' : 'Imports paused')
      expect(html).not.toMatch(/Changes from|What to check next|Paid minus organic/)
    }
    const missing = render({ previous: null })
    expect(missing).toContain('preceding period is unavailable')
    expect(missing).toContain('Paid minus organic')
    expect(render({ scope: { ...scope, compare: false } })).not.toMatch(/Changes from|preceding period/)
  })

  it('keeps the imports view compact and distinguishes unlinked, pending, empty and mismatched sources', () => {
    const compact = render({ compact: true })
    expect(compact).toContain('400 sessions')
    expect(compact).not.toMatch(/<table|Changes from|recommendations|What to check next/)
    expect(render({ compact: true, traffic: null })).toBe('')
    expect(render({ traffic: null })).toContain('Set up Google Analytics')
    const empty = { ...current, days: 0, channels: [] }
    expect(render({ traffic: empty })).toContain('No traffic records')
    expect(render({ traffic: { ...empty, lastSyncedAt: null } })).toContain('Waiting for the first successful import')
    const mismatch = render({ scope: { ...scope, account: '999' } })
    expect(mismatch).toContain('does not match')
    expect(mismatch).not.toContain('Example website')
  })
})
