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
      limit: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: [{ charged_units: 45 }] }),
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
