import { beforeEach, describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { clientApiAllowed } from '@/utils/client-portal/routing'
const m = vi.hoisted(() => ({
  actor: vi.fn(),
  signer: vi.fn(),
  files: vi.fn(),
  proof: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  is: vi.fn(),
  maybeSingle: vi.fn(),
  update: vi.fn(),
  single: vi.fn(),
}))
vi.mock('@/utils/client-portal/server', () => ({ portalActor: m.actor }))
vi.mock('@/utils/siteforge/packages/delivery', () => ({
  clientPreview: m.proof,
  clientPackageFiles: m.files,
}))
vi.mock('@/utils/siteforge/packages/signoff', () => ({ reviews: () => m, checkSigner: m.signer }))
vi.mock('@/utils/siteforge/packages/client-evidence', () => ({
  clientCopy: () => [{ title: 'Home', text: 'Welcome' }],
  clientImage: () => new Uint8Array([137, 80, 78, 71]),
}))
import { GET, POST } from './route'

const id = '9c459c9d-0311-4fa7-ad17-4a86440ef355'
const row = {
  id,
  state: 'design_pending',
  expires_at: '2099-05-01T00:00:00Z',
  property_id: 'community',
  client_id: 'client',
  org_id: 'org',
  preview_id: 'preview',
  destination_id: 'production',
  destination_url: 'https://community.example',
  package_hash: 'package',
  job_id: 'job',
  content_hash: 'content',
}
const preview = {
  jobId: 'job',
  orgId: 'org',
  packageHash: 'package',
  previewUrl: 'https://staging.example',
  destinationUrl: row.destination_url,
  hash: 'content',
}
const decision = { id, stage: 'design_pending', decision: 'approve', confirmed: true }
function request(body?: unknown, origin = 'https://example.test') {
  return new NextRequest(
    'https://example.test/api/client-portal/website?id=' + id,
    body ? { method: 'POST', headers: { origin }, body: JSON.stringify(body) } : undefined,
  )
}
beforeEach(() => {
  vi.resetAllMocks()
  for (const method of [m.update, m.select, m.eq, m.is]) method.mockReturnValue(m)
  m.actor.mockResolvedValue({ id: 'client' })
  m.maybeSingle.mockResolvedValue({ data: row })
  m.signer.mockResolvedValue('Example Community')
  m.proof.mockResolvedValue(preview)
  m.single.mockResolvedValue({ data: { state: 'design_approved' } })
})
describe('website review is limited to a single named recipient and preview', () => {
  it('allows only the exact client review API, never management or delivery', () => {
    expect(clientApiAllowed('/api/client-portal/website', 'GET')).toBe(true)
    expect(clientApiAllowed('/api/client-portal/website', 'POST')).toBe(true)
    for (const path of [
      '/api/siteforge/packages/client-review',
      '/api/siteforge/packages/delivery',
      '/api/client-portal/website/send',
    ])
      expect(clientApiAllowed(path, 'POST')).toBe(false)
    expect(clientApiAllowed('/api/client-portal/website', 'DELETE')).toBe(false)
  })
  it('scopes private links to the signed-in user and strips internal identifiers', async () => {
    const result = await GET(request())
    expect(m.eq).toHaveBeenCalledWith('client_id', 'client')
    expect(m.is).toHaveBeenCalledWith('superseded_at', null)
    expect(m.signer).toHaveBeenCalledWith(row)
    const data = await result.json()
    expect(data).not.toHaveProperty('preview')
    expect(data.pages).toMatchObject([{ title: 'Home', text: 'Welcome' }])
    expect(m.files).toHaveBeenCalledWith('community', 'job', 'package')
    expect(data).not.toHaveProperty('content_hash')
    expect(data).not.toHaveProperty('org_id')
  })
  it('serves private screenshots only through the same client assignment, without a raw archive or public URL', async () => {
    const req = request()
    req.nextUrl.searchParams.set('viewport', 'mobile')
    const image = await GET(req)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect(image.headers.get('cache-control')).toBe('private, no-store')
    expect(m.signer).toHaveBeenCalledWith(row)
    m.maybeSingle.mockResolvedValue({ data: null })
    expect((await GET(req)).status).toBe(404)
    expect(m.files).toHaveBeenCalledTimes(1)
    req.nextUrl.searchParams.set('viewport', 'source')
    expect((await GET(req)).status).toBe(400)
  })
  it('refuses expired and inaccessible links without loading a preview', async () => {
    for (const data of [null, { ...row, expires_at: '2000-02-01' }]) {
      m.maybeSingle.mockResolvedValue({ data })
      expect((await GET(request())).status).toBe(404)
    }
    expect(m.proof).not.toHaveBeenCalled()
  })
  it('checks the content again and requires each approval separately', async () => {
    expect((await POST(request(decision))).status).toBe(200)
    expect(m.proof).toHaveBeenCalledWith('community', 'preview', 'production', true)
    expect(m.update).toHaveBeenCalledWith({ state: 'design_approved', feedback: null })
    m.maybeSingle.mockResolvedValue({ data: { ...row, state: 'design_approved' } })
    expect((await POST(request(decision))).status).toBe(409)
    expect(m.update).toHaveBeenCalledTimes(1)
    expect((await POST(request({ ...decision, stage: 'design_approved' }))).status).toBe(200)
    expect(m.update).toHaveBeenLastCalledWith({ state: 'launch_approved', feedback: null })
  })
  it('blocks external submissions, changed staging content and feedback without an explanation', async () => {
    expect((await POST(request(decision, 'https://external.example'))).status).toBe(403)
    expect((await POST(request({ ...decision, decision: 'changes' }))).status).toBe(400)
    m.proof.mockResolvedValue({ ...preview, hash: 'different' })
    expect((await POST(request(decision))).status).toBe(409)
    expect(m.update).not.toHaveBeenCalled()
  })
})
