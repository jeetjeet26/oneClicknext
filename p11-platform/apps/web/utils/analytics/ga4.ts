import { z } from 'zod'
import { googleAdsTokenRequest } from '@/utils/marketvision/google-ads-agency'
import type { createServiceClient } from '@/utils/supabase/admin'

export const GA4_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly'
export const GA4_STATE_COOKIE = 'p11_ga4_oauth'
const admin = 'https://analyticsadmin.googleapis.com/v1beta'
const resource = z.string().regex(/^properties\/[1-9]\d{0,19}$/)
const disabledAdmin = z.object({
  '@type': z.literal('type.googleapis.com/google.rpc.ErrorInfo'),
  reason: z.literal('SERVICE_DISABLED'),
  metadata: z.object({ service: z.literal('analyticsadmin.googleapis.com') }),
})
export class AnalyticsAccessError extends Error {
  constructor(readonly status: 'admin_disabled' | 'denied' | 'quota') {
    super('Google Analytics access could not be verified.')
  }
}
const grant = z.object({
  clientId: z.string().min(1), clientSecret: z.string().min(1), refreshToken: z.string().min(1),
  authorizedAt: z.string().min(1), revision: z.number().int().positive(),
})
const summaries = z.object({
  accountSummaries: z.array(z.object({
    displayName: z.string().optional(),
    propertySummaries: z.array(z.object({ property: resource, displayName: z.string().trim().optional() })).optional(),
  })).optional(),
  nextPageToken: z.string().optional(),
})
// Match the scheduled traffic report. A sessions-only query can omit its
// headers entirely on quiet days, leaving no reporting schema to verify.
const dimensions = [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }]
const metrics = [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'keyEvents' }]
const headersFor = (columns: { name: string }[]) => z.array(z.object({ name: z.string() }))
  .length(columns.length).refine(headers => headers.every((header, index) => header.name === columns[index]?.name))
const probeReport = z.object({
  kind: z.literal('analyticsData#runReport'),
  error: z.never().optional(),
  dimensionHeaders: headersFor(dimensions),
  metricHeaders: headersFor(metrics),
  metadata: z.object({
    timeZone: z.string().min(1),
    dataLossFromOtherRow: z.literal(false).optional(),
    subjectToThresholding: z.literal(false).optional(),
    samplingMetadatas: z.tuple([]).optional(),
    dataTruncationReasons: z.tuple([]).optional(),
    schemaRestrictionResponse: z.object({ activeMetricRestrictions: z.tuple([]).optional() }).optional(),
  }),
  rowCount: z.number().int().nonnegative().default(0),
  rows: z.array(z.object({
    dimensionValues: z.array(z.object({ value: z.string().min(1) })).length(dimensions.length),
    metricValues: z.array(z.object({ value: z.string().min(1) })).length(metrics.length),
  })).max(1).default([]),
}).refine(report => report.rows.length === Math.min(report.rowCount, 1))
type DB = ReturnType<typeof createServiceClient>

export async function readAnalyticsGrant(db: DB, orgId: string) {
  const { data, error } = await db.rpc('read_ga4_credentials', { p_org_id: orgId })
  if (error) throw Error('Analytics authorization is temporarily unavailable.')
  return data === null ? null : grant.parse(data)
}

export async function analyticsAccess(saved: z.infer<typeof grant>, signal: AbortSignal) {
  const token = await googleAdsTokenRequest(saved, {
    grant_type: 'refresh_token', refresh_token: saved.refreshToken,
  }, signal)
  return token.access_token
}

async function google(url: string, access: string, signal: AbortSignal, body?: object) {
  const response = await fetch(url, {
    redirect: 'error', cache: 'no-store', signal,
    headers: { Authorization: 'Bearer ' + access, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
  if (response.status === 429) throw new AnalyticsAccessError('quota')
  if (response.status === 403) {
    const details: unknown = (await response.json().catch(() => null))?.error?.details
    signal.throwIfAborted()
    const disabled = Array.isArray(details) && details.some(item => disabledAdmin.safeParse(item).success)
    throw new AnalyticsAccessError(disabled ? 'admin_disabled' : 'denied')
  }
  if (response.status !== 200) throw Error('Google Analytics access could not be verified.')
  return response.json()
}

export async function listAnalyticsProperties(access: string, signal: AbortSignal, options?: { firstOnly: boolean }) {
  const seen = new Set<string>()
  const properties = new Map<string, string>()
  let next = ''
  do {
    if (seen.has(next) || seen.size >= 100) throw Error('The Analytics property list is incomplete.')
    seen.add(next)
    const query = new URLSearchParams({ pageSize: '200' })
    if (next) query.set('pageToken', next)
    const page = summaries.parse(await google(admin + '/accountSummaries?' + query, access, signal))
    for (const account of page.accountSummaries ?? []) {
      for (const item of account.propertySummaries ?? []) {
        const id = item.property.slice('properties/'.length)
        const name = [item.displayName || 'Property ' + id, account.displayName].filter(Boolean).join(' · ')
        if (options?.firstOnly) return [{ id, name }]
        properties.set(id, name)
      }
    }
    next = page.nextPageToken ?? ''
  } while (next)
  return Array.from(properties, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
}

async function verifyWithGrant(saved: z.infer<typeof grant>, path: string) {
  const signal = AbortSignal.timeout(20_000)
  const access = await analyticsAccess(saved, signal)
  const summary = z.object({
    name: z.literal(path), displayName: z.string().trim().max(255).optional(), timeZone: z.string().min(1),
    deleteTime: z.never().optional(), error: z.never().optional(),
  })
    .parse(await google(admin + '/' + path, access, signal))
  const probe = await google('https://analyticsdata.googleapis.com/v1beta/' + path + ':runReport', access, signal, {
    dateRanges: [{ startDate: 'yesterday', endDate: 'yesterday' }],
    dimensions, metrics, keepEmptyRows: true, limit: '1',
  })
  if (probeReport.parse(probe).metadata.timeZone !== summary.timeZone) throw new AnalyticsAccessError('denied')
  return { revision: saved.revision, name: summary.displayName || 'Property ' + path.slice('properties/'.length) }
}

export async function verifyAnalyticsProperty(db: DB, orgId: string, id: string) {
  const path = resource.parse('properties/' + id)
  const saved = await readAnalyticsGrant(db, orgId)
  return saved ? verifyWithGrant(saved, path) : null
}
