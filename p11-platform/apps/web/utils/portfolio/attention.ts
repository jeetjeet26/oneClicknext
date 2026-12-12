import { normalizeMarketingChannelId, getMarketingChannelLabel } from '@/utils/analytics/channel-identity'
import { completedPeriod, reportHref } from '@/utils/analytics/reporting-period'
import type { CommunityTransaction } from '@/utils/community-model'

type Fact = {
  date: string
  channel_id: string | null
  source_account_id: string | null
  currency_code: string | null
  spend: number | null
}
type Account = {
  platform: string
  account_id: string
  last_synced_at: string | null
  last_error: string | null
  error_count: number | null
  is_active: boolean | null
}
export type Source = {
  label: string
  days: number
  lastDay: string | null
  failed: boolean
  lastSync: string | null
  linked: boolean
}
export type Coverage = 'observed' | 'partial' | 'unavailable' | 'missing' | 'currency' | 'failed'
export type Period = { start: string; end: string; priorStart: string; priorEnd: string }
export type Counter = { count: number; oldest: string | null }
export type CommunityRow = {
  id: string
  name: string
  city: string | null
  leads: number | null
  previousLeads: number | null
  spend: number | null
  aiReplies: number | null
  aiTokens: number | null
  coverage: Coverage
  sources: Source[]
  goal: CommunityTransaction
  newLeads: Counter | null
  replies: Counter | null
}
export type PortfolioSummary = {
  communities: CommunityRow[]
  period: Period
  checkedAt: string
  costPerMillionTokens: number | null
}

export function recentPortfolio(
  previous: PortfolioSummary | null,
  accessible: { id: string }[],
  now = new Date(),
) {
  if (!previous?.communities.length || previous.period.end !== completedPeriod(30, now).end) return null
  const age = now.getTime() - Date.parse(previous.checkedAt)
  if (!(age >= 0 && age < 120_000)) return null
  const ids = new Set(accessible.map((p) => p.id))
  return ids.size === previous.communities.length && previous.communities.every((p) => ids.has(p.id))
    ? previous
    : null
}

export function portfolioDate(day: string, year = true) {
  const date = new Date(day)
  if (Number.isNaN(date.getTime())) return 'Date unavailable'
  return date.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: year ? 'numeric' : undefined, timeZone: 'UTC',
  })
}

export const change = (row: CommunityRow) =>
  row.leads === null || row.previousLeads === null ? null : row.leads - row.previousLeads
export const costPerLead = (row: CommunityRow) =>
  row.coverage === 'observed' && row.spend !== null && row.leads ? row.spend / row.leads : null
export const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
})
export const coverageLabel: Record<Coverage, string> = {
  observed: 'All days observed',
  partial: 'Partial coverage',
  unavailable: 'Check unavailable',
  missing: 'No ad records',
  currency: 'Check currency',
  failed: 'Sync error',
}
export const goalLabel: Record<CommunityTransaction, string> = {
  rental: 'For rent',
  for_sale: 'For sale',
  care_services: 'Care services',
  commercial_lease: 'Commercial leasing',
  destination_booking: 'Bookings',
  informational: 'Information',
  unknown: 'Purpose unconfirmed',
}
const outcomes: Record<CommunityTransaction, string> = {
  rental: 'tour requests, applications and leases',
  for_sale: 'appointments, contracts and closings',
  commercial_lease: 'space inquiries, site visits and signed leases',
  destination_booking: 'booking requests and reservations',
  care_services: 'visit requests and care inquiries',
  informational: 'inquiries and the intended next step',
  unknown: 'inquiries and confirmed business outcomes',
}

// Never send provider IDs, raw errors or credentials to Portfolio. An absent date may
// be a legitimate zero-activity day. Only a reported error is a failed sync.
export function summarizeAds(
  facts: Fact[] | null,
  links: Account[] | null,
  days = 30,
): Pick<CommunityRow, 'spend' | 'coverage' | 'sources'> {
  type Bucket = { channel: string; dates: Set<string>; account: Account | null }
  const bySource = new Map<string, Bucket>()
  function source(channel: string | null, id: string | null) {
    const platform = normalizeMarketingChannelId(channel)
    const normalized = platform === 'meta_ads' ? id?.replace(/^act_/, '')
      : platform === 'google_ads' ? id?.replace(/-/g, '') : id
    const key = JSON.stringify([platform, normalized])
    const bucket = bySource.get(key) ?? { channel: platform, dates: new Set<string>(), account: null }
    bySource.set(key, bucket)
    return bucket
  }
  for (const link of links ?? []) {
    if (link.is_active && normalizeMarketingChannelId(link.platform) !== 'ga4')
      source(link.platform, link.account_id).account = link
  }
  const paid = facts?.filter((row) => normalizeMarketingChannelId(row.channel_id) !== 'ga4') ?? []
  for (const row of paid) source(row.channel_id, row.source_account_id).dates.add(row.date)
  const counts = new Map<string, number>()
  for (const { channel } of bySource.values()) counts.set(channel, (counts.get(channel) ?? 0) + 1)
  const positions = new Map<string, number>()
  const sources = Array.from(bySource.values()).map(({ channel, account, dates }) => {
    const index = (positions.get(channel) ?? 0) + 1
    positions.set(channel, index)
    const label = getMarketingChannelLabel(channel) + ((counts.get(channel) ?? 0) > 1 ? ' · ' + index : '')
    return {
      label,
      days: dates.size,
      lastDay: Array.from(dates).sort().at(-1) ?? null,
      failed: !!account?.last_error || (account?.error_count ?? 0) > 0,
      lastSync: account?.last_synced_at ?? null,
      linked: !!account,
    }
  })
  const currency = paid.some((row) => row.currency_code !== 'USD')
  const missingValue = paid.some((row) => row.spend == null || !Number.isFinite(Number(row.spend)))
  const spend = !paid.length || currency || missingValue ? null : paid.reduce((n, row) => n + Number(row.spend), 0)
  const coverage: Coverage =
    !facts || !links || missingValue
      ? 'unavailable'
      : currency
        ? 'currency'
        : sources.some((s) => s.failed)
          ? 'failed'
          : !paid.length
            ? 'missing'
            : sources.some((s) => s.days !== days) || paid.some((row) => !row.source_account_id)
              ? 'partial'
              : 'observed'
  return { spend, coverage, sources }
}

export type TaskKind = 'inquiry' | 'reply' | 'tracking' | 'data' | 'decline'
export type Task = {
  kind: TaskKind
  title: string
  detail: string
  action: string
  href: string
  owner: string
  priority: number
  since: string | null
  row: CommunityRow
  done: string
}
export function tasksFor(row: CommunityRow, period: Period): Task[] {
  const tasks: Task[] = []
  const scope = { propertyId: row.id, start: period.start, end: period.end }
  const id = encodeURIComponent(row.id)
  const connections = '/dashboard/pipelines?propertyId=' + id + '#connections'
  const ads = reportHref('campaigns', scope)
  const next = outcomes[row.goal] ?? outcomes.unknown
  if (row.newLeads?.count)
    tasks.push({
      row,
      kind: 'inquiry',
      priority: 1,
      owner: 'Lead response',
      title: row.newLeads.count === 1 ? '1 lead still marked new' : row.newLeads.count + ' leads still marked new',
      since: row.newLeads.oldest,
      detail:
        'Start with the oldest inquiry. Check the contact history before replying. A new status alone does not prove that nobody responded.',
      href: '/dashboard/leads?queue=new&propertyId=' + id,
      action: 'Review leads',
      done: 'Update the stage after verifying the last response.',
    })
  if (row.replies?.count)
    tasks.push({
      row,
      kind: 'reply',
      priority: 3,
      owner: 'Reputation',
      title: row.replies.count === 1 ? '1 reply awaiting review' : row.replies.count + ' replies awaiting review',
      since: row.replies.oldest,
      detail:
        'Read the original review beside the proposed response. Confirm the listing and wording before approval.',
      href: '/dashboard/reviewflow?tab=reviews&status=draft_ready&propertyId=' + id,
      action: 'Review replies',
      done: 'The draft leaves this list after a review decision changes its status.',
    })
  const delta = change(row)
  const gap = row.coverage !== 'observed'
  if (row.leads === 0 && row.spend !== null && row.spend > 0) {
    tasks.push({
      row,
      kind: 'tracking',
      priority: 2,
      owner: 'Account team',
      since: null,
      title: money.format(row.spend) + ' recorded spend, no new leads',
      detail:
        'Verify the ad dates and test the inquiry path through the CRM. Recorded leads include every source. Check ' +
        next +
        ' before changing budgets.',
      href: connections,
      action: 'Check data sources',
      done: 'Recheck after the next import. If tracking is sound, compare campaigns and landing pages.',
    })
  } else if (
    row.leads === null ||
    row.previousLeads === null ||
    row.coverage === 'unavailable' ||
    row.coverage === 'failed' ||
    row.coverage === 'currency' ||
    (row.coverage === 'missing' && row.sources?.some((s) => s.linked))
  ) {
    const leadsMissing = row.leads === null || row.previousLeads === null
    tasks.push({
      row,
      kind: 'data',
      priority: 2,
      owner: 'Data operations',
      since: null,
      title: leadsMissing
        ? 'Lead count unavailable'
        : row.coverage === 'missing'
          ? 'Linked account without ad records'
          : coverageLabel[row.coverage],
      detail: leadsMissing
        ? 'A lead count could not be verified. Retry the read before interpreting the change.'
        : row.coverage === 'currency'
          ? 'Reported spend includes currency other than confirmed USD. Totals are withheld.'
          : 'Review the last import and account mapping. Check campaign scope before interpreting missing activity.',
      href: leadsMissing ? '/dashboard/leads?propertyId=' + id : connections,
      action: leadsMissing ? 'Check leads' : 'Inspect connections',
      done: 'Refresh once the source and reporting period are verified.',
    })
  } else if (delta !== null && delta < 0) {
    tasks.push({
      row,
      kind: 'decline',
      priority: 4,
      owner: 'Account team',
      since: null,
      title: Math.abs(delta) + ' fewer ' + (delta === -1 ? 'lead' : 'leads') + ' than the prior 30 days',
      detail:
        'Compare ' +
        next +
        '. ' +
        (gap
          ? 'Ad coverage is limited. Verify the sources before attributing the change to advertising.'
          : 'Check campaign and channel results before drawing conclusions about lead quality.'),
      href: row.spend === null ? '/dashboard/leads?propertyId=' + id : ads,
      action: row.spend === null ? 'Check leads' : 'Compare campaigns',
      done: 'Confirm the cause with the account team. Set a date to check the outcome.',
    })
  }
  return tasks
}

export function rankTasks(rows: CommunityRow[], period: Period) {
  return rows
    .flatMap((row) => tasksFor(row, period))
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        (a.since ?? 'z').localeCompare(b.since ?? 'z') ||
        (b.row.spend ?? 0) - (a.row.spend ?? 0) ||
        a.row.name.localeCompare(b.row.name),
    )
}
