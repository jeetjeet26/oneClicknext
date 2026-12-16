/**
 * Workflow Templates API
 * Manage workflow definitions and templates
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { createHash } from 'node:crypto'
import { followUpSave } from '@/utils/services/follow-up-editor'
import { followUpDefaults } from '@/utils/services/follow-up-defaults'
import { isDeliveryPaused } from '@/utils/services/delivery-guard'
import { validatePropertyManagerAccess, validatePropertyAccess } from '@/utils/services/auth-guard'
import { adminLimiter, getRateLimitKey, rateLimitHeaders } from '@/utils/services/rate-limiter'
import { validateBody, workflowCreateSchema } from '@/utils/services/validation'
import { unauthorized, forbidden, badRequest, serverError, rateLimited } from '@/utils/services/api-helpers'
import { auditLog, getRequestIp } from '@/utils/services/audit-logger'

async function workspace(service: ReturnType<typeof createServiceClient>, propertyId: string) {
  const definitions = await service
    .from('workflow_definitions')
    .select('*')
    .eq('property_id', propertyId)
    .order('created_at', { ascending: false })
    .order('id')
  if (definitions.error) throw new Error('The follow-ups could not be loaded.')
  const workflows = definitions.data || []
  // Older revisions may still be referenced by delivery receipts. Do not
  // return their content or let them crowd current messages out of a page.
  const slugs = new Set<string>()
  const rows = workflows.length ? workflows : followUpDefaults(propertyId).workflows
  for (const row of rows) {
    if (!Array.isArray(row.steps)) continue
    for (const step of row.steps) {
      if (step && typeof step === 'object' && !Array.isArray(step) && typeof step.template_slug === 'string')
        slugs.add(step.template_slug)
    }
  }
  const content = slugs.size
    ? await service
        .from('follow_up_templates')
        .select('slug,subject,body,channel,is_active')
        .eq('property_id', propertyId)
        .in('slug', [...slugs])
        .order('slug')
    : { data: [], error: null }
  if (content.error) throw new Error('The follow-up messages could not be loaded.')
  const templates = content.data || []
  const revision = createHash('sha256')
    .update(JSON.stringify({ propertyId, workflows, templates }))
    .digest('hex')
  return { workflows, templates, revision }
}

// GET - List workflow templates for a property
export async function GET(req: NextRequest) {
  try {
    // Rate limit
    const rlKey = getRateLimitKey(req, 'workflows-get')
    const rl = adminLimiter.check(rlKey)
    if (!rl.allowed) return rateLimited(rateLimitHeaders(rl))

    const supabase = await createClient()
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()
    if (authError || !user) return unauthorized()

    const searchParams = req.nextUrl.searchParams
    const propertyId = searchParams.get('propertyId')
    if (!propertyId) return badRequest('propertyId required')

    // Org ownership check
    const access = await validatePropertyAccess(user.id, propertyId)
    if (!access.authorized) {
      auditLog({
        eventType: 'property_access_denied',
        userId: user.id,
        propertyId,
        ip: getRequestIp(req),
        resource: 'workflows/templates',
      })
      return forbidden()
    }

    const serviceClient = createServiceClient()

    const result = await workspace(serviceClient, propertyId)
    const manage = await validatePropertyManagerAccess(user.id, propertyId)
    return NextResponse.json(
      {
        ...result,
        canManage: manage.authorized,
        propertyId,
        defaults: result.workflows.length ? null : followUpDefaults(propertyId),
        paused: isDeliveryPaused() || process.env.WORKFLOW_DELIVERY_PAUSED?.trim().toLowerCase() === 'true',
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    return serverError(error)
  }
}

// POST - Create or seed default workflow templates
export async function POST(req: NextRequest) {
  try {
    // Rate limit
    const rlKey = getRateLimitKey(req, 'workflows-post')
    const rl = adminLimiter.check(rlKey)
    if (!rl.allowed) return rateLimited(rateLimitHeaders(rl))

    const supabase = await createClient()
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()
    if (authError || !user) return unauthorized()

    const rawBody = await req.json()
    const { propertyId, seedDefaults } = rawBody

    if (!propertyId) return badRequest('propertyId required')

    // Org ownership check
    const access = await validatePropertyAccess(user.id, propertyId)
    if (!access.authorized) {
      auditLog({
        eventType: 'property_access_denied',
        userId: user.id,
        propertyId,
        ip: getRequestIp(req),
        resource: 'workflows/templates/create',
      })
      return forbidden()
    }

    const serviceClient = createServiceClient()

    if (!(await validatePropertyManagerAccess(user.id, propertyId)).authorized) return forbidden()
    if (rawBody.is_active === true)
      return badRequest('Save the draft and review its messages before activation.')
    // If seedDefaults is true, create the 3 default workflow templates
    if (seedDefaults) {
      const { templates: defaultTemplates, workflows: defaultWorkflows } = followUpDefaults(propertyId)
      const existing = await serviceClient
        .from('workflow_definitions')
        .select('id')
        .eq('property_id', propertyId)
        .limit(1)
      if (existing.error) return serverError(existing.error)
      if (existing.data?.length) return badRequest('Follow-ups already exist. Refresh to review them.')
      // Insert templates (ignore conflicts)
      const { error: templatesError } = await serviceClient
        .from('follow_up_templates')
        .upsert(defaultTemplates, {
          onConflict: 'property_id,slug',
          ignoreDuplicates: true,
        })

      if (templatesError) return serverError(templatesError)

      const { data: createdWorkflows, error: workflowsError } = await serviceClient
        .from('workflow_definitions')
        .insert(
          defaultWorkflows.map((workflow) => ({
            ...workflow,
            // Concurrent "Save as drafts" requests must address the same three rows.
            id: createHash('sha256')
              .update('follow-up-draft/' + propertyId + '/' + workflow.trigger_on)
              .digest('hex')
              .slice(0, 32)
              .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-5$3-a$4-$5'),
          })),
        )
        .select()

      if (workflowsError) return serverError(workflowsError)

      auditLog({
        eventType: 'workflow_triggered',
        userId: user.id,
        propertyId,
        details: { action: 'seed_defaults' },
      })

      return NextResponse.json({
        success: true,
        message: 'Default workflows and templates created',
        workflows: createdWorkflows,
        templatesCount: defaultTemplates.length,
      })
    }

    // If not seeding defaults, create a custom workflow — validate input
    const validation = validateBody(rawBody, workflowCreateSchema)
    if (!validation.success) return badRequest(validation.error)

    const { name, description, trigger_on, steps, exit_conditions } = validation.data

    if (!name || !trigger_on || !steps) {
      return badRequest('name, trigger_on, and steps are required')
    }

    const { data: workflow, error } = await serviceClient
      .from('workflow_definitions')
      .insert({
        property_id: propertyId,
        name,
        description: description || null,
        trigger_on,
        steps,
        exit_conditions: exit_conditions || ['tour_booked', 'leased', 'lost'],
        is_active: false,
      })
      .select()
      .single()

    if (error) return serverError(error)

    return NextResponse.json({ workflow }, { status: 201 })
  } catch (error) {
    return serverError(error)
  }
}

// PATCH - Update a workflow template
export async function PATCH(req: NextRequest) {
  try {
    // Rate limit
    const rlKey = getRateLimitKey(req, 'workflows-patch')
    const rl = adminLimiter.check(rlKey)
    if (!rl.allowed) return rateLimited(rateLimitHeaders(rl))

    const supabase = await createClient()
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()
    if (authError || !user) return unauthorized()

    const body = await req.json()
    const edit = body.edits === undefined ? null : followUpSave.safeParse(body)
    if (edit && !edit.success) return badRequest('Check the times, message text and personalization fields.')
    // Legacy editors can still update metadata or pause a running sequence.
    // Publishing or changing a live message always requires a new review.
    if (typeof body.workflowId === 'string' && body.workflowIds === undefined) {
      if (body.is_active !== undefined && body.is_active !== false)
        return badRequest('Review and authorize these messages before activation.')
      const service = createServiceClient()
      const { data: row, error: readError } = await service
        .from('workflow_definitions')
        .select('property_id,is_active,updated_at')
        .eq('id', body.workflowId)
        .maybeSingle()
      if (readError) return serverError(readError)
      if (!row?.property_id || (body.propertyId && body.propertyId !== row.property_id))
        return badRequest('Workflow not found')
      if (!(await validatePropertyManagerAccess(user.id, row.property_id)).authorized) return forbidden()
      const parsed = validateBody({ ...body, propertyId: row.property_id }, workflowCreateSchema)
      if (!parsed.success) return badRequest(parsed.error)
      const { name, description, steps, exit_conditions, is_active } = parsed.data
      if (row.is_active && is_active !== false)
        return badRequest('Pause the follow-up before editing the draft.')
      if (steps || exit_conditions)
        return badRequest('Open Follow-up workflows to review and edit this sequence.')
      let query = service
        .from('workflow_definitions')
        .update({
          name,
          description,
          is_active: false,
          updated_at: new Date().toISOString(),
        })
        .eq('property_id', row.property_id)
        .eq('id', body.workflowId)
        .eq('is_active', !!row.is_active)
      if (row.updated_at) query = query.eq('updated_at', row.updated_at)
      const { data: workflow, error } = await query.select().maybeSingle()
      if (error) return serverError(error)
      if (!workflow)
        return NextResponse.json(
          { error: 'The saved follow-up changed. Refresh before editing.' },
          { status: 409 },
        )
      return NextResponse.json({ workflow })
    }
    const { propertyId, workflowIds, revision, is_active } = body
    if (
      typeof propertyId !== 'string' ||
      !Array.isArray(workflowIds) ||
      workflowIds.length < 1 ||
      workflowIds.length > 100 ||
      workflowIds.some((id) => typeof id !== 'string') ||
      new Set(workflowIds).size !== workflowIds.length ||
      typeof revision !== 'string' ||
      (!edit && typeof is_active !== 'boolean')
    )
      return badRequest('Choose the reviewed follow-ups and action.')
    if (!(await validatePropertyManagerAccess(user.id, propertyId)).authorized) return forbidden()
    const service = createServiceClient()
    const saved = await workspace(service, propertyId)
    const changed = () =>
      NextResponse.json(
        { error: 'A follow-up changed. Refresh to review the current messages.' },
        { status: 409 },
      )
    const chosen = saved.workflows.filter((w) => workflowIds.includes(w.id))
    if (
      saved.revision !== revision ||
      chosen.length !== workflowIds.length ||
      chosen.some((w) => (edit ? w.is_active !== false : !!w.is_active === is_active))
    )
      return changed()
    if (edit?.success) {
      const steps = chosen[0].steps
      if (
        !Array.isArray(steps) ||
        steps.length !== edit.data.edits.length ||
        steps.some(
          (step, index) =>
            !step ||
            typeof step !== 'object' ||
            Array.isArray(step) ||
            step.action !== edit.data.edits[index].action,
        )
      )
        return badRequest('Edit the timing and text of the existing steps only.')
    }
    if (is_active) {
      if (body.activateReviewed !== true)
        return badRequest('Review and authorize these messages before activation.')
      for (const row of chosen) {
        if (
          !Array.isArray(row.steps) ||
          !row.steps.length ||
          row.steps.some((step) => {
            if (!step || typeof step !== 'object' || Array.isArray(step)) return true
            return (
              step.action !== 'wait' &&
              !saved.templates.some(
                (t) =>
                  t.slug === step.template_slug && t.channel === step.action && t.is_active && t.body?.trim(),
              )
            )
          })
        )
          return badRequest('Review missing or inactive message templates before activation.')
      }
    }
    const action = edit ? 'edit' : is_active ? 'activate' : 'pause'
    const { data, error } = await service.rpc('review_followup_workflows', {
      p_actor_id: user.id,
      p_property_id: propertyId,
      p_action: action,
      p_expected: chosen,
      p_templates: saved.templates,
      p_edits: edit?.success ? edit.data.edits : [],
    })
    if (error?.code === '22023' || data === 'invalid') return badRequest('Check each step and its message.')
    if (error) return serverError(error)
    if (data === 'forbidden') return forbidden()
    if (data === 'enrolled')
      return NextResponse.json(
        { error: 'This sequence has active or paused leads. Their messages and timing are protected.' },
        { status: 409 },
      )
    if (data === 'unchanged') return badRequest('Make a change before saving.')
    if (data !== 'saved') return changed()
    auditLog({
      eventType: 'workflow_triggered',
      userId: user.id,
      propertyId,
      details: { action: is_active ? 'activate_reviewed' : action, workflowIds },
    })
    return NextResponse.json({ success: true, updated: chosen.length })
  } catch (error) {
    return serverError(error)
  }
}
