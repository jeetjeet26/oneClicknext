/**
 * Non-destructive inventory freshness policy.
 *
 * Freshness only changes how a published price, availability or special is
 * disclosed. It never removes, nulls or rewrites the stored figure.
 */

export type FreshnessTier = 'fresh' | 'aging' | 'stale' | 'expired'

export type FreshnessDateInput = string | number | Date | null | undefined

export interface InventoryFreshnessInput {
  sourceUpdatedAt?: FreshnessDateInput
  expiresAt?: FreshnessDateInput
  now?: FreshnessDateInput
  /** IANA time zone used for spoken and written date labels. Defaults to UTC. */
  timeZone?: string
}

export interface InventoryFreshness {
  tier: FreshnessTier
  asOfIso: string | null
  asOfLabel: string | null
  expiresAtIso: string | null
  isExpiredSpecial: boolean
  chatRule: string
  voiceRule: string
  /**
   * Offer-specific disclosure kept separate from the pricing tier, so an ended
   * special never downgrades current pricing and a fresh special never
   * certifies stale pricing.
   */
  offerRule?: string | null
}

export const FRESH_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const AGING_MAX_AGE_MS = 7 * FRESH_MAX_AGE_MS

/**
 * Accepted string inputs are ISO 8601 only, parsed deterministically in UTC:
 *
 * - `YYYY-MM-DD` (date only) is a calendar date, not an instant. A source update
 *   date means 00:00:00.000Z on that day; an expiry date means the offer runs
 *   through that day, so it expires at 23:59:59.999Z. Its label is the literal
 *   calendar date in every time zone.
 * - `YYYY-MM-DD[T ]HH:mm[:ss[.fraction]]` with `Z`, `±HH`, `±HHMM` or `±HH:MM`.
 *   A date-time without an offset is read as UTC, never as server-local time.
 *
 * Every field is range-checked before use: `2026-02-30` or `T24:00` is rejected
 * (treated as missing) instead of being rolled over by `Date`.
 */
const ISO_DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/i
const DAY_MS = 24 * 60 * 60 * 1000

type ParsedDate = { date: Date; dateOnly: boolean }

function isCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  probe.setUTCFullYear(year)
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day
}

function parseIsoString(raw: string, role: 'instant' | 'expiry'): ParsedDate | null {
  const value = raw.trim()
  const dateOnly = ISO_DATE_ONLY.exec(value)
  if (dateOnly) {
    const [year, month, day] = dateOnly.slice(1, 4).map(Number)
    if (!isCalendarDate(year, month, day)) return null
    const start = Date.UTC(year, month - 1, day)
    return { date: new Date(role === 'expiry' ? start + DAY_MS - 1 : start), dateOnly: true }
  }
  const dateTime = ISO_DATE_TIME.exec(value)
  if (!dateTime) return null
  const [, y, mo, d, h, mi, sec = '00', fraction = '', zone = 'Z'] = dateTime
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, sec].map(Number)
  if (!isCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) return null
  let offsetMinutes = 0
  if (zone.toUpperCase() !== 'Z') {
    const digits = zone.slice(1).replace(':', '')
    const offsetHours = Number(digits.slice(0, 2))
    const offsetMins = digits.length > 2 ? Number(digits.slice(2, 4)) : 0
    if (offsetHours > 23 || offsetMins > 59) return null
    offsetMinutes = (zone[0] === '-' ? -1 : 1) * (offsetHours * 60 + offsetMins)
  }
  const millis = fraction ? Math.floor(Number(`0${fraction}`) * 1000) : 0
  const utc = Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMinutes * 60_000
  return Number.isFinite(utc) ? { date: new Date(utc), dateOnly: false } : null
}

function parseDate(value: FreshnessDateInput, role: 'instant' | 'expiry' = 'instant'): ParsedDate | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'string') return parseIsoString(value, role)
  const date = value instanceof Date ? new Date(value.getTime()) : typeof value === 'number' ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) ? { date, dateOnly: false } : null
}

function dateLabel(date: Date, timeZone: string | undefined): string {
  const options: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', year: 'numeric' }
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: timeZone || 'UTC' }).format(date)
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(date)
  }
}

/** A date-only value names its calendar day directly; an instant is labeled in `timeZone`. */
function labelOf(parsed: ParsedDate, timeZone: string | undefined): string {
  return dateLabel(parsed.date, parsed.dateOnly ? 'UTC' : timeZone)
}

function rules(tier: FreshnessTier, asOfLabel: string | null, expiresLabel: string | null, isToday: boolean) {
  switch (tier) {
    case 'expired':
      return {
        chatRule: `This special or offer ended${expiresLabel ? ` on ${expiresLabel}` : ''}. Never present it as current. If asked, say the published offer has ended and the team can confirm current specials.`,
        voiceRule: 'Do not mention the ended special as available. If asked, say it has ended and offer a warm handoff to the team for current specials.',
      }
    case 'fresh':
      return {
        chatRule: 'Published pricing and availability are current. State them normally.',
        // "Today" only when the update shares the current calendar day in the
        // caller's time zone; a 23-hour-old update can be yesterday's figure.
        voiceRule: isToday || !asOfLabel
          ? 'State the published figure normally and add "as of today".'
          : `State the published figure normally and add "as of ${asOfLabel}".`,
      }
    case 'aging':
      return {
        chatRule: `State published pricing and availability with an inline "as of ${asOfLabel}" disclosure.`,
        voiceRule: `Say the date out loud ("as of ${asOfLabel}") and offer to text the live availability link.`,
      }
    case 'stale':
      return {
        chatRule: asOfLabel
          ? `Never volunteer a price or availability figure. If asked directly, say it was last published as of ${asOfLabel}, that the team needs to confirm the current figure, and offer a handoff.`
          : 'Never volunteer a price or availability figure. The published figure has no reliable date. If asked directly, say you cannot confirm the current figure and offer a handoff to the team.',
        voiceRule: 'Do not say a specific price or availability figure. Say the team can confirm current details and offer a warm handoff.',
      }
  }
}

/** Calendar label for a strict ISO date, or null when it is missing or invalid. Pure: never reads the clock. */
export function freshnessDateLabel(value: FreshnessDateInput, role: 'instant' | 'expiry' = 'instant', timeZone?: string): string | null {
  const parsed = parseDate(value, role)
  return parsed ? labelOf(parsed, timeZone) : null
}

/**
 * Conservative result for inventory whose reference time cannot be trusted.
 * Deterministic: it never reads the wall clock.
 */
export function undatedStaleFreshness(): InventoryFreshness {
  return { tier: 'stale', asOfIso: null, asOfLabel: null, expiresAtIso: null, isExpiredSpecial: false, ...rules('stale', null, null, false), offerRule: null }
}

/** Classify published inventory into fresh, aging, stale or expired without changing it. */
export function evaluateInventoryFreshness({ sourceUpdatedAt, expiresAt, now, timeZone }: InventoryFreshnessInput = {}): InventoryFreshness {
  const current = parseDate(now)?.date ?? new Date()
  const updated = parseDate(sourceUpdatedAt)
  const expires = parseDate(expiresAt, 'expiry')
  // A future source timestamp cannot be trusted as an as-of date.
  const trustedUpdated = updated && updated.date.getTime() <= current.getTime() ? updated : null
  const asOfIso = trustedUpdated ? trustedUpdated.date.toISOString() : null
  const asOfLabel = trustedUpdated ? labelOf(trustedUpdated, timeZone) : null
  const expiresAtIso = expires ? expires.date.toISOString() : null
  const isExpiredSpecial = !!expires && expires.date.getTime() <= current.getTime()
  const isToday = !!asOfLabel && asOfLabel === dateLabel(current, timeZone)

  let tier: FreshnessTier
  if (isExpiredSpecial) tier = 'expired'
  else if (!trustedUpdated) tier = 'stale'
  else {
    const age = current.getTime() - trustedUpdated.date.getTime()
    tier = age <= FRESH_MAX_AGE_MS ? 'fresh' : age <= AGING_MAX_AGE_MS ? 'aging' : 'stale'
  }

  return {
    tier,
    asOfIso,
    asOfLabel,
    expiresAtIso,
    isExpiredSpecial,
    ...rules(tier, asOfLabel, expires ? labelOf(expires, timeZone) : null, isToday),
  }
}

export const FRESHNESS_POLICY_LINES = [
  'Fresh (updated within 24 hours): state published pricing and availability normally.',
  'Aging (updated more than 24 hours and up to 7 days ago): state the figure with an inline "as of [date]" disclosure.',
  'Stale (older than 7 days, or the update date is missing or unreliable): never volunteer the figure. If asked directly, say it was last published as of [date] when a date exists, that the team must confirm the current figure, and offer a handoff.',
  'Expired (a special or offer whose end date has passed): never present it as current. If asked, say it has ended and the team can confirm current specials.',
  'These rules change only how you disclose published facts. Never claim a published price, home or special does not exist because it is older.',
] as const

/**
 * Prompt guidance for the four freshness tiers. Pass an evaluation to add the
 * rule for the current inventory snapshot.
 */
export function formatFreshnessPromptGuidance(
  evaluation?: InventoryFreshness | null,
  { channel = 'chat' }: { channel?: 'chat' | 'voice' } = {},
): string {
  const lines: string[] = [...FRESHNESS_POLICY_LINES]
  if (evaluation) {
    const rule = channel === 'voice' ? evaluation.voiceRule : evaluation.chatRule
    const asOf = evaluation.asOfLabel ? ` (as of ${evaluation.asOfLabel})` : ''
    lines.push(`Current inventory snapshot is ${evaluation.tier}${asOf}: ${rule}`)
    if (evaluation.offerRule) lines.push(`Published specials: ${evaluation.offerRule}`)
  }
  return lines.map(line => `- ${line}`).join('\n')
}
