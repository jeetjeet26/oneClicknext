export const MARKETING_CHANNEL_ALIASES: Record<string, string> = {
  google: 'google_ads',
  googleads: 'google_ads',
  google_ads: 'google_ads',
  meta: 'meta_ads',
  facebook_ads: 'meta_ads',
  instagram_ads: 'meta_ads',
  meta_ads: 'meta_ads',
  tiktok: 'tiktok_ads',
  tiktok_ads: 'tiktok_ads',
  linkedin: 'linkedin_ads',
  linkedin_ads: 'linkedin_ads',
  microsoft_ads: 'bing_ads',
  bing: 'bing_ads',
  bing_ads: 'bing_ads',
  ga4: 'ga4',
  'apartments.com': 'apartments_com',
  'realtor.com': 'realtor_com',
  zillow_rentals: 'zillow',
}

export function normalizeMarketingChannelId(channel: string | null | undefined): string {
  const normalized = (channel || '').trim().toLowerCase()
  if (!normalized) {
    return 'unknown'
  }
  // Own-property lookup: inherited keys such as 'constructor' or '__proto__'
  // must never resolve to Object.prototype members.
  return Object.hasOwn(MARKETING_CHANNEL_ALIASES, normalized) ? MARKETING_CHANNEL_ALIASES[normalized] : normalized
}

// Provider APIs and saved account pickers use different display formats for
// the same identifier. Keep the original value for provider calls and writes.
export function reportingAccountId(channel: string | null, id: string | null) {
  if (!id) return id
  const platform = normalizeMarketingChannelId(channel)
  if (platform === 'google_ads' && /^\d{3}-\d{3}-\d{4}$/.test(id)) return id.replaceAll('-', '')
  if (platform === 'meta_ads' && /^act_\d+$/.test(id)) return id.slice(4)
  return id
}

export function normalizeMarketingChannels(channels: readonly string[] | null | undefined): string[] {
  const values = Array.isArray(channels) ? channels : []
  const deduped = new Set<string>()
  for (const channel of values) {
    deduped.add(normalizeMarketingChannelId(channel))
  }
  deduped.delete('unknown')
  return Array.from(deduped)
}

export function getMarketingChannelFilterValues(
  channels: readonly string[] | null | undefined
): string[] {
  const normalized = normalizeMarketingChannels(channels)
  const values = new Set<string>(normalized)

  for (const channel of normalized) {
    if (channel === 'meta_ads') {
      values.add('meta')
    }
    if (channel === 'google_ads') {
      values.add('google')
    }
  }

  return Array.from(values)
}

export function getMarketingChannelLabel(channel: string | null | undefined): string {
  const normalized = normalizeMarketingChannelId(channel)
  const labels: Record<string, string> = {
    google_ads: 'Google Ads',
    meta_ads: 'Meta Ads',
    ga4: 'Google Analytics',
    tiktok_ads: 'TikTok Ads',
    linkedin_ads: 'LinkedIn Ads',
    bing_ads: 'Bing Ads',
    apartments_com: 'Apartments.com',
    zillow: 'Zillow',
    zumper: 'Zumper',
    realtor_com: 'Realtor.com',
    newhomesource: 'NewHomeSource',
    unknown: 'Unknown',
  }
  return Object.hasOwn(labels, normalized)
    ? labels[normalized]
    : normalized.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())
}
