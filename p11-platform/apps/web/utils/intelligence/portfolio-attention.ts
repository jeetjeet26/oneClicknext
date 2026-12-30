import 'server-only'
import { communityModel } from '@/utils/community-model'
import { outcomeScope } from '@/utils/delivery/outcome-scope'
import { brainRpc, resolvePortfolioScope, requireCurrentScope } from '@/utils/community-brain/server'
import { BrainError } from '@/utils/community-brain/contracts'
import { createServiceClient } from '@/utils/supabase/admin'
import { portalActor } from '@/utils/client-portal/server'
import { readMarketingFacts } from '@/utils/analytics/read-marketing-facts'
import { buildBiReport, type BiSource } from '@/utils/analytics/report-data'
import { reportingRows } from '@/utils/analytics/report-quality'
import { deliveryRpc } from '@/utils/delivery/server'
import type { Funnel } from '@/utils/delivery/contracts'
import { readDocuments, IntelligenceError } from './store'
import { scoreInsights, type PropertyScore } from './analysis'
import { buildCommunityAttentionItems, sortAndSummarizeAttention, type AttentionItem } from './portfolio-attention-shared'

export const ATTENTION_COMMUNITY_LIMIT = 25
const changed = () => new IntelligenceError('Workspace access changed. Refresh this view.', 409)
type Db = ReturnType<typeof createServiceClient>

async function teamOrg(db: Db, actorId: string) {
  const membership = await db.rpc('team_member_view', { p_id: actorId })
  if (membership.error || !membership.data || typeof membership.data !== 'object' || Array.isArray(membership.data) ||
      (membership.data as { accessBlocked?: unknown }).accessBlocked !== false) return null
  const profile = await db.from('profiles').select('org_id').eq('id', actorId).single()
  return profile.error || !profile.data?.org_id ? null : profile.data.org_id as string
}

/** Read-only triage across the team's portfolio. Structured status fields only; nothing is changed. */
export async function readPortfolioAttention(start: string, end: string) {
  const actor = await portalActor()
  const db = createServiceClient()
  const orgId = await teamOrg(db, actor.id)
  if (!orgId) throw new IntelligenceError('Workspace access is unavailable.', 403)
  const all = await brainRpc<Array<{ id: string; name: string }>>('brain_list_communities', { p_actor_id: actor.id, p_capability: 'portfolio' })
  const totalCommunities = all.length
  const properties = all.slice(0, ATTENTION_COMMUNITY_LIMIT)
  const communityScope = properties.length ? await resolvePortfolioScope(actor.id, properties.map(p => p.id)) : null
  const days = Math.floor((Date.parse(end) - Date.parse(start)) / 86400000) + 1
  const day = (n: number) => new Date(n).toISOString().slice(0, 10)
  const priorEnd = day(Date.parse(start) - 86400000), priorStart = day(Date.parse(start) - days * 86400000)
  const todayUtc = new Date().toISOString().slice(0, 10)
  const models = properties.length ? await db.from('properties').select('id, property_type, settings').eq('org_id', orgId).in('id', properties.map(p => p.id)) : { data: [], error: null }
  if (models.error) throw new IntelligenceError('Community settings could not be loaded.')
  const outcomes = new Map((models.data ?? []).map(p => [p.id, outcomeScope(communityModel(p))]))
  const orgProperties = new Set((models.data ?? []).map(p => p.id))

  const items: AttentionItem[] = []
  for (let offset = 0; offset < properties.length; offset += 5) {
    const group = await Promise.all(properties.slice(offset, offset + 5).map(async p => {
      if (communityScope) await requireCurrentScope(communityScope, p.id)
      // Never read service-role intelligence for a community outside the actor's organization.
      if (!orgProperties.has(p.id)) throw changed()
      const [current, previous, delivery, docs] = await Promise.all([
        readMarketingFacts(db, { propertyId: p.id, startDate: start, endDate: end }),
        readMarketingFacts(db, { propertyId: p.id, startDate: priorStart, endDate: priorEnd }),
        deliveryRpc('read_delivery_workspace', { p_actor_id: actor.id, p_property_id: p.id, p_input: { start, end } }),
        readDocuments(p.id, ['recommendation'], orgId),
      ])
      const currentRows = reportingRows(current), previousRows = reportingRows(previous)
      // Excluded rows in either period make a comparison unreliable; they are reported, never compared.
      const source: BiSource = {
        version: 'bi-v1', propertyId: p.id, propertyName: p.name,
        filters: { startDate: start, endDate: end, compare: true, channel: null, account: null },
        currentRows, previousRows, previousPeriod: { start: priorStart, end: priorEnd },
      }
      const report = buildBiReport(source)
      const funnel = delivery.funnel as Funnel, prior = delivery.previousFunnel as Funnel
      const score: PropertyScore = {
        id: p.id, name: p.name, outcome: outcomes.get(p.id) ?? 'other', comparisonReason: report.coverage.comparisonReason,
        complete: report.coverage.complete, market: null, days,
        observedDays: new Set(currentRows.map(r => r.date)).size, previousObservedDays: new Set(previousRows.map(r => r.date)).size,
        spend: current.length && current.length === currentRows.length ? report.totals.spend : null, clicks: report.totals.clicks,
        inquiries: funnel.inquiries, tours: funnel.booked, applications: funnel.applications, leases: funnel.leases,
        previous: { spend: report.comparison?.totals?.spend ?? null, clicks: previousRows.reduce((s, r) => s + r.clicks, 0), inquiries: prior.inquiries, tours: prior.booked },
        latest: current.map(r => r.date).sort().at(-1) ?? null,
      }
      return buildCommunityAttentionItems({
        propertyId: p.id, propertyName: p.name, start, end, score, insights: scoreInsights(score),
        incompleteCurrentRows: current.length - currentRows.length,
        incompletePreviousRows: previous.length - previousRows.length,
        coverageComplete: report.coverage.complete, comparisonReason: report.coverage.comparisonReason,
        decisionDocs: docs.filter(d => d.property_id === p.id && d.org_id === orgId), todayUtc,
      })
    }))
    for (const list of group) items.push(...list)
  }

  // Re-verify team access, organization ownership and community scope after every read.
  const orgAfter = await teamOrg(db, actor.id)
  if (!orgAfter || orgAfter !== orgId) throw changed()
  if (properties.length) {
    const visible = await db.from('properties').select('id').eq('org_id', orgAfter).in('id', properties.map(p => p.id))
    if (visible.error || visible.data?.length !== properties.length) throw changed()
  }
  if (communityScope) {
    try { await requireCurrentScope(communityScope, communityScope.property_ids[0]) }
    catch (error) { if (error instanceof BrainError) throw changed(); throw error }
  }

  const { items: sorted, summary } = sortAndSummarizeAttention(items)
  return {
    start, end, generatedAt: new Date().toISOString(), totalCommunities, evaluatedCommunities: properties.length,
    truncated: totalCommunities > ATTENTION_COMMUNITY_LIMIT, summary, items: sorted,
    limitations: [
      'Items are derived from saved decisions, recorded marketing coverage and recorded outcomes only.',
      'Missing records are unknown activity, not zero. Concurrent changes do not establish cause.',
      ...(totalCommunities > ATTENTION_COMMUNITY_LIMIT ? [`Only the first ${ATTENTION_COMMUNITY_LIMIT} of ${totalCommunities} communities were evaluated.`] : []),
    ],
  }
}
export type PortfolioAttention = Awaited<ReturnType<typeof readPortfolioAttention>>
