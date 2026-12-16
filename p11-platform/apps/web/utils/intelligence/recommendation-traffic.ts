import 'server-only'
import { createServiceClient } from '@/utils/supabase/admin'
import { analyzeTraffic, sameTrafficSource, trafficSchema, type Traffic } from '@/utils/analytics/traffic-analysis'
import type { BiReport } from '@/utils/analytics/report-data'
import type { ReportSegment } from '@/utils/analytics/report-segment'
import type { PropertyScore } from './analysis'

type Snapshot =
  | { status: 'unavailable' | 'unlinked' | 'account_mismatch'; traffic: null }
  | { status: 'pending' | 'paused' | 'empty' | 'partial' | 'ready'; traffic: Traffic }

// This optional read runs only after the community permission check. A failed
// Analytics import/read must never masquerade as a zero or block ad analysis.
export async function readRecommendationTraffic(
  propertyId: string, start: string, end: string, days: number, segment?: ReportSegment,
): Promise<Snapshot> {
  try {
    const result = await createServiceClient().rpc('read_ga4_traffic', { p_property_id: propertyId, p_start: start, p_end: end })
    if (result.error) return { status: 'unavailable', traffic: null }
    if (result.data === null) return { status: 'unlinked', traffic: null }
    const parsed = trafficSchema.safeParse(result.data)
    if (!parsed.success) return { status: 'unavailable', traffic: null }
    const value = parsed.data
    if (segment?.channel === 'ga4' && segment.account !== undefined && segment.account !== value.accountId) {
      return { status: 'account_mismatch', traffic: null }
    }
    if (!/^[1-9][0-9]{0,19}(:[a-f0-9]{32})?$/.test(value.accountId) ||
      value.days > days || Boolean(value.days) !== Boolean(value.channels.length) ||
      (value.accountId.includes(':') !== Boolean(value.scope)) || (value.days && (!value.timeZone || !value.lastSyncedAt))) {
      return { status: 'unavailable', traffic: null }
    }
    const lastSyncedAt = value.lastSyncedAt ? new Date(value.lastSyncedAt).toISOString() : null
    const status = !value.active ? 'paused' : !lastSyncedAt ? 'pending' : !value.days ? 'empty' :
      value.days < days ? 'partial' : 'ready'
    return { status, traffic: { ...value, lastSyncedAt } }
  } catch {
    // Do not pass provider error text or response bodies to the model.
    return { status: 'unavailable', traffic: null }
  }
}

type AddEvidence = (id: string, label: string, data: unknown, reference?: string, at?: string) => void

export function addTrafficEvidence(add: AddEvidence, selected: Snapshot, baseline: Snapshot, options: {
  start: string; end: string; priorStart: string; priorEnd: string; days: number
  segment?: ReportSegment; report: BiReport; adsComparable: boolean; validAds: boolean; score: PropertyScore
}) {
  const { start, end, priorStart, priorEnd, days, segment, report, adsComparable, validAds, score } = options
  const current = selected.traffic
  const prior = baseline.traffic
  // The two reads may straddle a relink, scope change, or scheduled refresh.
  const sameSource = current && prior && sameTrafficSource(current, prior)
  const previous = sameSource && baseline.status === 'ready' && selected.status === 'ready' ? prior : null
  const analysis = current?.days ? analyzeTraffic(current, previous, start, end) : null
  const comparisonAllowed = Boolean(previous && analysis?.comparable && analysis.totals.delta)
  const currentUsable = selected.status === 'ready' && Boolean(analysis?.currentUsable)
  const identity = {
    start, end, accountId: current?.accountId ?? null, scope: current?.scope ?? null,
    timeZone: current?.timeZone ?? null, lastSyncedAt: current?.lastSyncedAt ?? null,
  }
  const reference = ['ga4', current?.accountId ?? selected.status, start, end].join(':')
  const at = current?.lastSyncedAt ?? undefined
  const planner = current?.scope?.host === 'www.ifloorplanner.com'
  const label = !current?.scope ? 'GA4 website traffic' : planner ? 'GA4 planner landing sessions' : 'GA4 community landing pages'
  add('ga4:coverage', label + ' · source and date coverage', {
    ...identity, status: selected.status, name: current?.name ?? null, days: current?.days ?? null, requestedDays: days,
    priorStart, priorEnd, priorDays: sameSource ? prior.days : null, currentUsable, comparisonAllowed,
    priorStatus: !current ? null : prior && !sameSource ? 'source_changed' : baseline.status,
    selection: !current ? null : current.scope ? 'Only sessions starting under the listed path prefixes on the specified host. Other visits are outside this sample.'
      : 'All recorded channel groups for the linked Analytics property. Ad account filters do not narrow this selection.',
    limitations: analysis?.limitations ?? [],
  }, reference, at)
  if (!current || !analysis) return

  const { totals, channels, paid, organic, contrast, signals } = analysis
  add('ga4:traffic', label + ' · engagement and key events', {
    ...identity, status: selected.status, current: totals,
    previous: comparisonAllowed && previous ? analyzeTraffic(previous, null, priorStart, priorEnd).totals : null,
    comparisonAllowed, priorStart, priorEnd,
    definitions: 'Sessions can repeat. Key events can repeat within sessions and overlap ad conversions. Events per 100 sessions measures frequency, not the share of visitors converting.',
  }, reference, at)
  add('ga4:channels', label + ' · acquisition mix and engagement by channel group', {
    ...identity, status: selected.status, channels, paid, organic,
    paidMinusOrganic: currentUsable ? contrast : null, signals: currentUsable ? signals : [],
    definitions: 'GA4 default session channel groups can span multiple ad platforms, accounts and campaigns. These groups do not identify which campaign or platform brought a session.',
  }, reference, at)

  // Co-observations only. There is no click/session join or common cohort.
  if (!currentUsable || !validAds || !report.coverage.complete ||
    report.coverage.unknownAccountRecords || segment?.channel === 'ga4' || report.channels.some(c => c.channel === 'ga4')) return
  const changes = adsComparable && comparisonAllowed ? report.comparison?.changes : null
  add('ga4:paired', label + ' alongside selected ad performance', {
    ...identity, adSegment: segment ?? null, ads: report.totals,
    site: { sessions: totals.sessions, engagementRatePct: totals.engagementRatePct, keyEventsPer100Sessions: totals.keyEventsPer100Sessions },
    communityRecords: { outcome: score.outcome, inquiries: score.inquiries, bookings: score.tours },
    changes: changes && totals.delta ? {
      priorStart, priorEnd, cpcPct: changes.cpc, clicksPct: changes.clicks, providerConversionsPct: changes.conversions,
      engagementRatePp: totals.delta.engagementRatePp, keyEventsPer100Sessions: totals.delta.keyEventsPer100Sessions,
    } : null,
    limitations: 'Same date labels in source calendars only. Website activity and recorded community outcomes are independent of the ad filter. Inquiries and bookings can be incomplete. No evidence here links clicks, sessions, events or outcomes to one another.',
  }, reference, at)
}
