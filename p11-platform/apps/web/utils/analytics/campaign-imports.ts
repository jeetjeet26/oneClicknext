import 'server-only'
import { createServiceClient } from '@/utils/supabase/admin'
import { reportingAccountId } from './channel-identity'
import type { BiFilters } from './report-contracts'
import { DAY_MS, isoDay } from './reporting-period'

export type CampaignImportStatus =
  | { state: 'unlinked' | 'paused' | 'empty' | 'unavailable' | 'unknown' | 'recorded' }
  | { state: 'failed' | 'stale'; channel: string; date: string }

type Receipt = {
  platform: string
  account_id: string
  start_date: string | null
  end_date: string | null
  status: string
  fetched_count: number
  created_at: string
  job: { status: string | null } | null
}
type Link = {
  platform: string
  account_id: string
  is_active: boolean | null
  latest: Pick<Receipt, 'platform' | 'account_id' | 'status' | 'created_at' | 'job'>[]
  through: Pick<Receipt, 'platform' | 'account_id' | 'end_date'>[]
  windows: Omit<Receipt, 'created_at'>[]
}
const providers = ['google_ads', 'meta_ads']
const unknown = { state: 'unknown' } as const
function supportsReceipts({ account, channel }: BiFilters) {
  // Historical rows without an account or a specific channel cannot be
  // attributed to an active provider connection.
  return account !== '' && (channel ? providers.includes(channel) : account === null)
}

// Receipt windows arrive newest first. An older empty report cannot override a
// later nonempty, interrupted or unconfirmed read for any of the selected dates.
export function campaignImportStatus(links: Link[], filters: BiFilters, records: number, today = isoDay(new Date())): CampaignImportStatus {
  const { startDate, endDate, channel, account } = filters
  if (!supportsReceipts(filters)) return unknown
  const selected = links.filter(link => providers.includes(link.platform) && (!channel || channel === link.platform) &&
    (account === null || reportingAccountId(link.platform, link.account_id) === reportingAccountId(channel, account)))
  if (!selected.length) return { state: 'unlinked' }
  const active = selected.filter(link => link.is_active)
  if (!active.length) return selected.every(link => link.is_active === false) ? { state: 'paused' } : unknown
  let allEmpty = records === 0 && endDate < today && active.length === selected.length
  let stale: CampaignImportStatus | undefined
  for (const link of active) {
    const matches = (receipt: Pick<Receipt, 'platform' | 'account_id'>) => receipt.platform === link.platform &&
      reportingAccountId(link.platform, receipt.account_id) === reportingAccountId(link.platform, link.account_id)
    const latest = link.latest[0]
    if (latest && matches(latest) && (latest.status === 'failed' || latest.job?.status === 'failed')) {
      return { state: 'failed', channel: link.platform, date: latest.created_at.slice(0, 10) }
    }
    const last = link.through[0]
    if (last && matches(last) && last.end_date && last.end_date < endDate &&
      Date.parse(last.end_date) + DAY_MS < Date.parse(today)) {
      stale = { state: 'stale', channel: link.platform, date: last.end_date }
    }
    if (!allEmpty) continue
    for (let time = Date.parse(startDate); time <= Date.parse(endDate); time += DAY_MS) {
      const date = isoDay(new Date(time))
      const receipt = link.windows.find(r => r.start_date && r.start_date <= date && r.end_date && r.end_date >= date)
      if (!receipt || !matches(receipt) || receipt.status !== 'fetched_complete' ||
          receipt.job?.status !== 'complete' || receipt.fetched_count !== 0) {
        allEmpty = false
        break
      }
    }
  }
  if (stale) return stale
  if (records > 0) return { state: 'recorded' }
  return allEmpty ? { state: 'empty' } : unknown
}

// Called only after biActor and the scoped current report read. Keep provider
// details separate from the saved report, its hash and the client export.
export async function readCampaignImports(propertyId: string, filters: BiFilters, records: number): Promise<CampaignImportStatus> {
  if (!supportsReceipts(filters)) return unknown
  try {
    const { data, count, error } = await createServiceClient().from('ad_account_connections')
      .select(`platform,account_id,is_active,
        latest:community_measurement_receipts(platform,account_id,status,created_at,job:import_jobs(status)),
        through:community_measurement_receipts(platform,account_id,end_date,job:import_jobs!inner(status)),
        windows:community_measurement_receipts(platform,account_id,status,start_date,end_date,fetched_count,job:import_jobs(status))`,
        { count: 'exact' })
      .eq('property_id', propertyId).in('platform', providers)
      .eq('latest.property_id', propertyId).order('created_at', { referencedTable: 'latest', ascending: false }).limit(1, { referencedTable: 'latest' })
      .eq('through.property_id', propertyId).eq('through.status', 'fetched_complete').eq('through.job.status', 'complete')
      .order('end_date', { referencedTable: 'through', ascending: false, nullsFirst: false }).limit(1, { referencedTable: 'through' })
      .eq('windows.property_id', propertyId).lte('windows.start_date', filters.endDate).gte('windows.end_date', filters.startDate)
      // Limit the window history. Any dates beyond this read remain unverified.
      .order('created_at', { referencedTable: 'windows', ascending: false }).limit(records === 0 ? 180 : 0, { referencedTable: 'windows' })
      .abortSignal(AbortSignal.timeout(4000))
    if (error || !data || data.length !== count) return { state: 'unavailable' }
    return campaignImportStatus(data, filters, records)
  } catch {
    return { state: 'unavailable' }
  }
}
