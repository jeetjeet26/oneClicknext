import { getMarketingChannelLabel, normalizeMarketingChannelId } from './channel-identity'

/**
 * ILS vs. Paid Media unit economics.
 *
 * Pure, deterministic domain engine. Rules:
 * - Unknown spend (`null`) is never treated as $0. If any spend input for a
 *   source is unknown, that source's spend and every unit cost stay `null`.
 * - Unit costs are `null` for unknown spend or a zero denominator; otherwise
 *   rounded to cents. Never `0` for unknown spend, `Infinity`, or `NaN`.
 * - Non-lead profile interactions (direction taps, map/profile views, website
 *   sessions, GA4) are not leads; they are excluded from rows and totals and
 *   reported in `excludedNonLeadSources`.
 * - Invalid financial data (negative or non-finite spend/counts/days) throws
 *   an `IlsComparisonInputError` instead of being clamped or silently dropped.
 * - `verifiedSourceSharePct` is rounded to one decimal place. An outcome is
 *   attributed only when its source is explicitly verified or is a recognized
 *   source key; arbitrary labels ("not set", "n/a", "direct") are unattributed.
 * - Spend is accumulated in integer cents. Monthly ILS packages are prorated
 *   to `periodDays` unless an exact `periodSpend` is supplied.
 * - Coverage days must be integers; non-lead sources never hold the headline.
 */

export type IlsPackageSpendInput = {
  source: string;           // e.g. 'apartments_com', 'zillow', 'zumper', 'realtor_com', 'newhomesource'
  label?: string;
  /** Monthly package cost. Prorated to `periodDays` (30-day month) unless `periodSpend` is given. null = unknown. */
  monthlySpend?: number | null;
  /** Exact spend for the selected period. Takes precedence over `monthlySpend`. null = unknown. */
  periodSpend?: number | null;
};

export type PaidChannelSpendInput = {
  channel: string;          // e.g. 'google_ads', 'meta_ads', 'ga4'
  spend: number | null;
  clicks?: number;
  impressions?: number;
};

export type SourceOutcomeInput = {
  source: string;
  /** Explicit attribution state from the source system. Omitted: inferred from recognized source keys. */
  attributionStatus?: 'verified' | 'unattributed' | 'unknown';
  inquiries: number;
  booked?: number;          // tours / appointments booked
  attended?: number;
  applications?: number;
  leases?: number;
  contracts?: number;
  closings?: number;
};

export type ChannelCoverageExpectation = {
  channel: string;
  expectedDays: number;
  observedDays: number;
  previousObservedDays?: number;
};

export type ChannelUnitEconomicsRow = {
  key: string;
  label: string;
  category: 'paid_media' | 'ils' | 'organic_or_other';
  spend: number | null;
  inquiries: number;
  tours: number;
  outcomes: number;         // leases for rental, closings (or contracts if specified) for for_sale
  costPerInquiry: number | null;
  costPerTour: number | null;
  costPerOutcome: number | null;
};

export type IlsComparisonSummary = {
  outcomeScope: 'rental' | 'for_sale' | 'other';
  outcomeLabel: string;     // 'Leases' | 'Closings' | 'Outcomes'
  rows: ChannelUnitEconomicsRow[];
  totalAttributedOutcomes: number;
  totalUnattributedOutcomes: number;
  totalOutcomes: number;
  /** North Star: share (0..100) of total outcomes with a verified non-unknown source, or null if totalOutcomes === 0 */
  verifiedSourceSharePct: number | null;
  headlineComparisonHeld: boolean;
  holdReason: string | null;
  excludedNonLeadSources: string[];
  /** Length of the selected period used for ILS proration. */
  periodDays: number;
  /** True when at least one ILS package spend was prorated from a monthly cost. */
  ilsSpendProrated: boolean;
};

export class IlsComparisonInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IlsComparisonInputError'
  }
}

const PAID_MEDIA = new Set(['google_ads', 'meta_ads', 'bing_ads', 'tiktok_ads', 'linkedin_ads'])
const ILS = new Set(['apartments_com', 'zillow', 'zumper', 'realtor_com', 'newhomesource'])
const WEBSITE_ANALYTICS = new Set(['ga4', 'google_analytics', 'google_analytics_4', 'googleanalytics'])
const NON_LEAD = new Set([
  'gbp_directions', 'direction_taps', 'directions', 'map_views', 'profile_views', 'gbp_views',
  'website_sessions', ...WEBSITE_ANALYTICS,
])
const UNATTRIBUTED = new Set(['unknown', 'unattributed', '', 'none', 'other', 'direct_untracked', 'direct', 'not_set', '(not_set)', 'n/a', 'na'])
const RECOGNIZED_VERIFIED = [
  'organic', 'organic_search', 'seo', 'referral', 'resident_referral', 'broker_referral', 'realtor_referral',
  'email', 'social', 'organic_social', 'direct_mail', 'signage', 'drive_by', 'walk_in', 'event',
  'gbp', 'google_business_profile', 'yelp', 'craigslist',
  'apartment_list', 'rent_com', 'hotpads', 'trulia', 'redfin', 'homes_com',
]
// Lead capture surfaces ('website', 'luma_chat', 'lumaleasing', 'phone', 'call', 'sms') record where a
// prospect made contact, not which marketing source acquired them. They are deliberately absent: such
// outcomes count as verified only when the caller explicitly supplies attributionStatus: 'verified'.
/** Explicit allowlist of source keys whose outcomes count as attributed when no status is supplied. */
export const KNOWN_VERIFIED_SOURCES: ReadonlySet<string> = new Set([...PAID_MEDIA, ...ILS, ...RECOGNIZED_VERIFIED])
/** Lead capture surfaces: never verified by default or by a matching declared channel/package. */
const CAPTURE_SURFACE_SOURCES: ReadonlySet<string> = new Set(['website', 'luma_chat', 'lumaleasing', 'phone', 'call', 'sms'])
const DEFAULT_PERIOD_DAYS = 30
const CATEGORY_ORDER: Record<ChannelUnitEconomicsRow['category'], number> = { paid_media: 0, ils: 1, organic_or_other: 2 }

/** Canonical source key: trimmed, lowercased, spaces/hyphens → underscores, then channel aliases. */
export function ilsSourceKey(value: string | null | undefined): string {
  const cleaned = (value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  return normalizeMarketingChannelId(cleaned)
}

function amount(value: number, field: string, source: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new IlsComparisonInputError(`${field} for ${source || 'an unnamed source'} must be a finite, non-negative number.`)
  return value
}

function count(value: number | undefined, field: string, source: string): number {
  return value === undefined ? 0 : amount(value, field, source)
}

function safe(value: number, field: string, source: string): number {
  if (!Number.isSafeInteger(value))
    throw new IlsComparisonInputError(`${field} for ${source || 'an unnamed source'} is too large or not a whole number.`)
  return value
}

function cents(value: number, source: string): number {
  return safe(Math.round(amount(value, 'Spend', source) * 100), 'Spend', source)
}

function wholeDays(value: number | undefined, field: string, source: string, min: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min)
    throw new IlsComparisonInputError(`${field} for ${source || 'an unnamed channel'} must be a whole number of at least ${min}.`)
  return value
}

/** Cost per unit in dollars, rounded from exact integer cents. */
function unitCost(spendCents: number | null, denominator: number): number | null {
  if (spendCents === null || !Number.isFinite(denominator) || denominator <= 0) return null
  const cost = Math.round(spendCents / denominator) / 100
  return Number.isFinite(cost) ? cost : null
}

function joinLabels(labels: string[]): string {
  if (labels.length <= 1) return labels.join('')
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`
  return `${labels.slice(0, -1).join(', ')}, and ${labels.at(-1)}`
}

function isAttributed(key: string, status: SourceOutcomeInput['attributionStatus'], declared: ReadonlySet<string>): boolean {
  if (UNATTRIBUTED.has(key)) return false
  if (status === 'verified') return true
  if (status !== undefined) return false
  // A capture surface only says where contact happened; a declared channel or package of the same name
  // must not make it verified. Only an explicit attributionStatus: 'verified' does.
  if (CAPTURE_SURFACE_SOURCES.has(key)) return false
  return KNOWN_VERIFIED_SOURCES.has(key) || declared.has(key)
}

type Accumulator = {
  key: string;
  label?: string;
  declaredIls: boolean;
  declaredPaid: boolean;
  spendInputs: number;
  spendUnknown: boolean;
  spendCents: number;
  inquiries: number;
  tours: number;
  outcomes: number;
}

export function buildIlsComparison(input: {
  outcomeScope: 'rental' | 'for_sale' | 'other';
  ilsPackages: IlsPackageSpendInput[];
  paidChannels: PaidChannelSpendInput[];
  outcomesBySource: SourceOutcomeInput[];
  coverage?: ChannelCoverageExpectation[];
  /** Days in the selected period. Defaults to 30. */
  periodDays?: number;
}): IlsComparisonSummary {
  const { outcomeScope } = input
  const periodDays = input.periodDays === undefined ? DEFAULT_PERIOD_DAYS : input.periodDays
  if (!Number.isInteger(periodDays) || periodDays < 1)
    throw new IlsComparisonInputError('The selected period must be a whole number of at least one day.')
  let ilsSpendProrated = false
  const excluded = new Set<string>()
  const entries = new Map<string, Accumulator>()
  const entry = (key: string) => {
    let found = entries.get(key)
    if (!found) {
      found = { key, declaredIls: false, declaredPaid: false, spendInputs: 0, spendUnknown: false, spendCents: 0, inquiries: 0, tours: 0, outcomes: 0 }
      entries.set(key, found)
    }
    return found
  }
  const addSpendCents = (target: Accumulator, spendCents: number | null, source: string) => {
    target.spendInputs += 1
    if (spendCents === null) target.spendUnknown = true
    else target.spendCents = safe(target.spendCents + spendCents, 'Spend', source)
  }
  const addSpend = (target: Accumulator, spend: number | null, source: string) =>
    addSpendCents(target, spend === null ? null : cents(spend, source), source)

  for (const pkg of input.ilsPackages) {
    const key = ilsSourceKey(pkg.source)
    let spendCents: number | null = null
    let prorated = false
    if (pkg.periodSpend !== undefined) {
      if (pkg.periodSpend !== null) spendCents = cents(pkg.periodSpend, pkg.source)
    } else if (pkg.monthlySpend !== undefined && pkg.monthlySpend !== null) {
      const monthlyCents = cents(pkg.monthlySpend, pkg.source)
      prorated = periodDays !== DEFAULT_PERIOD_DAYS
      spendCents = prorated ? safe(Math.round((monthlyCents * periodDays) / DEFAULT_PERIOD_DAYS), 'Spend', pkg.source) : monthlyCents
    }
    if (NON_LEAD.has(key)) { excluded.add(key); continue }
    const target = entry(key)
    target.declaredIls = true
    if (pkg.label?.trim() && !target.label) target.label = pkg.label.trim()
    if (prorated) ilsSpendProrated = true
    addSpendCents(target, spendCents, pkg.source)
  }

  for (const paid of input.paidChannels) {
    const key = ilsSourceKey(paid.channel)
    if (paid.spend !== null) amount(paid.spend, 'Spend', paid.channel)
    count(paid.clicks, 'Clicks', paid.channel)
    count(paid.impressions, 'Impressions', paid.channel)
    // Website analytics (GA4) is never paid ad spend.
    if (NON_LEAD.has(key)) { excluded.add(key); continue }
    const target = entry(key)
    target.declaredPaid = true
    addSpend(target, paid.spend, paid.channel)
  }

  // Every key supplied as an ILS package or paid channel is a declared, recognized source.
  const declared = new Set([...entries.values()].filter(e => e.declaredIls || e.declaredPaid).map(e => e.key))
  let totalAttributedOutcomes = 0
  let totalUnattributedOutcomes = 0
  for (const row of input.outcomesBySource) {
    const key = ilsSourceKey(row.source)
    const inquiries = amount(row.inquiries, 'Inquiries', row.source)
    const tours = count(row.booked, 'Booked tours', row.source)
    for (const field of ['attended', 'applications', 'contracts'] as const) count(row[field], field, row.source)
    const leases = count(row.leases, 'Leases', row.source)
    const closings = count(row.closings, 'Closings', row.source)
    if (NON_LEAD.has(key)) { excluded.add(key); continue }
    const outcomes = outcomeScope === 'rental' ? leases : outcomeScope === 'for_sale' ? closings : leases + closings
    const target = entry(key)
    target.inquiries = safe(target.inquiries + inquiries, 'Inquiries', row.source)
    target.tours = safe(target.tours + tours, 'Booked tours', row.source)
    target.outcomes = safe(target.outcomes + outcomes, 'Outcomes', row.source)
    if (isAttributed(key, row.attributionStatus, declared)) totalAttributedOutcomes = safe(totalAttributedOutcomes + outcomes, 'Outcomes', row.source)
    else totalUnattributedOutcomes = safe(totalUnattributedOutcomes + outcomes, 'Outcomes', row.source)
  }

  const rows: ChannelUnitEconomicsRow[] = [...entries.values()].map(e => {
    const category: ChannelUnitEconomicsRow['category'] =
      ILS.has(e.key) || e.declaredIls ? 'ils'
        : PAID_MEDIA.has(e.key) || e.declaredPaid ? 'paid_media'
          : 'organic_or_other'
    const spendCents = e.spendInputs === 0 || e.spendUnknown ? null : e.spendCents
    const spend = spendCents === null ? null : spendCents / 100
    return {
      key: e.key,
      label: e.label ?? getMarketingChannelLabel(e.key),
      category,
      spend,
      inquiries: e.inquiries,
      tours: e.tours,
      outcomes: e.outcomes,
      costPerInquiry: unitCost(spendCents, e.inquiries),
      costPerTour: unitCost(spendCents, e.tours),
      costPerOutcome: unitCost(spendCents, e.outcomes),
    }
  }).sort((a, b) =>
    CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]
    || (a.spend === null ? (b.spend === null ? 0 : 1) : b.spend === null ? -1 : b.spend - a.spend)
    || b.inquiries - a.inquiries
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

  const incomplete: string[] = []
  for (const c of input.coverage ?? []) {
    wholeDays(c.expectedDays, 'Expected days', c.channel, 1)
    wholeDays(c.observedDays, 'Observed days', c.channel, 0)
    if (c.previousObservedDays !== undefined) wholeDays(c.previousObservedDays, 'Prior observed days', c.channel, 0)
    // Website analytics and profile interactions are not lead sources and never hold the comparison.
    if (NON_LEAD.has(ilsSourceKey(c.channel))) continue
    const missing = c.observedDays < c.expectedDays
      || (c.previousObservedDays !== undefined && c.previousObservedDays < c.expectedDays)
    const label = getMarketingChannelLabel(ilsSourceKey(c.channel))
    if (missing && !incomplete.includes(label)) incomplete.push(label)
  }
  const held = incomplete.length > 0

  if (totalAttributedOutcomes > Number.MAX_SAFE_INTEGER - totalUnattributedOutcomes)
    throw new IlsComparisonInputError('Total outcomes across all sources is too large or not a whole number.')
  const totalOutcomes = safe(totalAttributedOutcomes + totalUnattributedOutcomes, 'Total outcomes', 'all sources')
  return {
    outcomeScope,
    outcomeLabel: outcomeScope === 'rental' ? 'Leases' : outcomeScope === 'for_sale' ? 'Closings' : 'Outcomes',
    rows,
    totalAttributedOutcomes,
    totalUnattributedOutcomes,
    totalOutcomes,
    verifiedSourceSharePct: totalOutcomes === 0 ? null : Math.round((totalAttributedOutcomes / totalOutcomes) * 1000) / 10,
    headlineComparisonHeld: held,
    holdReason: held
      ? `Comparison held because ${joinLabels(incomplete)} ${incomplete.length === 1 ? 'is' : 'are'} missing days in the selected or prior period.`
      : null,
    excludedNonLeadSources: [...excluded].sort(),
    periodDays,
    ilsSpendProrated,
  }
}
