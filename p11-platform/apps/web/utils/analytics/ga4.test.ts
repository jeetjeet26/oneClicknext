import { afterEach, describe, expect, it, vi } from 'vitest'
import { listAnalyticsProperties, verifyAnalyticsProperty } from './ga4'

const grant = { clientId: 'app', clientSecret: 'secret', refreshToken: 'grant', revision: 1, authorizedAt: '2026-01-01' }
type DB = Parameters<typeof verifyAnalyticsProperty>[0]
const db = { rpc: async (name: string) => ({ data: name === 'read_ga4_credentials' ? grant : null, error: null }) } as unknown as DB
const token = () => Response.json({ access_token: 'token' })
const resource = (id: string) => Response.json({ name: 'properties/' + id, displayName: 'Property', timeZone: 'America/Los_Angeles' })
const emptyReport = {
  kind: 'analyticsData#runReport',
  metadata: { currencyCode: 'USD', timeZone: 'America/Los_Angeles' },
  dimensionHeaders: [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }],
  metricHeaders: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'keyEvents' }],
}

describe('GA4 property discovery and verification', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads all pages and refuses a repeating cursor', async () => {
    const page = (id: string, next?: string) => Response.json({
      accountSummaries: [{ displayName: 'Agency', propertySummaries: [{ property: 'properties/' + id, displayName: id }] }],
      nextPageToken: next,
    })
    const fetcher = vi.fn().mockResolvedValueOnce(page('123', 'two')).mockResolvedValueOnce(page('222'))
    vi.stubGlobal('fetch', fetcher)
    expect(await listAnalyticsProperties('token', new AbortController().signal)).toEqual([
      { id: '123', name: '123 · Agency' }, { id: '222', name: '222 · Agency' },
    ])
    expect(fetcher.mock.calls[1][0]).toContain('pageToken=two')
    fetcher.mockResolvedValueOnce(page('123', 'two')).mockResolvedValueOnce(page('222', 'two'))
    await expect(listAnalyticsProperties('token', new AbortController().signal)).rejects.toThrow('incomplete')
  })

  it('uses numeric property IDs as labels only when a verified resource has no usable name', async () => {
    const page = (property: string) => Response.json({
      accountSummaries: [{ propertySummaries: [{ property }, { property: 'properties/456', displayName: '  ' }] }],
    })
    const fetcher = vi.fn().mockResolvedValueOnce(page('properties/123'))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    expect(await listAnalyticsProperties('token', signal)).toEqual([
      { id: '123', name: 'Property 123' }, { id: '456', name: 'Property 456' },
    ])
    for (const badId of ['0', '001', '123?view=1', '123/other', '123456789012345678901']) {
      fetcher.mockResolvedValueOnce(page('properties/' + badId))
      await expect(listAnalyticsProperties('token', signal, { firstOnly: true })).rejects.toThrow()
    }
  })

  it('requires the exact property and a successful reporting probe before linking', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(token()).mockResolvedValueOnce(resource('456'))
    vi.stubGlobal('fetch', fetcher)
    await expect(verifyAnalyticsProperty(db, 'org', '123')).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(2)
    fetcher.mockResolvedValueOnce(token()).mockResolvedValueOnce(resource('123')).mockResolvedValueOnce(new Response('', { status: 403 }))
    await expect(verifyAnalyticsProperty(db, 'org', '123')).rejects.toThrow()
    fetcher.mockResolvedValueOnce(token()).mockResolvedValueOnce(resource('123')).mockResolvedValueOnce(Response.json({
      ...emptyReport, rowCount: 3,
      rows: [{
        dimensionValues: [{ value: '20261214' }, { value: 'Direct' }],
        metricValues: [{ value: '4' }, { value: '2' }, { value: '0' }],
      }],
    }))
    expect(await verifyAnalyticsProperty(db, 'org', '123')).toEqual({ revision: 1, name: 'Property' })
  })

  it('verifies the scheduled traffic schema when a quiet day omits both rows and rowCount', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(token())
      .mockResolvedValueOnce(Response.json({ name: 'properties/123', timeZone: emptyReport.metadata.timeZone }))
      .mockResolvedValueOnce(Response.json(emptyReport))
    vi.stubGlobal('fetch', fetcher)
    expect(await verifyAnalyticsProperty(db, 'org', '123')).toEqual({ revision: 1, name: 'Property 123' })
    const [url, request] = fetcher.mock.calls[2]
    expect(url).toBe('https://analyticsdata.googleapis.com/v1beta/properties/123:runReport')
    expect(request.method).toBe('POST')
    expect(JSON.parse(request.body)).toEqual({
      dateRanges: [{ startDate: 'yesterday', endDate: 'yesterday' }],
      dimensions: emptyReport.dimensionHeaders, metrics: emptyReport.metricHeaders, keepEmptyRows: true, limit: '1',
    })
  })

  it.each([
    { kind: 'other' },
    { dimensionHeaders: undefined, metricHeaders: undefined },
    { dimensionHeaders: [{ name: 'date' }] },
    { metricHeaders: [{ name: 'sessions' }] },
    { metricHeaders: [...emptyReport.metricHeaders].reverse() },
    { metadata: { timeZone: 'UTC' } },
    { metadata: { ...emptyReport.metadata, subjectToThresholding: true } },
    { metadata: { ...emptyReport.metadata, schemaRestrictionResponse: { activeMetricRestrictions: [{}] } } },
    { rowCount: 1 },
    { rows: [{}], rowCount: 1 },
    { error: { code: 403 } },
  ])('rejects incomplete or restricted report %#', async change => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(token()).mockResolvedValueOnce(resource('123'))
      .mockResolvedValueOnce(Response.json({ ...emptyReport, ...change })))
    await expect(verifyAnalyticsProperty(db, 'org', '123')).rejects.toThrow()
  })
})
