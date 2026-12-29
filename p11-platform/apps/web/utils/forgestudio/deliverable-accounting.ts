// Contracted deliverables vs. variants vs. placements vs. revisions.
// A deliverable is what the contract counts; variants are localized/channel
// renditions; placements are where those variants run; revisions never add work.

export type DeliveredBy = 'p11' | 'other_agency' | 'client'
export type CountingRule = 'per_concept' | 'per_localized_variant'

export interface DeliverablePackageInput {
  id?: string
  deliveredBy?: DeliveredBy | null
  countingRule?: CountingRule | null
  deliverableCountOverride?: number | null
  /** Localized or channel variants produced for this concept. */
  variantsCount: number
  /** Total placements (e.g. one per location/destination). */
  placementsCount: number
  livePlacements: number
  attentionPlacements: number
  revisionsCount?: number
}

export interface DeliverablePackageAccounting {
  id?: string
  deliveredBy: DeliveredBy
  countingRule: CountingRule
  deliverables: number
  variants: number
  placements: number
  livePlacements: number
  attentionPlacements: number
  revisions: number
  countsTowardP11: boolean
}

export interface DeliverablePortfolioAccounting {
  packages: DeliverablePackageAccounting[]
  p11Deliverables: number
  otherAgencyDeliverables: number
  totalVariants: number
  totalPlacements: number
  livePlacements: number
  attentionPlacements: number
  revisions: number
  summaryLabel: string
}

const DELIVERED_BY: readonly DeliveredBy[] = ['p11', 'other_agency', 'client']
const COUNTING_RULES: readonly CountingRule[] = ['per_concept', 'per_localized_variant']

function count(value: number | null | undefined, field: string): number {
  if (value === null || value === undefined) return 0
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${field} must be a non-negative safe integer`)
  return value
}

/** Adds non-negative safe integers, refusing totals that would lose precision. */
export function safeAdd(total: number, value: number, field: string): number {
  const sum = total + value
  if (!Number.isSafeInteger(sum)) throw new RangeError(`${field} exceeds the maximum safe integer`)
  return sum
}

export function accountPackage(input: DeliverablePackageInput): DeliverablePackageAccounting {
  const deliveredBy = input.deliveredBy ?? 'p11'
  const countingRule = input.countingRule ?? 'per_concept'
  if (!DELIVERED_BY.includes(deliveredBy)) throw new RangeError('deliveredBy is not supported')
  if (!COUNTING_RULES.includes(countingRule)) throw new RangeError('countingRule is not supported')
  const variants = count(input.variantsCount, 'variantsCount')
  const placements = count(input.placementsCount, 'placementsCount')
  const livePlacements = count(input.livePlacements, 'livePlacements')
  const attentionPlacements = count(input.attentionPlacements, 'attentionPlacements')
  const revisions = count(input.revisionsCount, 'revisionsCount')
  if (safeAdd(livePlacements, attentionPlacements, 'livePlacements + attentionPlacements') > placements) {
    throw new RangeError('Live and attention placements cannot exceed total placements')
  }
  const override = input.deliverableCountOverride
  const deliverables =
    override !== null && override !== undefined
      ? count(override, 'deliverableCountOverride')
      : countingRule === 'per_localized_variant'
        ? variants
        : 1
  return {
    id: input.id,
    deliveredBy,
    countingRule,
    deliverables,
    variants,
    placements,
    livePlacements,
    attentionPlacements,
    revisions,
    countsTowardP11: deliveredBy === 'p11',
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function summarizeDeliverables(
  totals: Pick<DeliverablePortfolioAccounting, 'p11Deliverables' | 'totalPlacements' | 'livePlacements' | 'attentionPlacements'>,
): string {
  const parts = [
    plural(totals.p11Deliverables, 'deliverable', 'deliverables'),
    plural(totals.totalPlacements, 'placement', 'placements'),
    `${totals.livePlacements} live`,
  ]
  if (totals.attentionPlacements > 0) {
    parts.push(`${totals.attentionPlacements} ${totals.attentionPlacements === 1 ? 'needs' : 'need'} attention`)
  }
  return parts.join(' · ')
}

export function accountDeliverables(inputs: readonly DeliverablePackageInput[]): DeliverablePortfolioAccounting {
  const packages = inputs.map(accountPackage)
  const totals = {
    p11Deliverables: 0,
    otherAgencyDeliverables: 0,
    totalVariants: 0,
    totalPlacements: 0,
    livePlacements: 0,
    attentionPlacements: 0,
    revisions: 0,
  }
  for (const pkg of packages) {
    if (!pkg.countsTowardP11) {
      totals.otherAgencyDeliverables = safeAdd(totals.otherAgencyDeliverables, pkg.deliverables, 'otherAgencyDeliverables')
      continue
    }
    totals.p11Deliverables = safeAdd(totals.p11Deliverables, pkg.deliverables, 'p11Deliverables')
    totals.totalVariants = safeAdd(totals.totalVariants, pkg.variants, 'totalVariants')
    totals.totalPlacements = safeAdd(totals.totalPlacements, pkg.placements, 'totalPlacements')
    totals.livePlacements = safeAdd(totals.livePlacements, pkg.livePlacements, 'livePlacements')
    totals.attentionPlacements = safeAdd(totals.attentionPlacements, pkg.attentionPlacements, 'attentionPlacements')
    totals.revisions = safeAdd(totals.revisions, pkg.revisions, 'revisions')
  }
  return { packages, ...totals, summaryLabel: summarizeDeliverables(totals) }
}
