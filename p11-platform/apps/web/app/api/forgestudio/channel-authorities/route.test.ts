import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { DELETE, GET, POST } from './route'

type Result = { data: unknown; error: unknown; count?: number | null }
const ctx = vi.hoisted(() => ({
  user: vi.fn(),
  access: vi.fn(),
  managerAccess: vi.fn(),
  rpc: vi.fn(),
  orgId: { value: 'org-1' as string | null },
  rows: { value: [] as Array<Record<string, unknown>> },
  page: { value: null as null | ((from: number, to: number, index: number) => Result) },
  calls: [] as Array<{ table: string; ops: Array<[string, unknown[]]> }>,
}))

function builder(table: string) {
  const entry = { table, ops: [] as Array<[string, unknown[]]> }
  ctx.calls.push(entry)
  const pageIndex = ctx.calls.filter((call) => call.table === table).length - 1
  const resolve = (): Result => {
    if (table === 'properties') return { data: ctx.orgId.value === null ? null : { org_id: ctx.orgId.value }, error: null }
    const range = entry.ops.find(([op]) => op === 'range')?.[1] as [number, number] | undefined
    const [from, to] = range ?? [0, ctx.rows.value.length - 1]
    if (ctx.page.value) return ctx.page.value(from, to, pageIndex)
    return { data: ctx.rows.value.slice(from, to + 1), error: null, count: ctx.rows.value.length }
  }
  const chain: Record<string, unknown> = {}
  for (const op of ['select', 'eq', 'order', 'range', 'insert', 'delete', 'single', 'maybeSingle']) {
    chain[op] = (...args: unknown[]) => {
      entry.ops.push([op, args])
      return chain
    }
  }
  chain.then = (onFulfilled: (value: Result) => unknown, onRejected?: (reason: unknown) => unknown) =>
    Promise.resolve(resolve()).then(onFulfilled, onRejected)
  return chain
}

vi.mock('@/utils/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: ctx.user } }) }))
vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: () => ({ from: (table: string) => builder(table), rpc: ctx.rpc }),
}))
vi.mock('@/utils/services/auth-guard', () => ({
  validatePropertyAccess: ctx.access,
  validatePropertyManagerAccess: ctx.managerAccess,
}))

const propertyId = 'bebd2761-8fcc-4a26-80a1-4233e167938d'
const rowId = '6f1b3a8e-2c1d-4f8a-9b7e-1a2b3c4d5e6f'
const url = (query: string) => `https://console.test/api/forgestudio/channel-authorities?${query}`
const post = (body: unknown) =>
  new NextRequest(url(''), { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })
const del = () => new NextRequest(url(`id=${rowId}&propertyId=${propertyId}`), { method: 'DELETE' })
const validBody = {
  propertyId,
  channel: 'twitter',
  action: 'publish',
  authorityHolder: 'other_agency',
  p11Capability: 'suggest_only',
  effectiveStart: '2026-12-01',
  effectiveEnd: null,
  notes: 'Alexan West End: agency owns Instagram publishing.',
}
const authorityCalls = () => ctx.calls.filter((call) => call.table === 'community_channel_authorities')
const row = (index: number, overrides: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  channel: 'instagram',
  action: 'publish',
  effective_start: '2026-01-01',
  ...overrides,
})

describe('channel authorities API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ctx.calls.length = 0
    ctx.orgId.value = 'org-1'
    ctx.rows.value = []
    ctx.page.value = null
    ctx.user.mockResolvedValue({ data: { user: { id: 'user-1' } } })
    ctx.access.mockResolvedValue({ authorized: true, orgId: 'org-1' })
    ctx.managerAccess.mockResolvedValue({ authorized: true, orgId: 'org-1' })
    ctx.rpc.mockResolvedValue({ data: { state: 'saved', authority: { id: rowId } }, error: null })
  })

  it('requires sign-in for every method', async () => {
    ctx.user.mockResolvedValue({ data: { user: null } })
    expect((await GET(new NextRequest(url(`propertyId=${propertyId}`)))).status).toBe(401)
    expect((await POST(post(validBody))).status).toBe(401)
    expect((await DELETE(del())).status).toBe(401)
    expect(ctx.calls).toHaveLength(0)
    expect(ctx.rpc).not.toHaveBeenCalled()
  })

  it('rejects non-members before any query', async () => {
    ctx.access.mockResolvedValue({ authorized: false })
    ctx.managerAccess.mockResolvedValue({ authorized: false })
    expect((await GET(new NextRequest(url(`propertyId=${propertyId}`)))).status).toBe(403)
    expect((await POST(post(validBody))).status).toBe(403)
    expect((await DELETE(del())).status).toBe(403)
    expect(authorityCalls()).toHaveLength(0)
    expect(ctx.rpc).not.toHaveBeenCalled()
  })

  it('denies an org manager whose community grant is read-only', async () => {
    // Org membership passes, but the community capability check does not grant manage.
    ctx.access.mockResolvedValue({ authorized: true, orgId: 'org-1' })
    ctx.managerAccess.mockResolvedValue({ authorized: false, error: 'Community management access is unavailable' })
    expect((await POST(post(validBody))).status).toBe(403)
    expect((await DELETE(del())).status).toBe(403)
    expect(ctx.managerAccess).toHaveBeenCalledWith('user-1', propertyId)
    expect(ctx.rpc).not.toHaveBeenCalled()
    expect(authorityCalls()).toHaveLength(0)
  })

  it('validates payloads and dates', async () => {
    expect((await GET(new NextRequest(url('propertyId=nope')))).status).toBe(400)
    expect((await POST(post('{not json'))).status).toBe(400)
    expect((await POST(post({ ...validBody, channel: 'myspace' }))).status).toBe(400)
    expect((await POST(post({ ...validBody, effectiveEnd: '2026-11-01' }))).status).toBe(400)
    expect((await POST(post({ ...validBody, effectiveStart: '2026-13-01' }))).status).toBe(400)
    expect((await POST(post({ ...validBody, orgId: 'org-attacker' }))).status).toBe(400)
    expect((await DELETE(new NextRequest(url(`id=bad&propertyId=${propertyId}`), { method: 'DELETE' }))).status).toBe(400)
    expect(authorityCalls()).toHaveLength(0)
    expect(ctx.rpc).not.toHaveBeenCalled()
  })

  it('lists org and property scoped rows in id-ordered pages and a stable display order', async () => {
    ctx.rows.value = [
      row(2, { channel: 'instagram', effective_start: '2026-01-01' }),
      row(1, { channel: 'facebook' }),
      row(3, { channel: 'instagram', effective_start: '2026-06-01' }),
    ]
    const response = await GET(new NextRequest(url(`propertyId=${propertyId}`)))
    expect(response.status).toBe(200)
    const body = (await response.json()) as { authorities: Array<{ id: string }> }
    expect(body.authorities.map((entry) => entry.id)).toEqual([row(1).id, row(3).id, row(2).id])
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    const [call] = authorityCalls()
    expect(call.ops.find(([op]) => op === 'select')?.[1][1]).toEqual({ count: 'exact' })
    expect(call.ops.filter(([op]) => op === 'eq').map(([, args]) => args)).toEqual([
      ['property_id', propertyId],
      ['org_id', 'org-1'],
    ])
    expect(call.ops.filter(([op]) => op === 'order').map(([, args]) => args)).toEqual([['id', { ascending: true }]])
    expect(call.ops.find(([op]) => op === 'range')?.[1]).toEqual([0, 499])
  })

  it('reads every row past the first 500-row page', async () => {
    ctx.rows.value = Array.from({ length: 1203 }, (_, index) => row(index))
    const response = await GET(new NextRequest(url(`propertyId=${propertyId}`)))
    expect(response.status).toBe(200)
    const body = (await response.json()) as { authorities: unknown[] }
    expect(body.authorities).toHaveLength(1203)
    expect(authorityCalls().map((call) => call.ops.find(([op]) => op === 'range')?.[1])).toEqual([
      [0, 499],
      [500, 999],
      [1000, 1499],
    ])
  })

  it('fails closed with 503 when the scan does not match the exact count', async () => {
    const all = Array.from({ length: 600 }, (_, index) => row(index))
    ctx.page.value = (from, to) => ({ data: all.slice(from, to + 1), error: null, count: 601 })
    expect((await GET(new NextRequest(url(`propertyId=${propertyId}`)))).status).toBe(503)

    ctx.page.value = (from, to, index) => ({ data: all.slice(from, to + 1), error: null, count: index === 0 ? 600 : 599 })
    expect((await GET(new NextRequest(url(`propertyId=${propertyId}`)))).status).toBe(503)

    ctx.page.value = (from, to) => ({ data: all.slice(from, to + 1), error: null, count: null })
    expect((await GET(new NextRequest(url(`propertyId=${propertyId}`)))).status).toBe(503)

    ctx.page.value = () => ({ data: null, error: { message: 'timeout' }, count: null })
    expect((await GET(new NextRequest(url(`propertyId=${propertyId}`)))).status).toBe(503)
  })

  it('creates through the transactional RPC with the acting user and normalized fields', async () => {
    const response = await POST(post(validBody))
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ authority: { id: rowId } })
    expect(ctx.managerAccess).toHaveBeenCalledWith('user-1', propertyId)
    expect(ctx.rpc).toHaveBeenCalledWith('create_community_channel_authority', {
      p_actor_id: 'user-1',
      p_property_id: propertyId,
      p_payload: {
        channel: 'x',
        action: 'publish',
        authorityHolder: 'other_agency',
        p11Capability: 'suggest_only',
        effectiveStart: '2026-12-01',
        effectiveEnd: null,
        notes: validBody.notes,
      },
    })
    expect(authorityCalls()).toHaveLength(0)
  })

  it('maps RPC forbidden to 403 for create and delete', async () => {
    ctx.rpc.mockResolvedValue({ data: { state: 'forbidden' }, error: null })
    expect((await POST(post(validBody))).status).toBe(403)
    expect((await DELETE(del())).status).toBe(403)
  })

  it('returns 503 when the RPC result cannot be confirmed', async () => {
    ctx.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    expect((await POST(post(validBody))).status).toBe(503)
    expect((await DELETE(del())).status).toBe(503)
    ctx.rpc.mockResolvedValue({ data: { state: 'surprise' }, error: null })
    expect((await POST(post(validBody))).status).toBe(503)
    expect((await DELETE(del())).status).toBe(503)
  })

  it('deletes through the transactional RPC strictly by id and property', async () => {
    ctx.rpc.mockResolvedValue({ data: { state: 'deleted' }, error: null })
    const response = await DELETE(del())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: rowId })
    expect(ctx.managerAccess).toHaveBeenCalledWith('user-1', propertyId)
    expect(ctx.rpc).toHaveBeenCalledWith('delete_community_channel_authority', {
      p_actor_id: 'user-1',
      p_property_id: propertyId,
      p_id: rowId,
    })
    expect(authorityCalls()).toHaveLength(0)
  })

  it('returns 404 when the RPC reports nothing in scope was deleted', async () => {
    ctx.rpc.mockResolvedValue({ data: { state: 'not_found' }, error: null })
    const response = await DELETE(del())
    expect(response.status).toBe(404)
  })
})
