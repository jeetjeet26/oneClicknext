import {beforeEach,expect,it,vi} from 'vitest'
import {GET} from './route'
const m=vi.hoisted(()=>({rpc:vi.fn(),getUser:vi.fn(),from:vi.fn()}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({rpc:m.rpc,from:m.from})}))
vi.mock('@/utils/supabase/server',()=>({createClient:async()=>({auth:{getUser:m.getUser}})}))
vi.mock('@/utils/community-brain/retrieval',()=>({prepareCommunityQuery:vi.fn()}))
vi.mock('@/utils/knowledge/material-store',()=>({readMaterials:vi.fn()}))
const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',property='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',other='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const scope={id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',actor_id:actor,org_id:'11111111-1111-1111-1111-111111111111',kind:'community',property_ids:[property],purpose:'research',permission_hash:'a'.repeat(64),policy_revision:1,created_at:'2026-10-16T00:00:00Z',expires_at:'2026-10-16T00:10:00Z'}
let queries:Array<{table:string;eq:ReturnType<typeof vi.fn>}>
beforeEach(()=>{
 vi.resetAllMocks();queries=[]
 m.getUser.mockResolvedValue({data:{user:{id:actor}},error:null})
 m.rpc.mockImplementation(async(name:string)=>({data:name==='brain_resolve_scope'?scope:name==='brain_scope_current'?true:{communities:[]},error:null}))
 m.from.mockImplementation((table:string)=>{
  const chain={select:vi.fn(),eq:vi.fn(),order:vi.fn(),limit:vi.fn()}
  chain.select.mockReturnValue(chain);chain.eq.mockReturnValue(chain);chain.order.mockReturnValue(chain)
  chain.limit.mockResolvedValue({data:table==='knowledge_files'?[{id:'11111111-1111-c111-1111-111111111111',state:'stored',input:{fileName:'original.pdf'}}]:[],error:null})
  queries.push({table,eq:chain.eq});return chain
 })
})
it('lists stored originals with a real validated scope for a seeded organization',async()=>{
 const response=await GET(new Request(`https://console.test/api/community-brain/review?propertyId=${property}`))
 expect(response.status).toBe(200);expect(response.headers.get('Cache-Control')).toBe('private, no-store')
 expect((await response.json()).files[0].input.fileName).toBe('original.pdf')
 expect(queries).toHaveLength(2);for(const query of queries)expect(query.eq).toHaveBeenCalledWith('property_id',property)
 expect(m.rpc).toHaveBeenCalledWith('brain_scope_current',{p_scope_id:scope.id,p_property_id:property,p_actor_id:actor})
})
it('does not read file tables when the database resolves a different community',async()=>{
 m.rpc.mockResolvedValue({data:{...scope,property_ids:[other]},error:null})
 expect((await GET(new Request(`https://console.test?propertyId=${property}`))).status).toBe(403)
 expect(m.from).not.toHaveBeenCalled()
})
it('withholds the listing if access changes during the read',async()=>{
 m.rpc.mockImplementation(async(name:string)=>({data:name==='brain_resolve_scope'?scope:name==='brain_scope_current'?false:{},error:null}))
 const response=await GET(new Request(`https://console.test?propertyId=${property}`))
 expect(response.status).toBe(403);expect(await response.text()).not.toContain('original.pdf')
})
it('requires a signed-in user before resolving scope or reading files',async()=>{
 m.getUser.mockResolvedValue({data:{user:null},error:null})
 expect((await GET(new Request(`https://console.test?propertyId=${property}`))).status).toBe(401)
 expect(m.rpc).not.toHaveBeenCalled();expect(m.from).not.toHaveBeenCalled()
})

function pagedListing() {
  const chain={
    select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),order:vi.fn().mockReturnThis(),
    or:vi.fn().mockReturnThis(),ilike:vi.fn().mockReturnThis(),not:vi.fn().mockReturnThis(),
    is:vi.fn().mockReturnThis(),gte:vi.fn().mockReturnThis(),
    range:vi.fn().mockResolvedValue({count:358,data:[{id:'original'}],error:null}),
  }
  m.from.mockReturnValue(chain)
  return chain
}
it('filters all originals before paging beyond the first 100',async()=>{
  const chain=pagedListing()
  const response=await GET(new Request(`https://console.test?propertyId=${property}&view=files&offset=150&kind=document&folder=${other}&q=Déjà%20(Plan)*&since=2025-01-01&status=unreviewed`))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({files:[{id:'original'}],offset:150,limit:25,total:358})
  expect(chain.eq).toHaveBeenCalledWith('property_id',property)
  expect(chain.eq).toHaveBeenCalledWith('folder.source_id',other)
  expect(chain.is).toHaveBeenCalledWith('assets',null)
  expect(chain.gte).toHaveBeenCalledWith('created_at','2025-01-01T00:00:00.000Z')
  expect(chain.or).toHaveBeenCalledWith('input->>title.ilike.*Déjà*,input->>fileName.ilike.*Déjà*')
  expect(chain.or).toHaveBeenCalledWith('input->>title.ilike.*Plan*,input->>fileName.ilike.*Plan*')
  expect(chain.or).toHaveBeenCalledWith(expect.stringContaining('*.pdf'))
  expect(chain.range).toHaveBeenCalledWith(150,174)
  expect(m.rpc).toHaveBeenCalledWith('brain_scope_current',{p_scope_id:scope.id,p_property_id:property,p_actor_id:actor})
})
it('searches latest titles in the same community before returning the source page',async()=>{
  const chain=pagedListing()
  const response=await GET(new Request(`https://console.test?propertyId=${property}&view=sources&offset=225&q=Diagram`))
  expect(response.status).toBe(200)
  expect(chain.eq).toHaveBeenCalledWith('property_id',property)
  expect(chain.eq).toHaveBeenCalledWith('latest.property_id',property)
  expect(chain.ilike).toHaveBeenCalledWith('latest.title','%Diagram%')
  expect(chain.range).toHaveBeenCalledWith(225,249)
})
it('rejects invalid file filters before opening the collection',async()=>{
  const response=await GET(new Request(`https://console.test?propertyId=${property}&view=files&offset=-1`))
  expect(response.status).toBe(400)
  expect(m.from).not.toHaveBeenCalled()
})
it('checks permission again after fetching a page of files',async()=>{
  pagedListing()
  m.rpc.mockImplementation(async(name:string)=>({data:name==='brain_resolve_scope'?scope:false,error:null}))
  const response=await GET(new Request(`https://console.test?propertyId=${property}&view=files`))
  expect(response.status).toBe(403)
  expect(await response.text()).not.toContain('original')
})

it('looks up the saved evidence hash and reads the exact source through the existing material permissions',async()=>{
  const {readMaterials}=await import('@/utils/knowledge/material-store')
  const hash='9'.repeat(64)
  const query={
    select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),
    maybeSingle:vi.fn().mockResolvedValueOnce({data:{material_version_id:'stored-version'}}).mockResolvedValueOnce({data:{material_id:'original'}}),
  }
  m.from.mockReturnValue(query)
  vi.mocked(readMaterials).mockResolvedValue({version:{id:'stored-version',content_hash:hash}})
  const response=await GET(new Request(`https://console.test?propertyId=${property}&view=evidence&evidenceId=${other}&hash=${hash}`))
  expect(response.status).toBe(200)
  expect(readMaterials).toHaveBeenCalledWith(actor,property,{kind:'version',materialId:'original',versionId:'stored-version'})
  expect(query.eq.mock.calls).toEqual([
    ['property_id',property],['id',other],['content_hash',hash],
    ['property_id',property],['id','stored-version'],['content_hash',hash],
  ])
})
