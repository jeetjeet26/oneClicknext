import { createServiceClient } from '@/utils/supabase/admin'
import { resolveFairHousingContext, type FairHousingContext } from './fair-housing'

/**
 * Trusted Fair Housing context for a community, read from its property record.
 * Fails closed: a missing record or a read error yields an unverified context,
 * so age-qualification language stays blocked. Canonical facts may still
 * describe the vertical, but they can never grant verified 55+ or 62+ status
 * without the trusted property record.
 */
function unverifiedContext(canonical?: Record<string, unknown> | null): FairHousingContext {
  return { ...resolveFairHousingContext({ canonical }), isVerifiedSenior55Plus: false, isVerifiedSenior62Plus: false }
}

export async function loadPropertyFairHousingContext(
  propertyId: string,
  canonical?: Record<string, unknown> | null,
  client?: Pick<ReturnType<typeof createServiceClient>, 'from'>,
): Promise<FairHousingContext> {
  try {
    const query = (client ?? createServiceClient()).from('properties').select('property_type, settings').eq('id', propertyId)
    const { data, error } = await query.maybeSingle()
    if (error || !data) return unverifiedContext(canonical)
    const row = data as { property_type?: string | null; settings?: unknown }
    const settings = row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings) ? row.settings as Record<string, unknown> : null
    return resolveFairHousingContext({ propertyType: row.property_type, settings, canonical })
  } catch {
    return unverifiedContext(canonical)
  }
}
