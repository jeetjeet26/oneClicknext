import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({ draft: vi.fn() }))
vi.mock('@/utils/delivery/narrative', async () => {
  const { z } = await import('zod')
  return { draftDeliveryReportNarrative: mocks.draft, narrativeInputSchema: z.object({ propertyId: z.string().uuid(), reportId: z.string().uuid(), expectedRevision: z.number().int().positive() }).strict() }
})
vi.mock('@/utils/client-portal/server', async () => ({ PortalError: (await import('@/utils/knowledge/inventory')).InventoryError }))
import { IntelligenceError } from '@/utils/intelligence/store'
import { InventoryError } from '@/utils/knowledge/inventory'
import { POST } from './route'
const body = { propertyId: '11111111-1111-4111-8111-111111111111', reportId: '55555555-5555-4555-8555-555555555555', expectedRevision: 1 }
const request = (value: unknown, origin = 'http://localhost') => new NextRequest('http://localhost/api/delivery/narrative', { method: 'POST', headers: { Origin: origin }, body: JSON.stringify(value) })
beforeEach(() => { vi.clearAllMocks(); mocks.draft.mockResolvedValue({ summary: 'Draft summary text', nextSteps: 'Next', caveats: [] }) })

it('requires a same-origin console request', async () => {
  expect((await POST(request(body, 'https://evil.example'))).status).toBe(403); expect(mocks.draft).not.toHaveBeenCalled()
})
it('rejects invalid or extra fields', async () => {
  for (const value of [{ ...body, summary: 'x' }, { ...body, reportId: 'x' }, { ...body, expectedRevision: 0 }, {}]) {
    const response = await POST(request(value))
    expect(response.status).toBe(400); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  }
  expect(mocks.draft).not.toHaveBeenCalled()
})
it('returns the editable draft privately without saving anything', async () => {
  const response = await POST(request(body))
  expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ summary: 'Draft summary text', nextSteps: 'Next', caveats: [] })
  expect(mocks.draft).toHaveBeenCalledExactlyOnceWith(body)
})
it('preserves known statuses and redacts unexpected failures', async () => {
  mocks.draft.mockRejectedValueOnce(new IntelligenceError('Manager access is required.', 403))
  expect((await POST(request(body))).status).toBe(403)
  mocks.draft.mockRejectedValueOnce(new InventoryError('Report changed.', 409))
  expect((await POST(request(body))).status).toBe(409)
  for (const status of [409, 422]) {
    mocks.draft.mockRejectedValueOnce(new IntelligenceError('Changed or unprocessable.', status))
    expect((await POST(request(body))).status).toBe(status)
  }
  mocks.draft.mockRejectedValueOnce(new Error('secret connection string'))
  const response = await POST(request(body))
  expect(response.status).toBe(503); expect(JSON.stringify(await response.json())).not.toContain('secret')
})
