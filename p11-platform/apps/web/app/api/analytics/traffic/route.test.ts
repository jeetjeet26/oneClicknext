import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), rpc: vi.fn() }))
vi.mock('@/utils/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.auth } }) }))
vi.mock('@/utils/services/auth-guard', () => ({ validatePropertyAccess: mocks.access }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: () => ({ rpc: mocks.rpc }) }))

const propertyId = '11111111-1111-4111-8111-111111111111'
const request = (end = '2025-01-31') => new NextRequest('https://example.com/api/analytics/traffic?' + new URLSearchParams({
  propertyId, start: '2025-01-01', end,
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ data: { user: { id: 'actor' } } })
  mocks.access.mockResolvedValue({ authorized: true })
  mocks.rpc.mockResolvedValue({ data: { days: 1, channels: [{ channel: 'Organic Search', sessions: 21 }] } })
})

it('requires explicit community permission before reading traffic', async () => {
  mocks.access.mockResolvedValue({ authorized: false })
  expect((await GET(request())).status).toBe(403)
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it('refuses invalid and overlong ranges', async () => {
  for (const end of ['2025-02-30', '2024-12-31', '2026-01-02']) {
    expect((await GET(request(end))).status).toBe(400)
  }
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it('returns only traffic for the authorized property and selected dates', async () => {
  const result = await GET(request())
  expect(mocks.access).toHaveBeenCalledWith('actor', propertyId)
  expect(mocks.rpc).toHaveBeenCalledWith('read_ga4_traffic', { p_property_id: propertyId, p_start: '2025-01-01', p_end: '2025-01-31' })
  expect(result.headers.get('cache-control')).toContain('no-store')
  expect(await result.json()).toMatchObject({ propertyId, traffic: { days: 1 } })
})

it('distinguishes a failed read from an unlinked source', async () => {
  mocks.rpc.mockResolvedValue({ error: new Error('internal') })
  expect((await GET(request())).status).toBe(503)
  mocks.rpc.mockResolvedValue({ data: null })
  expect(await (await GET(request())).json()).toMatchObject({ traffic: null })
})
