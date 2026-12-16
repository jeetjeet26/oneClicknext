import type { Competitor } from './records'
import { DISCOVERY_COMPARISON_PREFIX } from './discovery-contracts'
import type { AdvertisedSalePrice } from './sale-prices'
import type { ResearchProfile } from './research-contracts'

export interface HistoricalBrand {
  analyzedAt: string | null
  positioning: string | null
  voice: string | null
  personality: string | null
  audience: string | null
  differentiators: string[]
  amenities: string[]
  services: string[]
  lifestyles: string[]
  events: string[]
  promotions: string[]
  promotionalMessaging: string | null
  urgency: string[]
  themes: string[]
  callsToAction: string[]
  pages: number | null
}
export interface ReviewedBrand {
  requestId: string
  disposition: string
  sourceCurrent: boolean
  createdAt: string
  source?: { sourceUrl: string; fetchedAt: string }
  claims: Array<{ category: string; kind: string; statement: string; quote: string }>
}
export interface CompetitorProfile extends Competitor {
  historicalBrand: HistoricalBrand | null
  reviewedBrand: ReviewedBrand | null
  scopeNotes: string[]
  withheldUnitIds: string[]
  manualRentUnitIds?: string[]
  salePrice?: AdvertisedSalePrice | null
  research?: ResearchProfile | null
  observedRents?: import('./rental-evidence').ObservedRent[]
  latestSource?: import('./scrape-status').ScrapeStatus
}
export interface SubjectProfile {
  name: string
  propertyType?: string | null
  forSale?: boolean
  units: Array<{ id: string; unit_type: string; bedrooms: number; rent_min: number | null; last_updated_at: string | null }>
}
export interface CompetitorProfiles {
  propertyId: string
  competitors: CompetitorProfile[]
  subject: SubjectProfile
  warnings: string[]
  readAt: string
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : null
export function historicalBrand(row: Record<string, unknown>): HistoricalBrand | null {
  const raw=row.raw_extraction as {basic_extraction?:{raw_chunks?:unknown[]}}|undefined
  const chunks=raw?.basic_extraction?.raw_chunks?.filter((value):value is string=>typeof value==='string') || []
  if(chunks.length && chunks.every(chunk=>/web server is down|cloudflare ray id|checking your browser|access denied/i.test(chunk)))return null
  return {
    analyzedAt: text(row.last_analyzed_at), positioning: text(row.positioning_statement),
    voice: text(row.brand_voice), personality: text(row.brand_personality), audience: text(row.target_audience),
    differentiators: strings(row.unique_selling_points), amenities: strings(row.highlighted_amenities),
    services: strings(row.service_offerings), lifestyles: strings(row.lifestyle_focus), events: strings(row.community_events),
    promotions: strings(row.active_specials), promotionalMessaging: text(row.promotional_messaging), urgency: strings(row.urgency_tactics),
    themes: strings(row.key_messaging_themes), callsToAction: strings(row.call_to_action_patterns),
    pages: typeof row.pages_analyzed === 'number' ? row.pages_analyzed : null,
  }
}

export function scopeNotes(competitor: Competitor, brand: HistoricalBrand | null): string[] {
  const notes: string[] = []
  if (/property-management|management-services/i.test(competitor.websiteUrl ?? '') || /property management service/i.test(brand?.positioning ?? '')) {
    notes.push('This source describes a management business. Confirm the specific community before comparing its rents.')
  }
  const locations = new Set((competitor.units ?? []).flatMap(u => {
    const match = u.unitType.match(/^(.{4,})\s+(?:\d+\s?BR|studio)$/i)
    return match ? [match[1].toLowerCase()] : []
  }))
  if (locations.size > 1 && /portfolio|management company|properties|communities/i.test(brand?.positioning ?? '')) notes.push('The source may cover several properties, and saved unit names differ by location. Confirm one comparable community before using its rents.')
  return notes
}

export function currentClaims(profile: CompetitorProfile, category: string): string[] {
  const review = profile.reviewedBrand
  return review?.disposition === 'published' && review.sourceCurrent
    ? review.claims.filter(c => c.category === category).map(c => c.statement) : []
}

export function discoveryComparison(notes: string | null): string | undefined {
  return notes?.split('\n').find(line => line.startsWith(DISCOVERY_COMPARISON_PREFIX))?.slice(DISCOVERY_COMPARISON_PREFIX.length)
}
export function profileText(profile: CompetitorProfile): string {
  return [profile.name, profile.address, ...profile.amenities, ...profile.scopeNotes,
    ...(profile.research?.facts.map(f=>f.statement) || []),...(profile.research?.offerings.map(o=>o.name) || []),
    ...Object.values(profile.historicalBrand ?? {}).flatMap(v => Array.isArray(v) ? v : typeof v === 'string' ? [v] : []),
    ...(profile.reviewedBrand?.disposition==='published' && profile.reviewedBrand.sourceCurrent ? profile.reviewedBrand.claims.flatMap(c => [c.statement, c.quote]) : []),
  ].join(' ').toLowerCase()
}
export function rentSummary(units: Array<{ rentMin: number | null; bedrooms: number }> , bedrooms?: number) {
  const selected = bedrooms === undefined ? units : units.filter(u => u.bedrooms === bedrooms)
  const rents = selected.flatMap(u => u.rentMin !== null && Number.isFinite(u.rentMin) ? [u.rentMin] : [])
  return { total: selected.length, priced: rents.length, mean: rents.length ? Math.round(rents.reduce((a,b) => a+b, 0) / rents.length) : null }
}

export type RentPlan = {
  bedrooms:number
  rentMin:number|null
  lastUpdatedAt?:string|null
  sourceUrl?:string
  name?:string
  terms?:string|null
}

/** A saved plan price has priority within its bedroom group. Do not mix
 * in a duplicate listing or use research to defeat a price-history hold. */
export function comparisonRents(c:CompetitorProfile):RentPlan[] {
  if(c.scopeNotes.length || c.salePrice)return []
  const units=c.units || []
  const saved=units.filter(u=>!c.withheldUnitIds.includes(u.id))
  if (c.research && c.research.transaction !== 'rental') {
    return c.research.transaction === 'unknown' ? saved.filter(u => c.manualRentUnitIds?.includes(u.id)) : []
  }
  const blocked=new Set(units.filter(u=>u.rentMin!==null || c.withheldUnitIds.includes(u.id)).map(u=>u.bedrooms))
  const observed=(c.observedRents || []).filter(r=>!blocked.has(r.bedrooms))
  return [...saved,...observed]
}

export function startingRent(plans:RentPlan[],bedrooms?:number) {
  const group=plans.filter(p=>bedrooms===undefined || p.bedrooms===bedrooms)
  const valid=group.filter((p):p is RentPlan & {rentMin:number}=>p.rentMin!==null && p.rentMin>0 && Number.isFinite(p.rentMin))
    .sort((a,b)=>a.rentMin-b.rentMin)
  const first=valid[0] ?? null
  const mean=valid.length?Math.round(valid.reduce((sum,p)=>sum+p.rentMin,0)/valid.length):null
  return {first,high:valid.at(-1)?.rentMin ?? null,mean,total:group.length,priced:valid.length,observed:valid.filter(p=>p.sourceUrl).length}
}
