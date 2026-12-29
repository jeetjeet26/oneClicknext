/**
 * Send Message API
 * Sends a manual message to a lead via SMS or Email
 */

import { randomUUID } from 'node:crypto'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { NextRequest, NextResponse } from 'next/server'
import { sendMessage, replaceTemplateVariables, type MessageResult, type TemplateVariables } from '@/utils/services/messaging'
import { validatePropertyAccess } from '@/utils/services/auth-guard'
import {
  badRequest,
  forbidden,
  notFound,
  serverError,
  unauthorized,
} from '@/utils/services/api-helpers'
import { createRequestContext } from '@/utils/services/request-context'
import {
  beginSmsOutboundAttempt,
  finishSmsOutboundAttempt,
  type SmsAttemptOutcome,
} from '@/utils/services/sms-ledger'

const SMS_UNCONFIRMED = 'SMS acceptance was not confirmed. Review delivery before retrying.'

function validProviderId(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

// Fail closed: only a provider id proves acceptance and only an explicit
// 'not_sent' proves nothing left. Everything else may have reached the
// provider and stays 'uncertain', so a reply from this prospect is never
// routed to a different community on a guess.
function smsAttemptOutcome(result: MessageResult): SmsAttemptOutcome {
  if (result.success && validProviderId(result.messageId)) return 'accepted'
  if (!result.success && result.deliveryCertainty === 'not_sent') return 'failed'
  return 'uncertain'
}

function smsUnavailable(error: string, headers: Record<string, string>) {
  return NextResponse.json({ error }, { status: 503, headers })
}

type LeadWithProperty = {
  id: string
  property_id: string | null
  first_name: string | null
  last_name: string | null
  email: string | null
  phone: string | null
  status: string | null
  properties: { id: string; name: string } | { id: string; name: string }[] | null
}

type ServiceClient = ReturnType<typeof createServiceClient>

async function findOrCreateConversation(
  supabase: ServiceClient,
  lead: { id: string; property_id: string },
  channel: string,
): Promise<string> {
  const { data: existingConv } = await supabase
    .from('conversations')
    .select('id')
    .eq('lead_id', lead.id)
    .eq('property_id', lead.property_id)
    .eq('channel', channel)
    .single()
  if (existingConv) return existingConv.id

  const { data: newConv } = await supabase
    .from('conversations')
    .insert({
      lead_id: lead.id,
      property_id: lead.property_id,
      channel,
    })
    .select('id')
    .single()
  return newConv?.id || ''
}

function getLeadPropertyName(lead: LeadWithProperty): string {
  const property = Array.isArray(lead.properties) ? lead.properties[0] : lead.properties
  return property?.name || 'Our Property'
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = createRequestContext(request, '/api/leads/[id]/send-message')
  ctx.logStart()

  try {
    const supabaseAuth = await createClient()
    
    const { data: { user }, error: authError } = await supabaseAuth.auth.getUser()
    if (authError || !user) {
      ctx.logSuccess(401, { reason: 'unauthorized' })
      return unauthorized(ctx.responseHeaders)
    }

    const { id: leadId } = await params
    const body = await request.json()
    const { channel, message, templateSlug } = body

    if (!channel || !['sms', 'email'].includes(channel)) {
      ctx.logSuccess(400, { reason: 'invalid_channel', channel })
      return badRequest('Invalid channel', ctx.responseHeaders)
    }

    if (!message && !templateSlug) {
      ctx.logSuccess(400, { reason: 'missing_message_or_template' })
      return badRequest('Message or template slug required', ctx.responseHeaders)
    }

    const supabase = createServiceClient()

    // Get lead info
    const { data: lead, error: leadError } = await supabase
      .from('leads')
      .select('*, properties(id, name)')
      .eq('id', leadId)
      .single()

    if (leadError || !lead) {
      ctx.logSuccess(404, { reason: 'lead_not_found', leadId })
      return notFound('Lead', ctx.responseHeaders)
    }

    if (!lead.property_id) {
      ctx.logSuccess(404, { reason: 'property_not_found', leadId })
      return notFound('Property', ctx.responseHeaders)
    }
    const leadRef = { id: lead.id, property_id: lead.property_id }

    const access = await validatePropertyAccess(user.id, lead.property_id)
    if (!access.authorized) {
      ctx.logSuccess(403, { reason: 'forbidden', leadId, propertyId: lead.property_id })
      return forbidden(ctx.responseHeaders)
    }

    // Determine message content
    let messageBody = message
    let messageSubject = body.subject

    if (templateSlug) {
      // Get template
      const { data: template, error: templateError } = await supabase
        .from('follow_up_templates')
        .select('*')
        .eq('property_id', lead.property_id)
        .eq('slug', templateSlug)
        .single()

      if (templateError || !template) {
        ctx.logSuccess(404, { reason: 'template_not_found', templateSlug })
        return notFound('Template', ctx.responseHeaders)
      }

      // Prepare variables
      const variables: TemplateVariables = {
        first_name: lead.first_name || undefined,
        last_name: lead.last_name || undefined,
        property_name: getLeadPropertyName(lead as LeadWithProperty),
        tour_link: process.env.NEXT_PUBLIC_SITE_URL
          ? `${process.env.NEXT_PUBLIC_SITE_URL}/dashboard/leads`
          : undefined,
      }

      messageBody = replaceTemplateVariables(template.body, variables)
      if (template.subject) {
        messageSubject = replaceTemplateVariables(template.subject, variables)
      }
    }

    // Validate recipient
    const recipient = channel === 'sms' ? lead.phone : lead.email
    if (!recipient) {
      ctx.logSuccess(400, { reason: 'missing_recipient', channel, leadId })
      return badRequest(
        `Lead has no ${channel === 'sms' ? 'phone number' : 'email address'}`,
        ctx.responseHeaders
      )
    }

    const propertyName = getLeadPropertyName(lead as LeadWithProperty)
    const outgoing = {
      to: recipient,
      channel,
      body: messageBody,
      subject: messageSubject || `Message from ${propertyName}`,
      propertyName,
    }

    let result: MessageResult
    let smsOutcome: SmsAttemptOutcome | null = null
    let smsProviderId: string | null = null
    if (channel === 'sms') {
      // SMS uses the configured sender explicitly so the reply ledger records
      // the exact number the prospect will answer.
      const smsSender = process.env.TELNYX_PHONE_NUMBER?.trim() || ''
      if (!smsSender) {
        ctx.logError(503, 'SMS sender is not configured', { operation: 'send_message', channel, leadId })
        return smsUnavailable('SMS sender is not configured', ctx.responseHeaders)
      }

      // Record intent before transport so a racing reply is never routed to
      // another community while this send is in flight.
      const dispatchId = randomUUID()
      try {
        const begun = await beginSmsOutboundAttempt({
          dispatchId,
          propertyId: lead.property_id,
          leadId: lead.id,
          sender: smsSender,
          recipient,
          sourceKind: 'manual_sms',
        }, supabase)
        if (begun.error) throw new Error(begun.error.message || 'SMS ledger intent failed')
      } catch (ledgerError) {
        ctx.logError(503, ledgerError, { operation: 'begin_sms_outbound_attempt', leadId })
        return smsUnavailable('SMS could not be recorded. Nothing was sent; try again.', ctx.responseHeaders)
      }

      let outcome: SmsAttemptOutcome
      try {
        result = await sendMessage({ ...outgoing, from: smsSender })
        outcome = smsAttemptOutcome(result)
      } catch (sendError) {
        result = {
          success: false,
          error: sendError instanceof Error ? sendError.message : 'Failed to send message',
          channel: 'sms',
        }
        outcome = 'uncertain'
      }
      smsOutcome = outcome
      const providerId = outcome === 'accepted' ? validProviderId(result.messageId) : null
      smsProviderId = providerId

      // An accepted send is logged first so the ledger row can link the exact
      // assistant message; an unlinked assistant SMS blocks reply routing for
      // this prospect forever. Logging failures never skip settlement.
      let loggedMessageId: string | null = null
      if (outcome === 'accepted') {
        try {
          const conversationId = await findOrCreateConversation(supabase, leadRef, channel)
          if (conversationId) {
            const { data: logged, error: logError } = await supabase
              .from('messages')
              .insert({ conversation_id: conversationId, role: 'assistant', content: messageBody })
              .select('id')
              .single()
            if (logError) throw new Error(logError.message || 'Message log failed')
            loggedMessageId = typeof logged?.id === 'string' && logged.id ? logged.id : null
          }
        } catch (logError) {
          ctx.logError(500, logError, { operation: 'log_sms_message', leadId })
          loggedMessageId = null
        }
      }

      const settle = (messageId: string | null) => finishSmsOutboundAttempt({
        dispatchId,
        state: outcome,
        providerId,
        messageId,
      }, supabase)
      try {
        let finished = await settle(loggedMessageId)
        if (finished.error && loggedMessageId) {
          // Linking was refused (e.g. the conversation belongs elsewhere):
          // still record the provider-confirmed acceptance. The unlinked
          // message keeps blocking other communities, which fails closed.
          ctx.logError(500, finished.error.message || 'SMS ledger link failed', {
            operation: 'finish_sms_outbound_attempt', leadId, outcome,
          })
          finished = await settle(null)
        }
        if (finished.error) throw new Error(finished.error.message || 'SMS ledger settle failed')
      } catch (ledgerError) {
        // The attempt stays 'attempting', which quarantines ambiguous replies.
        ctx.logError(500, ledgerError, { operation: 'finish_sms_outbound_attempt', leadId, outcome })
      }
    } else {
      result = await sendMessage(outgoing)
    }

    if (!result.success || (channel === 'sms' && smsOutcome !== 'accepted')) {
      const failure = result.success ? SMS_UNCONFIRMED : (result.error || 'Failed to send message')
      ctx.logError(500, failure, {
        operation: 'send_message',
        channel,
        leadId,
      })
      return serverError(failure, ctx.responseHeaders)
    }

    if (channel === 'email') {
      // Log to conversation
      const conversationId = await findOrCreateConversation(supabase, leadRef, channel)
      if (conversationId) {
        await supabase.from('messages').insert({
          conversation_id: conversationId,
          role: 'assistant',
          content: messageBody,
        })
      }
    }

    // Update lead
    await supabase
      .from('leads')
      .update({
        last_contacted_at: new Date().toISOString(),
        status: lead.status === 'new' ? 'contacted' : lead.status,
        updated_at: new Date().toISOString(),
      })
      .eq('id', lead.id)

    const responseMessageId = channel === 'sms' ? smsProviderId : result.messageId
    ctx.logSuccess(200, { leadId, channel, messageId: responseMessageId || null })

    return NextResponse.json(
      {
        success: true,
        messageId: responseMessageId,
        channel,
      },
      { headers: ctx.responseHeaders }
    )
  } catch (error) {
    ctx.logError(500, error, { operation: 'send_message' })
    return serverError(error, ctx.responseHeaders)
  }
}

