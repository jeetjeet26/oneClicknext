import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const {
  getUserMock,
  validatePropertyAccessMock,
  importSingleMock,
  confirmImportMock,
  currentPlanMock,
} = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  validatePropertyAccessMock: vi.fn(),
  importSingleMock: vi.fn(),
  confirmImportMock: vi.fn(),
  currentPlanMock: vi.fn(),
}))

vi.mock('@/utils/supabase/server', () => ({
  createClient: vi.fn(async () => ({ auth: { getUser: getUserMock } })),
}))
vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: vi.fn(() => {
    const builder: Record<string, unknown> = {}
    builder.select = vi.fn(() => builder)
    builder.eq = vi.fn(() => builder)
    builder.single = importSingleMock
    builder.maybeSingle = currentPlanMock
    return { from: vi.fn(() => builder) }
  }),
}))
vi.mock('@/utils/services/auth-guard', () => ({
  validatePropertyAccess: validatePropertyAccessMock,
  validatePropertyManagerAccess: validatePropertyAccessMock,
}))
vi.mock('@/utils/siteforge/providers/floor-plan-repository', () => ({
  confirmFloorPlanImport: confirmImportMock,
}))
vi.mock('@/utils/siteforge/providers/manual-floor-plan-workflow', () => ({
  PROPERTY_CONSOLE_SOURCE_IDENTITY: 'property-console',
}))

function request(): NextRequest {
  return new Request(
    'http://localhost/api/siteforge/floor-plans/import/confirm',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        propertyId: '11111111-1111-4111-8111-111111111111',
        importId: '22222222-2222-4222-8222-222222222222',
      }),
    }
  ) as NextRequest
}

describe('floor-plan import confirmation route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getUserMock.mockResolvedValue({
      data: { user: { id: '33333333-3333-4333-8333-333333333333' } },
      error: null,
    })
    validatePropertyAccessMock.mockResolvedValue({
      authorized: true,
      orgId: '44444444-4444-4444-8444-444444444444',
    })
    importSingleMock.mockResolvedValue({
      data: {
        id: '22222222-2222-4222-8222-222222222222',
        property_id: '11111111-1111-4111-8111-111111111111',
        status: 'preview',
        error_count: 0,
      },
      error: null,
    })
    confirmImportMock.mockResolvedValue({ applied: 2 })
    currentPlanMock.mockResolvedValue(undefined)
  })

  it('blocks confirmation when preview errors remain', async () => {
    importSingleMock.mockResolvedValue({
      data: {
        id: '22222222-2222-4222-8222-222222222222',
        property_id: '11111111-1111-4111-8111-111111111111',
        status: 'preview',
        error_count: 1,
      },
      error: null,
    })
    const { POST } = await import('./route')
    const response = await POST(request())
    expect(response.status).toBe(409)
    expect(confirmImportMock).not.toHaveBeenCalled()
  })

  it('atomically confirms an error-free preview', async () => {
    const { POST } = await import('./route')
    const response = await POST(request())
    await expect(response.json()).resolves.toEqual({
      success: true,
      importId: '22222222-2222-4222-8222-222222222222',
      applied: 2,
    })
    expect(response.status).toBe(200)
    expect(confirmImportMock).toHaveBeenCalledOnce()
  })

  it('rejects old implicit-archive previews without changing omitted plans', async () => {
    importSingleMock.mockResolvedValue({
      data: {
        id: '22222222-2222-4222-8222-222222222222',
        property_id: '11111111-1111-4111-8111-111111111111',
        status: 'preview',
        error_count: 0,
        source_type: 'manual',
        source_identity: 'property-console',
      },
      error: null,
    })
    const { POST } = await import('./route')
    const response = await POST(request())

    expect(response.status).toBe(409)
    expect(confirmImportMock).not.toHaveBeenCalled()
    expect(currentPlanMock).not.toHaveBeenCalled()
  })

  it.each(['unchanged','changed','archived','different actor','omitted rows','other plan'])('checks the precise manual preview before saving (%s)',async state=>{
    const base={id:'plan-1',updatedAt:'2026-01-01T00:00:00.000Z'}
    importSingleMock.mockResolvedValue({
      data: {
        id: '22222222-2222-4222-8222-222222222222',
        property_id: '11111111-1111-4111-8111-111111111111',
        status: 'preview',
        error_count: 0,
        source_type: 'manual',
        source_identity: 'property-console',
        created_by:state==='different actor'?'other':'33333333-3333-4333-8333-333333333333',
        preview:{base,rows:state==='omitted rows'?[]:[{canonical_key:'plan-a'}]},
      },
    })
    currentPlanMock.mockResolvedValue({data:{
      id:state==='other plan'?'plan-2':base.id,
      last_updated_at:state==='changed'?'2026-01-02T00:00:00.000Z':base.updatedAt, active:state!=='archived',
    }})
    const {POST}=await import('./route')
    const response=await POST(request())
    expect(response.status).toBe(state==='unchanged'?200:409)
    expect(confirmImportMock).toHaveBeenCalledTimes(state==='unchanged'?1:0)
  })
})
