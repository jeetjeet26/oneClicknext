import {beforeEach,afterEach,expect,it,vi} from 'vitest'
import {BrainError} from '@/utils/community-brain/contracts'

const f=vi.hoisted(()=>({actor:vi.fn(),read:vi.fn(),reserve:vi.fn(),completion:vi.fn(),limit:vi.fn()}))
vi.mock('@/utils/community-brain/server',()=>({brainActor:f.actor,brainRpc:f.read}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({rpc:f.reserve})}))
vi.mock('@/utils/services/rate-limiter',()=>({chatLimiter:{check:f.limit}}))
vi.mock('openai',()=>({default:class {chat={completions:{create:f.completion}}}}))
import {POST} from './route'
const propertyId='11111111-1111-4111-8111-111111111111'
const requestId='22222222-2222-4222-8222-222222222222'
const input={propertyId,requestId,question:'What is the parking policy?'}
const read={propertyId,publicName:'Harborlight Commons',config:{widget_name:'Luma'},asOf:'2026-12-16T10:00:00Z',
  canonical:{property:{name:'TEST - Harborlight Commons (Onboarding QA)'},facts:[{key:'parking_detail',payload:{value:'Covered spaces are included.'}}]},evidence:[]}
const ask=(body:unknown=input,origin='http://localhost')=>POST(new Request('http://localhost/api/lumaleasing/admin/test-answer',{
  method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body),
}))
beforeEach(()=>{
  vi.resetAllMocks()
  vi.stubEnv('OPENAI_API_KEY','local-test-fixture')
  f.actor.mockResolvedValue('manager')
  f.limit.mockReturnValue({allowed:true})
  f.read.mockResolvedValue(read)
  f.reserve.mockResolvedValue({data:true,error:null})
  f.completion.mockResolvedValue({choices:[{message:{content:'Covered spaces are included.'}}]})
})
afterEach(()=>vi.unstubAllEnvs())
it('uses the staff context and model without a visitor session, stats, lead or delivery writes',async()=>{
  const response=await ask()
  expect(await response.json()).toEqual({propertyId,requestId,content:'Covered spaces are included.',kind:'model'})
  expect(f.read).toHaveBeenCalledTimes(2)
  for (const call of f.read.mock.calls) expect(call).toEqual(['luma_staff_test_context',{p_actor_id:'manager',p_property_id:propertyId,p_query:input.question}])
  expect(f.reserve.mock.calls.map(c=>c[0])).toEqual(Array(3).fill('reserve_luma_allowance'))
  expect(f.reserve.mock.calls[2][1].p_bucket).toMatch(/^ai:/)
  const prompt=f.completion.mock.calls[0][0].messages[0].content
  expect(prompt).toContain('Covered spaces are included.')
  expect(prompt).not.toContain('Onboarding QA')
})
it('blocks cross-origin and forged lead operations before reading data',async()=>{
  expect((await ask(input,'https://elsewhere.invalid')).status).toBe(403)
  expect((await ask({...input,leadInfo:{}})).status).toBe(400)
  expect(f.read).not.toHaveBeenCalled()
})
it('denies staff without access, including deterministic housing replies',async()=>{
  f.read.mockRejectedValue(new BrainError('denied',403))
  expect((await ask({...input,question:'Is this a good area for families with kids?'})).status).toBe(403)
  expect(f.completion).not.toHaveBeenCalled()
})
it('applies housing protections before spending any model allowance',async()=>{
  const result=await ask({...input,question:'Is this a good area for families with kids?'})
  expect((await result.json()).kind).toBe('housing')
  expect(f.reserve).not.toHaveBeenCalled()
  expect(f.completion).not.toHaveBeenCalled()
})
it('withholds replies when evidence changes',async()=>{
  f.read.mockResolvedValueOnce(read).mockResolvedValueOnce({...read,canonical:{facts:[]}})
  expect((await ask()).status).toBe(409)
})
it('does not spend again on a replay or an exhausted budget',async()=>{
  f.reserve.mockResolvedValueOnce({data:true}).mockResolvedValueOnce({data:false})
  expect((await ask()).status).toBe(409)
  f.reserve.mockResolvedValueOnce({data:true}).mockResolvedValueOnce({data:true}).mockResolvedValueOnce({data:false})
  expect((await ask()).status).toBe(429)
  expect(f.completion).not.toHaveBeenCalled()
})
