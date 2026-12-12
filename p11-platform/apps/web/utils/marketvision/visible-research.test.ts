import { describe,expect,it } from 'vitest'
import { communityModel } from '@/utils/community-model'
import { compareResearchProfiles } from './research-analysis'
import { type ResearchProfile,type ResearchOffering,type ResearchResult } from './research-contracts'
import {observedPlanBase,planOptions,comparisonSource,visibleComparisons} from './visible-research'
import {supportedIdentity} from './identity'
const id='11111111-1111-4111-8111-111111111111'
const model=communityModel({property_type:'single_family',settings:{onboarding:{transaction:'for_sale'}}})
const offering=(name:string,price:number,kind:ResearchOffering['kind']='plan'):ResearchOffering=>({name,kind,priceBasis:'sale_price_usd',salePrice:price,monthlyRent:null,bedroomsMin:4,bedroomsMax:4,bathroomsMin:3,bathroomsMax:3,sqftMin:2019,sqftMax:2019,availableCount:null,status:null,terms:null,evidence:[{field:'salePrice',sourceId:id,quote:`$${price}`} ]})
const profile=(key:string,price:number,type='single_family'):ResearchProfile=>({entityKey:key,name:key,website:'https://example.com/community',propertyType:type,transaction:'for_sale',offerings:[offering(key,price)],facts:[],coverageGaps:[]})

const first={...offering('Plan A',0),salePrice:null}
const second=offering('Plan B',860000)
const subject={...profile('subject',1),offerings:[first,second]}
const other={...profile('other',785000)}
other.offerings[0].evidence[0].sourceId='22222222-2222-4222-8222-222222222222'
const profiles=[subject,other]
const data:ResearchResult={version:1,model,profiles,comparisons:compareResearchProfiles(profiles,model),changes:[],insights:[],limitations:[],sourceCount:2,failedSources:0,generatedAt:'2026-12-01'}
const sources=profiles.map((p,i)=>({id:p.offerings[0].evidence[0].sourceId,entityKey:p.entityKey,status:'captured' as const,url:'https://example.org/'+i,fetchedAt:'2026-12-01'}))
describe('comparable plans',()=>{
 it('shows all plans even if the first cannot be matched',()=>{
    expect(planOptions(data)).toEqual([{name:'Plan A',count:0,gap:'No supported price on the same basis.'},{name:'Plan B',count:1,gap:''}])
    expect(comparisonSource(data,data.comparisons[0],sources,true)?.source?.sourceUrl).toBe('https://example.org/0')
    expect(comparisonSource(data,data.comparisons[0],sources,false)?.source?.sourceUrl).toBe('https://example.org/1')
 })
 it('strictly scopes sale plan sources and rejects closed prices, lots and different transactions',()=>{
    expect(observedPlanBase(subject,sources)?.amount).toBe(860000)
    expect(observedPlanBase(subject,[sources[1]])).toBeNull()
    expect(observedPlanBase({...subject,transaction:'rental'},sources)).toBeNull()
    expect(observedPlanBase({...subject,offerings:[{...second,kind:'homesite'},{...second,status:'Sold'}]},sources)).toBeNull()
 })
 it('keeps sold and restricted prices out of observed premiums including archived rows',()=>{
    expect(visibleComparisons(data,sources)).toHaveLength(1)
    expect(visibleComparisons(data,[sources[0]])).toHaveLength(0)
    for(const status of ['Sold','Below market','Closed']){
      const current={...subject,offerings:[{...second,status}]}
      const archived={...data, profiles:[current,other]}
      expect(compareResearchProfiles(archived.profiles,model)).toHaveLength(0)
      expect(visibleComparisons(archived,sources)).toHaveLength(0)
      expect(planOptions(archived,[])[0].gap).toMatch(/restricted|closed/i)
    }
 })
 it('withholds unsupported identities and distinguishes form from tenure',()=>{
    const source={title:'Garden | New homes',text:'Garden single family rentals in Belville.',url:'https://example.org'}
    const candidate={name:'Garden',propertyType:'single_family',transaction:'rental',quote:source.text}
    expect(supportedIdentity(candidate,source,model).basis).toContain('Different transaction')
    expect(supportedIdentity({...candidate,quote:'Not in the document'},source,model)).toMatchObject({propertyType:null,transaction:'unknown'})
 })
})
