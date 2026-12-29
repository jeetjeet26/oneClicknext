import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Table-driven Supabase mock.
 *
 * Each table has a FIFO queue of responses. A response is consumed whenever a
 * query chain terminates (.single(), .maybeSingle(), or awaiting the builder).
 * The last response for a table is sticky so repeated fire-and-forget updates
 * do not exhaust the queue. All method calls are recorded in `callLog`.
 */
type QueryResponse = { data: unknown; error: unknown }

const tableResponses: Record<string, QueryResponse[]> = {}
const callLog: Array<{ table: string; method: string; args: unknown[] }> = []

function nextResponse(table: string): QueryResponse {
  const queue = tableResponses[table] ?? []
  if (queue.length === 0) return { data: null, error: null }
  return queue.length > 1 ? queue.shift()! : queue[0]
}

function createBuilder(table: string) {
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'in', 'order', 'limit']) {
    builder[method] = vi.fn((...args: unknown[]) => {
      callLog.push({ table, method, args })
      return builder
    })
  }
  builder.single = vi.fn(async () => nextResponse(table))
  builder.maybeSingle = vi.fn(async () => nextResponse(table))
  builder.then = (
    resolve: (value: QueryResponse) => unknown,
    reject: (reason: unknown) => unknown
  ) => Promise.resolve(nextResponse(table)).then(resolve, reject)
  return builder
}

const rpcMock=vi.fn()
const fromMock = vi.fn((table: string) => createBuilder(table))

vi.mock('@/utils/supabase/admin', () => ({
  createServiceClient: () => ({ from: fromMock, rpc: rpcMock }),
}))

function setResponses(table: string, responses: QueryResponse[]) {
  tableResponses[table] = responses
}

const REVISION_ID = '11111111-1111-4111-8111-111111111111'
const PACKAGE_ID = '22222222-2222-4222-8222-222222222222'
const CONNECTION_ID = '33333333-3333-4333-8333-333333333333'

const validContent = {
  conceptSummary: 'Pool season kickoff',
  variants: [
    {
      platform: 'facebook',
      caption: 'Pool season is here at The Landing.',
    },
  ],
  claims: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  rpcMock.mockReset()
  for (const key of Object.keys(tableResponses)) delete tableResponses[key]
  callLog.length = 0
})

describe('atomic editorial service',()=>{
 it('binds validation, actor and exact loaded revision to one private transaction',async()=>{
  setResponses('social_content_packages',[{data:{property_id:'property-1'},error:null}]);rpcMock.mockResolvedValue({data:{state:'saved',revision:{id:'new-revision'}},error:null})
  const {addRevision}=await import('./content-store')
  expect(await addRevision(PACKAGE_ID,{requestId:CONNECTION_ID,expectedRevisionId:REVISION_ID,modificationReason:'Improve copy',content:validContent as never,author:{kind:'user',userId:'operator'}})).toEqual({id:'new-revision'})
  expect(rpcMock).toHaveBeenCalledWith('save_forgestudio_revision',expect.objectContaining({p_id:CONNECTION_ID,p_actor_id:'operator',p_property_id:'property-1',p_payload:expect.objectContaining({expectedRevisionId:REVISION_ID,reason:'Improve copy',validation:[[]]})}))
  expect(callLog.filter(x=>['insert','update','delete'].includes(x.method))).toHaveLength(0)
 })
 it('never supersedes content before the transaction and surfaces an uncertain save',async()=>{
  setResponses('social_content_packages',[{data:{property_id:'property-1'},error:null}]);rpcMock.mockResolvedValue({data:null,error:{message:'connection lost'}})
  const {addRevision}=await import('./content-store');await expect(addRevision(PACKAGE_ID,{requestId:CONNECTION_ID,expectedRevisionId:REVISION_ID,modificationReason:'Improve copy',content:validContent as never,author:{kind:'user',userId:'operator'}})).rejects.toThrow(/could not be confirmed/)
  expect(callLog.filter(x=>['insert','update','delete'].includes(x.method))).toHaveLength(0)
 })
 it('recovers an approval reply using the same immutable review identity',async()=>{
  setResponses('social_content_revisions',[{data:{property_id:'property-1',content:validContent,content_hash:'a'.repeat(64)},error:null}]);rpcMock.mockResolvedValue({data:{state:'replayed',revision:{id:REVISION_ID,approval_status:'approved'}},error:null})
  const {setRevisionApproval}=await import('./content-store');expect((await setRevisionApproval({requestId:CONNECTION_ID,revisionId:REVISION_ID,contentHash:'a'.repeat(64),decision:'approved',reviewerId:'operator',note:'Exact review'})).approval_status).toBe('approved')
  expect(rpcMock).toHaveBeenCalledWith('review_forgestudio_revision',expect.objectContaining({p_payload:{revisionId:REVISION_ID,contentHash:'a'.repeat(64),decision:'approved',note:'Exact review'}}))
 })
 it.each(['stale_revision','publication_in_progress','forbidden','request_conflict'])('keeps %s holds without compensation writes',async state=>{
  setResponses('social_content_packages',[{data:{property_id:'property-1'},error:null}]);rpcMock.mockResolvedValue({data:{state},error:null});const {addRevision}=await import('./content-store');await expect(addRevision(PACKAGE_ID,{expectedRevisionId:REVISION_ID,modificationReason:'Improve copy',content:validContent as never,author:{kind:'user',userId:'operator'}})).rejects.toThrow();expect(callLog.filter(x=>x.method==='update')).toHaveLength(0)
 })
 it('rejects unsupported claims and invalid channel content before recording approval',async()=>{
  const bad={...validContent,claims:[{type:'pricing',text:'Special price',citations:[]}]};setResponses('social_content_revisions',[{data:{property_id:'property-1',content:bad},error:null}]);const {setRevisionApproval}=await import('./content-store');await expect(setRevisionApproval({revisionId:REVISION_ID,contentHash:'a'.repeat(64),decision:'approved',reviewerId:'operator',note:'Exact review'})).rejects.toThrow(/unsupported claims/);expect(rpcMock).not.toHaveBeenCalled()
 })
})

describe('Fair Housing age qualification in editorial workflows',()=>{
 const senior={...validContent,variants:[{platform:'facebook',caption:'Welcome to our 55+ community with a resort pool.'}]}
 const approve=async()=>(await import('./content-store')).setRevisionApproval({revisionId:REVISION_ID,contentHash:'a'.repeat(64),decision:'approved',reviewerId:'operator',note:'Exact review'})
 it('blocks approval of an unverified 55+ claim, including when the property record is unavailable',async()=>{
  setResponses('social_content_revisions',[{data:{property_id:'property-1',content:senior},error:null}])
  await expect(approve()).rejects.toThrow(/variant validation issues/);expect(rpcMock).not.toHaveBeenCalled()
  setResponses('properties',[{data:{property_type:'senior_living',settings:{}},error:null}])
  await expect(approve()).rejects.toThrow(/variant validation issues/)
  setResponses('properties',[{data:null,error:{message:'read failed'}}])
  await expect(approve()).rejects.toThrow(/variant validation issues/)
  expect(callLog).toEqual(expect.arrayContaining([{table:'properties',method:'eq',args:['id','property-1']}]))
 })
 it('approves the same claim for a verified 55+ community and records validation on save',async()=>{
  setResponses('social_content_revisions',[{data:{property_id:'property-1',content:senior},error:null}])
  setResponses('properties',[{data:{property_type:'multifamily',settings:{verified_senior_55_plus:true}},error:null}])
  rpcMock.mockResolvedValue({data:{state:'saved',revision:{id:REVISION_ID,approval_status:'approved'}},error:null})
  expect((await approve()).approval_status).toBe('approved')
  setResponses('social_content_packages',[{data:{property_id:'property-1'},error:null}])
  setResponses('properties',[{data:{property_type:'multifamily',settings:{}},error:null}])
  await (await import('./content-store')).addRevision(PACKAGE_ID,{expectedRevisionId:REVISION_ID,modificationReason:'Copy',content:senior as never,author:{kind:'user',userId:'operator'}})
  const payload=rpcMock.mock.lastCall?.[1] as {p_payload:{validation:{code:string}[][]}}
  expect(payload.p_payload.validation[0].map(i=>i.code)).toContain('fair_housing_age_qualification_claim')
 })
})

describe('atomic publication controls',()=>{
 const input={requestId:PACKAGE_ID,revisionId:REVISION_ID,contentHash:'a'.repeat(64),createdBy:'operator',destinations:[{connectionId:CONNECTION_ID,variantId:REVISION_ID,scheduledFor:'2027-01-01T12:00:00Z',timezone:'America/Los_Angeles'}]}
 it.each(['saved','replayed'])('returns the complete %s schedule without direct row writes',async state=>{
  setResponses('social_content_revisions',[{data:{property_id:'property'},error:null}]);rpcMock.mockResolvedValue({data:{state,publications:[{id:'one'},{id:'two'}]},error:null})
  const {schedulePublications}=await import('./content-store');expect(await schedulePublications(input)).toEqual([{id:'one'},{id:'two'}]);expect(rpcMock).toHaveBeenCalledWith('schedule_forgestudio_publications',{p_id:PACKAGE_ID,p_property_id:'property',p_actor_id:'operator',p_payload:{revisionId:REVISION_ID,contentHash:input.contentHash,destinations:input.destinations}});expect(callLog.filter(x=>['insert','update','delete'].includes(x.method))).toHaveLength(0)
 })
 it.each(['stale_revision','connection_unavailable','variant_unavailable','already_scheduled','schedule_time_required','timezone_required','approval_access_changed'])('surfaces %s without partial writes',async state=>{
  setResponses('social_content_revisions',[{data:{property_id:'property'},error:null}]);rpcMock.mockResolvedValue({data:{state},error:null});const {schedulePublications}=await import('./content-store');await expect(schedulePublications(input)).rejects.toThrow();expect(callLog.filter(x=>['insert','update','delete'].includes(x.method))).toHaveLength(0)
 })
 it('explains a channel authority restriction specifically',async()=>{
  setResponses('social_content_revisions',[{data:{property_id:'property'},error:null}]);rpcMock.mockResolvedValue({data:{state:'channel_authority_restricted'},error:null})
  const {schedulePublications}=await import('./content-store');const failure=await schedulePublications(input).catch(error=>error)
  expect(failure).toMatchObject({message:'Publishing on this channel is restricted by this community’s agency authority settings. Review Channel Authority before scheduling.',statusCode:409});expect(callLog.filter(x=>['insert','update','delete'].includes(x.method))).toHaveLength(0)
 })
 it('binds cancellation to the version opened and recovers a lost reply',async()=>{
  setResponses('social_publications',[{data:{property_id:'property'},error:null}]);rpcMock.mockResolvedValue({data:{state:'replayed',publication:{id:'pub',status:'cancelled'}},error:null});const {cancelPublication}=await import('./content-store');expect(await cancelPublication('pub',{requestId:PACKAGE_ID,actorId:'operator',expectedUpdatedAt:'2026-09-17T00:00:00Z'})).toMatchObject({status:'cancelled'});expect(rpcMock).toHaveBeenCalledWith('control_forgestudio_publication',expect.objectContaining({p_payload:{action:'cancel',publicationId:'pub',expectedUpdatedAt:'2026-09-17T00:00:00Z'}}))
 })
 it('never turns a blanket retry into another provider attempt',async()=>{
  const {retryPublication}=await import('./content-store');await expect(retryPublication('pub')).rejects.toThrow(/uncertain post cannot be resent/);expect(rpcMock).not.toHaveBeenCalled();expect(fromMock).not.toHaveBeenCalled()
 })
})

describe('stable request identity on editorial retries',()=>{
 // Mirrors forgestudio_command_start: a retry replays only when its SHA-256 payload hash matches the saved one.
 const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x)])):v
 const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(canonical(JSON.parse(JSON.stringify(v))))).digest('hex')
 const senior={...validContent,variants:[{platform:'facebook',caption:'Welcome to our 55+ community with a resort pool.'}]}
 type Saved={property_id:string;actor_id:string;kind:string;payload:Record<string,unknown>;hash:string}
 let saved:Saved|null
 beforeEach(()=>{
  saved=null
  rpcMock.mockImplementation(async(_name:string,args:{p_id:string;p_property_id:string;p_actor_id:string;p_payload:Record<string,unknown>})=>{
   const kind=args.p_payload.packageId?'revision.saved':'package.created'
   if(saved){
    if(saved.property_id!==args.p_property_id||saved.actor_id!==args.p_actor_id||saved.kind!==kind||saved.hash!==sha(args.p_payload))return {data:{state:'request_conflict'},error:null}
    return {data:{state:'replayed',package:{id:PACKAGE_ID},revision:{id:'saved-revision'}},error:null}
   }
   saved={property_id:args.p_property_id,actor_id:args.p_actor_id,kind,payload:JSON.parse(JSON.stringify(args.p_payload)),hash:sha(args.p_payload)}
   return {data:{state:'saved',package:{id:PACKAGE_ID},revision:{id:'saved-revision'}},error:null}
  })
 })
 const savedRow=()=>({data:{property_id:saved!.property_id,actor_id:saved!.actor_id,kind:saved!.kind,payload:saved!.payload},error:null})
 const propertiesReads=()=>callLog.filter(x=>x.table==='properties'&&x.method==='eq').length
 const create=async(content:unknown=senior)=>(await import('./content-store')).createPackageWithRevision({requestId:CONNECTION_ID,orgId:'org',propertyId:'property-1',createdBy:'operator',briefId:null,content:content as never,author:{kind:'llm'}})
 const revise=async(content:unknown=senior)=>(await import('./content-store')).addRevision(PACKAGE_ID,{requestId:CONNECTION_ID,expectedRevisionId:REVISION_ID,modificationReason:'Improve copy',content:content as never,author:{kind:'user',userId:'operator'}})

 it.each([
  ['verification is revoked',{data:{property_type:'multifamily',settings:{}},error:null}],
  ['the properties lookup fails',{data:null,error:{message:'read failed'}}],
 ])('replays an identical package creation after %s without reloading the context',async(_label,properties)=>{
  setResponses('properties',[{data:{property_type:'multifamily',settings:{verified_senior_55_plus:true}},error:null}])
  expect((await create()).revision).toEqual({id:'saved-revision'})
  expect(saved?.payload.validation).toEqual([[]])
  const reads=propertiesReads()
  setResponses('forgestudio_commands',[savedRow()]);setResponses('properties',[properties as never])
  expect((await create()).revision).toEqual({id:'saved-revision'})
  await expect(rpcMock.mock.results.at(-1)?.value).resolves.toMatchObject({data:{state:'replayed'}})
  expect(propertiesReads()).toBe(reads)
 })
 it('replays an identical revision save when the properties client throws',async()=>{
  setResponses('social_content_packages',[{data:{property_id:'property-1'},error:null}])
  setResponses('properties',[{data:{property_type:'multifamily',settings:{verified_senior_55_plus:true}},error:null}])
  expect(await revise()).toEqual({id:'saved-revision'})
  const reads=propertiesReads()
  setResponses('forgestudio_commands',[savedRow()])
  fromMock.mockImplementation((table:string)=>{if(table==='properties')throw new Error('no connection');return createBuilder(table)})
  try{expect(await revise()).toEqual({id:'saved-revision'})}finally{fromMock.mockImplementation((table:string)=>createBuilder(table))}
  expect(propertiesReads()).toBe(reads)
 })
 it('screens mutated content afresh and reports request_conflict',async()=>{
  setResponses('social_content_packages',[{data:{property_id:'property-1'},error:null}])
  setResponses('properties',[{data:{property_type:'multifamily',settings:{verified_senior_55_plus:true}},error:null}])
  await revise()
  const reads=propertiesReads()
  setResponses('forgestudio_commands',[savedRow()])
  await expect(revise({...senior,conceptSummary:'Changed concept'})).rejects.toThrow(/differs from its saved version/)
  expect(propertiesReads()).toBe(reads+1)
 })
 it('does not reuse validation saved for another kind of command',async()=>{
  setResponses('properties',[{data:{property_type:'multifamily',settings:{verified_senior_55_plus:true}},error:null}])
  await create()
  const {reuseSavedCommandValidation}=await import('./content-store')
  setResponses('forgestudio_commands',[savedRow()])
  const {validation:_v,...body}=saved!.payload;void _v
  expect(await reuseSavedCommandValidation({requestId:CONNECTION_ID,propertyId:'property-1',actorId:'operator',kind:'revision.saved',requestBodyWithoutValidation:body})).toBeNull()
  expect(await reuseSavedCommandValidation({requestId:CONNECTION_ID,propertyId:'property-1',actorId:'operator',kind:'package.created',requestBodyWithoutValidation:body})).toEqual([[]])
 })
})
