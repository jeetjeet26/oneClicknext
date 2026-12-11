import { formatDistanceToNowStrict, isToday, isYesterday } from 'date-fns'

type DateInput = string | number | Date | null | undefined

function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const dayWithYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** A date and time people can read at a glance: "Today, 2:14 PM" or "Dec 4, 2:14 PM". No seconds. */
export function formatWhen(value: DateInput, missing = 'Unknown time'): string {
  const date = toDate(value)
  if (!date) return missing
  if (isToday(date)) return `Today, ${time.format(date)}`
  if (isYesterday(date)) return `Yesterday, ${time.format(date)}`
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return `${(sameYear ? day : dayWithYear).format(date)}, ${time.format(date)}`
}

/** "8 minutes ago", "2 days ago". For lists where recency matters more than the exact time. */
export function timeAgo(value: DateInput, missing = 'Unknown time'): string {
  const date = toDate(value)
  if (!date) return missing
  if (Math.abs(Date.now() - date.getTime()) < 45_000) return 'Just now'
  return formatDistanceToNowStrict(date, { addSuffix: true })
}

const KNOWN_LABELS: Record<string, string> = {
  google_ads: 'Google Ads', meta_ads: 'Meta Ads', tiktok_ads: 'TikTok Ads', linkedin_ads: 'LinkedIn Ads', bing_ads: 'Microsoft Ads',
  ga4: 'Google Analytics', walk_in: 'Walk-in', 'apartments.com': 'Apartments.com', apartments_com: 'Apartments.com',
  zillow: 'Zillow', google: 'Google', yelp: 'Yelp', facebook: 'Facebook', instagram: 'Instagram', website: 'Website',
  referral: 'Referral', widget: 'Website chat', sms: 'Text message', email: 'Email', crm: 'CRM',
}

/** Turns a stored code such as "meta_ads" or "tour_booked" into words: "Meta Ads", "tour booked". */
export function humanize(code: string | null | undefined, missing = 'Unknown'): string {
  if (!code) return missing
  const known = KNOWN_LABELS[code.toLowerCase()]
  if (known) return known
  return code.replaceAll('_', ' ')
}

/** Like humanize, with a capital first letter: "Tour booked". For headings, chips and table cells. */
export function label(code: string | null | undefined, missing = 'Unknown'): string {
  const words = humanize(code, missing).replace(/-+/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : missing
}
