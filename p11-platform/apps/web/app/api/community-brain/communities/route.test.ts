import {it,expect,vi} from 'vitest'
const mocks=vi.hoisted(()=>({rpc:vi.fn(),select:vi.fn(),filter:vi.fn()}))
vi.mock('@/utils/community-brain/server',()=>({brainActor:async()=> 'actor',brainRpc:mocks.rpc}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({from:()=>({select:mocks.select})})}))
vi.mock('@/utils/community-brain/http',()=>({privateHeaders:{},brainFailure:()=>new Response(null,{status:503})}))
import {GET} from './route'
it('returns grouping names only for current portfolio grants',async()=>{
  const community={id:'allowed',name:'Property',capabilities:['read','portfolio']}
  mocks.rpc.mockResolvedValueOnce([community,{...community,id:'expired'}]).mockResolvedValueOnce([community])
  mocks.select.mockReturnValue({in:mocks.filter})
  mocks.filter.mockResolvedValue({data:[{id:'allowed',owner:'Owner',settings:{secret:'private'}},{id:'expired',manager:'Removed'}]})
  const response=await GET(new Request('https://example.com/api/community-brain/communities?portfolio=true'))
  expect(await response.json()).toEqual({communities:[{...community,group:'Owner · Owner'}]})
  expect(mocks.filter).toHaveBeenCalledWith('id',['allowed','expired'])
  expect(mocks.rpc).toHaveBeenCalledWith('brain_list_communities',{p_actor_id:'actor',p_capability:'portfolio'})
})
