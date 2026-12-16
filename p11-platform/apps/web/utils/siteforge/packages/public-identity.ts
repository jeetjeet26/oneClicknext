import { safePublicName } from '@/utils/community-brain/public-name'
import { createServiceClient } from '@/utils/supabase/admin'
import { PackageError } from './contracts'
import type { PackageSource } from './source'

export const unnamedCommunity = 'Community'

// Resolve only after the caller has checked access to this property. A withheld
// or expired fact must never cause a fallback to a staff or portal label.
export async function sitePublicName(propertyId: string) {
  const { data, error } = await createServiceClient().rpc('community_public_name', {
    p_property_id: propertyId,
  })
  return error ? null : safePublicName(data)
}

// Earlier snapshots can contain a different staff label in either copy of
// the property. Never change the content of an already hashed version.
export async function requireCurrentSiteIdentity(source: PackageSource, propertyId: string) {
  const name = (await sitePublicName(propertyId)) ?? unnamedCommunity
  if (
    source.property.id !== propertyId ||
    source.property.name !== name ||
    source.communityBrain?.canonical?.property?.name !== name
  ) {
    throw new PackageError('The public community name changed. Create a new website version for review.', 409)
  }
}
