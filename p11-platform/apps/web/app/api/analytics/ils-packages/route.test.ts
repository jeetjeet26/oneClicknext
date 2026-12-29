import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

type Call = [string, ...unknown[]]
const state = vi.hoisted(() => ({
  auth: vi.fn(),
  access: vi.fn(),
  manager: vi.fn(),
  pages: [] as unknown[],
  calls: [] as Call[][],
  results: {} as Record<string, unknown>,
}))
vi.mock('@/utils/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: state.auth } }) }))
vi.mock('@/utils/services/auth-guard', () => ({ validatePropertyAccess: state.access, validatePropertyManagerAccess: state.manager }))
vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: () => ({
    from(table: string) {
      const calls: Call[] = [['from', table]]
      state.calls.push(calls)
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'range', 'insert', 'delete', 'single'])
        q[m] = (...args: unknown[]) => { calls.push([m, ...args]); return q }
      q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        const kind = calls.some(c => c[0] === 'insert') ? 'insert' : calls.some(c => c[0] === 'delete') ? 'delete' : 'select'
        if (table === 'community_ils_packages' && kind === 'select' && state.pages.length)
          return Promise.resolve(state.pages.shift()).then(resolve, reject)
        return Promise.resolve(state.results[`${table}:${kind}`] ?? { data: null, error: { message: 'unexpected' } }).then(resolve, reject)
      }
      return q
    },
  }),
}))
import { DELETE, GET, POST } from './route'

const propertyId = '11111111-1111-4111-8111-111111111111'
const packageId = '22222222-2222-4222-8222-222222222222'
const row = { id: packageId, org_id: 'org-1', property_id: propertyId, source: 'zillow', label: 'Zillow Premium', monthly_spend: '450.00', effective_start: '2026-12-01', effective_end: null, notes: null, created_by: 'user-1', created_at: 't', updated_at: 't' }
const body = { propertyId, source: 'zillow', label: 'Zillow Premium', monthlySpend: 450, effectiveStart: '2026-12-01', effectiveEnd: null }
const url = (q: string) => `http://localhost/api/analytics/ils-packages${q}`
const get = (q = `?propertyId=${propertyId}`) => GET(new NextRequest(url(q)))
const post = (value: unknown = body) => POST(new NextRequest(url(''), { method: 'POST', body: JSON.stringify(value) }))
const del = (q = `?id=${packageId}&propertyId=${propertyId}`) => DELETE(new NextRequest(url(q), { method: 'DELETE' }))
const packageCalls = () => state.calls.filter(c => c[0][1] === 'community_ils_packages')
const pageRow = (i: number) => ({ ...row, id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, effective_start: `2026-${String((i % 12) + 1).padStart(2, '0')}-01`, source: `s${i % 7}` })

beforeEach(() => {
  vi.clearAllMocks()
  state.calls = []
  state.auth.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
  state.access.mockResolvedValue({ authorized: true, orgId: 'org-1' })
  state.manager.mockResolvedValue({ authorized: true, orgId: 'org-1' })
  state.pages = []
  state.results = {
    'properties:select': { data: { org_id: 'org-1' }, error: null },
    'community_ils_packages:select': { data: [row], error: null, count: 1 },
    'community_ils_packages:insert': { data: row, error: null },
    'community_ils_packages:delete': { data: [{ id: packageId }], error: null },
  }
})

describe('ILS packages API authentication and access', () => {
  it.each([['GET', get], ['POST', () => post()], ['DELETE', () => del()]] as const)('%s requires sign-in', async (_, call) => {
    state.auth.mockResolvedValue({ data: { user: null }, error: null })
    expect((await call()).status).toBe(401)
    expect(packageCalls()).toEqual([])
  })
  it('GET rejects non-members', async () => {
    state.access.mockResolvedValue({ authorized: false })
    expect((await get()).status).toBe(403)
    expect(state.access).toHaveBeenCalledWith('user-1', propertyId)
    expect(packageCalls()).toEqual([])
  })
  it.each([['POST', () => post()], ['DELETE', () => del()]] as const)('%s rejects non-members and viewers', async (_, call) => {
    state.access.mockResolvedValue({ authorized: false })
    state.manager.mockResolvedValue({ authorized: false, error: 'Requires admin or manager role' })
    expect((await call()).status).toBe(403)
    expect(state.manager).toHaveBeenCalledWith('user-1', propertyId)
    expect(packageCalls()).toEqual([])
  })
  it.each([['POST', () => post()], ['DELETE', () => del()]] as const)('%s denies a manager whose community grant is read-only', async (_, call) => {
    // Organization role and read access pass; only the community management grant is missing.
    state.access.mockResolvedValue({ authorized: true, orgId: 'org-1', role: 'manager' })
    state.manager.mockResolvedValue({ authorized: false, error: 'Community management access is unavailable' })
    expect((await call()).status).toBe(403)
    expect(state.manager).toHaveBeenCalledWith('user-1', propertyId)
    expect(packageCalls()).toEqual([])
  })
  it.each([['POST', () => post()], ['DELETE', () => del()]] as const)('%s denies an authorization without a verified organization', async (_, call) => {
    state.manager.mockResolvedValue({ authorized: true })
    expect((await call()).status).toBe(403)
    expect(packageCalls()).toEqual([])
  })
  it('lets a read-only member read packages', async () => {
    state.manager.mockResolvedValue({ authorized: false })
    expect((await get()).status).toBe(200)
    expect(state.manager).not.toHaveBeenCalled()
  })
})

describe('GET /api/analytics/ils-packages', () => {
  it('requires a valid propertyId', async () => {
    expect((await get('?propertyId=nope')).status).toBe(400)
    expect((await get('')).status).toBe(400)
  })
  it('returns property and organization scoped packages read by id with an exact count', async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ packages: [{ id: packageId, propertyId, source: 'zillow', label: 'Zillow Premium', monthlySpend: 450, effectiveStart: '2026-12-01', effectiveEnd: null, notes: null, createdBy: 'user-1', createdAt: 't', updatedAt: 't' }] })
    const [query] = packageCalls()
    expect(query).toEqual(expect.arrayContaining([['eq', 'property_id', propertyId], ['eq', 'org_id', 'org-1']]))
    expect(query.filter(c => ['select', 'order', 'range'].includes(c[0] as string))).toEqual([
      ['select', expect.any(String), { count: 'exact' }], ['order', 'id', { ascending: true }], ['range', 0, 499],
    ])
  })
  it('reads every page past 500 rows and presents newest periods first', async () => {
    const all = Array.from({ length: 1203 }, (_, i) => pageRow(i))
    state.pages = [
      { data: all.slice(0, 500), error: null, count: 1203 },
      { data: all.slice(500, 1000), error: null, count: 1203 },
      { data: all.slice(1000), error: null, count: 1203 },
    ]
    const response = await get()
    expect(response.status).toBe(200)
    const { packages } = await response.json() as { packages: { id: string; effectiveStart: string; source: string }[] }
    expect(packages).toHaveLength(1203)
    expect(new Set(packages.map(p => p.id)).size).toBe(1203)
    const key = (p: { effectiveStart: string; source: string; id: string }) => [p.effectiveStart, p.source, p.id]
    for (let i = 1; i < packages.length; i++) {
      const [a, b] = [key(packages[i - 1]), key(packages[i])]
      expect(a[0] > b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))).toBe(true)
    }
    expect(packageCalls().map(c => c.find(x => x[0] === 'range'))).toEqual([['range', 0, 499], ['range', 500, 999], ['range', 1000, 1499]])
    expect(packageCalls().map(c => c.find(x => x[0] === 'select')?.[2])).toEqual([{ count: 'exact' }, { count: 'exact' }, { count: 'exact' }])
  })
  it('returns an empty list only for a confirmed zero count', async () => {
    state.results['community_ils_packages:select'] = { data: [], error: null, count: 0 }
    const response = await get()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ packages: [] })
  })
  it.each([
    ['a read failure', [{ data: null, error: { message: 'down' } }]],
    ['a missing count', [{ data: [row], error: null, count: null }]],
    ['more rows than the count', [{ data: [pageRow(1), pageRow(2)], error: null, count: 1 }]],
    ['a short read', [{ data: Array.from({ length: 500 }, (_, i) => pageRow(i)), error: null, count: 900 }, { data: [pageRow(600)], error: null, count: 900 }]],
    ['a later page failure', [{ data: Array.from({ length: 500 }, (_, i) => pageRow(i)), error: null, count: 900 }, { data: null, error: { message: 'down' } }]],
    ['duplicate ids across pages', [{ data: Array.from({ length: 500 }, (_, i) => pageRow(i)), error: null, count: 501 }, { data: [pageRow(0)], error: null, count: 501 }]],
    // Astra's concurrent-insert case: page 1 reports 1,000 rows, then a package
    // is inserted so page 2 reports 1,001.
    ['a concurrent insert between pages', [
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i)), error: null, count: 1000 },
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i + 500)), error: null, count: 1001 },
      { data: [pageRow(1000)], error: null, count: 1001 },
    ]],
    ['a concurrent delete between pages', [
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i)), error: null, count: 1000 },
      { data: Array.from({ length: 499 }, (_, i) => pageRow(i + 500)), error: null, count: 999 },
    ]],
    ['a null count on a later page', [
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i)), error: null, count: 1000 },
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i + 500)), error: null, count: null },
    ]],
    ['a missing count on a later page', [
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i)), error: null, count: 1000 },
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i + 500)), error: null },
    ]],
    ['a non-finite count on a later page', [
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i)), error: null, count: 1000 },
      { data: Array.from({ length: 500 }, (_, i) => pageRow(i + 500)), error: null, count: Number.NaN },
    ]],
  ])('returns 503 rather than a partial list after %s', async (_, pages) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    state.pages = pages
    const response = await get()
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).not.toHaveProperty('packages')
  })
})

describe('POST /api/analytics/ils-packages', () => {
  it.each([
    ['negative spend', { ...body, monthlySpend: -1 }],
    ['spend above the limit', { ...body, monthlySpend: 10_000_000.01 }],
    ['non-numeric spend', { ...body, monthlySpend: '450' }],
    ['fractional cents', { ...body, monthlySpend: 1.005 }],
    ['missing spend', Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'monthlySpend'))],
    ['impossible start date', { ...body, effectiveStart: '2026-02-30' }],
    ['badly formatted date', { ...body, effectiveStart: '12/01/2026' }],
    ['end before start', { ...body, effectiveEnd: '2026-11-30' }],
    ['blank source', { ...body, source: '  ' }],
    ['label too long', { ...body, label: 'x'.repeat(121) }],
    ['notes too long', { ...body, notes: 'x'.repeat(1001) }],
    ['client supplied org', { ...body, orgId: 'other-org' }],
    ['invalid property', { ...body, propertyId: 'nope' }],
  ])('rejects %s', async (_, value) => {
    expect((await post(value)).status).toBe(400)
    expect(packageCalls()).toEqual([])
  })
  it('creates a package with the manager-verified organization and actor', async () => {
    state.access.mockResolvedValue({ authorized: true, orgId: 'org-stale' })
    state.results['properties:select'] = { data: { org_id: 'org-stale' }, error: null }
    const response = await post({ ...body, effectiveEnd: '2027-05-31', notes: '  Annual contract ' })
    expect(response.status).toBe(201)
    expect((await response.json()).package).toMatchObject({ id: packageId, monthlySpend: 450 })
    const insert = packageCalls()[0].find(c => c[0] === 'insert')
    expect(insert?.[1]).toEqual({ org_id: 'org-1', property_id: propertyId, source: 'zillow', label: 'Zillow Premium', monthly_spend: 450, effective_start: '2026-12-01', effective_end: '2027-05-31', notes: 'Annual contract', created_by: 'user-1' })
  })
  it('keeps unknown spend as null rather than zero', async () => {
    state.results['community_ils_packages:insert'] = { data: { ...row, monthly_spend: null }, error: null }
    const response = await post({ ...body, monthlySpend: null, effectiveEnd: undefined })
    expect(response.status).toBe(201)
    expect((await response.json()).package.monthlySpend).toBeNull()
    const insert = packageCalls()[0].find(c => c[0] === 'insert')
    expect(insert?.[1]).toMatchObject({ monthly_spend: null, effective_end: null, notes: null })
  })
  it('accepts a zero spend', async () => {
    expect((await post({ ...body, monthlySpend: 0 })).status).toBe(201)
  })
})

describe('DELETE /api/analytics/ils-packages', () => {
  it('requires valid ids', async () => {
    expect((await del(`?id=nope&propertyId=${propertyId}`)).status).toBe(400)
    expect((await del(`?id=${packageId}`)).status).toBe(400)
  })
  it('deletes strictly by id, property and manager-verified organization', async () => {
    state.results['properties:select'] = { data: { org_id: 'org-stale' }, error: null }
    const response = await del()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: packageId })
    expect(packageCalls()[0]).toEqual(expect.arrayContaining([['delete'], ['eq', 'id', packageId], ['eq', 'property_id', propertyId], ['eq', 'org_id', 'org-1']]))
  })
  it('returns 404 when no package matched the scope', async () => {
    state.results['community_ils_packages:delete'] = { data: [], error: null }
    expect((await del()).status).toBe(404)
  })
})
