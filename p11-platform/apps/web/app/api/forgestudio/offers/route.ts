import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { validatePropertyAccess } from '@/utils/services/auth-guard'
import { propertyIdSchema } from '@/utils/property-setup/contracts'

const respond = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

// Match the inventory window used by context-assembler. This list is a planning
// aid only. Generation and review independently resolve authoritative records.
export async function GET(request: NextRequest) {
  try {
    const {
      data: { user },
    } = await (await createClient()).auth.getUser()
    if (!user) return respond({ error: 'Sign in to see offers.' }, 401)
    const id = propertyIdSchema.safeParse(request.nextUrl.searchParams.get('propertyId'))
    if (!id.success) return respond({ error: 'Select a community.' }, 400)
    const access = await validatePropertyAccess(user.id, id.data)
    if (!access.authorized) return respond({ error: 'Community access required.' }, 403)
    const { data, error } = await createServiceClient()
      .from('property_units')
      .select('id, unit_type, move_in_specials, effective_at, expires_at, source_updated_at')
      .eq('property_id', id.data)
      .eq('active', true)
      .eq('review_status', 'approved')
      .order('effective_at', { ascending: false })
      .limit(50)
    if (error) throw error
    const now = Date.now()
    return respond({
      offers: (data ?? []).filter(
        (row) =>
          row.move_in_specials?.trim() &&
          (!row.effective_at || Date.parse(row.effective_at) <= now) &&
          (!row.expires_at || Date.parse(row.expires_at) > now),
      ),
    })
  } catch {
    return respond({ error: 'Approved inventory could not be checked.' }, 503)
  }
}
