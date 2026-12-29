import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({ record: vi.fn() }))
vi.mock('@/utils/intelligence/recommendation-decisions', () => ({ recordRecommendationDecision: mocks.record }))
import { IntelligenceError } from '@/utils/intelligence/store'
import { POST } from './route'
const body = {
  requestId: '44444444-4444-4444-8444-444444444444', propertyId: '11111111-1111-4111-8111-111111111111',
  sourceDocumentId: '33333333-3333-4333-8333-333333333333', recommendationIndex: 0, disposition: 'proposed_work',
  reason: 'Worth testing first', expectedRevision: 0,
}
const request = (value: unknown, origin = 'http://localhost') => new NextRequest('http://localhost/api/intelligence/recommendations/decisions', { method: 'POST', headers: { Origin: origin }, body: JSON.stringify(value) })
beforeEach(() => { vi.clearAllMocks(); mocks.record.mockResolvedValue({ state: 'saved', document: { id: 'decision' } }) })

it('requires a same-origin console request', async () => {
  const response = await POST(request(body, 'https://unrelated.example'))
  expect(response.status).toBe(403); expect(mocks.record).not.toHaveBeenCalled()
})
it('rejects extra fields and invalid identities, reasons, dispositions and links', async () => {
  for (const value of [
    { ...body, actorId: body.propertyId }, { ...body, requestId: 'not-a-uuid' }, { ...body, sourceDocumentId: 'x' },
    { ...body, reason: 'no' }, { ...body, disposition: 'approved' }, { ...body, basecampUrl: 'javascript:alert(1)' },
    { ...body, basecampUrl: 'https://user:secret@basecamp.example/x' },
  ]) {
    const response = await POST(request(value))
    expect(response.status).toBe(400); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  }
  expect(mocks.record).not.toHaveBeenCalled()
})
it('delegates the parsed decision and returns a private, non-cached result', async () => {
  const response = await POST(request({ ...body, basecampUrl: 'https://3.basecamp.com/1/buckets/2/todos/3' }))
  expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ state: 'saved', document: { id: 'decision' } })
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith({ ...body, basecampUrl: 'https://3.basecamp.com/1/buckets/2/todos/3' })
})
it('preserves access and conflict statuses and redacts unexpected failures', async () => {
  for (const status of [401, 403, 404, 409]) {
    mocks.record.mockRejectedValueOnce(new IntelligenceError('Access unavailable', status))
    expect((await POST(request(body))).status).toBe(status)
  }
  mocks.record.mockRejectedValueOnce(new Error('Sensitive database URL and credentials'))
  const response = await POST(request(body))
  expect(response.status).toBe(503); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(JSON.stringify(await response.json())).not.toMatch(/credentials|database/i)
})
it('returns concise field-specific validation messages that keep the Basecamp link optional', async () => {
  const message = async (value: unknown) => (await (await POST(request(value))).json()).error as string
  const link = await message({ ...body, basecampUrl: 'javascript:alert(1)' })
  expect(link).toContain('Basecamp link (optional)'); expect(link).toMatch(/not a valid URL/); expect(link).toMatch(/leave it blank/)
  expect(link).not.toMatch(/required/i)
  expect(await message({ ...body, reviewAfter: '2027-02-30' })).toContain('Revisit date: Choose a real calendar revisit date.')
  expect(await message({ ...body, reviewAfter: 'tomorrow' })).toContain('Revisit date: Choose a valid revisit date')
  expect(await message({ ...body, owner: 'x'.repeat(201) })).toContain('Owner: Keep the owner to 200 characters or fewer.')
  expect(await message({ ...body, reason: 'no' })).toContain('Reason: Enter a reason of at least 3 characters.')
  expect(await message({ ...body, disposition: 'approved' })).toContain('Decision: Choose proposed work, defer or reject.')
  expect(await message({ ...body, actorId: 'x' })).toBe('Remove unsupported decision fields.')
  expect(mocks.record).not.toHaveBeenCalled()
})
