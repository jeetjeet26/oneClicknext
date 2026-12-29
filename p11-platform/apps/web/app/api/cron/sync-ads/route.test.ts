import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ client: vi.fn(), start: vi.fn(), finish: vi.fn(), google: vi.fn(), meta: vi.fn(), ga4: vi.fn(), executor: vi.fn() }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: mocks.client }))
vi.mock('@/utils/services/cron-job-runs', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/services/cron-job-runs')>(),
  startCronJobRun: mocks.start, finishCronJobRun: mocks.finish,
}))
vi.mock('@/app/api/integrations/google-ads/sync/queue', () => ({ syncGoogleAdsConnection: mocks.google }))
vi.mock('@/app/api/integrations/meta-ads/sync/queue', () => ({ syncMetaAdsConnection: mocks.meta }))
vi.mock('@/utils/marketvision/queue-ad-connection', () => ({ queueAdConnection: mocks.ga4 }))
vi.mock('@/utils/services/shared-executor', () => ({ runSharedExecutorJob: mocks.executor }))
import { GET } from './route'

const google = { id: 'google-1', property_id: 'property-1', org_id: 'org-1', platform: 'google_ads', account_id: '123' }
const meta = { ...google, id: 'meta-1', platform: 'meta_ads', account_id: '456' }
const recorded: string[] = []
const request = (token = 'expected-secret') => new NextRequest('http://localhost/api/cron/sync-ads', { headers: { authorization: `Bearer ${token}` } })
type Row = { id: string; [column: string]: unknown }
type Page = { data: unknown[] | null; error: unknown; count: number | null }
// Emulates keyset pagination: filters by `.gt('id', cursor)`, orders by id and
// honours `.limit()`. `scans` lets a test vary the reported count per full scan.
function inventory(rows: Row[], options: { error?: unknown; counts?: Array<number | null> } = {}) {
  const queries: Array<{ gt: string | null; limit: number | null; count: boolean }> = []
  let scan = -1
  const from = vi.fn(() => ({
    select: vi.fn((_columns: string, opts?: { count?: string }) => {
      const state = { gt: null as string | null, limit: null as number | null, count: opts?.count === 'exact' }
      if (state.count) scan += 1
      const builder = {
        eq: vi.fn(() => builder),
        gt: vi.fn((_column: string, value: string) => { state.gt = value; return builder }),
        order: vi.fn(() => builder),
        limit: vi.fn((value: number) => { state.limit = value; return builder }),
        then: (resolve: (page: Page) => unknown, reject?: (error: unknown) => unknown) => {
          queries.push({ ...state })
          const sorted = [...rows].sort((a, b) => a.id.localeCompare(b.id)).filter(row => state.gt === null || row.id > state.gt)
          const page = sorted.slice(0, state.limit ?? sorted.length)
          const counts = options.counts
          const count = state.count ? (counts ? counts[Math.min(scan, counts.length - 1)] : rows.length) : null
          return Promise.resolve<Page>({ data: options.error ? null : page, error: options.error ?? null, count }).then(resolve, reject)
        },
      }
      return builder
    }),
  }))
  mocks.client.mockReturnValue({ from })
  return { queries, from }
}
function connections(data: Row[], error: unknown = null, count: number | null = data.length) {
  return inventory(data, { error, counts: [count] })
}

describe('scheduled ad sync outcomes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('CRON_SECRET', 'expected-secret')
    recorded.length = 0
    mocks.start.mockResolvedValue({ id: 'run-1', jobName: 'sync-ads', startedAtMs: 0 })
    mocks.finish.mockResolvedValue(true)
    mocks.executor.mockImplementation(async ({ execute }: { execute: () => Promise<unknown> }) => {
      try { const value = await execute(); recorded.push('succeeded'); return value }
      catch (error) { recorded.push('failed'); throw error }
    })
    connections([google, meta])
    mocks.google.mockResolvedValue({ synced: 7 })
    mocks.meta.mockResolvedValue({ synced: 4 })
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

  it.each(['', 'wrong-secret'])('rejects a missing or incorrect secret before recording or executing', async secret => {
    if (!secret) vi.stubEnv('CRON_SECRET', '')
    expect((await GET(request(secret || 'expected-secret'))).status).toBe(401)
    expect(mocks.start).not.toHaveBeenCalled()
    expect(mocks.client).not.toHaveBeenCalled()
    expect(mocks.executor).not.toHaveBeenCalled()
  })
  it('schedules the linked Analytics property through the same durable job path', async () => {
    connections([{ ...google, id: 'ga4-1', platform: 'ga4' }])
    mocks.ga4.mockResolvedValue({ synced: 0, accepted: true, jobId: 'website' })
    expect(await (await GET(request())).json()).toMatchObject({ success: true, totalQueued: 1, failures: 0 })
    expect(mocks.ga4).toHaveBeenCalledWith('ga4', 'ga4-1', google.account_id, google.property_id, 30)
    expect(mocks.google).not.toHaveBeenCalled()
    expect(mocks.meta).not.toHaveBeenCalled()
  })
  it('widens the provider lookback only when the last successful check is stale', async () => {
    connections([{ ...google, last_synced_at: new Date(Date.now() - 8 * 86_400_000).toISOString() },
      { ...meta, last_synced_at: new Date(Date.now() - 3_600_000).toISOString() }])
    await GET(request())
    expect(mocks.google).toHaveBeenCalledWith(google.id, google.account_id, google.property_id, 14)
    expect(mocks.meta).toHaveBeenCalledWith(meta.id, meta.account_id, meta.property_id, 7)
  })
  it('does not sync without a durable cron run', async () => {
    mocks.start.mockResolvedValue(null)
    expect((await GET(request())).status).toBe(503)
    expect(mocks.client).not.toHaveBeenCalled()
    expect(mocks.google).not.toHaveBeenCalled()
  })
  it('reports durable dispatch as queued work, without claiming provider imports are complete', async () => {
    mocks.google.mockResolvedValue({ synced: 0, accepted: true, jobId: 'google-job' })
    mocks.meta.mockResolvedValue({ synced: 0, accepted: true, jobId: 'meta-job' })
    const response = await GET(request())
    expect(await response.json()).toMatchObject({ success: true, totalQueued: 2, totalSynced: 0 })
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ summary: expect.objectContaining({ totalQueued: 2, totalSynced: 0 }) }))
  })
  it('does not run a silently truncated account inventory', async () => {
    const scan = connections([google], null, 1001)
    expect((await GET(request())).status).toBe(503)
    expect(mocks.google).not.toHaveBeenCalled(); expect(mocks.executor).not.toHaveBeenCalled()
    expect(scan.queries.filter(query => query.count)).toHaveLength(2)
  })
  it('pages through more than 1,000 active connections by id without failing closed', async () => {
    const rows = Array.from({ length: 1250 }, (_, index) => ({
      ...google, id: `conn-${String(index).padStart(5, '0')}`, account_id: String(index),
    }))
    const scan = inventory(rows)
    mocks.google.mockResolvedValue({ synced: 0, accepted: true, jobId: 'job' })
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, totalConnections: 1250, totalQueued: 1250, failures: 0 })
    expect(scan.queries).toEqual([
      { gt: null, limit: 500, count: true },
      { gt: 'conn-00499', limit: 500, count: false },
      { gt: 'conn-00999', limit: 500, count: false },
    ])
    expect(mocks.google).toHaveBeenCalledTimes(1250)
    expect(new Set(mocks.google.mock.calls.map(call => call[0])).size).toBe(1250)
  })
  it('retries a mismatched paginated scan once and continues when the recount agrees', async () => {
    const scan = inventory([google, meta], { counts: [3, 2] })
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(scan.queries.filter(query => query.count)).toHaveLength(2)
    expect(mocks.executor).toHaveBeenCalledTimes(2)
  })
  it('fails closed with 503 when the paginated scan still mismatches after one retry', async () => {
    const rows = Array.from({ length: 1250 }, (_, index) => ({ ...google, id: `conn-${String(index).padStart(5, '0')}` }))
    const scan = inventory(rows, { counts: [1251, 1249] })
    const response = await GET(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'The complete account inventory could not be confirmed. No accounts were queued.' })
    expect(scan.queries.filter(query => query.count)).toHaveLength(2)
    expect(scan.queries).toHaveLength(6)
    expect(mocks.executor).not.toHaveBeenCalled()
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'failed', summary: { operation: 'fetch_connections' } }))
  })
  it('records an empty schedule accurately', async () => {
    connections([])
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ message: 'No connections to sync', synced: 0 })
    expect(mocks.executor).not.toHaveBeenCalled()
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'success', summary: { totalConnections: 0, totalSynced: 0, failures: 0 } }))
  })
  it('records success only when all providers succeed, including a valid zero-row sync', async () => {
    mocks.google.mockResolvedValue({ synced: 0 })
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, status: 'success', totalSynced: 4, failures: 0 })
    expect(recorded).toEqual(['succeeded', 'succeeded'])
  })
  it('retries transient failures and records mixed results as partial in both response and cron history', async () => {
    mocks.google.mockResolvedValueOnce({ synced: 0, error: 'Temporary outage', retryable: true }).mockResolvedValueOnce({ synced: 7 })
    mocks.meta.mockResolvedValue({ synced: 0, error: 'Bad credentials', retryable: false })
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: false, status: 'partial', totalSynced: 7, failures: 1, permanentFailures: 1 })
    expect(mocks.google).toHaveBeenCalledTimes(2)
    expect(mocks.meta).toHaveBeenCalledTimes(1)
    // Dispatches run concurrently, so ledger completion order is not start order.
    expect([...recorded].sort()).toEqual(['failed', 'succeeded'])
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'partial' }))
    expect(mocks.executor).toHaveBeenCalledWith(expect.objectContaining({ domain: 'cron.sync-ads', propertyId: 'property-1', orgId: 'org-1', dedupeKey: 'run-1:google-1' }))
  })
  it('returns failure when every account fails', async () => {
    mocks.google.mockResolvedValue({ synced: 0, error: 'Unauthorized', retryable: false })
    mocks.meta.mockResolvedValue({ synced: 0, error: 'Unavailable', retryable: false })
    const response = await GET(request())
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ success: false, status: 'failed', totalSynced: 0, failures: 2 })
    expect(recorded).toEqual(['failed', 'failed'])
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'failed' }))
  })
  it('retains rows imported before a batch failure as a partial result', async () => {
    connections([google])
    mocks.google.mockResolvedValue({ synced: 3, error: 'Second batch failed', retryable: false })
    const response = await GET(request())
    expect(await response.json()).toMatchObject({ success: false, status: 'partial', totalSynced: 3, failures: 1 })
    expect(recorded).toEqual(['failed'])
  })
  it('preserves partial writes instead of obscuring them with an automatic retry', async () => {
    connections([google])
    mocks.google.mockResolvedValueOnce({ synced: 3, error: 'Second batch temporarily unavailable', retryable: true }).mockResolvedValueOnce({ synced: 0, error: 'Provider unavailable', retryable: false })
    const response = await GET(request())
    expect(await response.json()).toMatchObject({ status: 'partial', totalSynced: 3, retryableFailures: 1 })
    expect(mocks.google).toHaveBeenCalledTimes(1)
  })
  it('continues independent accounts after an unexpected failure', async () => {
    mocks.google.mockRejectedValue(new Error('Unexpected provider exception'))
    const response = await GET(request())
    expect(await response.json()).toMatchObject({ success: false, status: 'partial', totalSynced: 4 })
    expect(mocks.meta).toHaveBeenCalledTimes(1)
    expect([...recorded].sort()).toEqual(['failed', 'succeeded'])
  })
  it('does not bypass the ledger when ownership is missing', async () => {
    connections([{ ...google, org_id: null }])
    expect((await GET(request())).status).toBe(502)
    expect(mocks.google).not.toHaveBeenCalled()
    expect(mocks.executor).not.toHaveBeenCalled()
  })
  it('records a database query failure without starting provider calls', async () => {
    connections([], { message: 'Database failure' })
    expect((await GET(request())).status).toBe(500)
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'failed' }))
    expect(mocks.executor).not.toHaveBeenCalled()
  })

  it('dispatches with bounded concurrency in deterministic id order', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({ ...google, id: `conn-${String(11 - index).padStart(2, '0')}`, account_id: String(index) }))
    connections(rows)
    let inFlight = 0
    let peak = 0
    const started: string[] = []
    mocks.google.mockImplementation(async (id: string) => {
      started.push(id)
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise(resolve => setTimeout(resolve, 5))
      inFlight -= 1
      return { synced: 0, accepted: true, jobId: id }
    })
    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ success: true, totalConnections: 12, totalQueued: 12, deferred: 0 })
    expect(peak).toBe(5)
    expect(started).toEqual([...started].sort())
    expect(body.results.map((result: { jobId: string }) => result.jobId)).toEqual(rows.map(row => row.id).sort())
  })

  it('stops starting dispatches at the time budget and records the remainder as deferred', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({ ...google, id: `conn-${String(index).padStart(2, '0')}` }))
    connections(rows)
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    mocks.google.mockImplementation(async (id: string) => {
      // The fifth started dispatch pushes the clock past the 240 s budget.
      if (id === 'conn-04') now += 240_000
      await Promise.resolve()
      return { synced: 0, accepted: true, jobId: id }
    })
    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ success: false, status: 'partial', totalQueued: 5, deferred: 7 })
    expect(body.deferredConnections.map((item: { connectionId: string }) => item.connectionId)).toEqual(rows.slice(5).map(row => row.id))
    expect(mocks.google).toHaveBeenCalledTimes(5)
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      status: 'partial',
      error: expect.stringContaining('7 connection(s) deferred'),
      summary: expect.objectContaining({ deferred: 7, totalQueued: 5, deferredConnectionIds: rows.slice(5).map(row => row.id) }),
    }))
  })

  it('dispatches never-synced and oldest-synced connections first, tie-breaking by id', async () => {
    const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString()
    connections([
      { ...google, id: 'a-recent', last_synced_at: at(1) },
      { ...google, id: 'b-never', last_synced_at: null },
      { ...google, id: 'c-oldest', last_synced_at: at(48) },
      { ...google, id: 'd-invalid', last_synced_at: 'not-a-date' },
      { ...google, id: 'e-older', last_synced_at: at(24) },
      { ...google, id: 'f-older-tie', last_synced_at: at(24) },
    ])
    const started: string[] = []
    mocks.google.mockImplementation(async (id: string) => { started.push(id); return { synced: 0, accepted: true, jobId: id } })
    const body = await (await GET(request())).json()
    expect(started.slice(0, 5)).toEqual(['b-never', 'd-invalid', 'c-oldest', 'e-older', 'f-older-tie'])
    expect(body.results.map((result: { jobId: string }) => result.jobId)).toEqual(['b-never', 'd-invalid', 'c-oldest', 'e-older', 'f-older-tie', 'a-recent'])
  })

  it('does not starve deferred connections across consecutive time-budgeted runs', async () => {
    const base = Date.parse('2026-12-01T00:00:00.000Z')
    // Eleven connections, all last synced at the same time a day earlier.
    const rows: Array<Row & { last_synced_at: string | null }> = Array.from({ length: 11 }, (_, index) => ({
      ...google, id: `conn-${String(index).padStart(2, '0')}`, account_id: String(index),
      last_synced_at: new Date(base - 86_400_000).toISOString(),
    }))
    let now = base
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const runOnce = async () => {
      connections(rows.map(row => ({ ...row })))
      const runStartedAt = now
      const started: string[] = []
      mocks.google.mockImplementation(async (id: string) => {
        started.push(id)
        // The fifth dispatch of each run exhausts the 240 s budget.
        if (started.length === 5) now = runStartedAt + 240_000
        await Promise.resolve()
        // A dispatched import refreshes the connection's last_synced_at.
        const row = rows.find(item => item.id === id)!
        row.last_synced_at = new Date(now).toISOString()
        return { synced: 0, accepted: true, jobId: id }
      })
      const body = await (await GET(request())).json()
      return { started, body }
    }

    const first = await runOnce()
    expect(first.started).toEqual(rows.slice(0, 5).map(row => row.id))
    expect(first.body).toMatchObject({ status: 'partial', totalQueued: 5, deferred: 6 })
    const deferredByFirstRun = first.body.deferredConnections.map((item: { connectionId: string }) => item.connectionId)
    expect(deferredByFirstRun).toEqual(rows.slice(5).map(row => row.id))

    now += 6 * 3_600_000 // next scheduled tick
    const second = await runOnce()
    // The six accounts deferred by run #1 go first; run #1's five are now the freshest.
    expect(second.started.slice(0, 5)).toEqual(deferredByFirstRun.slice(0, 5))
    expect(second.body.results.map((result: { jobId: string }) => result.jobId)).toEqual(deferredByFirstRun.slice(0, 5))
    expect(second.body.deferredConnections.map((item: { connectionId: string }) => item.connectionId))
      .toEqual([deferredByFirstRun[5], ...rows.slice(0, 5).map(row => row.id)])

    now += 6 * 3_600_000
    const third = await runOnce()
    // The last never-reached account from run #1 is first in line on run #3.
    expect(third.started[0]).toBe(deferredByFirstRun[5])
    expect(third.started).not.toContain(deferredByFirstRun[0])
  })

  it('returns 503 with the queued summary when the run ledger cannot be finished', async () => {
    mocks.google.mockResolvedValue({ synced: 0, accepted: true, jobId: 'google-job' })
    mocks.meta.mockResolvedValue({ synced: 0, accepted: true, jobId: 'meta-job' })
    mocks.finish.mockResolvedValue(false)
    const response = await GET(request())
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body).toMatchObject({ success: false, ledgerRecorded: false, status: 'success', totalQueued: 2, totalConnections: 2 })
    expect(body.results.map((result: { jobId: string }) => result.jobId)).toEqual(['google-job', 'meta-job'])
    expect(body.error).toContain('could not be recorded')
  })

  it.each([
    ['empty inventory', () => connections([])],
    ['query failure', () => connections([], { message: 'Database failure' })],
    ['unconfirmed inventory', () => connections([google], null, 5)],
  ])('returns 503 when the ledger cannot be finished after %s', async (_label, setup) => {
    setup()
    mocks.finish.mockResolvedValue(false)
    const response = await GET(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ ledgerRecorded: false, totalQueued: 0 })
  })

  it('returns 503 when the ledger cannot be finished after an unexpected error', async () => {
    mocks.client.mockImplementation(() => { throw new Error('client unavailable') })
    mocks.finish.mockResolvedValue(false)
    const response = await GET(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ ledgerRecorded: false, status: 'failed' })
  })
})
