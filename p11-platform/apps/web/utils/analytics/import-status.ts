import { normalizeMarketingChannelId, reportingAccountId } from './channel-identity'

export function accountCoverage<T extends { channel: string; account: string | null }>(
  observations: T[], platform: string, accountId: string,
) {
  const channel = normalizeMarketingChannelId(platform)
  const account = reportingAccountId(channel, accountId)
  if (!account) return undefined
  return observations.find(row => normalizeMarketingChannelId(row.channel) === channel &&
    reportingAccountId(row.channel, row.account) === account)
}

type ImportEntry = {
  channels: string[] | null
  status: string
  created_at: string
  error_message: string | null
}

// Only the newest page is authoritative. Never display a raw provider error here.
export function recentImportIssues(page?: { offset: number; items: ImportEntry[] } | null) {
  if (!page || page.offset !== 0) return []
  const seen = new Set<string>()
  const issues = []
  for (const job of page.items) {
    for (const raw of job.channels ?? []) {
      const channel = normalizeMarketingChannelId(raw)
      if (seen.has(channel) || !['google_ads', 'meta_ads'].includes(channel)) continue
      if (['pending', 'running', 'cancelled'].includes(job.status)) continue
      seen.add(channel)
      if (job.status !== 'failed' && job.status !== 'partial' && !(job.status === 'complete' && job.error_message)) continue
      issues.push({
        channel,
        createdAt: job.created_at,
        partial: job.status !== 'failed',
        reauthorize: channel === 'google_ads' && /reauthorize google ads/i.test(job.error_message ?? ''),
      })
    }
  }
  return issues
}

// Mirrors the Meta report adapter's validated campaign allowlist. Only counts reach the browser.
export function campaignScope(platform: string, metadata: unknown) {
  if (platform === 'google_ads') return 'All campaigns'
  if (platform !== 'meta_ads') return undefined
  const invalid = 'Campaign selection needs review by a platform operator'
  if (metadata == null) return 'All campaigns'
  if (typeof metadata !== 'object' || Array.isArray(metadata)) return invalid
  if (!('campaign_ids' in metadata)) return 'All campaigns'
  const ids = metadata.campaign_ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !/^[0-9]{1,30}$/.test(id))) return invalid
  return ids.length + ' selected campaign' + (ids.length === 1 ? '' : 's')
}

// /api/cron/sync-ads runs on the six-hour UTC boundaries in vercel.json.
export function nextImportCheck(now = new Date()) {
  const interval = 6 * 60 * 60 * 1000
  return new Date((Math.floor(now.valueOf() / interval) + 1) * interval)
}
