import { createServiceClient } from '@/utils/supabase/admin'
import type { ResearchProfile, ResearchResult,ResearchTarget } from './research-contracts'
import { observedPlanBase } from './visible-research'
import { observedRents, trustedRentPage, type ObservedRent } from './rental-evidence'
import type { ResearchDocument } from './research-source'

type Competitor = {id:string;name:string;websiteUrl:string|null;propertyType:string|null;ilsListings:Record<string,string>}
export type ProfileResearch = {profile:ResearchProfile; rents:ObservedRent[]; salePrice:ReturnType<typeof observedPlanBase>}

/** The server validates the latest retained price against the same property,
 * research job, competitor, website, classification and dated source text.
 * No API response includes an entire source page or rewrites saved prices. */
export async function readSavedResearchProfiles(propertyId:string,transaction:string|null,competitors:Competitor[]){
  const saved=new Map<string,ProfileResearch>()
  if(!transaction || !competitors.length)return saved
  const db=createServiceClient()
  const {data,error}=await db.from('marketvision_research_jobs').select('id,result,context').eq('property_id',propertyId).in('state',['completed','partial']).order('created_at',{ascending:false}).limit(1).maybeSingle()
  if(error)throw new Error('Saved research unavailable')
  if(!data)return saved
  const result=data.result as unknown as ResearchResult,context=data.context as unknown as {targets:ResearchTarget[]}
  if(result.version!==1 || result.model.transaction!==transaction)return saved
  const docs=['rental','for_sale'].includes(transaction) ? await db.from('marketvision_research_documents')
    .select('id,entity_key,source_url,fetched_at,source_kind,content_text').eq('job_id',data.id).eq('property_id',propertyId)
    .eq('status','captured').in('source_kind',['official','listing']).like('content_text','%$%')
    .order('fetched_at',{ascending:false}).limit(600) : null
  if(docs?.error)throw new Error('Market price evidence unavailable')
  const sources=(docs?.data || []).map(d=>({id:d.id,entityKey:d.entity_key,url:d.source_url,fetchedAt:d.fetched_at,kind:d.source_kind as ResearchDocument['kind'],text:d.content_text,status:'captured' as const}))
  for(const profile of result.profiles){
    const competitor=competitors.find(c=>c.id===profile.entityKey),target=context.targets.find(t=>t.entityKey===profile.entityKey)
    if(!competitor || !target || target.competitorId!==competitor.id || target.name!==competitor.name ||
        target.website!==competitor.websiteUrl || target.propertyType!==competitor.propertyType)continue
    const listingUrls=new Set(Object.values(competitor.ilsListings))
    const site={website:target.website,additionalSources:target.additionalSources.filter(s=>listingUrls.has(s.url))}
    const verified=sources.filter(s=>s.entityKey===competitor.id && trustedRentPage(site,s.url) && Number.isFinite(Date.parse(s.fetchedAt)))
    const salePrice=transaction==='for_sale'?observedPlanBase({...profile,offerings:profile.offerings.filter(o=>
      o.evidence.some(e=>e.field==='salePrice' && verified.some(s=>s.id===e.sourceId && s.text.includes(e.quote))))},verified):null
    saved.set(competitor.id,{profile,rents:transaction==='rental'?observedRents(profile,site,verified):[],salePrice})
  }
  return saved
}
