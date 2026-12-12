import {NextRequest} from 'next/server'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {parseLookup} from '@/utils/reviewflow/listing-search'
import {POST} from './route'
const mocks=vi.hoisted(()=>({role:vi.fn(),fetch:vi.fn(),operator:vi.fn()}))
vi.mock('@/utils/reviewflow/access',async()=>({...await vi.importActual('@/utils/reviewflow/access'),loadProfileRole:mocks.role,requireReviewOperator:mocks.operator}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({from:()=>({select:()=>({eq:()=>({single:async()=>({data:{name:'Test garden',address:{city:'Morgan Hill'}}})})})})})}))
const request=(query='')=>new NextRequest('http://localhost/api/reviewflow/listings',{method:'POST',body:JSON.stringify({propertyId:'33333333-3333-3333-3333-333333333333',platform:'google',query})})
beforeEach(()=>{vi.clearAllMocks();mocks.role.mockResolvedValue('admin');mocks.operator.mockResolvedValue('operator');vi.stubGlobal('fetch',mocks.fetch);vi.stubEnv('GOOGLE_PLACES_API_KEY','test-only');vi.stubEnv('OUTBOUND_DELIVERY_PAUSED','false')})
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()})
it('accepts canonical listing links but never fetches a user-supplied URL',()=>{
  expect(parseLookup('https://www.yelp.com/biz/maple-hill','yelp')?.id).toBe('maple-hill')
  expect(parseLookup('https://www.google.com/maps/place/Maple+Hill/','google')?.term).toBe('Maple Hill')
  expect(parseLookup('https://example.org/maps/place/Maple+Hill','google')).toBeNull()
})
it('checks role and pause before any provider request',async()=>{
  mocks.role.mockResolvedValueOnce('member')
  expect((await POST(request())).status).toBe(403)
  vi.stubEnv('OUTBOUND_DELIVERY_PAUSED','true')
  expect((await POST(request())).status).toBe(409)
  expect(mocks.fetch).not.toHaveBeenCalled()
})
it('searches the saved community address and only returns provider fields',async()=>{
  mocks.fetch.mockResolvedValue(Response.json({places:[{id:'ABC',displayName:{text:'Test Garden'},formattedAddress:'Morgan Hill',secret:'not forwarded'}]}))
  const response=await POST(request())
  expect(response.status).toBe(200)
  expect(mocks.fetch.mock.calls[0][0]).toBe('https://places.googleapis.com/v1/places:searchText')
  expect(mocks.fetch.mock.calls[0][1].body).toContain('Test garden, Morgan Hill')
  expect(await response.text()).not.toContain('not forwarded')
})

it('looks up the property by address through the configured search integration when Places is unavailable',async()=>{
  vi.stubEnv('GOOGLE_PLACES_API_KEY','')
  vi.stubEnv('GOOGLE_MAPS_API_KEY','')
  vi.stubEnv('SERPAPI_API_KEY','search-fixture')
  const listing={title:'Garden',address:'Morgan Hill',place_id:'Google_Place_1'}
  mocks.fetch.mockResolvedValueOnce(Response.json({local_results:[listing,listing,{title:'Missing ID'}]}))
  const response=await POST(request())
  const {results}=await response.json()
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({providerId:'Google_Place_1',address:'Morgan Hill',title:'Garden'})
  expect(mocks.fetch.mock.calls[0][0].searchParams.get('q')).toBe('Test garden, Morgan Hill')
  expect(results[0].sourceUrl).not.toContain('search-fixture')
})
