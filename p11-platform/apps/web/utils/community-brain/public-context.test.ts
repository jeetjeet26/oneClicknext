import {beforeEach,expect,it,vi} from 'vitest'
const rpc=vi.hoisted(()=>vi.fn())
vi.mock('./server',()=>({brainRpc:rpc}))
import {currentPublicCommunityContext,renderPublicCommunityContext} from './public-context'
const request={configId:'config',sessionId:'session',query:'What homes are available?'}
beforeEach(()=>vi.resetAllMocks())
it('keeps current commercial limitations intact and includes only complete evidence items',async()=>{
 const canonical={facts:[{availability:'unconfirmed; contact sales'}],asOf:'2026-10-15T20:00:00Z'}
 const evidence=[{content:'A'.repeat(14000)},{content:'B'.repeat(4000)}]
 rpc.mockResolvedValue({propertyId:'a',canonical,evidence,asOf:'2026-10-15T20:00:00Z'})
 const result=await currentPublicCommunityContext('a',request)
 const rendered=JSON.parse(result.contextMarkdown.split('\n').slice(1).join('\n'))
 expect(rendered.canonical.facts).toEqual(canonical.facts)
 expect(rendered.evidence).toEqual([evidence[0]])
 expect(result.contextJson).toMatchObject({evidence}) // freshness checks retain the full read
})
it('withholds oversized canonical facts instead of cutting off qualifications',async()=>{
 rpc.mockResolvedValue({propertyId:'a',canonical:{facts:'A'.repeat(16001)},evidence:[],asOf:'2026-10-15T20:00:00Z'})
 await expect(currentPublicCommunityContext('a',request)).rejects.toThrow('context limit')
})
it('rejects another community before rendering its facts',async()=>{
 rpc.mockResolvedValue({propertyId:'b',canonical:{facts:[]},evidence:[],asOf:'2026-10-15T20:00:00Z'})
 await expect(currentPublicCommunityContext('a',request)).rejects.toThrow('another community')
})
it('makes room for approved detail without dropping claims, source references or the full audit read',async()=>{
 const facts=Array.from({length:40},(_,i)=>({id:`fact-${i}`,key:`reviewed-section-${i}`,revision:8,updated_at:'2026-10-16T20:50:00.000000Z',payload:{value:'Verified plan detail. Availability and pricing are unconfirmed; contact sales. Exact mirrored drawing is not verified.',sourceHash:'a'.repeat(64),sourceEvidenceId:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',sourceUrl:'https://example.invalid/community/source',reviewAfter:'2026-11-14',visibility:'public'}}))
 const floorplan={id:'unit-a',property_id:'a',canonical_key:'unit-a-source-key',created_at:'2026-01-01T00:00:00Z',source_updated_at:'2026-10-16T20:50:00Z',unit_type:'Reverse plan',bedrooms:3,bathrooms:null,available_count:0,rent_min:null,move_in_specials:'Two full bathrooms plus two powder rooms; exact drawing unconfirmed.',expires_at:'2026-11-14T23:59:59Z',pricingExpired:false}
 const canonical={facts,floorplans:[floorplan],asOf:'2026-10-16T20:50:00Z'}
 expect(JSON.stringify(canonical).length).toBeGreaterThan(16000)
 rpc.mockResolvedValue({propertyId:'a',canonical,evidence:[],asOf:'2026-10-16T20:50:00Z'})
 const result=await currentPublicCommunityContext('a',request)
 const rendered=JSON.parse(result.contextMarkdown.split('\n').slice(1).join('\n'))
 expect(JSON.stringify(rendered).length).toBeLessThanOrEqual(16000)
 expect(rendered.canonical.facts).toHaveLength(facts.length)
 for(const [i,fact]of facts.entries()){
  const {sourceHash:_,...payload}=fact.payload
  expect(rendered.canonical.facts[i]).toEqual({id:fact.id,key:fact.key,payload})
 }
 expect(rendered.canonical.floorplans[0]).toMatchObject({id:floorplan.id,unit_type:floorplan.unit_type,bedrooms:3,bathrooms:null,available_count:0,rent_min:null,move_in_specials:floorplan.move_in_specials,source_updated_at:floorplan.source_updated_at,expires_at:floorplan.expires_at,pricingExpired:false})
 expect(result.contextJson).toMatchObject({canonical:{facts,floorplans:[floorplan]}})
 expect(canonical.facts[0].payload.sourceHash).toBe('a'.repeat(64))
})

it('uses whole policy and FAQ records with restrictions when design data and inventory exceed the budget',async()=>{
 const makeFact=(key:string,value:string)=>({key,payload:{value,sourceUrl:'https://example.org/source',reviewAfter:'2027-03-31'}})
 const facts=[makeFact('restricted_claims','Do not promise street parking.'),makeFact('canonical_name','Harborlight Commons'),
  makeFact('faqs','Are dogs allowed? Yes, two pets with prior approval.'),makeFact('fees','Parking is extra.'),
  makeFact('parking_detail','Covered parking by application only.'), makeFact('pet_policy_detail','Ask for full restrictions.')]
 const canonical={property:{name:'TEST - Harborlight Commons (Onboarding QA)'},brand:{logos:'x'.repeat(21000)},facts,
  floorplans:Array.from({length:110},(_,i)=>({id:i,unit_type:'Plan '+i,notes:'x'.repeat(200)}))}
 rpc.mockResolvedValue({propertyId:'a',canonical,evidence:[{content:'all units available'}],asOf:'2026-12-16T10:00:00Z'})
 const result=await currentPublicCommunityContext('a',{...request,query:'What is the pet policy and parking? '})
 const rendered=JSON.parse(result.contextMarkdown.split('\n')[1])
 expect(rendered.canonical.property.name).toBe('Harborlight Commons')
 expect(rendered.canonical.partial).toBe(true)
 expect(rendered.canonical.facts).toEqual(expect.arrayContaining(facts))
 expect(rendered.evidence).toEqual([])
 expect(JSON.stringify(rendered).length).toBeLessThanOrEqual(16000)
 expect(result.contextJson).toMatchObject({canonical})
 expect(result.contextMarkdown).not.toContain('Onboarding QA')
})
it('holds oversized claims with mandatory disclaimers intact rather than dropping the disclosure',async()=>{
 rpc.mockResolvedValue({propertyId:'a',canonical:{facts:[{key:'restricted_claims',payload:{value:'x'.repeat(17000)}}]},evidence:[],asOf:'2026-12-16'})
 await expect(currentPublicCommunityContext('a',request)).rejects.toThrow('context limit')
})

it('omits internal names from the property and the facts sent to the model, while preserving the audit record',async()=>{
 const name='Harborlight Commons - FICTIONAL QA COMMUNITY'
 const canonical={property:{name},facts:[{key:'canonical_name',payload:{value:name}},{key:'parking',payload:{value:'Available'}}]}
 rpc.mockResolvedValue({propertyId:'a',canonical,evidence:[],asOf:'2026-12-16T10:00:00Z'})
 const result=await currentPublicCommunityContext('a',request)
 expect(result.contextMarkdown).not.toContain(name)
 expect(result.contextMarkdown).toContain('Available')
 expect(result.contextJson).toMatchObject({canonical})
})

const asOf='2026-12-28T12:00:00Z'
const render=(canonical:Record<string,unknown>)=>renderPublicCommunityContext({propertyId:'a',canonical,evidence:[],asOf},'a','What is available?')
const plan=(dates:Record<string,unknown>)=>({id:'p',unit_type:'One bedroom',rent_min:1800,...dates})

it('keeps undated communities on the earlier prompt with no freshness rule',()=>{
 expect(render({facts:[{key:'pricing',payload:{value:'From $1,800'}}],floorplans:[plan({})]}).inventoryFreshness).toBeNull()
 expect(render({facts:[{key:'pets',updated_at:'2026-12-28T11:00:00Z',payload:{value:'Cats welcome'}}]}).inventoryFreshness).toBeNull()
})
it('dates inventory by the oldest timestamped floor plan',()=>{
 const fresh=render({floorplans:[plan({last_updated_at:'2026-12-28T06:00:00Z'}),plan({imported_at:'2026-12-28T02:00:00Z'}),plan({})]}).inventoryFreshness
 expect(fresh).toMatchObject({tier:'fresh',asOfIso:'2026-12-28T02:00:00.000Z'})
 const aging=render({floorplans:[plan({last_updated_at:'2026-12-28T06:00:00Z'}),plan({last_updated_at:'2026-12-24T06:00:00Z'})]}).inventoryFreshness
 expect(aging).toMatchObject({tier:'aging',asOfLabel:'December 24, 2026'})
 expect(render({floorplans:[plan({last_updated_at:'2026-12-01T00:00:00Z',imported_at:'2026-12-28T00:00:00Z'})]}).inventoryFreshness?.tier).toBe('stale')
})
it('falls back to the oldest pricing or availability fact date without plan timestamps',()=>{
 const freshness=render({floorplans:[plan({})],facts:[
  {key:'pricing',updated_at:'2026-12-25T00:00:00Z',payload:{value:'From $1,800'}},
  {key:'availability',payload:{value:'Two homes',as_of:'2026-12-27'}},
  {key:'pets',updated_at:'2026-12-28T11:00:00Z',payload:{value:'Cats welcome'}},
 ]}).inventoryFreshness
 expect(freshness).toMatchObject({tier:'aging',asOfIso:'2026-12-25T00:00:00.000Z'})
 // A newer availability fact cannot mask stale pricing.
 expect(render({facts:[{key:'pricing',updated_at:'2026-12-10T00:00:00Z',payload:{}},{key:'availability',updated_at:'2026-12-28T11:00:00Z',payload:{}}]}).inventoryFreshness?.tier).toBe('stale')
 expect(render({facts:[{key:'pricing',updated_at:'2026-11-01T00:00:00Z',payload:{}}]}).inventoryFreshness?.tier).toBe('stale')
})
it('keeps current pricing tier when an ended concession sits beside an upcoming one',()=>{
 const freshness=render({floorplans:[plan({last_updated_at:'2026-12-28T06:00:00Z'})],facts:[
  {key:'specials',payload:{value:'Two weeks free',expires_at:'2027-01-31'}},
  {key:'concessions',payload:{value:'One month free',valid_through:'2026-12-20'}},
 ]}).inventoryFreshness
 expect(freshness).toMatchObject({tier:'fresh',isExpiredSpecial:true,expiresAtIso:'2026-12-20T23:59:59.999Z'})
 expect(freshness?.offerRule).toContain('One or more published specials ended on December 20, 2026')
 expect(freshness?.offerRule).toContain('only mention published specials whose end date has not passed')
 // An upcoming offer with only a bookkeeping date never certifies undated pricing.
 expect(render({facts:[{key:'offers',payload:{value:'Waived fee',end_date:'2027-01-31'},updated_at:'2026-12-28T10:00:00Z'}]}).inventoryFreshness).toBeNull()
})
it('ignores malformed and impossible dates instead of selecting them',()=>{
 const freshness=render({floorplans:[plan({last_updated_at:'2026-02-30T00:00:00Z'}),plan({last_updated_at:'not a date',imported_at:'2026-12-28T08:00:00Z'}),plan({last_updated_at:'12/01/2026'})],facts:[
  {key:'specials',payload:{value:'Two weeks free',expires_at:'2026-13-01'}},
 ]}).inventoryFreshness
 expect(freshness).toMatchObject({tier:'fresh',asOfIso:'2026-12-28T08:00:00.000Z',expiresAtIso:null})
 expect(render({floorplans:[plan({last_updated_at:'2026-02-30'})],facts:[{key:'offers',payload:{expires_at:'2026-02-29'}}]}).inventoryFreshness).toBeNull()
})
it('leaves the rendered context and audit read untouched',()=>{
 const canonical={facts:[{key:'pricing',updated_at:'2026-12-27T00:00:00Z',payload:{value:'From $1,800'}},{key:'concessions',payload:{value:'One month free',expires_at:'2026-12-20'}}],floorplans:[plan({last_updated_at:'2026-12-01T00:00:00Z'})]}
 const snapshot=JSON.stringify(canonical)
 const dated=render(canonical)
 const withoutDates=renderPublicCommunityContext({propertyId:'a',canonical:{facts:[{key:'pricing',payload:{value:'From $1,800'}},{key:'concessions',payload:{value:'One month free',expires_at:'2026-12-20'}}],floorplans:[plan({})]},evidence:[],asOf},'a','What is available?')
 expect(JSON.stringify(canonical)).toBe(snapshot)
 expect(dated.contextJson).toEqual({propertyId:'a',canonical,evidence:[],currentDate:'2026-12-28'})
 expect(dated.contextMarkdown).toBe(withoutDates.contextMarkdown)
 expect(dated.inventoryFreshness).toMatchObject({tier:'stale',isExpiredSpecial:true})
 expect(withoutDates.inventoryFreshness).toMatchObject({tier:'expired',asOfIso:null,isExpiredSpecial:true})
})

it('never dates pricing from an offer updated_at',()=>{
 expect(render({floorplans:[plan({})],facts:[{key:'pricing',payload:{value:'From $1,800'}},{key:'specials',updated_at:'2026-12-28T11:00:00Z',payload:{value:'Two weeks free'}}]}).inventoryFreshness).toBeNull()
})
it('keeps 10-day-old pricing stale when an offer was updated today',()=>{
 const freshness=render({floorplans:[plan({last_updated_at:'2026-12-18T12:00:00Z'})],facts:[{key:'concessions',updated_at:'2026-12-28T11:00:00Z',payload:{value:'One month free'}}]}).inventoryFreshness
 expect(freshness).toMatchObject({tier:'stale',asOfIso:'2026-12-18T12:00:00.000Z',isExpiredSpecial:false,offerRule:null})
})
it('keeps fresh pricing fresh and warns only about the ended offer',()=>{
 const freshness=render({floorplans:[plan({last_updated_at:'2026-12-28T06:00:00Z'})],facts:[{key:'offers',payload:{value:'Waived fee',end_date:'2026-12-20'}}]}).inventoryFreshness
 expect(freshness).toMatchObject({tier:'fresh',isExpiredSpecial:true,expiresAtIso:'2026-12-20T23:59:59.999Z'})
 expect(freshness?.chatRule).toContain('Published pricing and availability are current')
 expect(freshness?.offerRule).toBe('This published special ended on December 20, 2026. Never present it as current; if asked, say the published offer has ended and the team can confirm current specials.')
})
it('does not suppress an active offer because another offer ended',()=>{
 const facts=[{key:'specials',payload:{value:'Two weeks free',expires_at:'2027-01-31'}},{key:'concessions',payload:{value:'One month free',valid_through:'2026-12-20'}}]
 const undated=render({facts}).inventoryFreshness
 expect(undated).toMatchObject({tier:'expired',asOfIso:null,asOfLabel:null,isExpiredSpecial:true,expiresAtIso:'2026-12-20T23:59:59.999Z'})
 expect(undated?.chatRule).toContain('only mention published specials whose end date has not passed')
 expect(undated?.chatRule).not.toContain('Published pricing and availability are current')
 const result=render({facts})
 expect(result.contextMarkdown).toContain('Two weeks free')
 expect(result.contextMarkdown).toContain('One month free')
})
it.each(['not-a-date','2026-02-30'])('returns a deterministic conservative result for an invalid asOf (%s)',badAsOf=>{
 const canonical={floorplans:[plan({last_updated_at:'2026-12-28T06:00:00Z'})]}
 const read=()=>renderPublicCommunityContext({propertyId:'a',canonical,evidence:[],asOf:badAsOf},'a','What is available?').inventoryFreshness
 vi.useFakeTimers()
 try{
  vi.setSystemTime(new Date('2026-12-28T07:00:00Z'))
  const first=read()
  vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
  const second=read()
  expect(first).toEqual(second)
  expect(first).toMatchObject({tier:'stale',asOfIso:null,asOfLabel:null,expiresAtIso:null,isExpiredSpecial:false})
  expect(first?.chatRule).toContain('no reliable date')
 }finally{vi.useRealTimers()}
 expect(renderPublicCommunityContext({propertyId:'a',canonical:{facts:[{key:'pricing',payload:{value:'From $1,800'}}]},evidence:[],asOf:badAsOf},'a','x').inventoryFreshness).toBeNull()
})
