import {readMarketingFacts} from '@/utils/analytics/read-marketing-facts'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { NextRequest, NextResponse } from 'next/server'
import { completedPeriod, addUtcDays } from '@/utils/analytics/reporting-period'
import { buildBiReport, reportChange } from '@/utils/analytics/report-data'
import { reportingRows } from '@/utils/analytics/report-quality'
import {
  badRequest,
  forbidden,
  serverError,
  unauthorized,
} from '@/utils/services/api-helpers'
import { createRequestContext } from '@/utils/services/request-context'
import { validatePropertyAccess } from '@/utils/services/auth-guard'

type ConversationMessage = {
  conversation_id: string
  role: string
  created_at: string | null
}

/**
 * Percentage of user messages that received an assistant reply within the
 * same conversation. Messages must be sorted by created_at ascending.
 * Returns null when there are no user messages to measure.
 */
function computeAiResponseRate(messages: ConversationMessage[]): number | null {
  let userMessages = 0
  let answered = 0
  const pendingByConversation: Record<string, number> = {}

  for (const msg of messages) {
    if (msg.role === 'user') {
      userMessages += 1
      pendingByConversation[msg.conversation_id] =
        (pendingByConversation[msg.conversation_id] || 0) + 1
    } else if (msg.role === 'assistant') {
      const pending = pendingByConversation[msg.conversation_id] || 0
      if (pending > 0) {
        // One assistant reply answers all user messages sent since the last reply.
        answered += pending
        pendingByConversation[msg.conversation_id] = 0
      }
    }
  }

  if (userMessages === 0) return null
  return (answered / userMessages) * 100
}

export async function GET(request: NextRequest) {
  const ctx = createRequestContext(request, '/api/dashboard/overview')
  ctx.logStart()

  const supabaseAuth = await createClient()
  
  const { data: { user }, error: authError } = await supabaseAuth.auth.getUser()
  
  if (authError || !user) {
    ctx.logSuccess(401, { reason: 'unauthorized' })
    return unauthorized(ctx.responseHeaders)
  }

  const { searchParams } = new URL(request.url)
  const propertyId = searchParams.get('propertyId')

  if (!propertyId) {
    ctx.logSuccess(400, { reason: 'missing_property_id' })
    return badRequest('propertyId is required', ctx.responseHeaders)
  }

  const access = await validatePropertyAccess(user.id, propertyId)
  if (!access.authorized) {
    ctx.logSuccess(403, {
      reason: 'forbidden_property_access',
      propertyId,
      userId: user.id,
    })
    return forbidden(ctx.responseHeaders)
  }

  const supabase = createServiceClient()
  
  const period = completedPeriod()
  const firstDay = period.start + 'T00:00:00.000Z'
  const priorFirstDay = period.priorStart + 'T00:00:00.000Z'
  const until = addUtcDays(period.end, 1) + 'T00:00:00.000Z'

  try {
    const [currentPeriodData, previousPeriodData] = await Promise.all([
      readMarketingFacts(supabase, {propertyId, startDate: period.start, endDate: period.end}),
      readMarketingFacts(supabase, {propertyId, startDate: period.priorStart, endDate: period.priorEnd}),
    ])

    // Get leads count for current period
    const { count: currentLeads } = await supabase
      .from('leads')
      .select('*', { count: 'exact', head: true })
      .eq('property_id', propertyId)
      .gte('created_at', firstDay)
      .lt('created_at', until)

    // Get leads count for previous period
    const { count: previousLeads } = await supabase
      .from('leads')
      .select('*', { count: 'exact', head: true })
      .eq('property_id', propertyId)
      .gte('created_at', priorFirstDay)
      .lt('created_at', firstDay)

    if (currentLeads === null || previousLeads === null) {
      throw new Error('The full inquiry counts are unavailable.')
    }

    // A capped first page would bias this rate toward earlier conversations.
    // The fixed completed-day window and ID tie-breaker keep page boundaries stable.
    const messages: ConversationMessage[] = []
    let expected = 0
    let offset = 0
    let messagesComplete = true
    do {
      const {data, count, error} = await supabase
        .from('messages')
        .select('conversation_id,role,created_at,conversation:conversations!inner(property_id)',
          offset === 0 ? { count:'exact' } : {})
        .eq('conversation.property_id', propertyId)
        .gte('created_at', priorFirstDay)
        .lt('created_at', until)
        .order('created_at', {ascending:true})
        .order('id', {ascending:true})
        .range(offset,offset+999)
      if (error || !data || (offset && !data.length)) {
        messagesComplete = false
        break
      }
      if (offset === 0) expected = count ?? data.length
      for (const message of data) {
        if (message.conversation_id && message.role) messages.push({
          conversation_id:message.conversation_id, role:message.role, created_at:message.created_at,
        })
      }
      offset += data.length
    } while (offset < expected)
    if (offset !== expected) messagesComplete = false

    // Get documents count
    const { count: documentsCount } = await supabase
      .from('documents')
      .select('*', { count: 'exact', head: true })
      .eq('property_id', propertyId)

    // Get recent activity (leads, conversations, etc.)
    const { data: recentLeads } = await supabase
      .from('leads')
      .select('id, first_name, last_name, source, status, created_at')
      .eq('property_id', propertyId)
      .order('created_at', { ascending: false })
      .limit(5)

    const { data: recentMessages } = await supabase
      .from('messages')
      .select(`
        id, 
        content, 
        role, 
        created_at,
        conversation:conversations!inner(
          property_id,
          lead:leads(first_name, last_name)
        )
      `)
      .eq('conversation.property_id', propertyId)
      .order('created_at', { ascending: false })
      .limit(5)

    const report = buildBiReport({
      version: 'bi-v1', propertyId, propertyName: '',
      filters: { startDate: period.start, endDate: period.end, compare: true, channel: null, account: null },
      currentRows: reportingRows(currentPeriodData), previousRows: reportingRows(previousPeriodData),
      previousPeriod: { start: period.priorStart, end: period.priorEnd },
    })
    const { totals: currentTotals, coverage } = report
    const complete = coverage.complete && coverage.records === currentPeriodData.length
    const comparable = complete && coverage.comparable && coverage.previousRecords === previousPeriodData.length
    const totalLeads = currentLeads
    const hasMarketingData = coverage.records > 0
    const previousSpend = report.comparison?.totals.spend ?? null
    const costPerLead = complete && currentTotals.spend !== null && totalLeads > 0
      ? currentTotals.spend / totalLeads : null
    const previousCostPerLead = comparable && previousSpend !== null && previousLeads > 0
      ? previousSpend / previousLeads : null
    const leadsChange = reportChange(totalLeads, previousLeads)
    const cplChange = reportChange(costPerLead, previousCostPerLead)
    const comparisonReason = coverage.comparisonReason ??
      (!comparable ? 'Some marketing records are incomplete. Review imports before comparing.' : null)

    // AI response rate: % of this property's user messages (last 30d) that
    // received an assistant reply in the same conversation.
    const cutoff = Date.parse(firstDay)
    const aiResponseRate = messagesComplete
      ? computeAiResponseRate(messages.filter(m => m.created_at && Date.parse(m.created_at) >= cutoff)) : null
    const previousAiResponseRate = messagesComplete
      ? computeAiResponseRate(messages.filter(m => m.created_at && Date.parse(m.created_at) < cutoff)) : null
    const aiResponseRateChange =
      aiResponseRate !== null && previousAiResponseRate !== null
        ? aiResponseRate - previousAiResponseRate
        : null

    // Format recent activity
    const recentActivity = [
      ...(recentLeads || []).map(lead => ({
        id: lead.id,
        type: 'lead' as const,
        title: `New lead: ${lead.first_name} ${lead.last_name || ''}`.trim(),
        subtitle: `Source: ${lead.source || 'Direct'} • Status: ${lead.status}`,
        timestamp: lead.created_at || new Date(0).toISOString(),
      })),
      ...(recentMessages || []).map(msg => ({
        id: msg.id,
        type: msg.role === 'user' ? 'message_in' as const : 'message_out' as const,
        title: msg.role === 'user' ? 'New message received' : 'AI responded',
        subtitle:
          (msg.content || '').slice(0, 60) +
          ((msg.content || '').length > 60 ? '...' : ''),
        timestamp: msg.created_at || new Date(0).toISOString(),
      })),
    ]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 10)

    ctx.logSuccess(200, {
      propertyId,
      totalLeads,
      documentsCount: documentsCount || 0,
    })

    return NextResponse.json(
      {
        propertyId, period, coverage: { ...coverage, comparable, complete, comparisonReason },
        metrics: {
          totalLeads: {
            value: totalLeads,
            change: leadsChange,
            period: '30d',
          },
          costPerLead: {
            value: costPerLead,
            change: cplChange,
            previous: previousCostPerLead,
            period: '30d',
          },
          aiResponseRate: {
            value: aiResponseRate,
            messagesComplete,
            change: aiResponseRateChange,
            period: '30d',
          },
          totalSpend: {
            value: currentTotals.spend,
            change: comparable ? report.comparison?.changes.spend : null,
            period: '30d',
          },
          conversions: {
            value: currentTotals.conversions,
            change: comparable ? report.comparison?.changes.conversions : null,
            period: '30d',
          },
          documentsCount: documentsCount || 0,
        },
        recentActivity,
        summary: {
          impressions: currentTotals.impressions,
          clicks: currentTotals.clicks,
          ctr: currentTotals.ctr,
          hasMarketingData,
        },
      },
      { headers: ctx.responseHeaders }
    )
  } catch (error) {
    ctx.logError(500, error, { operation: 'dashboard_overview' })
    return serverError(error, ctx.responseHeaders)
  }
}
