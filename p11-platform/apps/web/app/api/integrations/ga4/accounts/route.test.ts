import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { GET } from './route'
import { POST } from '../../ad-connections/route'

const mocks = vi.hoisted(() => ({ operator: vi.fn(), from: vi.fn(), auth: vi.fn(), rpc: vi.fn(), access: vi.fn(),
  allowed: vi.fn(), verify: vi.fn(), listing: vi.fn(), analyticsAccess: vi.fn(), grant: vi.fn(), log: vi.fn() }))
vi.mock('@/utils/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.auth } }) }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: () => ({ from: mocks.from, rpc: mocks.rpc }) }))
vi.mock('@/utils/services/auth-guard', () => ({ validatePropertyManagerAccess: mocks.access }))
vi.mock('@/utils/services/platform-operator', () => ({ isPlatformOperator: mocks.allowed }))
vi.mock('@/utils/marketvision/google-ads-operator', () => ({ googleAdsOperator: mocks.operator }))
vi.mock('@/utils/audit', () => ({ logAuditEvent: mocks.log }))
vi.mock('@/utils/analytics/ga4', () => ({
  verifyAnalyticsProperty: mocks.verify, readAnalyticsGrant: mocks.grant, analyticsAccess: mocks.analyticsAccess,
  listAnalyticsProperties: mocks.listing,
}))

const input = { platform: 'ga4', account_id: '123', account_name: 'untrusted', property_id: 'community' }
const request = () => new NextRequest('https://example.com/api/integrations/ad-connections', {
  method: 'POST', body: JSON.stringify(input),
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ data: { user: { id: 'actor' } } })
  mocks.allowed.mockReturnValue(true)
  mocks.access.mockResolvedValue({ authorized: true })
  mocks.operator.mockResolvedValue({ orgId: 'agency', db: { from: mocks.from } })
  mocks.from.mockImplementation((name: string) => {
    const query = {
      select: () => query, eq: () => query, single: async () => ({ data: { org_id: 'agency', role: 'admin', name: 'Community' } }),
      ...(name === 'ad_account_connections' ? { data: [{ account_id: '456' }], count: 1 } : {}),
    }
    return query
  })
  mocks.grant.mockResolvedValue({ refreshToken: 'private' })
  mocks.analyticsAccess.mockResolvedValue('private')
  mocks.listing.mockResolvedValue([{ id: '123', name: 'Home' }, { id: '456', name: 'Linked' }])
  mocks.verify.mockResolvedValue({ name: 'Home', revision: 3 })
  mocks.rpc.mockResolvedValue({ data: { id: 'connection', property_id: 'community', account_id: '123' } })
})

it('does not expose agency inventory or provision a property for a manager', async () => {
  mocks.operator.mockResolvedValue(null)
  mocks.allowed.mockReturnValue(false)
  expect((await GET()).status).toBe(403)
  expect((await POST(request())).status).toBe(403)
  expect(mocks.grant).not.toHaveBeenCalled()
  expect(mocks.verify).not.toHaveBeenCalled()
})

it('exposes link status, never credentials', async () => {
  expect(await (await GET()).json()).toEqual({ configured: true, accounts: [
    { id: '123', name: 'Home', linked: false }, { id: '456', name: 'Linked', linked: true },
  ] })
})

it('checks property scope and provider access, then saves trusted Analytics identity', async () => {
  mocks.access.mockResolvedValueOnce({ authorized: false })
  expect((await POST(request())).status).toBe(403)
  expect(mocks.verify).not.toHaveBeenCalled()
  mocks.verify.mockResolvedValueOnce(null)
  expect((await POST(request())).status).toBe(409)
  expect(mocks.rpc).not.toHaveBeenCalled()
  expect((await POST(request())).status).toBe(201)
  expect(mocks.rpc).toHaveBeenCalledWith('link_ga4_property', {
    p_actor_id: 'actor', p_org_id: 'agency', p_property_id: 'community', p_revision: 3, p_account_id: '123', p_account_name: 'Home',
  })
})

it('does not confirm a mismatched link or duplicate', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { id: 'connection', property_id: 'other', account_id: '123' } })
    .mockResolvedValueOnce({ error: { code: '23505' } })
  expect((await POST(request())).status).toBe(409)
  expect((await POST(request())).status).toBe(409)
  expect(mocks.log).not.toHaveBeenCalled()
})

it.each(['375923196', '351353605', '387201270'])('never offers or accepts an entire shared source %s', async id => {
  mocks.listing.mockResolvedValue([{ id, name: 'Shared website' }])
  expect((await (await GET()).json()).accounts).toEqual([])
  const req = new NextRequest('https://example.com/api/integrations/ad-connections', {
    method: 'POST', body: JSON.stringify({ ...input, account_id: id }),
  })
  expect((await POST(req)).status).toBe(409)
  expect(mocks.verify).not.toHaveBeenCalled()
  expect(mocks.rpc).not.toHaveBeenCalled()
})
