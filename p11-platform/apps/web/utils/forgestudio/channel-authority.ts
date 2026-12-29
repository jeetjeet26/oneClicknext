import { z } from 'zod'

// Split agency authority. Publishing is default-on: a community without an
// active authority record for a channel/action keeps full P11 publishing.
export const CHANNEL_AUTHORITY_CHANNELS = [
  'instagram',
  'facebook',
  'linkedin',
  'tiktok',
  'x',
  'google_business_profile',
] as const
export const CHANNEL_AUTHORITY_ACTIONS = ['publish', 'profile_edit', 'review_reply'] as const
export const AUTHORITY_HOLDERS = ['p11', 'other_agency', 'client', 'shared'] as const
export const P11_CAPABILITIES = ['publish', 'suggest_only', 'view_only'] as const

export type ChannelAuthorityChannel = (typeof CHANNEL_AUTHORITY_CHANNELS)[number]
export type ChannelAuthorityAction = (typeof CHANNEL_AUTHORITY_ACTIONS)[number]
export type AuthorityHolder = (typeof AUTHORITY_HOLDERS)[number]
export type P11Capability = (typeof P11_CAPABILITIES)[number]

const uuid = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i)
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`)
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
  }, 'Use a valid calendar date (YYYY-MM-DD).')

export function normalizeAuthorityChannel(channel: string): string {
  const value = channel.trim().toLowerCase()
  return value === 'twitter' ? 'x' : value
}

export const channelSchema = z.preprocess(
  (value) => (typeof value === 'string' ? normalizeAuthorityChannel(value) : value),
  z.enum(CHANNEL_AUTHORITY_CHANNELS),
)
export const actionSchema = z.enum(CHANNEL_AUTHORITY_ACTIONS)
export const authorityHolderSchema = z.enum(AUTHORITY_HOLDERS)
export const p11CapabilitySchema = z.enum(P11_CAPABILITIES)

export const channelAuthorityInputSchema = z
  .object({
    propertyId: uuid,
    channel: channelSchema,
    action: actionSchema,
    authorityHolder: authorityHolderSchema,
    p11Capability: p11CapabilitySchema,
    effectiveStart: isoDate,
    effectiveEnd: isoDate.nullish(),
    notes: z.string().trim().max(1000).nullish(),
  })
  .strict()
  .refine((value) => !value.effectiveEnd || value.effectiveEnd >= value.effectiveStart, {
    message: 'The end date must be on or after the start date.',
    path: ['effectiveEnd'],
  })
export type ChannelAuthorityInput = z.infer<typeof channelAuthorityInputSchema>

export const channelAuthorityIdSchema = uuid

export interface ChannelAuthorityRecord {
  channel: string
  action: string
  authorityHolder: AuthorityHolder
  p11Capability: P11Capability
  effectiveStart: string
  effectiveEnd?: string | null
}

export interface ChannelAuthorityResolution {
  holder: AuthorityHolder
  capability: P11Capability
  canPublish: boolean
  actionLabel: 'Publish' | 'Send suggestion' | 'View only'
  restricted: boolean
}

const CAPABILITY_RANK: Record<P11Capability, number> = { view_only: 0, suggest_only: 1, publish: 2 }
const ACTION_LABEL: Record<P11Capability, ChannelAuthorityResolution['actionLabel']> = {
  publish: 'Publish',
  suggest_only: 'Send suggestion',
  view_only: 'View only',
}

const DEFAULT_RESOLUTION: ChannelAuthorityResolution = {
  holder: 'p11',
  capability: 'publish',
  canPublish: true,
  actionLabel: 'Publish',
  restricted: false,
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const dateFormatters = new Map<string, Intl.DateTimeFormat>()

function dateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateFormatters.get(timeZone)
  if (!formatter) {
    // Throws RangeError for an invalid IANA zone rather than silently falling back.
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    dateFormatters.set(timeZone, formatter)
  }
  return formatter
}

/**
 * Calendar day (YYYY-MM-DD) of a value in the destination's IANA time zone.
 * Literal date strings are already calendar days and are kept exactly.
 */
export function toDateKey(value: string | Date, timeZone = 'UTC'): string {
  if (typeof value === 'string' && DATE_ONLY.test(value)) return value
  const instant = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(instant.getTime())) throw new RangeError('Use a valid date or timestamp.')
  const parts = dateFormatter(timeZone).formatToParts(instant)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function isAuthorityActive(
  record: Pick<ChannelAuthorityRecord, 'effectiveStart' | 'effectiveEnd'>,
  onDate: string | Date,
  timeZone = 'UTC',
): boolean {
  const day = toDateKey(onDate, timeZone)
  const start = toDateKey(record.effectiveStart)
  const end = record.effectiveEnd ? toDateKey(record.effectiveEnd) : null
  return start <= day && (end === null || end >= day)
}

export function resolveChannelAuthority({
  records,
  channel,
  action,
  onDate,
  timeZone = 'UTC',
}: {
  records: readonly ChannelAuthorityRecord[]
  channel: string
  action: ChannelAuthorityAction
  onDate: string | Date
  /** Destination IANA time zone used to derive the calendar day of timestamps. */
  timeZone?: string
}): ChannelAuthorityResolution {
  const target = normalizeAuthorityChannel(channel)
  const active = records.filter(
    (record) =>
      normalizeAuthorityChannel(record.channel) === target && record.action === action && isAuthorityActive(record, onDate, timeZone),
  )
  if (active.length === 0) return { ...DEFAULT_RESOLUTION }
  const winner = active.reduce((most, record) =>
    CAPABILITY_RANK[record.p11Capability] < CAPABILITY_RANK[most.p11Capability] ? record : most,
  )
  const capability = winner.p11Capability
  return {
    holder: winner.authorityHolder,
    capability,
    canPublish: capability === 'publish',
    actionLabel: ACTION_LABEL[capability],
    restricted: capability !== 'publish',
  }
}

// Typed row shape for public.community_channel_authorities until generated types are refreshed.
export interface ChannelAuthorityRow {
  id: string
  org_id: string
  property_id: string
  channel: ChannelAuthorityChannel
  action: ChannelAuthorityAction
  authority_holder: AuthorityHolder
  p11_capability: P11Capability
  effective_start: string
  effective_end: string | null
  notes: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

export function authorityRowToRecord(row: ChannelAuthorityRow): ChannelAuthorityRecord {
  return {
    channel: row.channel,
    action: row.action,
    authorityHolder: row.authority_holder,
    p11Capability: row.p11_capability,
    effectiveStart: row.effective_start,
    effectiveEnd: row.effective_end,
  }
}
