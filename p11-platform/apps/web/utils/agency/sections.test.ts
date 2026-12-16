import {it,expect,vi} from 'vitest'
import {loadAgencySections,loadAgencyPlan} from './sections'
import {evidenceSchema} from './contracts'
const propertyId='11111111-1111-4111-8111-111111111111'
const valid={propertyId,items:[],state:'ready',canManage:false,mode:'observe'}
it('keeps the verified board when history is missing or from another community',async()=>{
  const board=vi.fn(), history=vi.fn()
  await loadAgencySections(propertyId,board,history,async url=>url.includes('history')?{...valid,propertyId:'22222222-2222-4222-8222-222222222222',nextBefore:null}:valid)
  expect(board).toHaveBeenCalledWith({value:valid,error:null})
  expect(history).toHaveBeenCalledWith({value:null,error:expect.stringContaining('history')})
})
it('does not hide history when findings are unavailable and keeps errors safe',async()=>{
  const board=vi.fn(),history=vi.fn()
  await loadAgencySections(propertyId,board,history,async url=>{
    if(url.includes('history'))return {...valid,nextBefore:null}
    throw Object.assign(Error('private'),{status:403})
  })
  expect(board).toHaveBeenCalledWith({value:null,error:expect.stringContaining('account')})
  expect(history).toHaveBeenCalledWith({value:expect.objectContaining({items:[]}),error:null})
})
it('accepts valid historical database event identifiers with non-RFC version bits, but not malformed identifiers',()=>{
  const eventId='11111111-1111-c111-1111-111111111111'
  const sample=(episodeId:string)=>({ruleVersion:'recorded-failures-v1',propertyId,orgId:propertyId,product:'bi',windowStart:'2026-11-01',capturedAt:'2026-11-03',confirmedCount:1,failedCount:1,observedCount:0,latestConfirmedAt:null,eventFingerprint:'fp',sourceHash:'a'.repeat(64),failures:[{eventId,episodeId,action:'test',recordedAt:'2026-11-02'}]})
  expect(evidenceSchema.safeParse(sample(eventId)).success).toBe(true)
  expect(evidenceSchema.safeParse(sample('wrong')).success).toBe(false)
})

it('shows contextual plan loading failures without leaking raw server errors',async()=>{
  const failure=await loadAgencyPlan(propertyId,'siteforge',async()=>{throw Error('internal server error')})
  expect(failure.value).toBeNull()
  expect(failure.error).toContain('follow-up plans')
  expect(failure.error).not.toContain('internal server')
})
