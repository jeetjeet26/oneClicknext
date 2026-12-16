import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const authGetUserMock = vi.fn()
const createClientMock = vi.fn()
const fromMock = vi.fn()

vi.mock('@/utils/supabase/server', () => ({
  createClient: createClientMock,
}))
vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: () => ({ from: fromMock }),
}))

describe('integrations meta-ads accounts route auth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    createClientMock.mockResolvedValue({
      auth: { getUser: authGetUserMock },
    })
  })

  it('GET returns 401 when unauthenticated', async () => {
    authGetUserMock.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const { GET } = await import('./route')
    const response = await GET()

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' })
  })
})

describe('Meta Ads account discovery', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    const user = { id: 'console-operator' }
    vi.stubEnv('P11_OPERATIONS_ADMIN_IDS', user.id)
    vi.stubEnv('META_ACCESS_TOKEN', 'test-meta-token')
    vi.stubEnv('DATA_ENGINE_API_KEY', 'test-engine-secret')
    vi.stubEnv('DATA_ENGINE_URL', 'https://engine.example/')
    authGetUserMock.mockResolvedValue({ data: { user }, error: null })
    createClientMock.mockResolvedValue({ auth: { getUser: authGetUserMock } })
    fromMock.mockImplementation(table => ({
      select: () => table === 'profiles'
        ? { eq: () => ({ single: async () => ({ data: { org_id: 'p11', role: 'admin' } }) }) }
        : { eq: () => ({ eq: async () => ({ data: [{
          account_id: 'act_123', property_id: 'cayman', properties: { name: 'Cayman' },
        }] }) }) },
    }))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('loads later pages using the Graph cursor and the same authenticated endpoint', async () => {
    const cayman = { id: 'act_123', name: 'Cayman' }
    fetchMock
      .mockResolvedValueOnce(Response.json({
        data: [cayman],
        paging: { next: 'https://example.invalid/unexpected', cursors: { after: 'next+page' } },
      }))
      .mockResolvedValueOnce(Response.json({ data: [cayman, { id: 'act_456', name: 'Barton' }] }))

    const { GET } = await import('./route')
    const response = await GET()
    expect(response.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [input, options] = fetchMock.mock.calls[1]
    const url = new URL(input)
    expect(url.origin + url.pathname).toBe('https://graph.facebook.com/v26.0/me/adaccounts')
    expect(url.searchParams.get('after')).toBe('next+page')
    expect(url.searchParams.has('access_token')).toBe(false)
    expect(options.headers.Authorization).toBe('Bearer test-meta-token')
    await expect(response.json()).resolves.toMatchObject({ accounts: [
      { id: '123', linked: true, linked_property_name: 'Cayman' },
      { id: '456', linked: false },
    ] })
  })

  it('returns an error when Meta supplies a next link without an advancing cursor', async () => {
    const page = { data: [{ id: 'act_123' }], paging: { next: 'next', cursors: { after: 'repeat' } } }
    fetchMock.mockResolvedValueOnce(Response.json(page)).mockResolvedValueOnce(Response.json(page))
    const { GET } = await import('./route')
    const response = await GET()
    expect(response.status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await expect(response.json()).resolves.toMatchObject({ accounts: [], configured: true })
  })

  it('uses the import service when the web token is blank and overlays local links only', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', '  ')
    fetchMock.mockResolvedValueOnce(Response.json({ accounts: [
      { id: 'act_123', name: 'Cayman', linked: false, access_token: 'private' },
      { id: 'act_456', name: 'Barton', linked: true, linked_property_id: 'private' },
    ] }))
    const { GET } = await import('./route')
    const response = await GET()
    expect(response.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://engine.example/meta-ads/accounts', expect.objectContaining({
      headers: { Authorization: 'Bearer test-engine-secret' }, redirect: 'error', cache: 'no-store',
    }))
    const result = await response.json()
    expect(result).toMatchObject({ configured: true, accounts: [
      { id: '123', linked: true, linked_property_name: 'Cayman' },
      { id: '456', linked: false, linked_property_id: null },
    ] })
    expect(JSON.stringify(result)).not.toMatch(/private|test-engine-secret/)
  })

  it('rejects incomplete or malformed inventory from the import service', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', '')
    fetchMock.mockResolvedValueOnce(Response.json({ accounts: [{ id: 'act_123' }, { id: '456' }] }))
    const { GET } = await import('./route')
    const response = await GET()
    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({ accounts: [] })
  })

  it('gives a setup step without contacting a provider when neither credential is configured', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', '')
    vi.stubEnv('DATA_ENGINE_API_KEY', ' ')
    const { GET } = await import('./route')
    const response = await GET()
    expect(fetchMock).not.toHaveBeenCalled()
    await expect(response.json()).resolves.toMatchObject({
      accounts: [], configured: false, error: expect.stringMatching(/platform operator/),
    })
  })

  it('reports revoked Graph access without retrying through another credential or disclosing provider text', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 190, message: 'secret' } }, { status: 400 }))
    const { GET } = await import('./route')
    const response = await GET()
    expect(response.status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = await response.json()
    expect(body.error).toMatch(/renew/)
    expect(JSON.stringify(body)).not.toContain('secret')
  })

  it.each([
    ['meta_not_configured', false, /configure/],
    ['meta_authorization_expired', true, /renew/],
    ['meta_permission_denied', true, /permissions/],
    ['meta_rate_limited', true, /rate limit/],
    ['private error text', true, /Retry/],
  ] as const)('maps %s safely from the import service', async (detail, configured, message) => {
    vi.stubEnv('META_ACCESS_TOKEN', '')
    fetchMock.mockResolvedValueOnce(Response.json({ detail }, { status: 502 }))
    const { GET } = await import('./route')
    const response = await GET()
    const body = await response.json()
    expect(body.configured).toBe(configured)
    expect(body.error).toMatch(message)
    expect(JSON.stringify(body)).not.toContain('private')
  })
})
