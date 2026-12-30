// Client-safe helpers for team decisions on AI recommendation cards.
// No server-only imports: the console uses the same fingerprint and state rules.
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { z } from 'zod'
import { calendarDate } from '@/utils/delivery/contracts'
import { propertyIdSchema } from '@/utils/property-setup/contracts'
import type { Document, OutcomeDirection } from './contracts'
import { reportHref, type ReportLink } from '@/utils/analytics/reporting-period'
import type { AIRecommendation } from './recommendation-contracts'

const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
const sha256Hex = (value: string) => bytesToHex(sha256(utf8ToBytes(value)))

/** Stable identity of a recommendation across analyses (category, title and target metric). */
export function recommendationFingerprint(item: Pick<AIRecommendation, 'category' | 'title' | 'targetMetric'>): string {
  return sha256Hex([item.category, item.title, item.targetMetric].map(normalize).join('\0')).slice(0, 24)
}

export function recommendationDecisionKey(fingerprint: string): string {
  return `rec-decision:${fingerprint}`
}

export type DecisionState = 'measured' | 'implemented' | 'approved' | 'rejected' | 'withdrawn' | 'deferred' | 'reject_pending' | 'proposed_work'

/** Single source of truth for the effective state of a saved decision document. */
export function effectiveRecommendationDecisionState(doc: Pick<Document, 'status' | 'payload'>): DecisionState {
  switch (doc.status) {
    case 'measured': return 'measured'
    case 'implemented': return 'implemented'
    case 'approved': return 'approved'
    case 'dismissed': return 'rejected'
    case 'withdrawn': return 'withdrawn'
  }
  const payload = doc.payload && typeof doc.payload === 'object' ? doc.payload as { decision?: { disposition?: unknown } } : {}
  const disposition = payload.decision && typeof payload.decision === 'object' ? payload.decision.disposition : undefined
  if (disposition === 'deferred') return 'deferred'
  if (disposition === 'rejected') return 'reject_pending'
  return 'proposed_work'
}

export const DECISION_STATE_LABELS: Record<DecisionState, string> = {
  proposed_work: 'Proposed work',
  approved: 'Approved work',
  implemented: 'Implemented',
  measured: 'Result measured',
  deferred: 'Deferred',
  reject_pending: 'Rejection not finished',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}

export const OUTCOME_DIRECTION_LABELS: Record<OutcomeDirection, string> = {
  improved: 'Improved',
  flat: 'Flat / no clear change',
  regressed: 'Regressed',
  inconclusive: 'Inconclusive',
}

const utcToday = () => new Date().toISOString().slice(0, 10)
type DecisionDoc = Pick<Document, 'status' | 'payload'>
const payloadOf = (doc: DecisionDoc) => (doc.payload && typeof doc.payload === 'object' ? doc.payload : {}) as {
  decision?: { reviewAfter?: unknown } | null; outcomeDirection?: unknown
}

/** True when a deferred decision has reached its revisit date (UTC calendar). */
export function isDeferredDueForReview(doc: DecisionDoc, todayUtc = utcToday()): boolean {
  if (effectiveRecommendationDecisionState(doc) !== 'deferred') return false
  const reviewAfter = payloadOf(doc).decision?.reviewAfter
  return typeof reviewAfter === 'string' && reviewAfter !== '' && reviewAfter <= todayUtc
}

export type DecisionSummary = {
  total: number; proposedWork: number; approved: number; implemented: number; measured: number
  dueForReview: number; deferred: number; rejected: number; rejectPending: number; withdrawn: number
  outcomes: { improved: number; flat: number; regressed: number; inconclusive: number; unlabelled: number }
}

/** Counts decisions by effective state; outcomes are counted only for measured decisions. */
export function summarizeDecisions(docs: DecisionDoc[], todayUtc = utcToday()): DecisionSummary {
  const summary: DecisionSummary = {
    total: 0, proposedWork: 0, approved: 0, implemented: 0, measured: 0, dueForReview: 0, deferred: 0,
    rejected: 0, rejectPending: 0, withdrawn: 0, outcomes: { improved: 0, flat: 0, regressed: 0, inconclusive: 0, unlabelled: 0 },
  }
  for (const doc of docs) {
    summary.total++
    const state = effectiveRecommendationDecisionState(doc)
    switch (state) {
      case 'proposed_work': summary.proposedWork++; break
      case 'approved': summary.approved++; break
      case 'implemented': summary.implemented++; break
      case 'measured': {
        summary.measured++
        const direction = payloadOf(doc).outcomeDirection
        if (typeof direction === 'string' && direction in OUTCOME_DIRECTION_LABELS) summary.outcomes[direction as OutcomeDirection]++
        else summary.outcomes.unlabelled++
        break
      }
      case 'deferred': summary.deferred++; if (isDeferredDueForReview(doc, todayUtc)) summary.dueForReview++; break
      case 'rejected': summary.rejected++; break
      case 'reject_pending': summary.rejectPending++; break
      case 'withdrawn': summary.withdrawn++; break
    }
  }
  return summary
}

export type RecommendationCategory = 'website' | 'media' | 'content' | 'search' | 'data' | 'operations'
export type ProductHandoff = { label: string; href: string; description: string; canCreateForgeBrief: boolean }

/** Product workspace where approved work of this category is carried out. Navigation only; nothing is executed. */
export function recommendationProductHandoff(
  category: RecommendationCategory, propertyId: string, reportScope?: Omit<ReportLink, 'propertyId'>,
): ProductHandoff {
  const scope = (): ReportLink => {
    if (reportScope) return { ...reportScope, propertyId }
    const end = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
    const start = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
    return { propertyId, start, end }
  }
  const pid = `propertyId=${encodeURIComponent(propertyId)}`
  switch (category) {
    case 'media': return { label: 'Review campaigns', href: reportHref('campaigns', scope()), description: 'Open campaign reporting for this community. Spend and campaign changes still need separate approval.', canCreateForgeBrief: false }
    case 'data': return { label: 'Review data sources', href: reportHref('sources', scope()), description: 'Open source coverage and connections for this community.', canCreateForgeBrief: false }
    case 'website': return { label: 'Open SiteForge', href: `/dashboard/siteforge?${pid}`, description: 'Plan website changes in SiteForge. Publishing requires separate approval.', canCreateForgeBrief: false }
    case 'content': return { label: 'Open ForgeStudio', href: `/dashboard/forgestudio?${pid}&tab=campaigns`, description: 'Plan content in ForgeStudio. Drafts are never published automatically.', canCreateForgeBrief: true }
    case 'search': return { label: 'Open PropertyAudit', href: `/dashboard/propertyaudit?${pid}`, description: 'Review search and answer-engine visibility for this community.', canCreateForgeBrief: false }
    case 'operations': return { label: 'Open MarketVision', href: `/dashboard/marketvision?${pid}`, description: 'Review market context and operating observations for this community.', canCreateForgeBrief: false }
  }
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
const basecampUrl = z.string().max(2000, 'Keep the optional Basecamp link to 2,000 characters or fewer.').refine(value => {
  try {
    const u = new URL(value)
    return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password
  } catch { return false }
}, 'The optional Basecamp link is not a valid URL. Use a full http or https link without a user name or password, or leave it blank.')

export const recordDecisionInputSchema = z.object({
  requestId: uuid,
  propertyId: propertyIdSchema,
  sourceDocumentId: uuid,
  recommendationIndex: z.number().int().min(0).max(7),
  disposition: z.enum(['proposed_work', 'deferred', 'rejected'], { error: 'Choose proposed work, defer or reject.' }),
  reason: z.string({ error: 'Enter a reason of 3 to 1,000 characters.' }).trim()
    .min(3, 'Enter a reason of at least 3 characters.').max(1000, 'Keep the reason to 1,000 characters or fewer.'),
  expectedRevision: z.number().int().min(0),
  owner: z.string({ error: 'Enter an owner of up to 200 characters.' }).trim()
    .min(1, 'Enter an owner, or leave the default owner.').max(200, 'Keep the owner to 200 characters or fewer.').optional(),
  basecampUrl: basecampUrl.or(z.literal('')).optional(),
  reviewAfter: z.string({ error: 'Choose a valid revisit date (YYYY-MM-DD).' })
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a valid revisit date (YYYY-MM-DD).')
    .refine(value => calendarDate.safeParse(value).success, 'Choose a real calendar revisit date.').nullable().optional(),
  replacePlan: z.boolean().optional(),
}).strict()
export type RecordDecisionInput = z.infer<typeof recordDecisionInputSchema>

/** Deterministic RFC 4122-shaped UUID per client request and step, so retries replay exactly. */
export function deriveDecisionRequestUuid(requestId: string, step: 'save' | 'dismiss'): string {
  const h = sha256Hex(`recommendation-decision:${requestId.toLowerCase()}:${step}`)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/** ForgeStudio link to a saved draft brief, scoped to its community. */
export function buildBriefHref(propertyId: string, briefId: string): string {
  return `/dashboard/forgestudio?propertyId=${encodeURIComponent(propertyId)}&tab=campaigns&briefId=${encodeURIComponent(briefId)}`
}

/** Field-specific, user-facing message for an invalid decision request (never implies optional fields are required). */
export function decisionValidationMessage(error: z.ZodError): string {
  const labels: Record<string, string> = {
    basecampUrl: 'Basecamp link (optional)', reviewAfter: 'Revisit date', owner: 'Owner', reason: 'Reason', disposition: 'Decision',
  }
  const messages = error.issues.slice(0, 3).map(issue => {
    const field = String(issue.path[0] ?? '')
    if (issue.code === 'unrecognized_keys') return 'Remove unsupported decision fields.'
    return labels[field] ? `${labels[field]}: ${issue.message}` : 'Refresh the page and retry this decision.'
  })
  return [...new Set(messages)].join(' ')
}

// Pure state machine for decision submissions. A recorded decision whose list refresh fails
// stays recorded: the form remains locked and only the refresh is retried, never the POST.
export type PostActionState = { busy: boolean; refreshPending: boolean; error: string }
export type PostActionEvent =
  | { type: 'submit' } | { type: 'failed'; message: string } | { type: 'recorded' }
  | { type: 'refresh_failed' } | { type: 'retry_refresh' } | { type: 'refreshed' } | { type: 'reset' }
export const REFRESH_FAILED_MESSAGE = 'Decision was recorded, but the list could not refresh. Retry refresh without resubmitting.'
export const idlePostActionState: PostActionState = { busy: false, refreshPending: false, error: '' }
export function postActionState(state: PostActionState, event: PostActionEvent): PostActionState {
  switch (event.type) {
    case 'submit': return state.refreshPending ? state : { busy: true, refreshPending: false, error: '' }
    case 'failed': return { busy: false, refreshPending: false, error: event.message }
    case 'recorded': return { ...state, busy: true }
    case 'refresh_failed': return { busy: false, refreshPending: true, error: REFRESH_FAILED_MESSAGE }
    case 'retry_refresh': return { ...state, busy: true }
    case 'refreshed': return idlePostActionState
    case 'reset': return state.refreshPending ? state : idlePostActionState
  }
}
