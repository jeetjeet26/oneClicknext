import { safePublicName } from '@/utils/community-brain/public-name'
import type { createServiceClient } from '@/utils/supabase/admin'

/** Call only after verifying a widget's active property. The resolver may
 * intentionally withhold a retired or private canonical name. */
export async function lumaPublicName(db:ReturnType<typeof createServiceClient>, propertyId:string) {
  const {data,error}=await (db as unknown as {
    rpc(name:string,args:{p_property_id:string}): Promise<{data:unknown;error:unknown}>
  }).rpc('community_public_name',{p_property_id:propertyId})
  return error ? null : safePublicName(data)
}
