import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from './route'

const ctx = vi.hoisted(() => ({ access: vi.fn(), user: vi.fn(), query: vi.fn() }))
vi.mock('@/utils/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: ctx.user } }) }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: () => ({ from: ctx.query }) }))
vi.mock('@/utils/services/auth-guard', () => ({ validatePropertyAccess: ctx.access }))
const id = 'bebd2761-8fcc-4a26-80a1-4233e167938d'
const req = () => new NextRequest('https://console.test/api/forgestudio/offers?propertyId=' + id)
describe('community offer picker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ctx.user.mockResolvedValue({ data: { user: { id: 'user' } } })
    ctx.access.mockResolvedValue({ authorized: true })
  })
  it('never looks up inventory without access', async () => {
    ctx.access.mockResolvedValue({ authorized: false })
    expect((await GET(req())).status).toBe(403)
    expect(ctx.query).not.toHaveBeenCalled()
  })
  it('only includes current approved active inventory in the selected community', async () => {
    const item = { id: 'plan', move_in_specials: 'Published offer' }
    const db = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi
        .fn()
        .mockResolvedValue({
          data: [
            item,
            { ...item, move_in_specials: '' },
            { ...item, expires_at: '2010-01-01' },
            { ...item, effective_at: '2100-01-01' },
          ],
        }),
    }
    ctx.query.mockReturnValue(db)
    const result = await GET(req())
    expect(await result.json()).toEqual({ offers: [item] })
    expect(db.eq.mock.calls).toEqual([
      ['property_id', id],
      ['active', true],
      ['review_status', 'approved'],
    ])
    expect(result.headers.get('Cache-Control')).toContain('no-store')
  })
})
