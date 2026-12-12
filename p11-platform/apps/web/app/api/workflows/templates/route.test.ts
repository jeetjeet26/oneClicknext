import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const authGetUserMock = vi.fn()
const createClientMock = vi.fn()
const createServiceClientMock = vi.fn()
const validatePropertyAccessMock = vi.fn()
const manager = vi.fn()

vi.mock('@/utils/supabase/server', () => ({
  createClient: createClientMock,
}))

vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: createServiceClientMock,
}))

vi.mock('@/utils/services/auth-guard', () => ({
  validatePropertyAccess: validatePropertyAccessMock,
  validatePropertyManagerAccess: manager,
}))

function makeNextRequest(url: string, init?: RequestInit): NextRequest {
  const request = new Request(url, init) as NextRequest
  Object.defineProperty(request, 'nextUrl', {
    value: new URL(url),
    configurable: true,
  })
  return request
}

describe('workflows templates route auth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    createClientMock.mockResolvedValue({
      auth: { getUser: authGetUserMock },
    })
    createServiceClientMock.mockReturnValue({
      from: vi.fn(),
    })
  })

  it('GET returns 401 when unauthenticated', async () => {
    authGetUserMock.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const { GET } = await import('./route')
    const response = await GET(makeNextRequest('http://localhost/api/workflows/templates?propertyId=property-1'))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' })
  })

  it('POST returns 403 when property access is denied', async () => {
    authGetUserMock.mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    })
    validatePropertyAccessMock.mockResolvedValue({
      authorized: false,
    })

    const { POST } = await import('./route')
    const response = await POST(
      makeNextRequest('http://localhost/api/workflows/templates', {
        method: 'POST',
        body: JSON.stringify({ propertyId: 'property-1', seedDefaults: true }),
      }),
    )

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ error: 'Forbidden' })
  })
})

describe('follow-up review', () => {
  const propertyId = 'ee850000-0000-4000-8000-000000000201'
  const endpoint = 'http://localhost/api/workflows/templates'
  const commands = (method: string, fields: object) =>
    makeNextRequest(endpoint, { method, body: JSON.stringify({ propertyId, ...fields }) })
  const update = vi.fn()
  const insert = vi.fn()
  beforeEach(async () => {
    vi.clearAllMocks()
    const { followUpDefaults } = await import('@/utils/services/follow-up-defaults')
    const { workflows, templates } = followUpDefaults(propertyId)
    authGetUserMock.mockResolvedValue({ data: { user: { id: 'manager' } } })
    createClientMock.mockResolvedValue({ auth: { getUser: authGetUserMock } })
    manager.mockResolvedValue({ authorized: true })
    validatePropertyAccessMock.mockResolvedValue({ authorized: true })
    createServiceClientMock.mockReturnValue({
      from: (table: string) => {
        const rows =
          table === 'workflow_definitions' ? workflows.map((w, i) => ({ ...w, id: String(i) })) : templates
        const builder = {
          select: () => builder,
          eq: () => builder,
          in: () => builder,
          order: () => builder,
          limit: () => ({ data: [] }),
          data: rows,
          upsert: () => ({ error: null }),
          insert: (rows: unknown[]) => {
            insert(rows)
            return { select: () => ({ data: rows }) }
          },
          update: (value: unknown) => {
            update(value)
            return builder
          },
        }
        return builder
      },
    })
  })
  it('saves exactly three inactive workflows without starting any deliveries', async () => {
    const { POST } = await import('./route')
    const response = await POST(commands('POST', { seedDefaults: true }))
    expect(response.status).toBe(200)
    const rows = insert.mock.calls[0][0]
    expect(rows).toHaveLength(3)
    expect(rows.every((row: { is_active: boolean }) => row.is_active === false)).toBe(true)
    expect(new Set(rows.map((row: { id: string }) => row.id)).size).toBe(3)
    expect(update).not.toHaveBeenCalled()
  })
  it('requires current review, explicit activation and manager access', async () => {
    const { GET, PATCH } = await import('./route')
    const { revision } = await (await GET(makeNextRequest(endpoint + '?propertyId=' + propertyId))).json()
    const input = { workflowIds: ['0', '1', '2'], is_active: true, revision, activateReviewed: true }
    expect((await PATCH(commands('PATCH', { ...input, activateReviewed: false }))).status).toBe(400)
    expect((await PATCH(commands('PATCH', { ...input, revision: 'outdated' }))).status).toBe(409)
    manager.mockResolvedValueOnce({ authorized: false })
    expect((await PATCH(commands('PATCH', input))).status).toBe(403)
    expect(update).not.toHaveBeenCalled()
    expect((await PATCH(commands('PATCH', input))).status).toBe(200)
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ is_active: true }))
  })
})
