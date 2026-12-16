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
    const response = await GET(
      makeNextRequest('http://localhost/api/workflows/templates?propertyId=property-1'),
    )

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
  const review = vi.fn()
  const ids = ['1', '2', '3'].map((n) => 'ee850000-0000-4000-8000-00000000030' + n)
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
    review.mockResolvedValue({ data: 'saved', error: null })
    createServiceClientMock.mockReturnValue({
      rpc: review,
      from: (table: string) => {
        const rows =
          table === 'workflow_definitions' ? workflows.map((w, i) => ({ ...w, id: ids[i] })) : templates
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
    const input = { workflowIds: ids, is_active: true, revision, activateReviewed: true }
    expect((await PATCH(commands('PATCH', { ...input, activateReviewed: false }))).status).toBe(400)
    expect((await PATCH(commands('PATCH', { ...input, revision: 'outdated' }))).status).toBe(409)
    manager.mockResolvedValueOnce({ authorized: false })
    expect((await PATCH(commands('PATCH', input))).status).toBe(403)
    expect(update).not.toHaveBeenCalled()
    expect((await PATCH(commands('PATCH', input))).status).toBe(200)
    expect(review).toHaveBeenCalledTimes(1)
    expect(review).toHaveBeenCalledWith(
      'review_followup_workflows',
      expect.objectContaining({
        p_actor_id: 'manager',
        p_property_id: propertyId,
        p_action: 'activate',
        p_edits: [],
      }),
    )
  })

  const edits = [
    { action: 'sms', delayMinutes: 10, body: 'Hello {first_name}' },
    { action: 'email', delayMinutes: 1440, subject: 'Welcome', body: 'Book here {{tour_link}}' },
    { action: 'sms', delayMinutes: 2880, body: 'Any questions?' },
  ]
  it('sends only reviewed draft edits with current scope and no authorization to activate', async () => {
    const { GET, PATCH } = await import('./route')
    const { revision, workflows, templates } = await (
      await GET(makeNextRequest(endpoint + '?propertyId=' + propertyId))
    ).json()
    const input = { workflowIds: [ids[0]], revision, edits }
    expect((await PATCH(commands('PATCH', input))).status).toBe(200)
    expect(review).toHaveBeenCalledWith('review_followup_workflows', {
      p_actor_id: 'manager',
      p_property_id: propertyId,
      p_action: 'edit',
      p_edits: edits,
      p_expected: [workflows[0]],
      p_templates: templates,
    })
    expect(update).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
    for (const data of ['changed', 'enrolled']) {
      review.mockResolvedValueOnce({ data, error: null })
      expect((await PATCH(commands('PATCH', input))).status).toBe(409)
    }
  })
  it('blocks stale, unauthorized or malformed edits before the write', async () => {
    const { GET, PATCH } = await import('./route')
    const { revision } = await (await GET(makeNextRequest(endpoint + '?propertyId=' + propertyId))).json()
    const input = { workflowIds: [ids[0]], revision, edits }
    manager.mockResolvedValueOnce({ authorized: false })
    expect((await PATCH(commands('PATCH', input))).status).toBe(403)
    expect((await PATCH(commands('PATCH', { ...input, revision: 'a'.repeat(64) }))).status).toBe(409)
    for (const bad of [
      { is_active: true, activateReviewed: true },
      { workflowIds: ids },
      { edits: edits.slice(1) },
      { edits: [edits[1], edits[0], edits[2]] },
      ...[
        { delayMinutes: -1 },
        { delayMinutes: 1.5 },
        { delayMinutes: 43201 },
        { body: '' },
        { body: 'Hi {secret}' },
        { template_slug: 'other' },
      ].map((field) => ({ edits: [{ ...edits[0], ...field }, ...edits.slice(1)] })),
      { edits: [edits[0], { ...edits[1], subject: 'Hello\nBcc: test@fixture.invalid' }, edits[2]] },
    ])
      expect((await PATCH(commands('PATCH', { ...input, ...bad }))).status).toBe(400)
    expect(review).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })
})
