import { beforeEach, describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PackageError } from '@/utils/siteforge/packages/contracts'
const m = vi.hoisted(() => ({
  operator: vi.fn(),
  eligible: vi.fn(),
  current: vi.fn(),
  preview: vi.fn(),
  insert: vi.fn(),
  select: vi.fn(),
  single: vi.fn(),
}))
vi.mock('@/utils/siteforge/packages/store', () => ({ requirePackageOperator: m.operator }))
vi.mock('@/utils/siteforge/packages/delivery', () => ({ clientPreview: m.preview }))
vi.mock('@/utils/siteforge/packages/signoff', () => ({
  eligibleReviewers: m.eligible,
  currentReview: m.current,
  reviews: () => m,
}))
import { GET, POST } from './route'
const propertyId = '11111111-1111-4111-8111-111111111111',
  jobId = '22222222-2222-4222-8222-222222222222'
const previewId = '33333333-3333-4333-8333-333333333333',
  requestId = '44444444-4444-4444-8444-444444444444'
const destinationId = '55555555-5555-4555-8555-555555555555',
  clientId = '66666666-6666-4666-8666-666666666666'
const command = { propertyId, jobId, previewId, requestId, destinationId, clientId, confirmed: true }
const saved = {
  id: requestId,
  preview_id: previewId,
  client_id: clientId,
  account_revision: 7,
  issued_by: 'manager',
  destination_id: destinationId,
  state: 'design_pending',
}
const link =
  'https://example.org/api/siteforge/packages/client-review?' + new URLSearchParams({ propertyId, jobId })
function req(body: unknown = command) {
  return new NextRequest(link, {
    method: 'POST',
    headers: { origin: 'https://example.org' },
    body: JSON.stringify(body),
  })
}
beforeEach(() => {
  vi.resetAllMocks()
  m.operator.mockResolvedValue({ id: 'manager', orgId: 'org' })
  m.current.mockResolvedValue(null)
  m.eligible.mockResolvedValue([{ id: clientId, revision: 7 }])
  m.preview.mockResolvedValue({
    jobId,
    orgId: 'org',
    packageHash: 'package',
    hash: 'verified-content',
    destinationUrl: 'https://site.example',
  })
  m.insert.mockReturnValue(m)
  m.select.mockReturnValue(m)
  m.single.mockResolvedValue({ data: { id: requestId } })
})
describe('manager-issued website review links', () => {
  it('requires manager authorization before reading client names or preparing a review', async () => {
    m.operator.mockRejectedValue(new PackageError('Unavailable', 403))
    expect((await GET(new NextRequest(link))).status).toBe(403)
    expect((await POST(req())).status).toBe(403)
    expect(m.eligible).not.toHaveBeenCalled()
    expect(m.insert).not.toHaveBeenCalled()
  })
  it('requires an explicit decision and rejects clients not assigned to the property', async () => {
    expect((await POST(req({ ...command, confirmed: false }))).status).toBe(400)
    m.eligible.mockResolvedValue([])
    expect((await POST(req())).status).toBe(403)
    expect(m.preview).not.toHaveBeenCalled()
    expect(m.insert).not.toHaveBeenCalled()
  })
  it('pins assignment and both hashes to the manager-reviewed version and destination', async () => {
    expect((await POST(req())).status).toBe(200)
    expect(m.eligible).toHaveBeenCalledWith(propertyId, 'org')
    expect(m.preview).toHaveBeenCalledWith(propertyId, previewId, destinationId, true)
    expect(m.insert).toHaveBeenCalledWith({
      id: requestId,
      preview_id: previewId,
      job_id: jobId,
      client_id: clientId,
      org_id: 'org',
      property_id: propertyId,
      account_revision: 7,
      destination_id: destinationId,
      destination_url: 'https://site.example',
      issued_by: 'manager',
      content_hash: 'verified-content',
      package_hash: 'package',
    })
  })
  it('treats exact retries as one invitation and prevents silent reassignment', async () => {
    m.current.mockResolvedValue(saved)
    expect((await POST(req())).status).toBe(200)
    expect((await POST(req({ ...command, destinationId: clientId }))).status).toBe(409)
    expect(m.insert).not.toHaveBeenCalled()
  })
  it('hides the active review link after revocation or changes to the assigned client', async () => {
    m.current.mockResolvedValue(saved)
    for (const clients of [[], [{ id: clientId, revision: 8 }]]) {
      m.eligible.mockResolvedValue(clients)
      expect((await (await GET(new NextRequest(link))).json()).review.active).toBe(false)
    }
  })
  it('refuses previews belonging to different versions or organizations', async () => {
    for (const mismatch of [
      { orgId: 'another', jobId },
      { orgId: 'org', jobId: 'another' },
    ]) {
      m.preview.mockResolvedValue({ ...mismatch, hash: 'verified-content' })
      expect((await POST(req())).status).toBe(409)
    }
    expect(m.insert).not.toHaveBeenCalled()
  })
})
