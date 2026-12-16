import { beforeEach,expect,it,vi } from 'vitest'
import { readSavedResearchProfiles } from './research-profile-store'
const {from,filter}=vi.hoisted(()=>({from:vi.fn(),filter:vi.fn()}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({from})}))
const website='https://www.example.com/community/'
const competitor={id:'c',name:'Harbor Place',propertyType:'multifamily',websiteUrl:website,ilsListings:{}}
const target={entityKey:'c',competitorId:'c',name:competitor.name,website,propertyType:'multifamily',additionalSources:[]}
const profile={entityKey:'c',name:competitor.name,website,transaction:'rental',propertyType:competitor.propertyType,offerings:[],facts:[],coverageGaps:[]}
const job={id:'job',result:{version:1,model:{transaction:'rental'},profiles:[profile]},context:{targets:[target]}}
const doc={id:'page',entity_key:'c',source_url:website+'floorplans/',fetched_at:'2026-12-16T17:15:00Z',source_kind:'official',content_text:'A1\n1 bed1 bath700 sq. ft.\nStarting at $2,050'}
let documents=[doc]
beforeEach(()=>{
  vi.clearAllMocks()
  documents=[doc]
  from.mockImplementation((table:string)=>{
    const result=table==='marketvision_research_jobs'?{data:job,error:null}:{data:documents,error:null}
    const query:Record<string,unknown>={then:(resolve:(result:unknown)=>void)=>Promise.resolve(result).then(resolve)}
    for(const method of ['select','eq','in','order','limit','like','maybeSingle'])query[method]=(...args:unknown[])=>{filter(table,method,...args);return query}
    return query
  })
})
it('checks the current community and exact research job and emits only the reviewed-price fields',async()=>{
  documents=[{...doc,content_text:doc.content_text+'\n\nOther private source text'}]
  const result=await readSavedResearchProfiles('p','rental',[competitor])
  expect(filter).toHaveBeenCalledWith('marketvision_research_jobs','eq','property_id','p')
  expect(filter).toHaveBeenCalledWith('marketvision_research_documents','eq','property_id','p')
  expect(filter).toHaveBeenCalledWith('marketvision_research_documents','eq','job_id','job')
  expect(result.get('c')?.rents).toMatchObject([{name:'A1',bedrooms:1,rentMin:2050,sourceId:'page'}])
  expect(JSON.stringify(result.get('c'))).not.toContain('Other private source text')
})
it('drops changes to competitor name, website, transaction and property type',async()=>{
  for(const difference of [{name:'New name'},{propertyType:'care_services'},{websiteUrl:'https://www.example.com/other'}]){
    expect((await readSavedResearchProfiles('p','rental',[{...competitor,...difference}])).size).toBe(0)
  }
  expect((await readSavedResearchProfiles('p','for_sale',[competitor])).size).toBe(0)
})
it('rejects a similar property from another site even when search mapped it to this competitor',async()=>{
  documents=[{...doc,source_url:'https://listing.example/other-city',source_kind:'listing'}]
  expect((await readSavedResearchProfiles('p','rental',[competitor])).get('c')?.rents).toEqual([])
})
