import { afterEach, expect, it, vi } from 'vitest'
import { readCampaignImports } from './campaign-imports'

const propertyId = '33333333-3333-3333-3333-333333333333'
const filters = { channel: null, account: null, startDate:'2026-12-09', endDate:'2026-12-15', compare:false }
function setup(response: Response) {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','fixture')
  const fetch = vi.fn<(url: RequestInfo | URL) => Promise<Response>>().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetch)
  return fetch
}
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('queries only the current community and overlapping receipt windows without raw provider fields', async () => {
  const fetch = setup(Response.json([], {headers:{'Content-Range':'*/0'}}))
  expect(await readCampaignImports(propertyId,filters,0)).toEqual({state:'unlinked'})
  const query = new URL(String(fetch.mock.calls[0][0])).searchParams
  for (const alias of ['', 'through.', 'latest.', 'windows.']) expect(query.get(alias+'property_id')).toBe('eq.'+propertyId)
  expect(query.get('through.job.status')).toBe('eq.complete')
  expect(query.get('windows.start_date')).toBe('lte.'+filters.endDate)
  expect(query.get('windows.end_date')).toBe('gte.'+filters.startDate)
  expect(query.get('windows.order')).toBe('created_at.desc')
  expect(query.get('select')).not.toMatch(/error_message|provider_metadata|last_error/)
})

it('does not infer a missing link from truncated or failed receipt reads', async () => {
  setup(Response.json([], {headers:{'Content-Range':'*/1'}}))
  expect(await readCampaignImports(propertyId,filters,0)).toEqual({state:'unavailable'})
  setup(Response.json({message:'private'}, {status:403}))
  expect(await readCampaignImports(propertyId,filters,0)).toEqual({state:'unavailable'})
})
