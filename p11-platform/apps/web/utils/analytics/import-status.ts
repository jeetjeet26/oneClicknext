import { normalizeMarketingChannelId, reportingAccountId } from './channel-identity'

// A scoped GA4 key includes a landing-page fingerprint. Only the numeric
// property ID belongs in the UI. Keep the full key in links, filters and jobs.
export function displayAccountId(platform: string, accountId: string) {
  return platform === 'ga4' ? accountId.replace(/:[a-f0-9]{32}$/, '') : accountId
}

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
      if (seen.has(channel) || !['google_ads', 'meta_ads', 'ga4'].includes(channel)) continue
      if (['pending', 'running', 'cancelled'].includes(job.status)) continue
      seen.add(channel)
      if (job.status !== 'failed' && job.status !== 'partial' && !(job.status === 'complete' && job.error_message)) continue
      // The worker identifies each failed account by provider. A partial job
      // can succeed for one provider and fail for another.
      const failures = Array.from((job.error_message ?? '').matchAll(/(?:^|;\s*)(google_ads|meta_ads|ga4):/g), match => match[1])
      if (failures.length && !failures.includes(channel) && !job.error_message?.includes('Some requested channels')) continue
      issues.push({
        channel,
        createdAt: job.created_at,
        partial: job.status !== 'failed',
        reauthorize: channel === 'google_ads' ? /reauthorize google ads/i.test(job.error_message ?? '')
          : channel === 'ga4' && /reauthorize google analytics/i.test(job.error_message ?? ''),
      })
    }
  }
  return issues
}

// Mirrors the Meta report adapter's validated campaign allowlist. Only counts reach the browser.
export function campaignScope(platform: string, metadata: unknown) {
  if (platform === 'ga4') {
    return metadata && typeof metadata === 'object' && 'ga4_scope' in metadata
      ? 'Community landing pages only' : 'All website traffic channels'
  }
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

// The daily provider reports exclude today. Leave one day of overlap at
// recovery boundaries to cover late attribution and account time zones.
export function scheduledImportDays(lastSyncedAt: string | null, now = Date.now()): 7 | 14 | 30 {
  const last = Date.parse(lastSyncedAt ?? '')
  if (!Number.isFinite(last) || last > now) return 30
  const age = Math.ceil((now - last) / 86_400_000)
  return age <= 6 ? 7 : age <= 13 ? 14 : 30
}
