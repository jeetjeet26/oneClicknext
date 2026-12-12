import { z } from 'zod'
import { PROPERTY_TYPE_VALUES } from '@/utils/property-types'
import { TRANSACTIONS, type CommunityModel } from '@/utils/community-model'
import { marketId, publicMarketUrl } from './decision-contracts'

export const identityInput = z.object({
  propertyId:marketId, name:z.string().trim().max(200), address:z.string().trim().max(250),
  website:z.string().trim().max(2000)
}).strict().refine(v=>v.website ? publicMarketUrl(v.website) : v.name && v.address)

export type IdentityPreview = {
  name:string; website:string; propertyType:string|null; transaction:string; basis:string; quote:string
}
const identity = z.object({
  name:z.string().trim().min(1).max(200),
  propertyType:z.enum(PROPERTY_TYPE_VALUES).nullable(),
  transaction:z.enum([...TRANSACTIONS,'unknown']),
  quote:z.string().trim().min(5).max(450),
})

export function supportedIdentity(value:unknown, source:{title:string;text:string;url:string}, subject:CommunityModel): IdentityPreview {
  const parsed = identity.safeParse(value)
  const text=(source.title+' '+source.text).replace(/\s+/g,' ').toLowerCase()
  const item=parsed.success && text.includes(parsed.data.quote.replace(/\s+/g,' ').toLowerCase()) && text.includes(parsed.data.name.toLowerCase()) ? parsed.data : null
  const name=item?.name || source.title.split(/\s+[|–-]\s+/)[0].slice(0,200).trim()
  const transaction = item?.transaction || 'unknown'
  const propertyType = item?.propertyType || null
  const basis = transaction==='unknown' || subject.transaction==='unknown' ? 'Offering unconfirmed. Check the listing before using prices.'
    : transaction!==subject.transaction ? 'Different transaction. Compare positioning only.'
    : !propertyType || !subject.propertyType ? 'Same transaction. Confirm the property type to assess fit.'
    : propertyType!==subject.propertyType ? 'Same transaction, different property type. Review as an alternative.'
    : 'Matching transaction and property type. Verify location, size and terms before comparing prices.'
  return {name,website:source.url,propertyType,transaction,basis,quote:item?.quote || ''}
}
