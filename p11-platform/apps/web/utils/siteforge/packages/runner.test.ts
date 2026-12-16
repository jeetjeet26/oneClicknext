import { beforeEach,describe,it,expect,vi } from 'vitest'
vi.mock('./public-identity',()=>({requireCurrentSiteIdentity:vi.fn()}))
vi.mock('@/utils/community-brain/budgets',()=>({reservePackageProcessing:vi.fn().mockResolvedValue({state:'no_package'})}))
import {zipSync,strToU8} from 'fflate'
import { WEBSITE_MODEL } from './model'
import type { PackageJob } from './store'
const mocks=vi.hoisted(()=>({job:{} as PackageJob,create:vi.fn(),retrieve:vi.fn(),uploadFile:vi.fn(),download:vi.fn(),upload:vi.fn(),assemble:vi.fn(),content:vi.fn()}))
const guard=vi.hoisted(()=>({current:vi.fn().mockResolvedValue(undefined)}))
vi.mock('@/utils/community-brain/generation',()=>({requireGenerationCurrent:guard.current,readServiceDeliverable:vi.fn()}))
vi.mock('@/utils/community-brain/providers',async()=>({...await vi.importActual<typeof import('@/utils/community-brain/providers')>('@/utils/community-brain/providers'),packageProviderTask:async()=>{await guard.current();return{scope:{id:'scope'},contextId:'context'}},recordProviderObject:async(_task:unknown,_kind:unknown,id:string)=>({id}),readProviderObject:async(_task:unknown,_kind:unknown,id:string)=>({id})}))
vi.mock('openai',()=>({default:class {files={create:mocks.uploadFile,delete:vi.fn()};responses={create:mocks.create,retrieve:mocks.retrieve};containers={files:{content:{retrieve:mocks.content}}}},toFile:vi.fn(async b=>b)}))
vi.mock('./source',()=>({assembleSourceArchive:mocks.assemble,sha256:()=> 'hash'}))
vi.mock('./store',()=>({
  getPackageJob:vi.fn(async()=>({...mocks.job})),
  updatePackage:vi.fn(async(_id,from,patch)=>{if(mocks.job.state!==from)throw new Error('Concurrent change');mocks.job={...mocks.job,...patch};return {...mocks.job}}),
  packageDb:()=>({storage:{from:()=>({upload:mocks.upload,download:mocks.download})},from:()=>{
    let patch:Partial<PackageJob>={}
    const query={update:(v:Partial<PackageJob>)=>{patch=v;return query},eq:()=>query,in:()=>query,or:()=>query,select:()=>query,maybeSingle:async()=>{mocks.job={...mocks.job,...patch};return {data:{...mocks.job},error:null}}}
    return query
  }}),
}))
import { processPackage,generationInstructions } from './runner'
describe('Astra execution recovery',()=>{
  beforeEach(()=>{
    vi.clearAllMocks();guard.current.mockResolvedValue(undefined)
    mocks.job={id:'build',model:WEBSITE_MODEL,org_id:'org',property_id:'property',actor_id:'actor',parent_id:null,target:'standalone',state:'queued',instructions:'Use the saved property',source_hash:'source',source_snapshot:{},created_at:new Date().toISOString(),updated_at:new Date().toISOString()} as PackageJob
    mocks.assemble.mockResolvedValue(new Uint8Array([1,2]));mocks.upload.mockResolvedValue({error:null});mocks.uploadFile.mockResolvedValue({id:'file-input'})
  })
  it('uses Astra with an offline container and retains the provider response ID',async()=>{
    mocks.create.mockResolvedValue({id:'response-1'})
    await processPackage('build')
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({model:'gpt-6.3-astra',background:true,max_output_tokens:128000,reasoning:{effort:'high'},tools:[{type:'shell',environment:{type:'container_auto',file_ids:['file-input'],network_policy:{type:'disabled'}}}]}),expect.anything())
    expect(mocks.assemble).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({model:'gpt-6.3-astra'}))
    expect(mocks.job).toMatchObject({state:'generating',response_id:'response-1'})
  })
  it('keeps the saved model when resuming a queued build from before the upgrade',async()=>{
    mocks.job.model='gpt-6-astra'
    mocks.create.mockResolvedValue({id:'old-response'})
    await processPackage('build')
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({model:'gpt-6-astra'}),expect.anything())
    expect(mocks.assemble).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({model:'gpt-6-astra'}))
  })
  it('reports an output limit without accepting or retrying an incomplete build',async()=>{
    mocks.job.state='generating';mocks.job.response_id='response-1'
    mocks.retrieve.mockResolvedValue({id:'response-1',metadata:{siteforge_package_id:'build'},status:'incomplete',incomplete_details:{reason:'max_output_tokens'},usage:{output_tokens:128000}})
    await processPackage('build');await processPackage('build')
    expect(mocks.job).toMatchObject({state:'failed',error_message:expect.stringContaining('output limit')})
    expect(mocks.create).not.toHaveBeenCalled();expect(mocks.content).not.toHaveBeenCalled()
  })
  it('does not retry a paid request when its result was lost',async()=>{
    mocks.create.mockRejectedValue(new Error('Connection reset after submission'))
    await processPackage('build');await processPackage('build')
    expect(mocks.job.state).toBe('uncertain')
    expect(mocks.create).toHaveBeenCalledTimes(1)
  })
  it('fails before invoking Astra if approved media cannot be packaged',async()=>{
    mocks.assemble.mockRejectedValue(new Error('Image unavailable'))
    await processPackage('build')
    expect(mocks.job.state).toBe('failed');expect(mocks.create).not.toHaveBeenCalled()
  })
  it('keeps temporary polling failures recoverable without a second generation',async()=>{
    mocks.job.state='generating';mocks.job.response_id='response-1'
    mocks.retrieve.mockRejectedValue(new Error('Temporary provider outage'))
    await expect(processPackage('build')).rejects.toThrow('Temporary')
    expect(mocks.job.state).toBe('generating');expect(mocks.create).not.toHaveBeenCalled()
  })
  it('does not accept a claimed completion without the finished artifact',async()=>{
    mocks.job.state='generating';mocks.job.response_id='response-1'
    mocks.retrieve.mockResolvedValue({id:'original',metadata:{siteforge_package_id:'build'},status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Done!',annotations:[]}]}]})
    await processPackage('build')
    expect(mocks.job).toMatchObject({state:'failed',error_message:expect.stringContaining('without a downloadable website')})
  })
  it('instructs revisions to preserve the prior website and does not claim runtime approval',()=>{
    mocks.job.parent_id='prior-build'
    const prompt=generationInstructions(mocks.job)
    expect(prompt).toContain('previous-website/');expect(prompt).toContain('preserve its design')
    expect(prompt).toContain('Do not claim the website is approved, live or independently verified')
  })
  it('saves and dispatches one critique-driven repair for an incomplete candidate',async()=>{
    mocks.job.state='generating';mocks.job.response_id='original';
    mocks.retrieve.mockResolvedValue({id:'original',metadata:{siteforge_package_id:'build'},status:'completed',output:[{type:'shell_call',environment:{type:'container_reference',container_id:'container'}},{type:'message',content:[{type:'output_text',annotations:[{type:'container_file_citation',filename:'siteforge-package.zip',file_id:'output',container_id:'container'}]}]}]});
    mocks.job.target='wordpress';mocks.job.input_path='input';
    mocks.content.mockResolvedValue(new Response(zipSync({'incomplete.txt':strToU8('Not a website')})));
    mocks.download.mockResolvedValue({data:new Blob([zipSync({'property.json':strToU8('{"floorplans":[]}')})]),error:null});
    mocks.create.mockResolvedValue({id:'repair-response'});
    await processPackage('build');
    expect(mocks.job).toMatchObject({state:'packaging',usage:{siteforgeReview:{attempt:1,status:'repairing',responseId:'repair-response'}}});
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({model:'gpt-6.3-astra',previous_response_id:'original',max_output_tokens:128000,reasoning:{effort:'high'}}),expect.anything());
    mocks.content.mockResolvedValue(new Response(zipSync({'incomplete.txt':strToU8('Still incomplete')})));
    await processPackage('build');expect(mocks.job.state).toBe('failed');expect(mocks.create).toHaveBeenCalledTimes(1);
  })
  it('does not repeat a repair with an unconfirmed submission',async()=>{
    mocks.job.state='packaging';mocks.job.response_id='original';mocks.job.usage={siteforgeReview:{attempt:1,status:'starting'}};
    await processPackage('build');expect(mocks.job.state).toBe('failed');expect(mocks.create).not.toHaveBeenCalled();
  })

})

it('does not call the provider when its saved community scope was revoked',async()=>{vi.clearAllMocks();mocks.job.state='queued';guard.current.mockRejectedValueOnce(new Error('Access revoked'));await expect(processPackage('build')).rejects.toThrow('Access revoked');expect(mocks.create).not.toHaveBeenCalled()})
