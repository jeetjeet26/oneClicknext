import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { validatePropertyAccess } from '@/utils/services/auth-guard'
import { readReportScope } from '@/utils/analytics/reporting-period'
import { propertyIdSchema } from '@/utils/property-setup/contracts'

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams
    const id = propertyIdSchema.safeParse(params.get('propertyId'))
    if (!id.success) return NextResponse.json({ error: 'Choose a community.' }, { status: 400 })
    const { start, end } = readReportScope(params, id.data)
    if (start !== params.get('start') || end !== params.get('end')) {
      return NextResponse.json({ error: 'Choose a valid reporting period.' }, { status: 400 })
    }
    const auth = await createClient()
    const { data: { user }, error } = await auth.auth.getUser()
    if (error || !user || !(await validatePropertyAccess(user.id, id.data)).authorized) {
      return NextResponse.json({ error: 'You need access to this community.' }, { status: 403 })
    }
    const result = await createServiceClient().rpc('read_ga4_traffic', {
      p_property_id: id.data, p_start: start, p_end: end,
    })
    if (result.error) throw Error()
    return NextResponse.json({ propertyId: id.data, start, end, traffic: result.data }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({ error: 'Website traffic could not be loaded. Refresh to try again.' }, { status: 503 })
  }
}
