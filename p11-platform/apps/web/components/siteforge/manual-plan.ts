import type { CommunityTransaction } from '@/utils/community-model'

export const planLabels = {
  name:'Name', bedrooms:'Beds', bathrooms:'Baths', sqft:'Minimum area (sq ft)', sqftMax:'Maximum area (sq ft)',
  rent:'Minimum price', rentMax:'Maximum price', availableCount:'Available count',
  imageUrl:'Floor plan image', imageAlt:'Image description', availabilityUrl:'Availability link',
  applyUrl:'Inquiry link', specials:'Pricing notes', effectiveAt:'Effective from', expiresAt:'Confirmed through',
}
export type PlanField = keyof typeof planLabels
export type Draft = Record<PlanField,string> & {
  key:string; id:string; updatedAt:string|null; imageAssetId:string; active:boolean
}
export function readPlan(unit:Record<string,unknown>): Draft {
  const text = (key:string) => String(unit[key] ?? '')
  return {
    id:text('id'), key:text('canonical_key') || crypto.randomUUID(),
    updatedAt:text('last_updated_at') || null, active:unit.active !== false,
    name:text('unit_type'), bedrooms:text('bedrooms'), bathrooms:text('bathrooms'),
    sqft:text('sqft_min'), sqftMax:text('sqft_max'), rent:text('rent_min'), rentMax:text('rent_max'),
    availableCount:text('available_count'), imageUrl:text('floor_plan_image_url'),
    imageAssetId:text('floor_plan_image_asset_id'), imageAlt:text('floor_plan_image_alt'),
    availabilityUrl:text('availability_url'), applyUrl:text('apply_url'), specials:text('move_in_specials'),
    effectiveAt:localDateTime(text('effective_at')), expiresAt:localDateTime(text('expires_at')),
  }
}
function localDateTime(value:string) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19) : ''
}
export function planPayload(row:Draft) {
  const numeric = (value:string) => value.trim() === '' ? undefined : Number(value)
  return {
    externalId:row.key, name:row.name, bedrooms:numeric(row.bedrooms), bathrooms:numeric(row.bathrooms),
    sqftMin:numeric(row.sqft), sqftMax:numeric(row.sqftMax),
    rentMin:numeric(row.rent), rentMax:numeric(row.rentMax), availableCount:numeric(row.availableCount),
    imageUrl:row.imageUrl || undefined, imageAssetId:row.imageAssetId || undefined,
    imageAlt:row.imageUrl ? row.imageAlt || row.name + ' floor plan' : undefined,
    availabilityUrl:row.availabilityUrl || undefined, applyUrl:row.applyUrl || undefined,
    specials:row.specials || undefined, effectiveAt:row.effectiveAt ? new Date(row.effectiveAt).toISOString() : undefined,
    expiresAt:row.expiresAt ? new Date(row.expiresAt).toISOString() : undefined,
  }
}
export function labelsFor(transaction:CommunityTransaction, key:string) {
  const sale=transaction==='for_sale', rental=transaction==='rental'
  const price=sale ? key.startsWith('homesite-') ? 'homesite asking price' : 'plan base price' : rental ? 'monthly base rent' : 'price'
  return {...planLabels, rent:'Minimum '+price+' (USD)', rentMax:'Maximum '+price+' (USD)',
    applyUrl:sale ? 'Sales appointment link' : rental ? 'Application link' : 'Inquiry link',
    specials:sale ? 'Incentives and terms' : rental ? 'Lease terms, fees and specials' : 'Pricing notes',
  }
}
export function planDiff(prior: Draft, next: Draft) {
  return (Object.keys(planLabels) as PlanField[]).filter(key => prior[key] !== next[key])
}
