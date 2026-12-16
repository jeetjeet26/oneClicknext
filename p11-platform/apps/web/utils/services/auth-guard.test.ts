import { beforeEach, describe, expect, it, vi } from 'vitest'

const createServiceClientMock = vi.fn()
const createClientMock = vi.fn()

vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: createServiceClientMock,
}))

vi.mock('@/utils/supabase/server', () => ({
  createClient: createClientMock,
}))

function makeQueryBuilder<T>(result: T) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue(result),
  }
}

function makeSupabaseClient(options: {
  profileResult?: {
    data: { org_id?: string | null; role?: string | null } | null
    error: unknown
  }
  propertyResult?: { data: { org_id?: string | null } | null; error: unknown }
  authUserResult?: {
    data: { user: { id: string; email?: string } | null }
    error: unknown
  }
}) {
  return {
    rpc: vi.fn().mockResolvedValue({data:true,error:null}),
    from: vi.fn((table: string) => {
      if (table === 'profiles') {
        return makeQueryBuilder(
          options.profileResult ?? { data: { org_id: 'org-1' }, error: null }
        )
      }

      if (table === 'properties') {
        return makeQueryBuilder(
          options.propertyResult ?? { data: { org_id: 'org-1' }, error: null }
        )
      }

      throw new Error(`Unexpected table ${table}`)
    }),
    auth: {
      getUser: vi.fn().mockResolvedValue(
        options.authUserResult ?? {
          data: { user: { id: 'user-1', email: 'user@example.com' } },
          error: null,
        }
      ),
    },
  }
}

describe('auth guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('requires the management grant and keeps existing reads available when that check fails', async () => {
    const client = makeSupabaseClient({})
    createServiceClientMock.mockReturnValue(client)
    const { hasCommunityManagementGrant } = await import('./auth-guard')
    expect(await hasCommunityManagementGrant('user-1', 'property-2')).toBe(true)
    expect(client.rpc).toHaveBeenCalledWith('brain_can', {
      p_actor_id: 'user-1', p_property_id: 'property-2', p_capability: 'manage',
    })
    client.rpc.mockResolvedValueOnce({ data: false, error: null }).mockRejectedValueOnce(new Error('timeout'))
    expect(await hasCommunityManagementGrant('user-1', 'property-2')).toBe(false)
    expect(await hasCommunityManagementGrant('user-1', 'property-2')).toBe(false)
  })

  it('returns an error when userId or propertyId is missing', async () => {
    const { validatePropertyAccess } = await import('./auth-guard')

    await expect(validatePropertyAccess('', 'property-1')).resolves.toEqual({
      authorized: false,
      error: 'Missing userId or propertyId',
    })
  })

  it('authorizes access with matching organization and an explicit current community grant', async () => {
    createServiceClientMock.mockReturnValue(
      makeSupabaseClient({
        profileResult: { data: { org_id: 'org-1' }, error: null },
        propertyResult: { data: { org_id: 'org-1' }, error: null },
      })
    )

    const { validatePropertyAccess } = await import('./auth-guard')

    await expect(
      validatePropertyAccess('user-1', 'property-1')
    ).resolves.toEqual({
      authorized: true,
      orgId: 'org-1',
    })
  })

  it('denies same-organization access without a community grant', async () => {
    const client=makeSupabaseClient({})
    client.rpc.mockResolvedValue({data:false,error:null})
    createServiceClientMock.mockReturnValue(client)
    const {validatePropertyAccess}=await import('./auth-guard')
    expect((await validatePropertyAccess('user-1','property-2')).authorized).toBe(false)
    expect(client.rpc).toHaveBeenCalledWith('brain_can',{p_actor_id:'user-1',p_property_id:'property-2',p_capability:'read'})
  })

  it('falls back to the server client when service client creation fails', async () => {
    createServiceClientMock.mockImplementation(() => {
      throw new Error('missing service role')
    })
    createClientMock.mockResolvedValue(
      makeSupabaseClient({
        profileResult: { data: { org_id: 'org-2' }, error: null },
        propertyResult: { data: { org_id: 'org-2' }, error: null },
      })
    )

    const { validatePropertyAccess } = await import('./auth-guard')

    await expect(
      validatePropertyAccess('user-2', 'property-2')
    ).resolves.toEqual({
      authorized: true,
      orgId: 'org-2',
    })
  })

  it('denies access when orgs do not match', async () => {
    createServiceClientMock.mockReturnValue(
      makeSupabaseClient({
        profileResult: { data: { org_id: 'org-1' }, error: null },
        propertyResult: { data: { org_id: 'org-2' }, error: null },
      })
    )

    const { validatePropertyAccess } = await import('./auth-guard')

    await expect(
      validatePropertyAccess('user-1', 'property-1')
    ).resolves.toEqual({
      authorized: false,
      error: 'Forbidden',
    })
  })

  it('derives the canonical SiteForge owner/operator capability from tenant and role', async () => {
    createServiceClientMock.mockReturnValue(
      makeSupabaseClient({
        profileResult: {
          data: { org_id: 'org-1', role: 'manager' },
          error: null,
        },
        propertyResult: { data: { org_id: 'org-1' }, error: null },
      })
    )
    const { validateSiteForgeOwnerOperatorAccess } =
      await import('./auth-guard')

    await expect(
      validateSiteForgeOwnerOperatorAccess('user-1', 'property-1')
    ).resolves.toEqual({
      authorized: true,
      orgId: 'org-1',
      role: 'manager',
      capability: 'siteforge.owner_operator',
    })
  })

  it('denies same-tenant viewers the SiteForge owner/operator capability', async () => {
    createServiceClientMock.mockReturnValue(
      makeSupabaseClient({
        profileResult: {
          data: { org_id: 'org-1', role: 'viewer' },
          error: null,
        },
        propertyResult: { data: { org_id: 'org-1' }, error: null },
      })
    )
    const { validateSiteForgeOwnerOperatorAccess } =
      await import('./auth-guard')

    await expect(
      validateSiteForgeOwnerOperatorAccess('user-1', 'property-1')
    ).resolves.toMatchObject({
      authorized: false,
      role: 'viewer',
      capability: 'siteforge.owner_operator',
      error: 'Requires SiteForge owner/operator capability',
    })
  })

  it('returns unauthorized from authenticateAndAuthorize when no user exists', async () => {
    createClientMock.mockResolvedValue(
      makeSupabaseClient({
        authUserResult: { data: { user: null }, error: new Error('auth failed') },
      })
    )

    const { authenticateAndAuthorize } = await import('./auth-guard')

    await expect(authenticateAndAuthorize('property-1')).resolves.toEqual({
      user: null,
      access: { authorized: false, error: 'Unauthorized' },
      error: 'Unauthorized',
    })
  })
})
