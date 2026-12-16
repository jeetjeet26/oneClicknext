import {expect,it} from 'vitest'
import {draftForRequest, recoveryInput, savedState} from './recovery'
import {supportsOutcome} from './outcome-scope'
import {parseOutcomeCsv} from './model'
const id='70000000-0000-4000-8000-000000000011'
const expected={actorId:'manager',requestId:id,propertyId:'property'}
const receipt={actorId:'manager',id,propertyId:'property',state:'not_recorded'}
it('does not close or retry an unrecorded draft on check',()=>{
  const draft=draftForRequest(id+'/2026-10',id)
  expect(savedState(receipt,expected)).toBe('missing')
  expect(recoveryInput('check',draft)).toBeNull()
  expect(recoveryInput('close',draft)).toEqual({operation:'cancel_request'})
  expect(recoveryInput('retry',draft)).toEqual({operation:'report_draft',month:'2026-10'})
  expect(draftForRequest(id+'/2026-10','another-id')).toBeNull()
  expect(draftForRequest(id+'/2026-13',id)).toBeNull()
  expect(recoveryInput('retry',null)).toBeNull()
})
it('holds unknown responses and mismatched accounts, communities and requests',()=>{
  for(const bad of [{actorId:'other'},{propertyId:'other'},{id:'other'},{state:'unexpected'}])
    expect(()=>savedState({...receipt,...bad},expected)).toThrow()
  expect(savedState({...receipt,state:'replayed'},expected)).toBe('saved')
  expect(savedState({...receipt,state:'replayed',status:'cancelled'},expected)).toBe('closed')
  expect(()=>savedState(receipt,expected,false)).toThrow()
})
it('limits sales to sale communities and keeps source details on CSV imports',()=>{
  for(const stage of ['contract','closing']){
    expect(supportsOutcome('for_sale',stage)).toBe(true)
    for(const scope of ['other','rental','mixed','commercial_lease'] as const)expect(supportsOutcome(scope,stage)).toBe(false)
    expect(parseOutcomeCsv('lead_id,stage,occurred_on,reference\n'+id+','+stage+',2026-11-04,CRM 0412')).toEqual([
      {leadId:id,stage,source:'reviewed_import',occurredOn:'2026-11-04',reference:'CRM 0412',revision:null,reason:''}
    ])
  }
  expect(supportsOutcome('for_sale','lease')).toBe(false)
})
