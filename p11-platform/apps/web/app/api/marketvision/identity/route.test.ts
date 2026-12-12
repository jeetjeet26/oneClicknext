import {NextRequest} from 'next/server'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {MarketStoreError} from '@/utils/marketvision/decision-store'
import {POST} from './route'

const mocks=vi.hoisted(()=>({operator:vi.fn(),fetch:vi.fn(),context:vi.fn(),document:vi.fn()}))
vi.mock('@/utils/marketvision/decision-store',async()=>({
  ...await vi.importActual('@/utils/marketvision/decision-store'),requireMarketOperator:mocks.operator,
}))
vi.mock('@/utils/marketvision/research-store',()=>({loadResearchContext:mocks.context}))
vi.mock('@/utils/marketvision/research-source',()=>({fetchResearchDocument:mocks.document}))

const propertyId='11111111-1111-4111-8111-111111111111'
const website='https://example.com/green'
const request=(url=website)=>new NextRequest('http://localhost/api/marketvision/identity',{
  method:'POST',body:JSON.stringify({propertyId,name:'The Green',address:'Oceanside',website:url}),
})

beforeEach(()=>{
  vi.clearAllMocks()
  vi.stubGlobal('fetch',mocks.fetch)
  vi.stubEnv('OPENAI_API_KEY','')
  vi.stubEnv('OUTBOUND_DELIVERY_PAUSED','false')
  vi.stubEnv('SERPAPI_API_KEY','not-a-key')
  mocks.operator.mockResolvedValue('operator')
  mocks.context.mockResolvedValue({model:{propertyType:'single_family',transaction:'for_sale'},targets:[]})
  mocks.document.mockResolvedValue({status:'captured',url:website,title:'The Green | New homes',text:'Learn more'})
})
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()})

it('checks access, target URL and delivery state before contacting providers',async()=>{
  mocks.operator.mockRejectedValueOnce(new MarketStoreError('Access denied',403))
  expect((await POST(request())).status).toBe(403)
  expect((await POST(request('http://127.0.0.1'))).status).toBe(400)
  vi.stubEnv('OUTBOUND_DELIVERY_PAUSED','true')
  expect((await POST(request(''))).status).toBe(409)
  expect(mocks.document).not.toHaveBeenCalled()
  expect(mocks.fetch).not.toHaveBeenCalled()
})
it('accepts public search results only and waits for an explicit choice before reading',async()=>{
  mocks.fetch.mockResolvedValueOnce(Response.json({organic_results:[
    {link:website,title:'The Green'}, {link:'https://example.internal/'}, {link:'javascript:alert(1)'},
  ]}))
  const response=await POST(request(''))
  expect(await response.json()).toEqual({matches:[{url:website,title:'The Green'}]})
  expect(mocks.document).not.toHaveBeenCalled()
})
it('returns a title with unknown tenure instead of assuming multifamily when inference is unavailable',async()=>{
  const response=await POST(request())
  expect(mocks.operator).toHaveBeenCalledWith(propertyId)
  expect(response.headers.get('Cache-Control')).toContain('no-store')
  expect(await response.json()).toMatchObject({preview:{name:'The Green',propertyType:null,transaction:'unknown',website}})
})
it('flags a duplicate after resolving the website',async()=>{
  mocks.context.mockResolvedValueOnce({targets:[{website:website+'/',name:'The Green'}]})
  expect((await POST(request())).status).toBe(409)
})
