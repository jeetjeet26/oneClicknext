import { describe, expect, it, vi } from 'vitest'
import { BrainError } from '@/utils/community-brain/contracts'
import { clientPreview } from './delivery'

const m = vi.hoisted(() => ({ current: vi.fn(), job: vi.fn(), admin: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/utils/community-brain/generation', () => ({ requireGenerationCurrent: m.current }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: m.admin }))
vi.mock('@/utils/supabase/config', () => ({
  getSupabaseUrl: () => '',
  getSupabaseServiceRoleKey: () => '',
}))
vi.mock('./store', () => ({ getPackageJob: m.job }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from() {
      return this
    },
    select() {
      return this
    },
    eq() {
      return this
    },
    single: async () => ({
      data: { kind: 'preview', state: 'succeeded', job_id: 'version', receipt: { quality: true } },
    }),
  }),
}))

describe('client website review freshness', () => {
  it.each([false, true])(
    'freezes private reads and signoff when a source is withdrawn (verify=%s)',
    async (verify) => {
      m.current.mockRejectedValueOnce(new BrainError('Access or source changed', 409))
      await expect(clientPreview('property', 'preview', 'target', verify)).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('out of date'),
      })
      expect(m.current).toHaveBeenCalledWith('site_package', 'version')
      expect(m.job).not.toHaveBeenCalled()
      expect(m.admin).not.toHaveBeenCalled()
    },
  )
})
