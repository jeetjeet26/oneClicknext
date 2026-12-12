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
