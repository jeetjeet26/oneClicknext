import { afterEach, describe, expect, it, vi } from 'vitest'
import { listAnalyticsProperties, verifyAnalyticsProperty } from './ga4'

const grant = { clientId: 'app', clientSecret: 'secret', refreshToken: 'grant', revision: 1, authorizedAt: '2026-01-01' }
const db = { rpc: async () => ({ data: grant, error: null }) } as unknown as Parameters<typeof verifyAnalyticsProperty>[0]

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

  it('requires the exact property and a successful reporting probe before linking', async () => {
    const token = () => Response.json({ access_token: 'token' })
    const resource = (id: string) => Response.json({ name: 'properties/' + id, displayName: 'Property', timeZone: 'UTC' })
    const fetcher = vi.fn().mockResolvedValueOnce(token()).mockResolvedValueOnce(resource('456'))
    vi.stubGlobal('fetch', fetcher)
    await expect(verifyAnalyticsProperty(db, 'org', '123')).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(2)
    fetcher.mockResolvedValueOnce(token()).mockResolvedValueOnce(resource('123')).mockResolvedValueOnce(new Response('', { status: 403 }))
    await expect(verifyAnalyticsProperty(db, 'org', '123')).rejects.toThrow()
    fetcher.mockResolvedValueOnce(token()).mockResolvedValueOnce(resource('123')).mockResolvedValueOnce(Response.json({ metricHeaders: [{ name: 'sessions' }] }))
    expect(await verifyAnalyticsProperty(db, 'org', '123')).toEqual({ revision: 1, name: 'Property' })
  })
})
