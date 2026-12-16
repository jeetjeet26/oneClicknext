import { describe,expect,it } from 'vitest'
import type {ResearchProfile,ResearchTarget,ResearchOffering} from './research-contracts'
import {observedRents,officialCommunityPage, trustedRentPage} from './rental-evidence'
import {researchLocation,matchesResearchListing} from './research-discovery'
import {comparisonRents,startingRent,type CompetitorProfile} from './profiles'
import {sourceStatus} from './scrape-status'

const profile:ResearchProfile={entityKey:'property-1',name:'Sample',website:'https://sample.example/',transaction:'rental',propertyType:'multifamily',offerings:[],facts:[],coverageGaps:[]}
const target:ResearchTarget={name:'Sample',website:'https://www.sample.example/?utm_source=listing',additionalSources:[],entityKey:'property-1',competitorId:'property-1',propertyType:'multifamily',location:{street:'123 C St',city:'Seattle'}}
const source={id:'source-1',entityKey:profile.entityKey,url:'https://sample.example/floorplans/',kind:'official' as const,status:'captured' as const,fetchedAt:'2026-12-16T17:15:00Z',text:'View Floorplan\n\nB13\n\n1 bed1 bath669 sq. ft.\n\n$3,197 /mo*\n\nOnly 1 left!\n\n18 months\n$3,181 Base Rent\n\n* Total Monthly Leasing Price'}
const observed=observedRents(profile,target,[source])[0]
describe('website rent observations',()=>{
  it('keeps explicit base rent instead of a fee-inclusive monthly total and preserves lease terms',()=>{
    expect(observed).toMatchObject({rentMin:3181,bedrooms:1,name:'B13',terms:'18 months',sourceUrl:source.url,lastUpdatedAt:source.fetchedAt})
    expect(source.text).toContain(observed.quote)
  })
  it('reads unit cards and studio ranges and excludes restricted and nearby inventory',()=>{
    const text='#751\n\nStudio1 bath464 sq. ft.\n\nFloorplan Studio S6\nBuilding 1\nFloor 7\n\nAvailable Jan 04\n\n$1,592.06 /mo*\n\n$1,586 Base Rent\n\nSelect Move-In\n\nMFTE Studio\n\nStudio1 bath451 - 542 sq. ft.\n\nStarting at $1,503\n\nView Floorplan\n\nType B\n\nStudio1 bath542 - 665 sq. ft.\n\nStarting at $1,755\n\nNearby apartments\nType C\nStudio1 bath451 sq. ft.\nStarting at $999'
    const rows=observedRents(profile,target,[{...source,text}])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({rentMin:1586,bedrooms:0,name:'Studio S6 #751'})
    expect(rows[1]).toMatchObject({rentMin:1755,bedrooms:0,name:'Type B'})
  })
  it('rejects filter controls, mismatched scopes, unsupported prices and conflicting amounts',()=>{
    for(const overrides of [{text:'Minimum Rent\n\n$2000\n\n$3000'},{fetchedAt:'bad'},{status:'failed' as const},
      {entityKey:'neighbor'},{url:'https://listing.example/neighbor'},{url:'https://sample.example/floorplans/income-restricted/'},
      {text:source.text.replace('Base Rent','Total')}]) expect(observedRents(profile,target,[{...source,...overrides}])).toEqual([])
    expect(observedRents({...profile,transaction:'for_sale'},target,[source])).toEqual([])
    expect(observedRents(profile,target,[source,{...source,id:'b',text:source.text.replace('3,181','2,900')}])).toEqual([])
  })
  it('requires retained evidence of monthly rent and the matching bedroom count',()=>{
    const text='One A 1 bed starting at $2,250.'
    const item={name:'One A',kind:'rental_unit',bedroomsMin:1,bedroomsMax:null,salePrice:null,monthlyRent:2250,priceBasis:'monthly_rent_usd',
      evidence:[{sourceId:source.id,field:'monthlyRent',quote:'$2,250'},{sourceId:source.id,field:'bedroomsMin',quote:'1 bed'}]} as ResearchOffering
    const prices=(changes:Partial<ResearchOffering>)=>observedRents({...profile,offerings:[{...item,...changes}]},target,[{...source,text}])
    expect(prices({})[0]).toMatchObject({rentMin:2250,name:'One A',bedrooms:1})
    for(const change of [{monthlyRent:2400},{availableCount:0},{bedroomsMax:3},{terms:'Income restricted'},{bedroomsMin:2},{evidence:[item.evidence[0]]}])expect(prices(change)).toEqual([])
  })
  it('never overrides saved or withheld prices, and labels the source date of the lowest rent',()=>{
    const c={units:[{id:'q',rentMin:3090,bedrooms:1}],withheldUnitIds:[],scopeNotes:[],research:profile,observedRents:[observed]} as unknown as CompetitorProfile
    expect(comparisonRents(c)).toEqual(c.units)
    expect(comparisonRents({...c,withheldUnitIds:['q']})).toEqual([])
    expect(comparisonRents({...c,scopeNotes:['Different location']})).toEqual([])
    expect(startingRent(comparisonRents({...c,units:[]})).first?.lastUpdatedAt).toBe(source.fetchedAt)
    expect(startingRent([{bedrooms:1,rentMin:2050},{bedrooms:1,rentMin:2200},{bedrooms:2,rentMin:2300}],1)).toMatchObject({first:{rentMin:2050},high:2200,mean:2125,priced:2})
  })
  it('requires the same community scope or an explicitly linked page, even if the name matches',()=>{
    expect(officialCommunityPage('https://sample.example/a','https://sample.example/a-2')).toBe(false)
    expect(officialCommunityPage('https://sample.example/?community=one','https://sample.example/?community=two')).toBe(false)
    expect(officialCommunityPage('https://sample.example/a','https://www.sample.example/a/b')).toBe(true)
    const listing='https://listing.example/one'
    expect(trustedRentPage({...target,additionalSources:[{kind:'listing',url:listing}]},listing)).toBe(true)
    expect(matchesResearchListing(target,listing,'Sample, 123 C St, Cleveland')).toBe(false)
    expect(matchesResearchListing(target,listing,'Sample, 123 C St, Seattle')).toBe(true)
    expect(researchLocation(null,'123 C St, Seattle, WA 98101')).toEqual(target.location)
  })
  it('distinguishes a queued scrape from its terminal state',()=>{
    const request={id:'i',state:'queued',error_code:'fetch_unconfirmed',created_at:source.fetchedAt}
    expect(sourceStatus(request)).toContain('queued')
    expect(sourceStatus({...request,state:'held'})).toContain('did not return a confirmed result')
    expect(sourceStatus({...request,state:'received'})).toContain('Review the pricing')
  })
})
