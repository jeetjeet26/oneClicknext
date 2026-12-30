import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('@/utils/intelligence/recommendation-handoff', async () => {
  const { z } = await import('zod')
  return {
    createRecommendationContentBrief: mocks.create,
    handoffInputSchema: z.object({ requestId: z.string().uuid(), propertyId: z.string().uuid(), decisionKey: z.string().regex(/^rec-decision:[a-f0-9]{24}$/), expectedRevision: z.number().int().positive(),
      channels: z.array(z.enum(['instagram', 'facebook', 'linkedin', 'tiktok', 'x'])).min(1).max(5).optional() }).strict(),
  }
})
vi.mock('@/utils/forgestudio/content-store', () => ({ ContentStoreError: class extends Error { constructor(message: string, readonly statusCode = 400) { super(message) } } }))
import { IntelligenceError } from '@/utils/intelligence/store'
import { ContentStoreError } from '@/utils/forgestudio/content-store'
import { POST } from './route'
const body = { requestId: '44444444-4444-4444-8444-444444444444', propertyId: '11111111-1111-4111-8111-111111111111', decisionKey: 'rec-decision:' + 'b'.repeat(24), expectedRevision: 3 }
const request = (value: unknown, origin = 'http://localhost') => new NextRequest('http://localhost/api/intelligence/recommendations/handoff', { method: 'POST', headers: { Origin: origin }, body: JSON.stringify(value) })
beforeEach(() => { vi.clearAllMocks(); mocks.create.mockResolvedValue({ briefId: 'brief-1', href: '/dashboard/forgestudio?tab=campaigns&briefId=brief-1' }) })

it('requires a same-origin console request', async () => {
  const response = await POST(request(body, 'https://unrelated.example'))
  expect(response.status).toBe(403); expect(mocks.create).not.toHaveBeenCalled()
})
it('rejects extra fields and invalid identities with field-specific messages', async () => {
  for (const value of [{ ...body, actorId: 'x' }, { ...body, requestId: 'x' }, { ...body, decisionKey: 'ai-recommendations:x' }, { ...body, channels: ['myspace'] }, { ...body, expectedRevision: 0 }]) {
    const response = await POST(request(value))
    expect(response.status).toBe(400); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  }
  expect((await (await POST(request({ ...body, channels: [] }))).json()).error).toContain('Channels')
  expect((await (await POST(request({ ...body, actorId: 'x' }))).json()).error).toBe('Remove unsupported handoff fields.')
  expect(mocks.create).not.toHaveBeenCalled()
})
it('delegates the parsed input and returns a private result', async () => {
  const response = await POST(request({ ...body, channels: ['instagram'] }))
  expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ briefId: 'brief-1', href: '/dashboard/forgestudio?tab=campaigns&briefId=brief-1' })
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({ ...body, channels: ['instagram'] })
})
it('preserves known statuses and redacts unexpected failures', async () => {
  for (const status of [401, 403, 404, 409]) {
    mocks.create.mockRejectedValueOnce(new IntelligenceError('Unavailable', status))
    expect((await POST(request(body))).status).toBe(status)
  }
  mocks.create.mockRejectedValueOnce(new ContentStoreError('Reload the saved work.', 409))
  expect((await POST(request(body))).status).toBe(409)
  mocks.create.mockRejectedValueOnce(new Error('database password leaked'))
  const response = await POST(request(body))
  expect(response.status).toBe(503); expect(JSON.stringify(await response.json())).not.toMatch(/database|password/)
})
