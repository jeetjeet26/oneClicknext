import {beforeEach,it,expect,vi} from 'vitest'
const m=vi.hoisted(()=>({rpc:vi.fn(),brands:vi.fn(),research:vi.fn()}))
vi.mock('./decision-store',async original=>({...await original<typeof import('./decision-store')>(),marketRpc:m.rpc}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({from:(table:string)=>table==='marketvision_source_requests'?{select:()=>({eq:()=>({order:()=>({limit:async()=>({data:[]})})})})}:{select:()=>({in:m.brands})}})}))
vi.mock('./research-profile-store',()=>({readSavedResearchProfiles:m.research}))
import {comparisonRents} from './profiles'
import {readCompetitorProfiles} from './profile-store'
const id=(n:number)=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`
const property=id(1),competitor=id(2),actor=id(3)
const row={id:competitor,property_id:property,name:'Local competitor',is_active:true,version:1,units:[],amenities:[]}
beforeEach(()=>{
 vi.resetAllMocks();m.research.mockResolvedValue(new Map());m.brands.mockResolvedValue({data:[{competitor_id:competitor,highlighted_amenities:['Pool'],positioning_statement:'Garden living'}],error:null})
 m.rpc.mockImplementation(async name=>name==='read_marketvision_competitors'?{state:'ready',competitors:[row]}:name==='read_marketvision_brand'?{state:'ready',items:[],nextCursor:null}:{state:'ready',propertyId:property,propertyName:'Your community',snapshotAt:'2026-10-15T12:00:00Z',windowStart:'2026-09-15T12:00:00Z',windowDays:30,competitors:[],units:[],history:[],captures:[],subjectUnits:[]})
})
it('merges the saved analysis without rewriting property amenities or source-review status',async()=>{
 const result=await readCompetitorProfiles(property,actor)
 expect(result.competitors[0]).toMatchObject({amenities:[],historicalBrand:{amenities:['Pool'],positioning:'Garden living'},reviewedBrand:null})
 expect(result.subject.name).toBe('Your community');expect(result.warnings).toEqual([])
 expect(m.brands).toHaveBeenCalledWith('competitor_id',[competitor])
})
it('never merges historical analysis for an unrelated competitor',async()=>{
 m.brands.mockResolvedValue({data:[{competitor_id:id(99),positioning_statement:'Other property secret'}],error:null})
 const result=await readCompetitorProfiles(property,actor);expect(result.competitors[0].historicalBrand).toBeNull();expect(JSON.stringify(result)).not.toContain('secret')
})
it('fails closed on mismatched property scope before loading research',async()=>{
 m.rpc.mockResolvedValueOnce({state:'ready',competitors:[{...row,property_id:id(99)}]})
 await expect(readCompetitorProfiles(property,actor)).rejects.toThrow('scope');expect(m.brands).not.toHaveBeenCalled()
})
it('keeps a recoverable warning rather than making missing analysis look like an empty profile',async()=>{
 m.brands.mockResolvedValue({data:null,error:{message:'Unavailable'}})
 const result=await readCompetitorProfiles(property,actor);expect(result.competitors).toHaveLength(1);expect(result.warnings).toContain('Historical analysis could not be loaded. Reload to try again.')
})
it('loads current reviews beyond the first page',async()=>{
 const original=m.rpc.getMockImplementation()!
 m.rpc.mockImplementation(async(name,args)=>name==='read_marketvision_brand'?args.p_cursor?{items:[{competitorId:competitor,review:{disposition:'published',sourceCurrent:true,claims:[]}}],nextCursor:null}:{items:[],nextCursor:id(44)}:original(name,args))
 const result=await readCompetitorProfiles(property,actor);expect(result.competitors[0].reviewedBrand?.disposition).toBe('published')
})
it('withholds comparison prices when integrity history is unavailable',async()=>{
 const original=m.rpc.getMockImplementation()!
 m.rpc.mockImplementation(async(name,args)=>name==='marketvision_brief_sources'?Promise.reject(Error('Unavailable')):name==='read_marketvision_competitors'?{competitors:[{...row,units:[{id:id(5),unit_type:'1BR',rent_min:2000,bedrooms:1}]}]}:original(name,args))
 const result=await readCompetitorProfiles(property,actor);expect(result.competitors[0].withheldUnitIds).toEqual([id(5)]);expect(result.warnings[0]).toContain('withheld')
})
it('shows current advertised sale evidence without treating it as saved rent',async()=>{
 const original=m.rpc.getMockImplementation()!
 const websiteUrl='https://builder.example.com/preserve'
 const source={competitorId:competitor,websiteUrl,sourceUrl:websiteUrl,fetchedAt:'2026-11-25T04:23:17Z',text:'From $1,189,990'}
 m.rpc.mockImplementation(async(name,args)=>name==='read_marketvision_sale_sources'?{propertyType:'single_family',transaction:'for_sale',sources:[source]}:name==='read_marketvision_competitors'?{competitors:[{...row,property_type:'single_family',website_url:websiteUrl}]}:original(name,args))
 const result=await readCompetitorProfiles(property,actor)
 expect(result.subject.forSale).toBe(true)
 expect(result.competitors[0].salePrice).toMatchObject({amount:1189990,quote:source.text})
 expect(result.competitors[0].units).toHaveLength(0)
 source.websiteUrl='https://builder.example.com/old-community'
 expect((await readCompetitorProfiles(property,actor)).competitors[0].salePrice).toBeNull()
})
it('keeps matching manual rent after an empty crawl only in confirmed rental comparisons',async()=>{
 const original=m.rpc.getMockImplementation()!
 const at='2026-10-14T12:00:00Z'
 const unit={id:id(5),competitor_id:competitor,unit_type:'Studio',bedrooms:0,rent_min:1800,rent_max:null,
   sqft_min:null,sqft_max:null,available_count:null,capture_id:null,last_updated_at:at,version:1}
 const history={id:id(6),competitor_unit_id:unit.id,rent_min:1800,rent_max:null,available_count:null,recorded_at:at,capture_id:null,source:'manual'}
 const profile={transaction:'unknown',propertyType:'multifamily',offerings:[],facts:[]}
 const subject={transaction:'rental',propertyType:'multifamily',sources:[]}
 m.research.mockResolvedValue(new Map([[competitor,{profile,rents:[{bedrooms:1,rentMin:999}]}]]))
 m.rpc.mockImplementation(async(name,args)=>{
   if(name==='read_marketvision_sale_sources')return subject
   if(name==='read_marketvision_competitors')return {competitors:[{...row,property_type:'multifamily',units:[unit]}]}
   if(name==='marketvision_brief_sources')return {...await original(name,args),units:[unit],history:[history]}
   return original(name,args)
 })
 const read=async()=> (await readCompetitorProfiles(property,actor)).competitors[0]
 const saved=await read()
 expect(saved.research?.transaction).toBe('unknown')
 expect(comparisonRents(saved)).toEqual(saved.units)
 expect(comparisonRents({...saved,withheldUnitIds:[unit.id]})).toEqual([])
 expect(comparisonRents({...saved,scopeNotes:['Unconfirmed address']})).toEqual([])
 subject.transaction='for_sale'
 expect(comparisonRents(await read())).toEqual([])
 subject.transaction='rental'
 profile.transaction='care_services'
 expect(comparisonRents(await read())).toEqual([])
 profile.transaction='unknown'
 history.source='scrape'
 expect(comparisonRents(await read())).toEqual([])
 history.source='manual'
 history.recorded_at='2026-10-13T12:00:00Z'
 expect(comparisonRents(await read())).toEqual([])
 history.recorded_at=at
 history.rent_min=1600
 expect(comparisonRents(await read())).toEqual([])
})
