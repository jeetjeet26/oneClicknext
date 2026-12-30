import 'server-only'
import { z } from 'zod'
import { propertyIdSchema } from '@/utils/property-setup/contracts'
import { createServiceClient } from '@/utils/supabase/admin'
import { buildBiReport, type BiSource } from '@/utils/analytics/report-data'
import { communityModel } from '@/utils/community-model'
import { recommendationSchema } from '@/utils/intelligence/contracts'
import { intelligenceActor, readDocuments, IntelligenceError } from '@/utils/intelligence/store'
import { deliveryRpc } from './server'
import { calendarDate, type DeliveryReport } from './contracts'
import { composeExecutiveNarrative, type NarrativeDecision } from './narrative-compose'

export const narrativeInputSchema = z.object({
  propertyId: propertyIdSchema, reportId: z.string().uuid(), expectedRevision: z.number().int().positive(),
}).strict()

const unprocessable = () => new IntelligenceError('Saved report evidence could not be processed. Refresh the report before drafting.', 422)
// Shape of a saved BiSource (utils/analytics/report-data.ts): real calendar dates in order for both
// the reporting window and the comparison period, before any processing.
const savedBiSourceSchema = z.object({
  version: z.literal('bi-v1'),
  propertyId: z.string(),
  propertyName: z.string().optional(),
  filters: z.object({
    startDate: calendarDate, endDate: calendarDate,
    compare: z.boolean().optional(), channel: z.string().nullable().optional(), account: z.string().nullable().optional(),
  }).refine(f => f.startDate <= f.endDate),
  previousPeriod: z.object({ start: calendarDate, end: calendarDate }).refine(p => p.start <= p.end),
  currentRows: z.array(z.unknown()),
  previousRows: z.array(z.unknown()),
})
const PUBLIC_STATUSES = ['approved', 'implemented', 'measured'] as const
type PublicStatus = (typeof PUBLIC_STATUSES)[number]

/** Drafts an editable executive summary and next steps. Never saves, approves or publishes the report. */
export async function draftDeliveryReportNarrative(rawInput: unknown) {
  const input = narrativeInputSchema.parse(rawInput)
  const actor = await intelligenceActor(input.propertyId, true)
  // The verified organization binds every service-role read below.
  const property = await createServiceClient().from('properties').select('name, org_id, property_type, settings').eq('id', input.propertyId).single()
  const orgId = property.error ? null : property.data?.org_id
  if (!property.data || typeof orgId !== 'string' || !orgId) throw new IntelligenceError('This community could not be found.', 404)

  const data = await deliveryRpc('read_delivery_report', { p_actor_id: actor, p_property_id: input.propertyId, p_report_id: input.reportId })
  const report = data.report as DeliveryReport | undefined
  const rawSource: unknown = data.source
  const sourceProperty = rawSource && typeof rawSource === 'object' ? (rawSource as { propertyId?: unknown }).propertyId : undefined
  if (data.propertyId !== input.propertyId || !report || report.id !== input.reportId || !rawSource || sourceProperty !== input.propertyId)
    throw new IntelligenceError('This report is not available in this community.', 404)
  if (report.revision !== input.expectedRevision)
    throw new IntelligenceError('This report changed since you opened it. Refresh before drafting.', 409)
  if (report.state === 'published')
    throw new IntelligenceError('Published reports cannot be redrafted. Create a new revision first.', 409)

  // Malformed saved evidence is never reported as "no advertising records". The complete saved source is
  // validated and processed even when it holds no current rows.
  const validated = savedBiSourceSchema.safeParse(rawSource)
  if (!validated.success || validated.data.propertyId !== input.propertyId) throw unprocessable()
  const source = rawSource as BiSource
  let biReport: ReturnType<typeof buildBiReport>
  try { biReport = buildBiReport(source) } catch { throw unprocessable() }

  // Only approved, implemented or measured decisions; never notes, owners or links.
  const docs = await readDocuments(input.propertyId, ['recommendation'], orgId)
  const approvedDecisions: NarrativeDecision[] = docs.flatMap(doc => {
    if (doc.property_id !== input.propertyId || doc.org_id !== orgId || doc.kind !== 'recommendation' || !doc.key.startsWith('rec-decision:') ||
        !(PUBLIC_STATUSES as readonly string[]).includes(doc.status)) return []
    const parsed = recommendationSchema.safeParse(doc.payload)
    if (!parsed.success || !parsed.data.sourceAnalysis || !parsed.data.decision) return []
    const status = doc.status as PublicStatus
    return [{
      title: parsed.data.title, targetMetric: parsed.data.targetMetric, status,
      outcomeDirection: status === 'measured' ? (parsed.data.outcomeDirection ?? null) : null,
      result: status === 'measured' ? parsed.data.result : '',
    }]
  })

  const evidence = report.evidence
  return composeExecutiveNarrative({
    propertyName: property.data.name ?? source.propertyName ?? '',
    month: report.month,
    model: communityModel(property.data),
    biReport,
    funnel: evidence?.funnel ?? null,
    previousFunnel: evidence?.previousFunnel ?? null,
    completedWork: (evidence?.completedWork ?? []).map(w => ({ title: w.title })),
    goals: evidence?.goals ?? [],
    approvedDecisions,
  })
}
