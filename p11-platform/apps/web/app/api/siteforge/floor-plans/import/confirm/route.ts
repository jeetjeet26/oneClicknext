import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { validatePropertyAccess, validatePropertyManagerAccess } from '@/utils/services/auth-guard'
import { createRequestContext } from '@/utils/services/request-context'
import { confirmFloorPlanImport } from '@/utils/siteforge/providers/floor-plan-repository'
import {
  PROPERTY_CONSOLE_SOURCE_IDENTITY,
} from '@/utils/siteforge/providers/manual-floor-plan-workflow'

const requestSchema = z.object({
  propertyId: z.guid(),
  importId: z.string().uuid(),
})

export async function POST(request: NextRequest) {
  const ctx = createRequestContext(
    request,
    '/api/siteforge/floor-plans/import/confirm'
  )
  ctx.logStart()
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()
    if (authError || !user) {
      ctx.logSuccess(401, { reason: 'unauthorized' })
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: ctx.responseHeaders }
      )
    }
    const parsed = requestSchema.safeParse(await request.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid floor-plan confirmation request' },
        { status: 400, headers: ctx.responseHeaders }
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
    const { data: importRecord, error: importError } = await service
      .from('property_unit_imports')
      .select('id, org_id, property_id, status, error_count, source_type, source_identity, row_count, preview, created_by')
      .eq('id', parsed.data.importId)
      .eq('property_id', parsed.data.propertyId)
      .eq('org_id', access.orgId)
      .single()
    if (importError || !importRecord) {
      return NextResponse.json(
        { error: 'Floor-plan import not found' },
        { status: 404, headers: ctx.responseHeaders }
      )
    }
    if (importRecord.error_count > 0) {
      return NextResponse.json(
        { error: 'Resolve preview errors before confirming this import' },
        { status: 409, headers: ctx.responseHeaders }
      )
    }
    if (!['preview', 'applied'].includes(importRecord.status)) {
      return NextResponse.json(
        { error: 'Floor-plan import is not confirmable' },
        { status: 409, headers: ctx.responseHeaders }
      )
    }

    // A manual save is a patch. A partial list, stale client or empty preview
    // cannot implicitly archive another plan. Archive is a separate named action.
    if (importRecord.source_identity === PROPERTY_CONSOLE_SOURCE_IDENTITY) {
      const draft = importRecord.preview as {rows?: {canonical_key: string}[], base?: {id: string; updatedAt: string | null} | null}
      if (importRecord.source_type !== 'manual' || !draft || !('base' in draft) ||
          !draft.rows || draft.rows.length !== 1 || !draft.rows[0].canonical_key || importRecord.created_by !== user.id) {
        return NextResponse.json({ error: 'Open this plan and review the latest changes before saving.' }, { status: 409 })
      }
      const manager = await validatePropertyManagerAccess(user.id, parsed.data.propertyId)
      if (!manager.authorized || manager.orgId !== access.orgId) return NextResponse.json({ error: 'Manager access required.' }, {status:403})
      if (importRecord.status !== 'applied') {
        const {data: current, error} = await service.from('property_units')
          .select('id, last_updated_at, active').eq('property_id', parsed.data.propertyId)
          .eq('org_id', access.orgId).eq('source_identity', PROPERTY_CONSOLE_SOURCE_IDENTITY)
          .eq('canonical_key', draft.rows[0].canonical_key).maybeSingle()
        if (error || (current ? !current.active || current.id !== draft.base?.id ||
            current.last_updated_at !== draft.base.updatedAt : draft.base !== null)) {
          return NextResponse.json({ error: 'This plan changed. Reopen it and review the current values before saving.' }, { status: 409 })
        }
      }
    }
    const result = await confirmFloorPlanImport(importRecord.id, user.id, service)
    ctx.logSuccess(200, {
      importId: importRecord.id,
      applied: result.applied,
    })
    return NextResponse.json(
      { success: true, importId: importRecord.id, ...result },
      { headers: ctx.responseHeaders }
    )
  } catch (error) {
    ctx.logError(500, error)
    return NextResponse.json(
      { error: 'Failed to confirm floor-plan import' },
      { status: 500, headers: ctx.responseHeaders }
    )
  }
}
