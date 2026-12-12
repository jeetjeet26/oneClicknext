import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { validatePropertyAccess, validatePropertyManagerAccess } from '@/utils/services/auth-guard'
import { createRequestContext } from '@/utils/services/request-context'
import { listPropertyConsoleFloorPlans } from '@/utils/siteforge/providers/manual-floor-plan-workflow'

const querySchema = z.object({ propertyId: z.guid() })

export async function GET(request: NextRequest) {
  const ctx = createRequestContext(request, '/api/siteforge/floor-plans/manual')
  ctx.logStart()
  try {
    const parsed = querySchema.safeParse({
      propertyId: request.nextUrl.searchParams.get('propertyId'),
    })
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Valid propertyId required' },
        { status: 400, headers: ctx.responseHeaders }
      )
    }
    const supabase = await createClient()
    const { data: { user }, error } = await supabase.auth.getUser()
    if (error || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: ctx.responseHeaders }
      )
    }
    const access = await validatePropertyAccess(user.id, parsed.data.propertyId)
    if (!access.authorized || !access.orgId) {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403, headers: ctx.responseHeaders }
      )
    }

    const service = createServiceClient()
    const [units, websitesResult, manager] = await Promise.all([
      listPropertyConsoleFloorPlans(
        parsed.data.propertyId,
        service,
        access.orgId
      ),
      service
        .from('property_websites')
        .select('id, current_artifact_version_id, generation_status, version, target_domain, created_at, updated_at')
        .eq('property_id', parsed.data.propertyId)
        .eq('org_id', access.orgId)
        .not('current_artifact_version_id', 'is', null)
        .order('updated_at', { ascending: false })
        .order('id'),
      validatePropertyManagerAccess(user.id,parsed.data.propertyId),
    ])
    if (websitesResult.error) {
      throw new Error(`Failed to load SiteForge websites: ${websitesResult.error.message}`)
    }
    ctx.logSuccess(200, { unitCount: units.length })
    return NextResponse.json(
      { units, websites: websitesResult.data || [], canManage:manager.authorized&&manager.orgId===access.orgId },
      { headers: ctx.responseHeaders }
    )
  } catch (error) {
    ctx.logError(500, error)
    return NextResponse.json(
      { error: 'Failed to load manual floor plans' },
      { status: 500, headers: ctx.responseHeaders }
    )
  }
}

const archiveCommand = z.object({
  propertyId: z.guid(), planId: z.guid(), name: z.string().min(1).max(200),
  action: z.enum(['archive', 'restore']), updatedAt: z.string().nullable(), confirmed: z.literal(true),
}).strict()

/** Change only the named plan in the exact state that the operator reviewed. */
export async function PATCH(request: NextRequest) {
  const parsed = archiveCommand.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({error:'Confirm the named plan first.'}, {status:400})
  const {propertyId, planId, name, action, updatedAt} = parsed.data
  const { data: {user}, error: authError } = await (await createClient()).auth.getUser()
  if (authError || !user) return NextResponse.json({error:'Sign in to change inventory.'}, {status:401})
  const access = await validatePropertyManagerAccess(user.id, propertyId)
  if (!access.authorized || !access.orgId) return NextResponse.json({error:'Manager access required.'}, {status:403})
  let update = createServiceClient().from('property_units')
    .update({active:action === 'restore', last_updated_at:new Date().toISOString()})
    .eq('org_id', access.orgId).eq('property_id', propertyId).eq('source', 'manual')
    .eq('source_identity', 'property-console').eq('id', planId).eq('unit_type',name)
    .eq('active', action === 'archive')
  update = updatedAt === null ? update.is('last_updated_at',null) : update.eq('last_updated_at',updatedAt)
  const {data, error} = await update.select('id, active').maybeSingle()
  if (error) return NextResponse.json({error:'Could not confirm this change. Refresh to check the plan.'},{status:503})
  if (!data) return NextResponse.json({error:'This plan changed. Refresh and review its current status.'},{status:409})
  return NextResponse.json(data)
}
