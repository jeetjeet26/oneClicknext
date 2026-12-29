import { communityModel, type CommunityTransaction } from '@/utils/community-model'
import { isPropertyType } from '@/utils/property-types'

/**
 * Vertical-aware lifecycle stages layered over the stored `leads.status`
 * values. This module adds labels only: it never introduces a status, and it
 * never blocks a product path when the community purpose is unknown.
 *
 * Per the platform constitution, rental communities track applications and
 * leases and for-sale communities track appointments, contracts and closings.
 * A community whose purpose is unknown or informational gets the neutral
 * pipeline (Inquiry, Follow-Up, Visit, Outcome), never rental labels.
 */

/** Exactly the statuses `leadRecordCommand` accepts and `leads.status` stores. */
export const STORED_LEAD_STATUSES = ['new', 'contacted', 'tour_booked', 'toured', 'leased', 'lost'] as const
export type StoredLeadStatus = typeof STORED_LEAD_STATUSES[number]

export type LifecyclePipelineKind = 'rental' | 'for_sale' | 'neutral'
export type LifecycleStageKey =
  | 'inquiry' | 'tour' | 'application' | 'lease' | 'move_in'
  | 'appointment' | 'reservation' | 'contract' | 'closing'
  | 'follow_up' | 'visit' | 'outcome'

export interface LifecycleStage {
  key: LifecycleStageKey
  label: string
  /** Stored statuses that place a lead in this stage. Empty when no stored status represents it yet. */
  statuses: readonly StoredLeadStatus[]
}

export interface LifecyclePipeline {
  kind: LifecyclePipelineKind
  transaction: LifecyclePipelineKind
  stages: readonly LifecycleStage[]
  closedLostStatus: 'lost'
}

const RENTAL_STAGES: readonly LifecycleStage[] = [
  { key: 'inquiry', label: 'Inquiry', statuses: ['new', 'contacted'] },
  { key: 'tour', label: 'Tour', statuses: ['tour_booked', 'toured'] },
  { key: 'application', label: 'Application', statuses: [] },
  { key: 'lease', label: 'Lease', statuses: ['leased'] },
  { key: 'move_in', label: 'Move-In', statuses: [] },
]

const FOR_SALE_STAGES: readonly LifecycleStage[] = [
  { key: 'inquiry', label: 'Inquiry', statuses: ['new', 'contacted'] },
  { key: 'appointment', label: 'Appointment', statuses: ['tour_booked', 'toured'] },
  { key: 'reservation', label: 'Reservation', statuses: [] },
  { key: 'contract', label: 'Contract', statuses: [] },
  { key: 'closing', label: 'Closing', statuses: [] },
]

/** Unknown or informational purpose: no rental or sale vocabulary. */
const NEUTRAL_STAGES: readonly LifecycleStage[] = [
  { key: 'inquiry', label: 'Inquiry', statuses: ['new'] },
  { key: 'follow_up', label: 'Follow-Up', statuses: ['contacted'] },
  { key: 'visit', label: 'Visit', statuses: ['tour_booked', 'toured'] },
  { key: 'outcome', label: 'Outcome', statuses: ['leased'] },
]

const RENTAL_VERTICALS = new Set(['rental', 'multifamily', 'apartments', 'btr', 'build_to_rent', 'single_family_rental', 'senior', 'student', 'affordable', 'luxury'])
const FOR_SALE_VERTICALS = new Set(['for_sale', 'homebuilder', 'home_builder', 'mpc', 'master_planned', 'master_planned_community', 'condo', 'condos', 'townhome', 'townhomes', 'single_family'])
/** Lease-like transactions that fit the rental pipeline but may want custom labels. */
const LEASE_LIKE: ReadonlySet<CommunityTransaction> = new Set(['commercial_lease', 'care_services', 'destination_booking'])

const normalize = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : ''

function pipelineKind(transaction: unknown): LifecyclePipelineKind {
  const key = normalize(transaction)
  if (key === 'for_sale' || FOR_SALE_VERTICALS.has(key)) return 'for_sale'
  if (key === 'rental' || RENTAL_VERTICALS.has(key) || LEASE_LIKE.has(key as CommunityTransaction)) return 'rental'
  return 'neutral'
}

const STAGES: Record<LifecyclePipelineKind, readonly LifecycleStage[]> = {
  rental: RENTAL_STAGES,
  for_sale: FOR_SALE_STAGES,
  neutral: NEUTRAL_STAGES,
}

/**
 * Rental (Multifamily, BTR, lease-like purposes), for-sale (Homebuilder, MPC)
 * or neutral pipeline. Unknown, informational, missing or unrecognized input
 * uses the neutral pipeline.
 */
export function getLifecyclePipeline(transaction?: CommunityTransaction | string | null): LifecyclePipeline {
  const kind = pipelineKind(transaction)
  return {
    kind,
    transaction: kind,
    stages: STAGES[kind],
    closedLostStatus: 'lost',
  }
}

export function isStoredLeadStatus(status: unknown): status is StoredLeadStatus {
  return typeof status === 'string' && (STORED_LEAD_STATUSES as readonly string[]).includes(status)
}

export function stageForStatus(status: unknown, transaction?: CommunityTransaction | string | null): LifecycleStage | null {
  if (!isStoredLeadStatus(status)) return null
  return getLifecyclePipeline(transaction).stages.find(stage => stage.statuses.includes(status)) ?? null
}

/**
 * Stage label for a stored status. A lease recorded on a for-sale community is
 * shown as a lease on file, never as a sale.
 */
export function formatStageLabel(status: unknown, transaction?: CommunityTransaction | string | null): string {
  if (status === 'lost') return 'Lost'
  const stage = stageForStatus(status, transaction)
  if (stage) return stage.label
  if (status === 'leased') return 'Lease on file'
  return 'Unknown stage'
}

export interface BuildToRentPreset {
  vertical: 'build_to_rent'
  transaction: 'rental'
  offeringNoun: string
  conversion: string
  pipeline: LifecyclePipeline
}

/** Build-to-rent communities are detached or attached homes that rent, so they use the rental pipeline. */
export function buildToRentPreset(): BuildToRentPreset {
  return {
    vertical: 'build_to_rent',
    transaction: 'rental',
    offeringNoun: 'rental homes',
    conversion: 'tour or rental application',
    pipeline: getLifecyclePipeline('rental'),
  }
}

export interface UsableTransactionInput {
  transaction?: unknown
  vertical?: unknown
  property_type?: unknown
  propertyType?: unknown
  settings?: unknown
  operatingModel?: unknown
  operating_model?: unknown
}

export interface UsableTransaction {
  /** `unknown` and `informational` use the neutral pipeline and keep full product access. */
  transaction: 'rental' | 'for_sale' | 'informational' | 'unknown'
  pipeline: LifecyclePipeline
  source: 'explicit' | 'community_model' | 'vertical' | 'property_type' | 'default'
  /** Advisory only. Every product path works with the returned transaction. */
  reviewRecommended: boolean
  reason: string | null
}

function usable(transaction: UsableTransaction['transaction'], source: UsableTransaction['source'], reason: string | null): UsableTransaction {
  return { transaction, pipeline: getLifecyclePipeline(transaction), source, reviewRecommended: reason !== null, reason }
}

const EXPLICIT_UNKNOWN_REASON = 'The community purpose is set to unknown, so neutral stage labels are shown. Confirm whether it rents or sells homes.'

function onboardingTransaction(settings: unknown): unknown {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return undefined
  const onboarding = (settings as Record<string, unknown>).onboarding
  if (!onboarding || typeof onboarding !== 'object' || Array.isArray(onboarding)) return undefined
  return (onboarding as Record<string, unknown>).transaction
}

/**
 * Always returns a usable transaction; `reviewRecommended` flags a guess worth
 * confirming. Precedence: explicit transaction (including an explicit
 * `unknown`), an onboarding `unknown` or `informational`, onboarding or
 * vertical profile, vertical hint, legacy property type, then the
 * neutral `unknown` default.
 */
export function resolveUsableTransaction(input: UsableTransactionInput | CommunityTransaction | string | null | undefined): UsableTransaction {
  const value: UsableTransactionInput = typeof input === 'string' ? { transaction: input } : input && typeof input === 'object' ? input : {}
  const explicit = normalize(value.transaction)
  if (explicit === 'rental' || explicit === 'for_sale' || explicit === 'informational') return usable(explicit, 'explicit', null)
  // An explicitly unknown purpose is a saved choice: never replace it with a property-type guess.
  if (explicit === 'unknown') return usable('unknown', 'explicit', EXPLICIT_UNKNOWN_REASON)
  const leaseLike = (transaction: string, source: UsableTransaction['source']) => usable('rental', source,
    `The ${transaction.replace(/_/g, ' ')} purpose uses the rental stage labels. Review them if this community needs different stage names.`)
  if (LEASE_LIKE.has(explicit as CommunityTransaction)) return leaseLike(explicit, 'explicit')

  // An onboarding answer of unknown or informational is also a saved choice. It outranks
  // the operating model, vertical profile and property type.
  const onboarding = normalize(onboardingTransaction(value.settings))
  if (onboarding === 'informational') return usable('informational', 'community_model', null)
  if (onboarding === 'unknown') return usable('unknown', 'community_model', EXPLICIT_UNKNOWN_REASON)

  const model = communityModel(value)
  const configured = model.source === 'onboarding' || model.source === 'vertical_profile'
  if (configured && (model.transaction === 'rental' || model.transaction === 'for_sale' || model.transaction === 'informational')) {
    return usable(model.transaction, 'community_model', null)
  }
  if (configured && LEASE_LIKE.has(model.transaction)) return leaseLike(model.transaction, 'community_model')

  // A build-to-rent single-family community rents, so a vertical hint outranks the legacy property type.
  for (const vertical of [normalize(value.vertical), explicit]) {
    if (FOR_SALE_VERTICALS.has(vertical)) return usable('for_sale', 'vertical', null)
    if (RENTAL_VERTICALS.has(vertical)) return usable('rental', 'vertical', null)
  }
  if (model.transaction === 'rental' || model.transaction === 'for_sale') return usable(model.transaction, 'property_type', null)

  const propertyType = normalize(value.property_type ?? value.propertyType)
  if (propertyType === 'mixed_use' || (propertyType && !isPropertyType(propertyType))) {
    return usable('unknown', 'default', 'This community has a mixed or unrecognized property type, so neutral stage labels are shown. Confirm whether it rents or sells homes.')
  }
  return usable('unknown', 'default', 'The community purpose is not set, so neutral stage labels are shown. Confirm whether it rents or sells homes.')
}
