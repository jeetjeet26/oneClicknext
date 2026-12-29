import {createHash} from 'node:crypto'
import {beforeEach,describe,expect,it,vi} from 'vitest'
import {revisionContentSchema} from './content-contract'
import type {TrustedContextBundle} from './context-assembler'
const rpc=vi.fn(),from=vi.fn(),assemble=vi.fn(),fairHousing=vi.fn()
vi.mock('@/utils/compliance/fair-housing-server',()=>({loadPropertyFairHousingContext:fairHousing}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({rpc,from})}))
vi.mock('./context-assembler',()=>({assembleForgeStudioContext:assemble}))
const content=revisionContentSchema.parse({conceptSummary:'Community news',variants:[{platform:'facebook',caption:'Welcome to our community.'}]})
const bundle={version:'forgestudio.context.v1',propertyId:'property',assembledAt:'2026-09-17T00:00:00Z',sourceRecords:{},sources:[],assets:[],warnings:[],brandVoice:null,targetAudience:null,policy:{legalConfigId:null,fairHousingRequired:true,sensitiveClaimsRequireApproval:true},contextHash:'context'} as TrustedContextBundle
function chain(data:unknown){const b:Record<string,unknown>={};for(const m of ['select','eq'])b[m]=()=>b;b.single=async()=>({data,error:null});return b}
beforeEach(()=>{vi.clearAllMocks();fairHousing.mockResolvedValue({});rpc.mockImplementation(async name=>({data:{state:name==='forgestudio_command_start'?'new':name==='check_forgestudio_sources'?'current':'saved'},error:null}));assemble.mockResolvedValue(bundle);from.mockImplementation(table=>chain(table==='social_content_packages'?{id:'package',current_revision_id:'revision'}:table==='social_content_revisions'?{id:'revision',content,context_snapshot_id:'context'}:{context_payload:bundle}))})
describe('source review orchestration',()=>{
 it('refresh preview uses exact saved KB ids without retrieval and exposes only review evidence',async()=>{const saved={...bundle,sources:[{id:'kb_document:doc-one',kind:'kb_document'},{id:'kb_document:doc-two',kind:'kb_document'}]};from.mockImplementation(table=>chain(table==='social_content_packages'?{id:'package',current_revision_id:'revision'}:table==='social_content_revisions'?{id:'revision',content,context_snapshot_id:'context'}:{context_payload:saved}));const result=await(await import('./source-store')).getSourceReview('package','property');expect(assemble).toHaveBeenCalledWith(expect.objectContaining({documentIds:['doc-one','doc-two'],assetIds:[]}));expect(result.previewHash).toMatch(/^[a-f0-9]{64}$/);expect(result).not.toHaveProperty('sourceRecords')})
 it('lost refresh reply returns original decision without another read or context assembly',async()=>{rpc.mockResolvedValue({data:{state:'replayed',revisionId:'saved'},error:null});const r=await(await import('./source-store')).refreshSourceReview({requestId:'request',packageId:'package',propertyId:'property',actorId:'actor',expectedRevisionId:'old',previewHash:'old',reason:'Reviewed current source',content});expect(r.revisionId).toBe('saved');expect(from.mock.calls.map(([table])=>table)).toEqual(['forgestudio_commands']);expect(assemble).not.toHaveBeenCalled()})
 it('a changed preview cannot silently refresh evidence the operator never saw',async()=>{await expect((await import('./source-store')).refreshSourceReview({requestId:'request',packageId:'package',propertyId:'property',actorId:'actor',expectedRevisionId:'revision',previewHash:'old',reason:'Reviewed current source',content})).rejects.toThrow('changed after this preview');expect(rpc).toHaveBeenCalledTimes(1)})
 it('binds exact edited content and saved evidence to a single transaction',async()=>{const {refreshSourceReview,sourceReviewHash}=await import('./source-store');await refreshSourceReview({requestId:'request',packageId:'package',propertyId:'property',actorId:'actor',expectedRevisionId:'revision',previewHash:sourceReviewHash(bundle),reason:'Reviewed current source',content});expect(rpc).toHaveBeenLastCalledWith('refresh_forgestudio_sources',expect.objectContaining({p_id:'request',p_actor_id:'actor',p_payload:expect.objectContaining({bundle,content,validation:[[]]})}))})
 it('validates edited content against the community\'s trusted Fair Housing context',async()=>{const {refreshSourceReview}=await import('./source-store');const seniorContent=revisionContentSchema.parse({conceptSummary:'Community news',variants:[{platform:'facebook',caption:'Welcome to our 55+ community.'}]});rpc.mockResolvedValue({data:{state:'replayed'},error:null});const codes=()=>(rpc.mock.lastCall?.[1] as {p_payload:{validation:{code:string}[][]}}).p_payload.validation[0].map(i=>i.code);await refreshSourceReview({requestId:'request',packageId:'package',propertyId:'property',actorId:'actor',expectedRevisionId:'revision',previewHash:'x',reason:'Reviewed',content:seniorContent});expect(fairHousing).toHaveBeenCalledWith('property');expect(codes()).toContain('fair_housing_age_qualification_claim');fairHousing.mockResolvedValue({isVerifiedSenior55Plus:true});await refreshSourceReview({requestId:'request',packageId:'package',propertyId:'property',actorId:'actor',expectedRevisionId:'revision',previewHash:'x',reason:'Reviewed',content:seniorContent});expect(codes()).not.toContain('fair_housing_age_qualification_claim')})
 it('hash ignores changing observation times but detects changed source facts',async()=>{const {sourceReviewHash}=await import('./source-store');expect(sourceReviewHash(bundle)).toBe(sourceReviewHash({...bundle,assembledAt:'later'}));expect(sourceReviewHash(bundle)).not.toBe(sourceReviewHash({...bundle,sourceRecords:{property:{kind:'property',id:'property',values:{name:'changed'}}}}))})
 it('a database read error cannot look like a successful empty review',async()=>{rpc.mockResolvedValue({data:null,error:new Error('read failed')});await expect((await import('./source-store')).getSourceReview('package','property')).rejects.toThrow('could not be confirmed')})
})

describe('stable request identity on retries',()=>{
 // Mirrors forgestudio_command_start/finish: the saved row keeps the decision
 // (payload minus bundle) and a SHA-256 hash of it; a retry must hash identically.
 type Row={property_id:string;actor_id:string;kind:string;payload:Record<string,unknown>;payload_hash:string;result:Record<string,unknown>}
 const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x)])):v
 const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(canonical(JSON.parse(JSON.stringify(v))))).digest('hex')
 const commands=new Map<string,Row>()
 const seniorContent=revisionContentSchema.parse({conceptSummary:'Community news',variants:[{platform:'facebook',caption:'Welcome to our 55+ community.'}]})
 const request=(c=seniorContent)=>({requestId:'request',packageId:'package',propertyId:'property',actorId:'actor',expectedRevisionId:'revision',previewHash:sourceHash(),reason:'Reviewed current source',content:c})
 let sourceHash:()=>string
 beforeEach(async()=>{
  commands.clear()
  sourceHash=(await import('./source-store')).sourceReviewHash.bind(null,bundle)
  fairHousing.mockResolvedValue({isVerifiedSenior55Plus:true,isVerifiedSenior62Plus:false})
  rpc.mockImplementation(async(name:string,args:{p_id:string;p_property_id:string;p_actor_id:string;p_kind?:string;p_payload:Record<string,unknown>})=>{
   if(name==='forgestudio_command_start'){
    const previous=commands.get(args.p_id)
    if(!previous)return {data:{state:'new'},error:null}
    if(previous.property_id!==args.p_property_id||previous.actor_id!==args.p_actor_id||previous.kind!==args.p_kind||previous.payload_hash!==sha(args.p_payload))return {data:{state:'request_conflict'},error:null}
    return {data:{...previous.result,state:'replayed'},error:null}
   }
   if(name==='refresh_forgestudio_sources'){
    const {bundle:_bundle,...decision}=args.p_payload
    void _bundle
    const result={revisionId:'refreshed-revision'}
    commands.set(args.p_id,{property_id:args.p_property_id,actor_id:args.p_actor_id,kind:'sources.refreshed',payload:JSON.parse(JSON.stringify(decision)),payload_hash:sha(decision),result})
    return {data:{...result,state:'saved'},error:null}
   }
   return {data:{state:'current'},error:null}
  })
  from.mockImplementation((table:string)=>{
   if(table==='forgestudio_commands'){
    let id='';const q:Record<string,unknown>={select:()=>q,eq:(_c:string,v:string)=>{id=v;return q},maybeSingle:async()=>({data:commands.get(id)??null,error:null})}
    return q
   }
   return chain(table==='social_content_packages'?{id:'package',current_revision_id:'revision'}:table==='social_content_revisions'?{id:'revision',content:seniorContent,context_snapshot_id:'context'}:{context_payload:bundle})
  })
 })
 const savedOnce=async()=>{
  const {refreshSourceReview}=await import('./source-store')
  expect(await refreshSourceReview(request())).toMatchObject({state:'saved',revisionId:'refreshed-revision'})
  expect(commands.get('request')?.payload.validation).toEqual([[]])
  fairHousing.mockClear()
  return refreshSourceReview
 }
 it('replays an identical retry after Fair Housing verification is revoked, without reloading the context',async()=>{
  const refresh=await savedOnce()
  fairHousing.mockResolvedValue({isVerifiedSenior55Plus:false,isVerifiedSenior62Plus:false})
  expect(await refresh(request())).toMatchObject({state:'replayed',revisionId:'refreshed-revision'})
  expect(fairHousing).not.toHaveBeenCalled()
  const start=rpc.mock.calls.filter(([n])=>n==='forgestudio_command_start').at(-1)?.[1] as {p_payload:unknown}
  expect(sha(start.p_payload)).toBe(commands.get('request')?.payload_hash)
 })
 it('replays an identical retry when the property lookup throws',async()=>{
  const refresh=await savedOnce()
  fairHousing.mockRejectedValue(new Error('properties unavailable'))
  expect(await refresh(request())).toMatchObject({state:'replayed',revisionId:'refreshed-revision'})
  expect(fairHousing).not.toHaveBeenCalled()
 })
 it('does not reuse saved validation for mutated content and reports request_conflict',async()=>{
  const refresh=await savedOnce()
  const mutated=revisionContentSchema.parse({conceptSummary:'Community news',variants:[{platform:'facebook',caption:'Welcome to our 55+ community with a new pool.'}]})
  await expect(refresh(request(mutated))).rejects.toThrow('differs from the saved request')
  expect(fairHousing).toHaveBeenCalledWith('property')
  const start=rpc.mock.calls.filter(([n])=>n==='forgestudio_command_start').at(-1)?.[1] as {p_payload:unknown}
  expect(sha(start.p_payload)).not.toBe(commands.get('request')?.payload_hash)
 })
 it('does not reuse validation saved by another actor',async()=>{
  const refresh=await savedOnce()
  await expect(refresh({...request(),actorId:'someone-else'})).rejects.toThrow('differs from the saved request')
  expect(fairHousing).toHaveBeenCalledWith('property')
 })
})
