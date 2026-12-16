import { z } from 'zod'
import { addUtcDays, DAY_MS, isCalendarDay } from './reporting-period'

export const MIN_TRAFFIC_SESSIONS = 100

const channelSchema = z.object({
  channel: z.string().trim().min(1).max(150),
  sessions: z.number().int().nonnegative(),
  engaged: z.number().int().nonnegative(),
  keyEvents: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
})

export const trafficSchema = z.object({
  name: z.string(),
  accountId: z.string().min(1),
  scope: z.object({ host: z.string().min(1), paths: z.array(z.string().min(1)).min(1) }).nullish(),
  active: z.boolean(),
  days: z.number().int().min(0).max(366),
  timeZone: z.string().min(1).nullable(),
  lastSyncedAt: z.string().min(1).nullable(),
  channels: z.array(channelSchema).refine(rows =>
    new Set(rows.map(row => row.channel.toLowerCase())).size === rows.length),
})

export type Traffic = z.infer<typeof trafficSchema>
type Channel = z.infer<typeof channelSchema>
type Counts = Omit<Channel, 'channel'>
type Contrast = { engagementRatePp: number, keyEventsPer100Sessions: number }
type Signal = { title: string, detail: string, action: string }

export type TrafficMetrics = Counts & {
  engagementRatePct: number | null
  keyEventsPer100Sessions: number | null
  sessionSharePct: number | null
  delta: (Contrast & { sessionsPct: number | null, engagedPct: number | null, keyEventsPct: number | null }) | null
}

export type TrafficAnalysis = {
  days: number
  previousPeriod: { start: string, end: string }
  currentDays: number
  previousDays: number | null
  currentUsable: boolean
  comparable: boolean
  totals: TrafficMetrics
  channels: Array<TrafficMetrics & { channel: string }>
  paid: TrafficMetrics | null
  organic: TrafficMetrics | null
  contrast: Contrast | null
  signals: Signal[]
  limitations: string[]
}

// Only GA4 session default groups with an explicit paid or organic classification.
// https://support.google.com/analytics/answer/9756891
const paidGroups = new Set(['paid search', 'paid social', 'paid shopping', 'paid video', 'paid other', 'display', 'cross-network', 'audio'])
const organicGroups = new Set(['organic search', 'organic social', 'organic shopping', 'organic video'])

export function previousTrafficPeriod(start: string, end: string) {
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1
  if (!isCalendarDay(start) || !isCalendarDay(end) || days < 1 || days > 366) {
    throw Error('Choose a valid Analytics reporting period.')
  }
  return { start: addUtcDays(start, -days), end: addUtcDays(start, -1) }
}

function sum(rows: Channel[]): Counts {
  return rows.reduce((total, row) => ({
    sessions: total.sessions + row.sessions,
    engaged: total.engaged + row.engaged,
    keyEvents: total.keyEvents + row.keyEvents,
  }), { sessions: 0, engaged: 0, keyEvents: 0 })
}

function difference(a: Counts, b: Counts): Contrast {
  return {
    engagementRatePp: 100 * a.engaged / a.sessions - 100 * b.engaged / b.sessions,
    keyEventsPer100Sessions: 100 * a.keyEvents / a.sessions - 100 * b.keyEvents / b.sessions,
  }
}

function change(value: number, baseline: number) {
  const result = baseline > 0 ? 100 * (value - baseline) / baseline : null
  return Number.isFinite(result) ? result : null
}

function metrics(row: Counts, total: number, prior?: Counts): TrafficMetrics {
  const { sessions, engaged, keyEvents } = row
  return {
    sessions, engaged, keyEvents,
    engagementRatePct: sessions && engaged <= sessions ? 100 * engaged / sessions : null,
    keyEventsPer100Sessions: sessions ? 100 * keyEvents / sessions : null,
    sessionSharePct: total ? 100 * sessions / total : null,
    delta: prior && prior.sessions >= MIN_TRAFFIC_SESSIONS && sessions >= MIN_TRAFFIC_SESSIONS ? {
      sessionsPct: change(sessions, prior.sessions),
      engagedPct: change(engaged, prior.engaged),
      keyEventsPct: change(keyEvents, prior.keyEvents),
      ...difference(row, prior),
    } : null,
  }
}

export function sameTrafficSource(a: Traffic, b: Traffic) {
  const paths = (traffic: Traffic) => JSON.stringify([...(traffic.scope?.paths ?? [])].sort())
  return a.accountId === b.accountId && a.timeZone === b.timeZone && a.lastSyncedAt === b.lastSyncedAt &&
    a.scope?.host === b.scope?.host && paths(a) === paths(b)
}

// The importer also supports TODAY. A row for that day can be incomplete.
function syncedAfter(traffic: Traffic, end: string) {
  if (!traffic.lastSyncedAt || !traffic.timeZone) return false
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: traffic.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(traffic.lastSyncedAt))
    const day = ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)?.value).join('-')
    return day > end
  } catch {
    return false
  }
}

function limitation(traffic: Traffic, days: number, end: string, label: string) {
  if (!traffic.active) return 'Analytics imports are paused. The recorded totals may be out of date.'
  if (traffic.accountId.includes(':') && !traffic.scope) return 'The GA4 website scope could not be verified.'
  if (!traffic.lastSyncedAt) return 'Waiting for a successful Analytics import.'
  if (traffic.days !== days) return `${label} has records for ${traffic.days} of ${days} days. Missing days are unknown.`
  if (!syncedAfter(traffic, end)) return `${label} may include a partial day. Check the last import in the property time zone.`
  if (traffic.channels.some(row => row.engaged > row.sessions || (!row.sessions && row.keyEvents > 0))) {
    return `${label} has activity without matching session counts. Check the GA4 report before comparing channels.`
  }
  if (sum(traffic.channels).sessions < MIN_TRAFFIC_SESSIONS) return `${label} has fewer than ${MIN_TRAFFIC_SESSIONS} sessions.`
  return null
}

// Review prompts are descriptive. Compare a channel against the pooled remainder
// so that a high-volume channel cannot dilute its own gap.
function diagnostics(channels: Channel[], totals: TrafficMetrics): Signal[] {
  const signals: Signal[] = []
  const delta = totals.delta
  if (totals.keyEvents === 0) {
    signals.push({
      title: 'No key events recorded',
      detail: `GA4 recorded ${totals.sessions} sessions and no key events in this period.`,
      action: 'Check which actions are marked as key events and test a form submission in GA4 DebugView.',
    })
  }
  if (delta && delta.sessionsPct !== null && delta.sessionsPct >= 15 && delta.engagementRatePp <= -5) {
    signals.push({
      title: 'More sessions with lower engagement',
      detail: `Sessions rose ${delta.sessionsPct.toFixed(1)}% while engagement fell ${Math.abs(delta.engagementRatePp).toFixed(1)} percentage points from the preceding period.`,
      action: 'Compare changes in channel mix and review the most visited landing pages by device.',
    })
  }

  let engagement: Signal | undefined
  let events: Signal | undefined
  // Prioritize the largest affected audience. Channel names break ties.
  const ordered = [...channels].sort((a, b) => b.sessions - a.sessions || a.channel.localeCompare(b.channel, 'en'))
  for (const row of ordered) {
    if (row.sessions < MIN_TRAFFIC_SESSIONS) continue
    const rest = {
      sessions: totals.sessions - row.sessions,
      engaged: totals.engaged - row.engaged,
      keyEvents: totals.keyEvents - row.keyEvents,
    }
    if (rest.sessions < MIN_TRAFFIC_SESSIONS) continue
    const gap = difference(row, rest)
    const audience = `${row.channel} (${row.sessions} sessions)`
    const benchmark = `all other channels combined (${rest.sessions} sessions)`
    if (!engagement && gap.engagementRatePp <= -10) {
      engagement = {
        title: `Lower engagement in ${row.channel}`,
        detail: `${audience} had ${(100 * row.engaged / row.sessions).toFixed(1)}% engagement compared with ${(100 * rest.engaged / rest.sessions).toFixed(1)}% for ${benchmark}.`,
        action: 'Review entry pages in this channel by device. Check page load time and whether the page matches the link visitors followed.',
      }
    }
    // Require meaningful reference volume plus an absolute and relative gap.
    if (!events && rest.keyEvents >= 20 && gap.keyEventsPer100Sessions <= -1 &&
      row.keyEvents / row.sessions <= 0.75 * rest.keyEvents / rest.sessions) {
      events = {
        title: `Fewer key events per 100 sessions in ${row.channel}`,
        detail: `${audience} recorded ${(100 * row.keyEvents / row.sessions).toFixed(2)} key events per 100 sessions compared with ${(100 * rest.keyEvents / rest.sessions).toFixed(2)} for ${benchmark}.`,
        action: 'Check event names and counts by landing page. Test the contact and tour flows and verify that each action fires once.',
      }
    }
    if (engagement && events) break
  }
  if (engagement) signals.push(engagement)
  if (events) signals.push(events)
  return signals
}

/** Supply the preceding RPC result for previousTrafficPeriod(start, end).
 * read_ga4_traffic counts dates with rows, so gaps cannot be filled with zeroes.
 */
export function analyzeTraffic(
  current: Traffic, previous: Traffic | null, start: string, end: string, { compare = true } = {},
): TrafficAnalysis {
  const previousPeriod = previousTrafficPeriod(start, end)
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1
  const currentIssue = limitation(current, days, end, 'The selected period')
  const limitations: string[] = []
  if (currentIssue) limitations.push(currentIssue)
  const prior = compare && previous && sameTrafficSource(current, previous) ? previous : null
  if (compare && !currentIssue) {
    if (!prior) {
      limitations.push(previous ? 'The Analytics property, website scope, time zone or import changed between reads.'
        : 'The preceding period is unavailable. Its traffic is unknown.')
    } else {
      const priorIssue = limitation(prior, days, previousPeriod.end, 'The preceding period')
      if (priorIssue) limitations.push(priorIssue)
    }
  }
  const comparable = !!prior && !limitations.length
  const priorRows = comparable ? prior.channels : []
  const baseline = new Map(priorRows.map(row => [row.channel.toLowerCase(), row]))
  const counts = sum(current.channels)
  const totals = metrics(counts, counts.sessions, comparable ? sum(priorRows) : undefined)
  const channels = current.channels.map(row => ({
    channel: row.channel,
    ...metrics(row, counts.sessions, baseline.get(row.channel.toLowerCase())),
  }))
  function group(names: Set<string>) {
    const include = (row: Channel) => names.has(row.channel.toLowerCase())
    const rows = current.channels.filter(include)
    return rows.length ? metrics(sum(rows), counts.sessions, comparable ? sum(priorRows.filter(include)) : undefined) : null
  }
  const paid = group(paidGroups)
  const organic = group(organicGroups)
  const contrast = !currentIssue && paid && organic &&
    paid.sessions >= MIN_TRAFFIC_SESSIONS && organic.sessions >= MIN_TRAFFIC_SESSIONS ? difference(paid, organic) : null
  if (current.channels.length) {
    limitations.push(`Comparisons require ${MIN_TRAFFIC_SESSIONS} sessions on each side. Small samples can fluctuate.`)
    limitations.push('Key events can repeat in a session and overlap with Google Ads or Meta conversions. Keep those counts separate. GA4 channel totals cannot identify individual campaigns.')
  }
  return {
    days, previousPeriod, currentDays: current.days, previousDays: prior?.days ?? null, currentUsable: !currentIssue, comparable,
    totals, channels, paid, organic, contrast, signals: currentIssue ? [] : diagnostics(current.channels, totals),
    limitations,
  }
}
