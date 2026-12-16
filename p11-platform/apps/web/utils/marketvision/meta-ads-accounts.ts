import 'server-only'
import { z } from 'zod'
import { getDataEngineUrl } from '@/utils/services/runtime-config'

const MAX_ACCOUNT_PAGES = 100
const PAGE_SIZE = 100
const graphAccount = z.object({
  id: z.string().regex(/^act_[1-9]\d{0,29}$/),
  name: z.string().trim().nullish(),
  account_status: z.number().int().nullish(),
  currency: z.string().nullish(),
  timezone_name: z.string().nullish(),
  amount_spent: z.string().nullish(),
})
const graphPage = z.object({
  data: z.array(graphAccount),
  paging: z.object({
    next: z.string().optional(),
    cursors: z.object({ after: z.string().optional() }).optional(),
  }).optional(),
})
const engineAccounts = z.object({ accounts: z.array(graphAccount).max(PAGE_SIZE * MAX_ACCOUNT_PAGES) })

export function metaAccountId(value: unknown) {
  if (typeof value !== 'string') return null
  const id = value.trim().replace(/^act_/, '')
  return /^[1-9]\d{0,29}$/.test(id) ? id : null
}

const errors = {
  missing: { status: 409, configured: false, error: 'Ask a platform operator to configure Meta Ads access for account discovery and imports.' },
  expired: { status: 502, configured: true, error: 'Meta Ads authorization has expired or was revoked. Ask a platform operator to renew the access token.' },
  denied: { status: 502, configured: true, error: 'Meta denied access. Ask a platform operator to check ad account permissions in Meta Business Settings.' },
  limited: { status: 503, configured: true, error: 'Meta paused requests because of a rate limit. Try again in a few minutes.' },
  unavailable: { status: 502, configured: true, error: 'Could not verify the complete Meta Ads account list. Retry or ask a platform operator to check the connection.' },
}

// Keep provider and internal service response details out of the browser.
function graphFailure(status: number, body: unknown) {
  const result = z.object({ error: z.object({ code: z.number() }) }).safeParse(body)
  const code = result.success ? result.data.error.code : 0
  if (status === 401 || code === 190 || code === 102) return errors.expired
  if (status === 429 || [4, 17, 32, 613, 80004].includes(code)) return errors.limited
  if (status === 403 || code === 10 || code === 200) return errors.denied
  return errors.unavailable
}

type GraphAccount = z.infer<typeof graphAccount>

function accountList(rows: GraphAccount[]) {
  const accounts = new Map<string, GraphAccount>()
  for (const account of rows) accounts.set(account.id.slice(4), account)
  return { accounts }
}

async function listWithEngine(signal: AbortSignal) {
  const key = process.env.DATA_ENGINE_API_KEY?.trim()
  if (!key) return errors.missing
  const response = await fetch(`${getDataEngineUrl()}/meta-ads/accounts`, {
    headers: { Authorization: `Bearer ${key}` }, redirect: 'error', cache: 'no-store', signal,
  })
  const body = await response.json()
  if (!response.ok) {
    switch (body?.detail) {
      case 'meta_not_configured': return errors.missing
      case 'meta_authorization_expired': return errors.expired
      case 'meta_permission_denied': return errors.denied
      case 'meta_rate_limited': return errors.limited
      default: return errors.unavailable
    }
  }
  return accountList(engineAccounts.parse(body).accounts)
}

async function listWithGraph(accessToken: string, signal: AbortSignal) {
  const url = new URL('https://graph.facebook.com/v26.0/me/adaccounts')
  url.searchParams.set('fields', 'id,name,account_status,currency,timezone_name,amount_spent')
  url.searchParams.set('limit', String(PAGE_SIZE))
  const rows: GraphAccount[] = []
  const seenCursors = new Set<string>()
  while (true) {
    const response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` }, redirect: 'error', cache: 'no-store', signal,
    })
    const body = await response.json()
    if (!response.ok || body?.error) return graphFailure(response.status, body)
    const { data, paging } = graphPage.parse(body)
    rows.push(...data)
    if (!paging?.next) return accountList(rows)
    // Never follow a provider-supplied URL with our bearer token.
    const after = paging.cursors?.after
    if (!after || seenCursors.has(after) || seenCursors.size >= MAX_ACCOUNT_PAGES - 1) return errors.unavailable
    seenCursors.add(after)
    url.searchParams.set('after', after)
  }
}

export async function readMetaAdsAccounts() {
  try {
    const signal = AbortSignal.timeout(25_000)
    const token = process.env.META_ACCESS_TOKEN?.trim()
    // Use the import service's delegated access only when no local grant is configured.
    return token ? await listWithGraph(token, signal) : await listWithEngine(signal)
  } catch {
    return errors.unavailable
  }
}

export async function verifyMetaAdsAccount(value: unknown) {
  const id = metaAccountId(value)
  if (!id) return { status: 400, error: 'Choose a valid Meta Ads account.' }
  const result = await readMetaAdsAccounts()
  if ('error' in result) return result
  const account = result.accounts.get(id)
  if (!account) return { status: 409, error: 'This Meta Ads account is unavailable. Refresh the account list and check account permissions.' }
  if (account.currency !== 'USD') return { status: 409, error: 'Meta Ads imports require a verified USD account. Check the account currency.' }
  try {
    if (!account.timezone_name) throw new Error()
    new Intl.DateTimeFormat('en-US', { timeZone: account.timezone_name })
  } catch {
    return { status: 409, error: 'Check the account time zone in Meta Business Settings before linking.' }
  }
  return {
    account: {
      account_id: id,
      account_name: account.name || `Account ${id}`,
      manager_account_id: null,
      account_timezone: account.timezone_name,
      currency: account.currency,
    },
  }
}
