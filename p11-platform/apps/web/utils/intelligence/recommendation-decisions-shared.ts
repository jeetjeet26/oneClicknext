// Client-safe helpers for team decisions on AI recommendation cards.
// No server-only imports: the console uses the same fingerprint and state rules.
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { z } from 'zod'
import { calendarDate } from '@/utils/delivery/contracts'
import { propertyIdSchema } from '@/utils/property-setup/contracts'
import type { Document } from './contracts'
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
