import { beforeEach, describe, expect, it, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { assembleSourceArchive, loadPackageSource } from './source'
import { requireCurrentSiteIdentity } from './public-identity'

const m = vi.hoisted(() => ({ rpc: vi.fn(), context: vi.fn(), facts: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/utils/community-brain/server', () => ({
  resolveCommunityScope: async () => ({ id: 'authorized' }),
  getCommunityContext: m.context,
}))
vi.mock('@/utils/intelligence/store', () => ({ canonicalInformation: m.facts }))
vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: () => ({
    rpc: m.rpc,
    from: (table: string) => ({
      data: [],
      select() {
        return this
      },
      eq() {
        return this
      },
      order() {
        return this
      },
      limit() {
        return this
      },
      or() {
        return this
      },
      is() {
        return this
      },
      in() {
        return this
      },
      lte() {
        return this
      },
      single: async () => ({ data: { id: 'property', name: 'Private QA fixture' } }),
      maybeSingle: async () => ({
        data:
          table === 'property_brand_assets'
            ? {
                id: 'brand',
                revision: 1,
                contract_hash: 'hash',
                section_5_name_story: { name: 'Private QA fixture' },
              }
            : null,
      }),
    }),
  }),
}))

beforeEach(() => {
  const facts = [
    { field: 'canonical_name', value: 'Private QA fixture' },
    { field: 'canonical_name', value: 'Harborlight' },
    { field: 'public_email', value: 'info@example.com' },
  ]
  m.context.mockResolvedValue({
    readSetHash: 'read-set',
    canonical: {
      property: { name: 'Private QA fixture' },
      facts: facts.map((payload) => ({ key: payload.field, payload })),
      floorplans: [],
      omittedAssetIds: [],
      assets: [],
      brand: { id: 'brand', revision: 1, contractHash: 'hash' },
    },
    evidence: [],
  })
  m.facts.mockResolvedValue({ facts, creative: null, excludedFacts: 0 })
  m.rpc.mockResolvedValue({ data: 'Harborlight', error: null })
})
describe('public identity sent to the SiteForge generator', () => {
  it('projects both property names and filters conflicting name facts without mutating the private context', async () => {
    const { source, hash, context } = await loadPackageSource('property', 'operator')
    const zip = await assembleSourceArchive(source, { id: 'build', sourceHash: hash, target: 'wordpress', model: 'gpt-6.3-astra' })
    const json = strFromU8(unzipSync(zip)['property.json'])
    expect(m.rpc).toHaveBeenCalledWith('community_public_name', { p_property_id: 'property' })
    expect(JSON.parse(json)).toMatchObject({
      property: { name: 'Harborlight' },
      brand: { identity: { name: 'Harborlight' } },
      communityBrain: { canonical: { property: { name: 'Harborlight' } } },
    })
    expect(json).toContain('info@example.com')
    expect(json).not.toContain('Private QA fixture')
    expect(context.canonical.property.name).toBe('Private QA fixture')
    expect(context.canonical.facts).toHaveLength(3)
  })
  it.each([null, 'Testing only'])(
    'keeps private QA and drawing checks available without a usable public name (%s)',
    async (data) => {
      m.rpc.mockResolvedValue({ data, error: null })
      const { source } = await loadPackageSource('property', 'operator')
      expect(source.property.name).toBe('Community')
      expect(source.warnings.join(' ')).toContain('public name')
      expect(JSON.stringify(source)).not.toMatch(/Private QA fixture|Harborlight|Testing only/)
    },
  )
  it('rejects versions with old nested labels and versions whose name has been withdrawn', async () => {
    const { source } = await loadPackageSource('property', 'operator')
    await expect(requireCurrentSiteIdentity(source, 'property')).resolves.toBeUndefined()
    source.communityBrain.canonical.property.name = 'Old label'
    await expect(requireCurrentSiteIdentity(source, 'property')).rejects.toMatchObject({ status: 409 })
    source.communityBrain.canonical.property.name = 'Harborlight'
    m.rpc.mockResolvedValue({ data: null, error: null })
    await expect(requireCurrentSiteIdentity(source, 'property')).rejects.toMatchObject({ status: 409 })
  })
})
