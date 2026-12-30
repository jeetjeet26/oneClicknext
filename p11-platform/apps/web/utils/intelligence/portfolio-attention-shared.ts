// Client-safe, pure triage rules for the portfolio attention queue.
// Inputs are structured fields only: no decision notes, owners, links or personal data.
import type { Document } from './contracts'
import { scoreInsights, type PropertyScore } from './analysis'
import { effectiveRecommendationDecisionState, isDeferredDueForReview } from './recommendation-decisions-shared'

export type AttentionCategory = 'due_deferred' | 'pending_decision' | 'coverage_gap' | 'performance_divergence'
export type AttentionPriority = 'high' | 'medium' | 'low'
export type AttentionItem = {
  id: string
  propertyId: string
  propertyName: string
  category: AttentionCategory
  priority: AttentionPriority
  title: string
  detail: string
  href: string
  actionLabel: string
}
export type AttentionSummary = {
  totalItems: number; highCount: number; mediumCount: number; lowCount: number
  dueDeferredCount: number; pendingDecisionCount: number; coverageGapCount: number; divergenceCount: number
}
type Insight = { title: string; observation: string; confidence: 'low' | 'medium'; targetMetric: string }

const COVERAGE_INSIGHT = 'Reporting coverage is incomplete'
const titleOf = (payload: unknown) => {
  const title = payload && typeof payload === 'object' ? (payload as { title?: unknown }).title : undefined
  return typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : 'Recommendation decision'
}
const releaseOf = (payload: unknown) => payload && typeof payload === 'object' ? (payload as { releaseEvent?: unknown }).releaseEvent : null
const reviewAfterOf = (payload: unknown) => {
  const decision = payload && typeof payload === 'object' ? (payload as { decision?: { reviewAfter?: unknown } }).decision : undefined
  return typeof decision?.reviewAfter === 'string' ? decision.reviewAfter : null
}

/** Revisit wording: due today versus already past. */
export function dueDetail(reviewAfter: string | null, todayUtc: string): string {
  if (!reviewAfter) return 'Revisit date has passed.'
  return reviewAfter === todayUtc ? 'Revisit date is today.' : `Revisit date passed on ${reviewAfter}.`
}

export type AttentionCoverageInput = {
  /** Every connected account has records on every requested date (account-level coverage). */
  coverageComplete: boolean
  /** Why a previous-period comparison is unavailable, if it is. */
  comparisonReason: string | null
  /** Rows excluded from reporting because they could not be used, per period. */
  incompleteCurrentRows: number
  incompletePreviousRows: number
}

export function buildCommunityAttentionItems(input: {
  propertyId: string; propertyName: string; start: string; end: string; score: PropertyScore
  insights?: Insight[]
  decisionDocs: Array<Pick<Document, 'id' | 'key' | 'kind' | 'property_id' | 'status' | 'payload'>>; todayUtc?: string
} & AttentionCoverageInput): AttentionItem[] {
  const { propertyId, propertyName, start, end, score } = input
  const today = input.todayUtc ?? new Date().toISOString().slice(0, 10)
  const pid = encodeURIComponent(propertyId)
  const decisionsHref = `/dashboard/intelligence?propertyId=${pid}&section=decisions#recorded-decisions`
  const range = `&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
  const items: AttentionItem[] = []
  const add = (item: Omit<AttentionItem, 'propertyId' | 'propertyName'>) => items.push({ ...item, propertyId, propertyName })

  for (const doc of input.decisionDocs) {
    if (doc.property_id !== propertyId || doc.kind !== 'recommendation' || !doc.key.startsWith('rec-decision:')) continue
    const state = effectiveRecommendationDecisionState(doc)
    const title = titleOf(doc.payload)
    if (state === 'deferred' && isDeferredDueForReview(doc, today))
      add({ id: `due:${doc.id}`, category: 'due_deferred', priority: 'high', title: `Deferred recommendation due for review: ${title}`,
        detail: dueDetail(reviewAfterOf(doc.payload), today), href: decisionsHref, actionLabel: 'Review decision' })
    else if (state === 'reject_pending')
      add({ id: `pending:${doc.id}`, category: 'pending_decision', priority: 'high', title: `Rejection not finished: ${title}`,
        detail: 'A rejection was started but not completed.', href: decisionsHref, actionLabel: 'Complete decision' })
    else if (state === 'approved' && !releaseOf(doc.payload))
      add({ id: `pending:${doc.id}`, category: 'pending_decision', priority: 'medium', title: `Approved work has no confirmed product action: ${title}`,
        detail: 'Attach a confirmed product action before recording implementation.', href: decisionsHref, actionLabel: 'Open decision' })
    else if (state === 'implemented')
      add({ id: `pending:${doc.id}`, category: 'pending_decision', priority: 'medium', title: `Implemented work awaiting measurement: ${title}`,
        detail: 'Record the measured result once a confirmed measurement is available.', href: decisionsHref, actionLabel: 'Record result' })
  }

  const sourcesHref = `/dashboard/intelligence?propertyId=${pid}&section=sources${range}`
  const excludedCurrent = Math.max(0, input.incompleteCurrentRows), excludedPrevious = Math.max(0, input.incompletePreviousRows)
  const unusable = excludedCurrent > 0 || excludedPrevious > 0
  const absent = score.observedDays === 0 && excludedCurrent === 0
  const partialDays = score.observedDays > 0 && score.observedDays < score.days
  const accountGap = !input.coverageComplete && score.observedDays >= score.days
  const partial = !input.coverageComplete || score.observedDays < score.days || Boolean(input.comparisonReason)
  const records = (count: number) => `${count} record${count === 1 ? '' : 's'}`
  if (absent)
    add({ id: `coverage:${propertyId}`, category: 'coverage_gap', priority: 'high', title: 'No marketing records for this period',
      detail: `No marketing records cover the ${score.days} requested days. Missing records are unknown activity, not zero.`, href: sourcesHref, actionLabel: 'Check sources' })
  else if (unusable || partial)
    add({ id: `coverage:${propertyId}`, category: 'coverage_gap', priority: score.observedDays === 0 ? 'high' : 'medium',
      title: score.observedDays === 0 ? 'Marketing records could not be used' : unusable && !partialDays && !accountGap ? 'Marketing records need review' : 'Marketing coverage is incomplete',
      detail: [
        partialDays ? `Records cover ${score.observedDays} of ${score.days} days.` : '',
        accountGap ? 'Some connected accounts lack records on every requested date.' : '',
        excludedCurrent > 0 ? `${records(excludedCurrent)} in this period were excluded and need review.` : '',
        excludedPrevious > 0 ? `${records(excludedPrevious)} in the previous period were excluded and need review.` : '',
        input.comparisonReason ? `Comparison unavailable: ${input.comparisonReason.slice(0, 200)}` : '',
      ].filter(Boolean).join(' ') || 'Marketing coverage is incomplete for this period.',
      href: sourcesHref, actionLabel: 'Check sources' })

  // Divergence needs complete, comparable coverage in both periods; otherwise the gap itself is the finding.
  if (unusable || partial) return items
  const insightsHref = `/dashboard/intelligence?propertyId=${pid}&section=insights${range}`
  const insights = input.insights ?? scoreInsights(score)
  insights.filter(i => i.title !== COVERAGE_INSIGHT && i.title !== 'Marketing measures need review').forEach((insight, index) =>
    add({ id: `divergence:${propertyId}:${index}`, category: 'performance_divergence', priority: insight.confidence === 'medium' ? 'high' : 'medium',
      title: insight.title.slice(0, 200), detail: insight.observation.slice(0, 500), href: insightsHref, actionLabel: 'Review insight' }))
  return items
}

const rank: Record<AttentionPriority, number> = { high: 0, medium: 1, low: 2 }
export function sortAndSummarizeAttention(items: AttentionItem[]): { items: AttentionItem[]; summary: AttentionSummary } {
  const sorted = [...items].sort((a, b) => rank[a.priority] - rank[b.priority] ||
    a.propertyName.localeCompare(b.propertyName) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  const count = (f: (i: AttentionItem) => boolean) => sorted.filter(f).length
  return { items: sorted, summary: {
    totalItems: sorted.length, highCount: count(i => i.priority === 'high'), mediumCount: count(i => i.priority === 'medium'),
    lowCount: count(i => i.priority === 'low'), dueDeferredCount: count(i => i.category === 'due_deferred'),
    pendingDecisionCount: count(i => i.category === 'pending_decision'), coverageGapCount: count(i => i.category === 'coverage_gap'),
    divergenceCount: count(i => i.category === 'performance_divergence'),
  } }
}
