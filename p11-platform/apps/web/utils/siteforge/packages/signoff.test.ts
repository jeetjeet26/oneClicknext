import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkSigner, requireApprovedClientReview } from './signoff'
const m = vi.hoisted(() => ({
  scope: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  is: vi.fn(),
  maybeSingle: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/utils/client-portal/server', () => ({ clientScope: m.scope }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: () => m }))
const input = {
  jobId: 'version',
  propertyId: 'property',
  previewId: 'preview',
  hash: 'content',
  target: { id: 'destination', url: 'https://example.com' },
}
const review = {
  client_id: 'client',
  org_id: 'org',
  property_id: 'property',
  account_revision: 4,
  preview_id: 'preview',
  content_hash: 'content',
  state: 'launch_approved',
  destination_id: 'destination',
  destination_url: 'https://example.com',
}
const scope = { orgId: 'org', revision: 4, properties: [{ id: 'property', name: 'Example QA fixture' }] }
beforeEach(() => {
  vi.resetAllMocks()
  for (const method of [m.from, m.select, m.eq, m.is]) method.mockReturnValue(m)
  m.maybeSingle.mockResolvedValue({ data: review })
  m.scope.mockResolvedValue(scope)
  m.rpc.mockResolvedValue({ data: 'Harborlight', error: null })
})
describe('client review name', () => {
  it('uses the public name after checking the assigned community', async () => {
    await expect(checkSigner(review)).resolves.toBe('Harborlight')
    expect(m.rpc).toHaveBeenCalledWith('community_public_name', { p_property_id: 'property' })
  })
  it.each([null, 'QA demo'])(
    'does not expose the account label if the public name is unavailable (%s)',
    async (data) => {
      m.rpc.mockResolvedValue({ data, error: null })
      await expect(checkSigner(review)).resolves.toBe('Community')
    },
  )
})
describe('client signoff gate immediately before launch', () => {
  it('leaves the internal workflow in place until a manager requests signoff', async () => {
    m.maybeSingle.mockResolvedValue({ data: null })
    await expect(requireApprovedClientReview(input)).resolves.toBeUndefined()
    expect(m.scope).not.toHaveBeenCalled()
  })
  it('allows only the approved content and production destination', async () => {
    await expect(requireApprovedClientReview(input)).resolves.toBeUndefined()
    expect(m.eq).toHaveBeenCalledWith('job_id', 'version')
    expect(m.eq).toHaveBeenCalledWith('property_id', 'property')
    expect(m.scope).toHaveBeenCalledWith('client')
  })
  it.each([
    { state: 'design_pending' },
    { state: 'design_approved' },
    { state: 'changes_requested' },
    { content_hash: 'other' },
    { preview_id: 'new' },
    { destination_id: 'new' },
    { destination_url: 'https://new.example.com' },
  ])('blocks unresolved or changed reviews %j', async (override) => {
    m.maybeSingle.mockResolvedValue({ data: { ...review, ...override } })
    await expect(requireApprovedClientReview(input)).rejects.toThrow('client design and launch approval')
  })
  it.each([{ orgId: 'other' }, { revision: 5 }, { properties: [] }])(
    'rechecks active client access after approval %j',
    async (override) => {
      m.scope.mockResolvedValue({ ...scope, ...override })
      await expect(requireApprovedClientReview(input)).rejects.toThrow('no longer assigned')
      expect(m.rpc).not.toHaveBeenCalled()
    },
  )
  it('blocks launch if review status could not be checked', async () => {
    m.maybeSingle.mockResolvedValue({ data: null, error: {} })
    await expect(requireApprovedClientReview(input)).rejects.toThrow('status is unavailable')
  })
})
