import { beforeEach, describe, it, expect, vi } from 'vitest'
import { readDesignReference } from './reference'
const mocks = vi.hoisted(() => ({ readFiles: vi.fn(), verifyOriginal: vi.fn() }))
vi.mock('@/utils/knowledge/file-store', () => mocks)
const reference = { fileId: 'file', hash: 'a'.repeat(64), confirmed: true as const }
const file = {
  id: 'file',
  state: 'stored',
  actor_id: 'manager',
  property_id: 'site',
  input: {
    size: 3200,
    reason: 'Private website design reference',
    byteHash: reference.hash,
    mimeType: 'application/pdf',
  },
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.readFiles.mockResolvedValue({ file })
  mocks.verifyOriginal.mockResolvedValue(new TextEncoder().encode('%PDF-1.7'))
})
describe('private design intake', () => {
  it('uses a fixed path and verified original', async () => {
    expect(await readDesignReference('site', 'manager', reference)).toMatchObject({
      path: 'design-reference/layout.pdf',
    })
    expect(mocks.verifyOriginal).toHaveBeenCalledWith(file)
  })
  it.each([
    { property_id: 'other' },
    { actor_id: 'other' },
    { state: 'pending' },
    { input: { ...file.input, byteHash: 'other' } },
    { input: { ...file.input, reason: 'Community document' } },
  ])('blocks an unrelated or unconfirmed attachment %j', async (override) => {
    mocks.readFiles.mockResolvedValue({ file: { ...file, ...override } })
    await expect(readDesignReference('site', 'manager', reference)).rejects.toThrow('your own saved')
    expect(mocks.verifyOriginal).not.toHaveBeenCalled()
  })
  it('rejects mislabeled files', async () => {
    mocks.verifyOriginal.mockResolvedValue(new Uint8Array([1, 2, 3]))
    await expect(readDesignReference('site', 'manager', reference)).rejects.toThrow('format')
  })
})
