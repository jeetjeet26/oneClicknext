import type { ResearchProfile, ResearchTarget } from './research-contracts'
import type { ResearchDocument } from './research-source'
import { priceExclusion } from './research-analysis'

export type ObservedRent = {
  name: string
  bedrooms: number
  rentMin: number
  sourceId: string
  sourceUrl: string
  lastUpdatedAt: string
  quote: string
  terms: string | null
}

type Source = Pick<ResearchDocument, 'id' | 'entityKey' | 'url' | 'status' | 'fetchedAt' | 'text' | 'kind'>
type Site = Pick<ResearchTarget,'website'|'additionalSources'>

/** Ignore tracking parameters and a www redirect, never a sibling property's path. */
export function officialCommunityPage(website: string, value: string) {
  try {
    const base = new URL(website), url = new URL(value)
    const path = base.pathname.replace(/\/+$/, '')
    const host = (u: URL) => u.hostname.replace(/^www\./i, '')
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port || host(url) !== host(base)) return false
    for (const [key, val] of base.searchParams) {
      if (!/^(utm_|gclid|fbclid|rcstdid|rccustomid|funnelleasing)/i.test(key) && url.searchParams.get(key) !== val) return false
    }
    return !path || url.pathname === path || url.pathname.startsWith(path + '/')
  } catch { return false }
}

export function trustedRentPage(site: Site, url: string) {
  if (officialCommunityPage(site.website, url)) return true
  return site.additionalSources.some(s => s.kind === 'listing' && s.url === url && officialCommunityPage(s.url,url))
}

const restricted = /\b(?:MFTE|BMR|AMI|LIHTC|affordable|subsidized|voucher|lottery|income[ -]?(?:limited|restricted|qualified|eligible)|per (?:person|bed)|sold out|unavailable|wait[ -]?list(?:ed)?|furnished|short[ -]term|net effective|historic(?:al)?|deposit|parking|weekly|nightly)\b/i
const normalize = (s:string) => s.toLowerCase().trim().replace(/\s+/g,' ')
const amount = (s:string) => Number(s.replace(/[$,]/g,''))
const money = /\$[\d,]+(?:\.\d{1,2})?/g

function observation(source:Source,name:string,bedrooms:number,rentMin:number,quote:string,terms:string|null):ObservedRent {
  return {name,bedrooms,rentMin,sourceId:source.id,sourceUrl:source.url,lastUpdatedAt:source.fetchedAt,quote,terms}
}

/** Recover labeled floor-plan cards from retained pages even if AI missed them.
 * Only accept adjacent plan + beds + bath + area + explicit monthly/base price.
 * Do not guess from filters, other communities, fees, ranges or unnamed numbers. */
function structuredRents(source: Source) {
  const rows: ObservedRent[] = []
  const text = source.text.split(/(?:similar|nearby|other|recommended) (?:apartment|communit|propert|listing)/i)[0]
  const lines = Array.from(text.matchAll(/[^\n]+/g),m=>({line:m[0].trim(),start:m.index!,end:m.index!+m[0].length})).filter(l=>l.line)
  for(let i=1;i<lines.length;i++){
    const match = lines[i].line.match(/^(studio|[1-9]\d?\s*(?:beds?|bedrooms?))\s*\d+(?:\.\d+)?\s*baths?\s*[\d,]+(?:\s*[-–]\s*[\d,]+)?\s*sq\.?\s*ft\.?$/i)
    if(!match)continue
    let name = lines[i-1].line
    if(name.length>100 || !/[a-z0-9]/i.test(name) || /[$]|^(?:filter|view floorplan|available|minimum|maximum|floorplan|apply now)/i.test(name))continue
    let cursor = i+1
    if(/^#\w+$/.test(name) && /^Floorplan .+/i.test(lines[cursor]?.line || '')){
      name=lines[cursor++].line.replace(/^Floorplan /i,'')+' '+name
      if(/^Building .+/i.test(lines[cursor]?.line || ''))cursor++
      if(/^Floor .+/i.test(lines[cursor]?.line || ''))cursor++
      if(/^Available (?:Now|[A-Za-z]{3} \d{1,2})$/i.test(lines[cursor]?.line || ''))cursor++
    }
    if(/^Only \d+ left!?$/i.test(lines[cursor]?.line || ''))cursor++
    const price=lines[cursor]?.line.match(/^(?:starting at:?\s*(\$[\d,]+(?:\.\d{1,2})?)(?:\s*\/mo)?|(\$[\d,]+(?:\.\d{1,2})?)\s*\/mo)\*?$/i)
    if(!price)continue
    let value=price[1] || price[2],terms:string|null=null
    // A leasing total can include recurring fees. Use separately published base rent.
    if(price[2]){
      if(/^Only \d+ left!?$/i.test(lines[cursor+1]?.line || ''))cursor++
      if(/^\d+ months?$/i.test(lines[cursor+1]?.line || ''))terms=lines[++cursor].line
      const base = lines[cursor+1]?.line.match(/^(\$[\d,]+(?:\.\d{1,2})?)\s+base rent$/i)
      if(!base)continue
      value=base[1]
      cursor++
    }
    const quote=text.slice(lines[i-1].start,lines[cursor].end)
    if (restricted.test(quote) || quote.length>500 || !(amount(value)>0))continue
    rows.push(observation(source,name,/studio/i.test(match[1])?0:parseInt(match[1],10),amount(value),quote,terms))
  }
  return rows
}

export function observedRents(profile:ResearchProfile,site:Site,documents:Source[]) {
  if(profile.transaction!=='rental')return []
  const sources=documents.filter(doc=>doc.entityKey===profile.entityKey && doc.status==='captured' &&
    ['official','listing'].includes(doc.kind) && Number.isFinite(Date.parse(doc.fetchedAt)) && trustedRentPage(site,doc.url) && !restricted.test(doc.url.replace(/[-_]+/g,' ')))
  const rows=sources.flatMap(structuredRents)
  for(const item of profile.offerings){
    const bedrooms=item.bedroomsMin
    if(!['plan','rental_unit'].includes(item.kind) || !item.monthlyRent || item.monthlyRent<0 ||
      item.salePrice!==null || item.priceBasis!=='monthly_rent_usd' || bedrooms===null || !Number.isInteger(bedrooms) || bedrooms<0 || bedrooms>20 ||
      (item.bedroomsMax!==null && item.bedroomsMax!==bedrooms) || item.availableCount===0 || priceExclusion(item) ||
      restricted.test([item.name,item.status,item.terms,...item.evidence.map(e=>e.quote)].join(' ')))continue
    const rent=item.evidence.find(e=>e.field==='monthlyRent' && e.quote.match(money)?.some(n=>amount(n)===item.monthlyRent))
    const source=sources.find(doc=>doc.id===rent?.sourceId)
    if(!rent || !source || !source.text.includes(rent.quote))continue
    const bed=item.evidence.find(e=>e.field==='bedroomsMin' && e.sourceId===source.id && source.text.includes(e.quote) &&
      (new RegExp('(?:^|[^\\d])'+bedrooms+'(?!\\d)').test(e.quote) || (bedrooms===0 && /studio/i.test(e.quote))))
    if(!bed)continue
    rows.push(observation(source,item.name,bedrooms,item.monthlyRent,rent.quote,item.terms))
  }
  // Preserve ambiguity. Conflicting prices for the same plan stay in source review.
  const deduped=new Map<string,ObservedRent|null>()
  for(const row of rows){
    const key=normalize(row.name)
    const old=deduped.get(key)
    if(old===null || (old && (old.rentMin!==row.rentMin || old.bedrooms!==row.bedrooms)))deduped.set(key,null)
    else if(!old || Date.parse(row.lastUpdatedAt)>Date.parse(old.lastUpdatedAt))deduped.set(key,row)
  }
  return [...deduped.values()].filter((row):row is ObservedRent=>!!row).sort((a,b)=>a.bedrooms-b.bedrooms || a.rentMin-b.rentMin)
}
