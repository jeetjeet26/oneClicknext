import { priceExclusion } from './research-analysis'
import type { ResearchOffering, ResearchResult, ResearchComparison, ResearchProfile } from './research-contracts'
import type { ResearchDocument } from './research-source'
import type { AdvertisedSalePrice } from './sale-prices'

export type SourceLink = Pick<ResearchDocument,'id'|'url'|'entityKey'|'fetchedAt'|'status'>

export function priceSource(profile:ResearchProfile, item:ResearchOffering, sources:SourceLink[]) {
  const field=item.priceBasis==='monthly_rent_usd'?'monthlyRent':'salePrice'
  for(const proof of item.evidence.filter(e=>e.field===field)){
    const source=sources.find(s=>s.id===proof.sourceId && s.entityKey===profile.entityKey && s.status==='captured')
    if(source)return {sourceUrl:source.url,fetchedAt:source.fetchedAt,quote:proof.quote}
  }
  return null
}

/** Never present homesites, rent, or closed sales as a plan's advertised base. */
export function observedPlanBase(profile: ResearchProfile|undefined, sources:SourceLink[]):AdvertisedSalePrice|null {
  if(profile?.transaction!=='for_sale') return null
  const prices = profile.offerings.flatMap(item=>{
    if(item.kind!=='plan'||item.priceBasis!=='sale_price_usd'||!item.salePrice||priceExclusion(item))return []
    const source=priceSource(profile,item,sources)
    return source?[{...source,amount:item.salePrice}]:[]
  })
  return prices.sort((a,b)=>a.amount-b.amount)[0]||null
}

export function comparisonSource(result:ResearchResult,row:ResearchComparison,sources:SourceLink[],subject:boolean) {
  const profile=result.profiles.find(p=>p.entityKey===(subject?'subject':row.competitorKey))
  const item=profile?.offerings.find(o=>o.name===(subject?row.subjectPlan:row.competitorPlan) && o.priceBasis===row.basis && (row.basis==='sale_price_usd'?o.salePrice:o.monthlyRent)===(subject?row.subjectPrice:row.competitorPrice) && o.evidence.some(e=>row.sourceIds.includes(e.sourceId)))
  if (!profile||!item) return null
  return {item,source:priceSource(profile,item,sources)}
}

/** Apply current price safeguards to archived comparisons without changing the stored report. */
export function visibleComparisons(result:ResearchResult,sources:SourceLink[]) {
  return result.comparisons.filter(row=>[true,false].every(subject=>{
    const match=comparisonSource(result,row,sources,subject)
    return !!match?.source && !priceExclusion(match.item)
  }))
}

export function planOptions(result:ResearchResult, comparisons=result.comparisons) {
  const own=result.profiles.find(p=>p.entityKey==='subject')
  return (own?.offerings || []).map(plan=>{
    const matches=comparisons.filter(row=>row.subjectPlan===plan.name)
    const price=result.model.priceBasis==='sale_price_usd'?plan.salePrice:result.model.priceBasis==='monthly_rent_usd'?plan.monthlyRent:null
    const gap=matches.length?'':!['sale_price_usd','monthly_rent_usd'].includes(result.model.priceBasis)?'This offering has no residential price basis.'
      :plan.priceBasis!==result.model.priceBasis || !price?'No supported price on the same basis.'
      :plan.bedroomsMin===null?'Bedroom count missing.'
      :priceExclusion(plan) || 'No priced competitor with matching transaction, offering type and bedroom count.'
    return {name:plan.name,count:matches.length,gap}
  })
}
