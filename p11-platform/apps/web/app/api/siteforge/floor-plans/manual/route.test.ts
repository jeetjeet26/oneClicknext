import {beforeEach, describe, expect, it, vi} from 'vitest'
import {NextRequest} from 'next/server'
import {PATCH} from './route'

const m=vi.hoisted(()=>({
  getUser:vi.fn(), manager:vi.fn(), from:vi.fn(),
  update:vi.fn(), eq:vi.fn(), maybeSingle:vi.fn(),
}))
vi.mock('@/utils/supabase/server',()=>({createClient:async()=>({auth:{getUser:m.getUser}})}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({from:m.from})}))
vi.mock('@/utils/services/auth-guard',()=>({validatePropertyManagerAccess:m.manager}))
vi.mock('@/utils/siteforge/providers/manual-floor-plan-workflow',()=>({listPropertyConsoleFloorPlans:vi.fn()}))

const plan={
  propertyId:'11111111-1111-4111-8111-111111111111',
  planId:'22222222-2222-4222-8222-222222222222', name:'Plan B',
  updatedAt:'2026-01-02T03:04:05.000Z', action:'archive', confirmed:true,
}
function change(overrides:Record<string,unknown>={}) {
  return PATCH(new NextRequest('http://localhost/api/siteforge/floor-plans/manual',{
    method:'PATCH', body:JSON.stringify({...plan,...overrides}),
  }))
}
beforeEach(()=>{
  vi.resetAllMocks()
  m.getUser.mockResolvedValue({data:{user:{id:'staff'}}})
  m.manager.mockResolvedValue({authorized:true,orgId:'organization'})
  m.from.mockReturnValue({update:m.update.mockReturnThis(),eq:m.eq.mockReturnThis(),select:vi.fn().mockReturnThis(),maybeSingle:m.maybeSingle})
  m.maybeSingle.mockResolvedValue({data:{id:plan.planId,active:false}})
})
describe('manual floor plan removal and recovery',()=>{
  it.each(['archive','restore'])('scopes a confirmed %s to exactly one named, current, manual plan',async action=>{
    expect((await change({action})).status).toBe(200)
    expect(m.from).toHaveBeenCalledWith('property_units')
    expect(m.update).toHaveBeenCalledWith({active:action==='restore',last_updated_at:expect.any(String)})
    expect(m.eq.mock.calls).toEqual(expect.arrayContaining([
      ['org_id','organization'],['property_id',plan.propertyId],['id',plan.planId],
      ['source','manual'],['source_identity','property-console'],['active',action==='archive'],
      ['unit_type',plan.name],['last_updated_at',plan.updatedAt],
    ]))
  })
  it('blocks requests without a name or explicit confirmation',async()=>{
    expect((await change({confirmed:false})).status).toBe(400)
    expect((await change({name:''})).status).toBe(400)
    expect(m.update).not.toHaveBeenCalled()
  })
  it('requires manager access',async()=>{
    m.manager.mockResolvedValue({authorized:false})
    expect((await change()).status).toBe(403)
    expect(m.update).not.toHaveBeenCalled()
  })
  it('requires another review if the row has changed',async()=>{
    m.maybeSingle.mockResolvedValue({data:null})
    expect((await change()).status).toBe(409)
  })
})
