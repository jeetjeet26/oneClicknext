import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrainError } from '@/utils/community-brain/contracts'
import { GET } from './route'

const mocks = vi.hoisted(() => ({
  brainActor: vi.fn(),
  brainRpc: vi.fn(),
  createServiceClient: vi.fn(),
  readMarketingFacts: vi.fn(),
}))
vi.mock('@/utils/community-brain/server', () => mocks)
vi.mock('@/utils/supabase/admin', () => mocks)
vi.mock('@/utils/analytics/read-marketing-facts', () => mocks)

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('portfolio summary', () => {
  it('requires an authenticated actor before any service reads', async () => {
    mocks.brainActor.mockRejectedValue(new BrainError('Sign in', 401))
    const response = await GET()
    expect(response.status).toBe(401)
    expect(mocks.createServiceClient).not.toHaveBeenCalled()
    expect(mocks.brainRpc).not.toHaveBeenCalled()
  })

  it('uses the same 30 completed UTC days for spend, leads and usage across leap day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2028-03-01T23:59:00Z'))
    mocks.brainActor.mockResolvedValue('actor')
    mocks.brainRpc.mockResolvedValue([{ id: 'allowed', name: 'Demo' }])
    const rows = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lt: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ count: 2, data: [] }),
      range: vi.fn().mockResolvedValue({ count: 1, data: [{ charged_units: 45 }] }),
      count: 2,
      data: [],
    }
    const db = { from: vi.fn().mockReturnValue(rows) }
    mocks.createServiceClient.mockReturnValue(db)
    mocks.readMarketingFacts.mockResolvedValue([
      { spend: 45, currency_code: 'USD' },
      { spend: 20, currency_code: 'USD' },
    ])
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(mocks.brainRpc).toHaveBeenCalledWith('brain_list_communities', {
      p_actor_id: 'actor',
      p_capability: 'read',
    })
    expect(rows.in).toHaveBeenCalledWith('id', ['allowed'])
    expect(rows.eq.mock.calls.filter(([key]) => key === 'property_id')).toEqual(
      Array(6).fill(['property_id', 'allowed']),
    )
    expect(mocks.readMarketingFacts).toHaveBeenCalledWith(db, {
      propertyId: 'allowed',
      startDate: '2028-01-31',
      endDate: '2028-02-29',
    })
    expect(rows.gte.mock.calls.map((call) => call[1]).sort()).toEqual([
      '2028-01-01T00:00:00.000Z',
      '2028-01-31T00:00:00.000Z',
      '2028-01-31T00:00:00.000Z',
    ])
    expect(rows.lt.mock.calls.map((call) => call[1]).sort()).toEqual([
      '2028-01-31T00:00:00.000Z',
      '2028-03-01T00:00:00.000Z',
      '2028-03-01T00:00:00.000Z',
    ])
    expect(await response.json()).toMatchObject({
      days: 30,
      communities: [{ id: 'allowed', spend: 65, aiTokens: 45 }],
    })
  })
})

type Result = { data: unknown[]; count: number | null; error?: string }
type Read = { table: string; ids?: string[]; id?: string; status?: string; offset?: number }
function portfolioFixture(read: (query: Read) => Result, ids = ['a', 'b']) {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2028-03-01T23:59:00Z'))
  mocks.brainActor.mockResolvedValue('actor')
  mocks.brainRpc.mockResolvedValue(ids.map((id) => ({ id, name: id })))
  mocks.readMarketingFacts.mockResolvedValue([])
  const requests: Read[] = []
  const db = {
    from(table: string) {
      const q: Read = { table }
      requests.push(q)
      return {
        select() {
          return this
        },
        order() {
          return this
        },
        gte() {
          return this
        },
        lt() {
          return this
        },
        limit() {
          return this
        },
        in(_key: string, values: string[]) {
          q.ids = values
          return this
        },
        eq(key: string, value: string) {
          if (key === 'property_id') q.id = value
          else q.status = value
          return this
        },
        range(offset: number) {
          q.offset = offset
          return this
        },
        then(resolve: (result: Result) => unknown) {
          return Promise.resolve(read(q)).then(resolve)
        },
      }
    },
  }
  mocks.createServiceClient.mockReturnValue(db)
  return requests
}

it('batches only authorized IDs and preserves community-specific coverage, dates and queue totals', async () => {
  const requests = portfolioFixture(({ table, status }) => {
    const result = (data: unknown[]) => ({ count: data.length, data })
    if (table === 'leads' && !status)
      return result([
        { id: 'l1', property_id: 'a', created_at: '2028-01-30T23:59:59Z' },
        { id: 'l2', property_id: 'b', created_at: '2028-01-31T00:00:00Z' },
      ])
    if (table === 'leads') return result([{ id: 'pending', property_id: 'b', created_at: '2027-12-01T00:00:00Z' }])
    if (table === 'reviews') return result([{ id: 'r1', property_id: 'a', updated_at: '2028-01-09T00:00:00Z' }])
    if (table === 'luma_model_allowance_settlements')
      return result([{ model_id: 'm', property_id: 'b', charged_units: 91 }])
    if (table === 'ad_account_connections')
      return result([
        { id: 'g', property_id: 'a', platform: 'google_ads', account_id: 'private-google', is_active: true },
        { id: 'm', property_id: 'a', platform: 'meta_ads', account_id: 'private-meta', is_active: true },
      ])
    return result([])
  })
  mocks.readMarketingFacts.mockImplementation(async (_db, { propertyId }) =>
    propertyId === 'a'
      ? Array.from({ length: 30 }, (_, day) => ({
          date: new Date(Date.UTC(2028, 0, 31 + day)).toISOString().slice(0, 10),
          spend: 1,
          channel_id: 'google_ads',
          source_account_id: 'private-google',
          currency_code: 'USD',
        }))
      : [],
  )
  const body = await (await GET()).json()
  expect(requests).toHaveLength(6)
  expect(requests.every((r) => r.ids?.join(',') === 'a,b')).toBe(true)
  expect(mocks.readMarketingFacts.mock.calls.map(([, f]) => f.propertyId)).toEqual(['a', 'b'])
  expect(body.communities).toMatchObject([
    {
      id: 'a',
      leads: 0,
      previousLeads: 1,
      coverage: 'partial',
      spend: 30,
      sources: [{ days: 30 }, { days: 0 }],
      aiReplies: 0,
      newLeads: { count: 0 },
      replies: { count: 1 },
    },
    {
      id: 'b',
      leads: 1,
      previousLeads: 0,
      coverage: 'missing',
      spend: null,
      aiReplies: 1,
      aiTokens: 91,
      newLeads: { count: 1, oldest: '2027-12-01T00:00:00Z' },
      replies: { count: 0 },
    },
  ])
  expect(JSON.stringify(body)).not.toContain('private-')
})

it.each([
  { data: [{ id: 'unexpected', property_id: 'other' }], count: 1 },
  { data: [{ id: 'one', property_id: 'a' }], count: 2 },
  { data: [], count: 5000 },
  { data: [], count: null },
])('falls back for an invalid or oversized source and never publishes incomplete counts', async (invalid) => {
  const requests = portfolioFixture(({ table, id }) => {
    if (table !== 'reviews') return { data: [], count: 0 }
    if (!id) return invalid
    return id === 'a'
      ? { data: [{ updated_at: '2028-01-12' }], count: 7 }
      : { data: [], count: null, error: 'unavailable' }
  })
  const body = await (await GET()).json()
  expect(requests.filter((r) => r.id).map((q) => q.id)).toEqual(['a', 'b'])
  expect(body.communities).toMatchObject([
    { id: 'a', replies: { count: 7, oldest: '2028-01-12' } },
    { id: 'b', replies: null },
  ])
})

it('counts second-page settlements and bounds simultaneous guarded reads', async () => {
  const ids = Array.from({ length: 13 }, (_, i) => String(i))
  const requests = portfolioFixture(
    ({ table, offset }) =>
      table === 'luma_model_allowance_settlements'
        ? {
            count: 1001,
            data: Array.from({ length: offset ? 1 : 1000 }, (_, i) => ({
              model_id: String(i + (offset ?? 0)),
              property_id: '1',
              charged_units: 2,
            })),
          }
        : { data: [], count: 0 },
    ids,
  )
  let active = 0,
    peak = 0
  mocks.readMarketingFacts.mockImplementation(async () => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return []
  })
  const body = await (await GET()).json()
  expect(peak).toBe(8)
  expect(mocks.readMarketingFacts).toHaveBeenCalledTimes(ids.length)
  expect(body.communities[1]).toMatchObject({ aiReplies: 1001, aiTokens: 2002 })
  expect(requests.filter((q) => q.table === 'luma_model_allowance_settlements').map((q) => q.offset)).toEqual([
    0, 1000,
  ])
})
