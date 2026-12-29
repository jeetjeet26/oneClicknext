import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { createClient, createServiceClient, getUser, validatePropertyAccess } =
  vi.hoisted(() => ({
    createClient: vi.fn(),
    createServiceClient: vi.fn(),
    getUser: vi.fn(),
    validatePropertyAccess: vi.fn(),
  }))

vi.mock('@/utils/supabase/server', () => ({ createClient }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient }))
vi.mock('@/utils/services/auth-guard', () => ({ validatePropertyAccess }))

const sessionId = '11111111-1111-4111-8111-111111111111'
const attachmentId = '22222222-2222-4222-8222-222222222222'
const userId = '33333333-3333-4333-8333-333333333333'
const orgId = '44444444-4444-4444-8444-444444444444'
const propertyId = '55555555-5555-4555-8555-555555555555'
const websiteId = '66666666-6666-4666-8666-666666666666'
const artifactId = '77777777-7777-4777-8777-777777777777'
const storagePath = [
  'editor-context',
  orgId,
  propertyId,
  websiteId,
  artifactId,
  sessionId,
  `${attachmentId}.png`,
].join('/')

const baseAttachment = {
  id: attachmentId,
  org_id: orgId,
  property_id: propertyId,
  website_id: websiteId,
  artifact_id: artifactId,
  session_id: sessionId,
  storage_bucket: 'siteforge-artifacts',
  storage_path: storagePath,
  user_message_id: null as string | null,
  created_by: userId,
}

type DeleteResult = {
  data: Array<{ storage_bucket: string; storage_path: string }> | null
  error: { message: string } | null
}

function setupService(options: {
  attachment?: typeof baseAttachment
  deleteResult?: DeleteResult
  storageError?: { message: string } | null
  storageRejection?: Error
}) {
  const order: string[] = []
  const deleteFilters: Array<[string, string, unknown]> = []
  const attachment = options.attachment ?? baseAttachment
  const deleteResult: DeleteResult = options.deleteResult ?? {
    data: [
      {
        storage_bucket: attachment.storage_bucket,
        storage_path: attachment.storage_path,
      },
    ],
    error: null,
  }

  const remove = vi.fn(async () => {
    order.push('storage.remove')
    if (options.storageRejection) throw options.storageRejection
    return { data: [], error: options.storageError ?? null }
  })
  const storageFrom = vi.fn(() => ({ remove }))

  const selectChain = {
    eq: vi.fn(() => selectChain),
    single: vi.fn(async () => ({ data: attachment, error: null })),
  }
  const deleteChain = {
    eq: vi.fn((column: string, value: unknown) => {
      deleteFilters.push(['eq', column, value])
      return deleteChain
    }),
    is: vi.fn((column: string, value: unknown) => {
      deleteFilters.push(['is', column, value])
      return deleteChain
    }),
    select: vi.fn(async () => {
      order.push('row.delete')
      return deleteResult
    }),
  }

  createServiceClient.mockReturnValue({
    from: vi.fn(() => ({
      select: vi.fn(() => selectChain),
      delete: vi.fn(() => deleteChain),
    })),
    storage: { from: storageFrom },
  })

  return { order, remove, storageFrom, deleteChain, deleteFilters }
}

async function callDelete() {
  const { DELETE } = await import('./route')
  return DELETE(
    new Request(
      `http://localhost/api/siteforge/editor/sessions/${sessionId}/attachments/${attachmentId}`,
      { method: 'DELETE' }
    ) as NextRequest,
    { params: Promise.resolve({ sessionId, attachmentId }) }
  )
}

describe('SiteForge editor attachment delete route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SITEFORGE_SEMANTIC_EDITOR_ENABLED', 'true')
    createClient.mockResolvedValue({ auth: { getUser } })
    getUser.mockResolvedValue({ data: { user: { id: userId } }, error: null })
    validatePropertyAccess.mockResolvedValue({ authorized: true })
  })

  it('requires authentication before loading private metadata', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null })
    const response = await callDelete()
    expect(response.status).toBe(401)
    expect(createServiceClient).not.toHaveBeenCalled()
  })

  it('deletes the unbound metadata row first, then removes the private object', async () => {
    const service = setupService({})
    const response = await callDelete()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true, attachmentId })
    expect(service.order).toEqual(['row.delete', 'storage.remove'])
    expect(service.deleteFilters).toEqual([
      ['eq', 'id', attachmentId],
      ['eq', 'session_id', sessionId],
      ['eq', 'created_by', userId],
      ['is', 'user_message_id', null],
    ])
    expect(service.deleteChain.select).toHaveBeenCalledWith(
      'storage_bucket, storage_path'
    )
    expect(service.storageFrom).toHaveBeenCalledWith('siteforge-artifacts')
    expect(service.remove).toHaveBeenCalledWith([storagePath])
  })

  it('returns 409 without touching storage when a concurrent submit bound the attachment', async () => {
    const service = setupService({ deleteResult: { data: [], error: null } })
    const response = await callDelete()
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'Submitted editor context is immutable',
    })
    expect(service.order).toEqual(['row.delete'])
    expect(service.remove).not.toHaveBeenCalled()
  })

  it('rejects an already-bound attachment before deleting anything', async () => {
    const service = setupService({
      attachment: { ...baseAttachment, user_message_id: 'message-1' },
    })
    const response = await callDelete()
    expect(response.status).toBe(409)
    expect(service.order).toEqual([])
    expect(service.remove).not.toHaveBeenCalled()
  })

  it.each([
    ['an unexpected bucket', { storage_bucket: 'public-assets' }],
    [
      'a path outside the session prefix',
      {
        storage_path: storagePath.replace(
          sessionId,
          '99999999-9999-4999-8999-999999999999'
        ),
      },
    ],
    [
      'a path traversal',
      {
        storage_path: `editor-context/${orgId}/${propertyId}/../other/${attachmentId}.png`,
      },
    ],
    ['an unexpected extension', { storage_path: storagePath.replace('.png', '.svg') }],
  ])('refuses %s without deleting the row or the object', async (_label, override) => {
    const service = setupService({ attachment: { ...baseAttachment, ...override } })
    const response = await callDelete()
    expect(response.status).toBe(500)
    expect(service.order).toEqual([])
    expect(service.remove).not.toHaveBeenCalled()
  })

  it('does not remove an object when the deleted row reports an unexpected location', async () => {
    const service = setupService({
      deleteResult: {
        data: [{ storage_bucket: 'public-assets', storage_path: storagePath }],
        error: null,
      },
    })
    const response = await callDelete()
    expect(response.status).toBe(200)
    expect(service.remove).not.toHaveBeenCalled()
  })

  it('refuses to remove a screenshot attached by someone else', async () => {
    const service = setupService({
      attachment: {
        ...baseAttachment,
        created_by: '88888888-8888-4888-8888-888888888888',
      },
    })
    const response = await callDelete()
    expect(response.status).toBe(403)
    expect(service.order).toEqual([])
  })

  it('reports success after the row is deleted even if object cleanup fails', async () => {
    const service = setupService({ storageError: { message: 'storage unavailable' } })
    const response = await callDelete()
    expect(response.status).toBe(200)
    expect(service.order).toEqual(['row.delete', 'storage.remove'])
  })

  it('reports success and logs an orphan-cleanup receipt when object removal rejects', async () => {
    const service = setupService({ storageRejection: new Error('network reset') })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const response = await callDelete()
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ success: true, attachmentId })
      expect(service.order).toEqual(['row.delete', 'storage.remove'])
      const output = logged.mock.calls.map(call => call.map(String).join(' ')).join('\n')
      expect(output).toContain('network reset')
      expect(output).toContain('remove_attachment_object')
      expect(output).toContain('storageCleanupPending')
      expect(output).toContain(storagePath)
    } finally {
      logged.mockRestore()
    }
  })
})
