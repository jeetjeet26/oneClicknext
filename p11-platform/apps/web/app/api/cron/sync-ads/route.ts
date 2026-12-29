/**
 * Ad Performance Sync Cron
 * Processes all active ad connections (Google Ads, Meta Ads and GA4)
 * Called by Vercel cron every 6 hours
 */

import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/utils/supabase/admin'
import {
  serverError,
  unauthorized,
  hasValidCronAuth,
} from '@/utils/services/api-helpers'
import { cronStatusFromOutcomes, finishCronJobRun, startCronJobRun } from '@/utils/services/cron-job-runs'
import { scheduledImportDays } from '@/utils/analytics/import-status'
import { queueAdConnection } from '@/utils/marketvision/queue-ad-connection'
import { syncGoogleAdsConnection } from '@/app/api/integrations/google-ads/sync/queue'
import { syncMetaAdsConnection } from '@/app/api/integrations/meta-ads/sync/queue'
import { createRequestContext } from '@/utils/services/request-context'
import { runSharedExecutorJob } from '@/utils/services/shared-executor'

export const maxDuration = 300

type AdConnectionRow = {
  id: string
  property_id: string | null
  org_id: string | null
  platform: string
  account_id: string
  last_synced_at: string | null
}

type ConnectionInventory =
  | { ok: true; connections: AdConnectionRow[] }
  | { ok: false; reason: 'query_error'; error: unknown }
  | { ok: false; reason: 'incomplete' }

const CONNECTION_PAGE_SIZE = 500
/** At most this many connections are dispatched to the Data Engine at once. */
const MAX_CONCURRENCY = 5
/**
 * No new dispatch starts after this much wall time in one invocation, leaving
 * headroom before the platform function timeout. Connections not started are
 * reported as deferred and the run is recorded as `partial`. Dispatch order is
 * staleness first (see {@link compareByStaleness}), so the next scheduled tick
 * starts with the deferred connections, whose `last_synced_at` is unchanged.
 */
const MAX_RUN_DURATION_MS = 240_000
const CONNECTION_SELECT = 'id, property_id, org_id, platform, account_id, last_synced_at'

// Read every active connection with keyset pagination on id. PostgREST caps a
// single response (1,000 rows by default), so one request cannot be trusted to
// return the whole inventory. Each page reports the exact count; the scan is
// complete only when the accumulated, de-duplicated rows match that count.
async function scanActiveConnections(
  supabase: ReturnType<typeof createServiceClient>
): Promise<ConnectionInventory> {
  const connections: AdConnectionRow[] = []
  const seen = new Set<string>()
  let expected: number | null = null
  let cursor: string | null = null

  for (;;) {
    const base = supabase
      .from('ad_account_connections')
      .select(CONNECTION_SELECT, cursor === null ? { count: 'exact' } : undefined)
      .eq('is_active', true)
    const filtered = cursor === null ? base : base.gt('id', cursor)
    const page: { data: AdConnectionRow[] | null; error: unknown; count: number | null } =
      await filtered.order('id', { ascending: true }).limit(CONNECTION_PAGE_SIZE)
    const { data, error, count } = page

    if (error) return { ok: false, reason: 'query_error', error }
    if (!data) return { ok: false, reason: 'incomplete' }
    // Only the first page requests the exact inventory count.
    if (expected === null) {
      if (typeof count !== 'number') return { ok: false, reason: 'incomplete' }
      expected = count
    }

    for (const row of data) {
      if (seen.has(row.id)) return { ok: false, reason: 'incomplete' }
      seen.add(row.id)
      connections.push(row)
    }

    if (data.length < CONNECTION_PAGE_SIZE) break
    cursor = data[data.length - 1].id
  }

  if (connections.length !== expected) return { ok: false, reason: 'incomplete' }
  return { ok: true, connections }
}

/** Parsed `last_synced_at`; null for never-synced or unparseable values. */
function syncedAtMs(value: string | null): number | null {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * `last_synced_at ASC NULLS FIRST, id ASC`. Never-synced (or unparseable) and
 * oldest-synced connections dispatch first, so a run cut short by the time
 * budget cannot starve the same accounts on every tick.
 */
function compareByStaleness(a: AdConnectionRow, b: AdConnectionRow): number {
  const left = syncedAtMs(a.last_synced_at)
  const right = syncedAtMs(b.last_synced_at)
  if (left !== right) {
    if (left === null) return -1
    if (right === null) return 1
    return left - right
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

type SyncAdsResult = { synced: number; accepted?: boolean; jobId?: string; error?: string; retryable?: boolean }

// Provider adapters report failures as values. Throw inside the shared executor
// so its durable job/action records also record failure, then retain the result
// for the per-account summary and continue processing independent accounts.
class ConnectionSyncError extends Error {
  constructor(readonly result: SyncAdsResult) {
    super(result.error || 'Account sync failed')
    this.name = 'ConnectionSyncError'
  }
}

async function runConnectionSync(
  fn: () => Promise<SyncAdsResult>,
  attempts = 2
): Promise<SyncAdsResult> {
  let result = await fn()

  // A partial write needs reconciliation; do not replace its count with a retry's outcome.

  for (let attempt = 1; attempt < attempts; attempt += 1) {
    if (!result.error || !result.retryable || result.synced > 0) {
      return result
    }

    await new Promise(resolve => setTimeout(resolve, 300 * attempt))
    result = await fn()
  }

  return result
}

type ConnectionResult = SyncAdsResult & { platform: string; accountId: string }

/**
 * Runs `work` over `items` with at most `concurrency` in flight, preserving the
 * input order in the returned array. Items not started before `shouldStop()`
 * returns true are left `undefined` so the caller can report them as deferred.
 */
async function runBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  shouldStop: () => boolean,
  work: (item: T) => Promise<R>
): Promise<Array<R | undefined>> {
  const results: Array<R | undefined> = new Array(items.length).fill(undefined)
  let next = 0
  const worker = async () => {
    for (;;) {
      if (next >= items.length || shouldStop()) return
      const index = next
      next += 1
      results[index] = await work(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return results
}

/** A completed run whose ledger confirmation failed must not report 200. */
function ledgerUnconfirmed(
  ctx: ReturnType<typeof createRequestContext>,
  body: Record<string, unknown>
) {
  ctx.logError(503, new Error('cron_job_runs completion was not recorded'), { operation: 'finish_cron_job_run' })
  return NextResponse.json(
    {
      ...body,
      success: false,
      ledgerRecorded: false,
      error: 'The sync run outcome could not be recorded. Work listed here may already be queued; check import jobs before re-running.',
    },
    { status: 503, headers: ctx.responseHeaders }
  )
}

export async function GET(req: NextRequest) {
  const invocationStartedAt = Date.now()
  const ctx = createRequestContext(req, '/api/cron/sync-ads')
  ctx.logStart()

  if (!hasValidCronAuth(req)) {
    ctx.logSuccess(401, { reason: 'invalid_cron_auth' })
    return unauthorized(ctx.responseHeaders)
  }

  const run = await startCronJobRun({
    jobName: 'sync-ads',
    requestId: req.headers.get('x-request-id'),
  })

  if (!run) {
    return NextResponse.json(
      { error: 'Sync could not be recorded. No accounts were processed.' },
      { status: 503, headers: ctx.responseHeaders }
    )
  }

  try {
    const supabase = createServiceClient()
    // Fetch all active ad connections. A mismatched scan (rows added or removed
    // mid-scan) is retried once before failing closed.
    let inventory = await scanActiveConnections(supabase)
    if (!inventory.ok && inventory.reason === 'incomplete') {
      inventory = await scanActiveConnections(supabase)
    }

    if (!inventory.ok && inventory.reason === 'query_error') {
      ctx.logError(500, inventory.error, { operation: 'fetch_connections' })
      const recorded = await finishCronJobRun(run, {
        status: 'failed',
        error: 'Failed to fetch connections',
        summary: { operation: 'fetch_connections' },
      })
      if (!recorded) return ledgerUnconfirmed(ctx, { status: 'failed', totalQueued: 0, operation: 'fetch_connections' })
      return serverError(inventory.error, ctx.responseHeaders)
    }

    if (!inventory.ok) {
      const recorded = await finishCronJobRun(run, { status: 'failed', error: 'The complete account inventory could not be confirmed.', summary: { operation: 'fetch_connections' } })
      if (!recorded) return ledgerUnconfirmed(ctx, { status: 'failed', totalQueued: 0, operation: 'fetch_connections' })
      return NextResponse.json({ error: 'The complete account inventory could not be confirmed. No accounts were queued.' }, { status: 503, headers: ctx.responseHeaders })
    }

    // Deterministic, staleness-first dispatch order, independent of how pages were returned.
    const connections = [...inventory.connections].sort(compareByStaleness)

    if (connections.length === 0) {
      const recorded = await finishCronJobRun(run, {
        status: 'success',
        summary: { totalConnections: 0, totalSynced: 0, failures: 0 },
      })
      if (!recorded) return ledgerUnconfirmed(ctx, { status: 'success', totalConnections: 0, totalSynced: 0, totalQueued: 0 })
      ctx.logSuccess(200, { totalConnections: 0, totalSynced: 0, failures: 0 })
      return NextResponse.json(
        { message: 'No connections to sync', synced: 0 },
        { headers: ctx.responseHeaders }
      )
    }

    const dispatchConnection = async (conn: AdConnectionRow): Promise<ConnectionResult> => {
      if (!conn.property_id || !conn.org_id) {
        return {
          platform: conn.platform,
          accountId: conn.account_id,
          synced: 0,
          error: 'Ad connection is missing property or organization ownership',
          retryable: false,
        }
      }

      const propertyId = conn.property_id
      const days = scheduledImportDays(conn.last_synced_at)

      const executeConnectionSync = async (): Promise<SyncAdsResult> => {
        switch (conn.platform) {
          case 'ga4':
            return runConnectionSync(() => queueAdConnection('ga4', conn.id, conn.account_id, propertyId, days))
          case 'google_ads':
            return runConnectionSync(
              () => syncGoogleAdsConnection(conn.id, conn.account_id, propertyId, days),
              2
            )
          case 'meta_ads':
            return runConnectionSync(
              () => syncMetaAdsConnection(conn.id, conn.account_id, propertyId, days),
              2
            )
          default:
            return { synced: 0, error: `Unsupported platform: ${conn.platform}`, retryable: false }
        }
      }

      let result: SyncAdsResult
      try {
        result = await runSharedExecutorJob({
          orgId: conn.org_id,
          propertyId,
          domain: 'cron.sync-ads',
          subjectType: 'ad_account_connection',
          subjectId: conn.id,
          dedupeKey: `${run.id}:${conn.id}`,
          payload: {
            platform: conn.platform,
            accountId: conn.account_id,
            triggerSource: 'cron',
            days,
          },
          action: {
            actionType: 'queue_ad_import',
            proposalDecisionStatus: 'approved',
            requestPayload: {
              platform: conn.platform,
              accountId: conn.account_id,
            },
            executionPayload: {
              mode: 'durable_import_dispatch',
              triggerSource: 'cron',
            },
            policyReason: 'scheduled_recurring_sync',
          },
          execute: async () => {
            const outcome = await executeConnectionSync()
            if (outcome.error) throw new ConnectionSyncError(outcome)
            return outcome
          },
        })
      } catch (error) {
        result = error instanceof ConnectionSyncError
          ? error.result
          : { synced: 0, error: 'Account sync could not complete. Check server logs.', retryable: false }
        ctx.logError(502, error, { operation: 'sync_ad_account', connectionId: conn.id })
      }

      return {
        platform: conn.platform,
        accountId: conn.account_id,
        synced: result.synced,
        accepted: result.accepted,
        jobId: result.jobId,
        error: result.error,
        retryable: result.retryable,
      }
    }

    const outcomes = await runBounded(
      connections,
      MAX_CONCURRENCY,
      () => Date.now() - invocationStartedAt >= MAX_RUN_DURATION_MS,
      dispatchConnection
    )
    const results = outcomes.filter((outcome): outcome is ConnectionResult => outcome !== undefined)
    const deferred = connections
      .filter((_, index) => outcomes[index] === undefined)
      .map(conn => ({ connectionId: conn.id, platform: conn.platform, accountId: conn.account_id }))
    if (deferred.length > 0) {
      ctx.logError(503, new Error('sync-ads time budget reached'), {
        operation: 'dispatch_time_budget',
        deferred: deferred.length,
        maxRunDurationMs: MAX_RUN_DURATION_MS,
      })
    }

    const totalQueued = results.filter(result => result.accepted).length
    const totalSynced = results.reduce((sum, r) => sum + r.synced, 0)
    const failures = results.filter(r => r.error)
    const retryableFailures = failures.filter(r => r.retryable)
    const permanentFailures = failures.filter(r => !r.retryable)

    const outcomeStatus = cronStatusFromOutcomes({
      succeeded: results.filter(result => !result.error || result.synced > 0).length,
      failed: failures.length,
    })
    // Unstarted connections mean the run is incomplete, never a full success.
    const status = deferred.length > 0 && outcomeStatus === 'success' ? 'partial' : outcomeStatus
    const httpStatus = status === 'failed' ? 502 : 200
    const errors = [
      failures.length > 0 ? `${failures.length} account sync(s) reported errors` : null,
      deferred.length > 0 ? `${deferred.length} connection(s) deferred by the ${MAX_RUN_DURATION_MS} ms time budget` : null,
    ].filter(Boolean)
    const summary = {
      totalConnections: connections.length,
      totalSynced,
      totalQueued,
      failures: failures.length,
      retryableFailures: retryableFailures.length,
      permanentFailures: permanentFailures.length,
      deferred: deferred.length,
      ...(deferred.length > 0 ? { deferredConnectionIds: deferred.map(item => item.connectionId) } : {}),
    }

    const recorded = await finishCronJobRun(run, {
      status,
      error: errors.length > 0 ? errors.join('; ') : null,
      summary,
    })

    const body = {
      success: status === 'success',
      status,
      message: deferred.length > 0
        ? 'Scheduled import dispatch stopped at its time budget. Deferred connections run on the next tick.'
        : 'Scheduled import dispatch finished. Saved import jobs track provider results.',
      ...summary,
      results,
      deferredConnections: deferred,
    }
    if (!recorded) return ledgerUnconfirmed(ctx, body)

    ctx.logSuccess(httpStatus, {
      status,
      totalConnections: summary.totalConnections,
      totalSynced,
      totalQueued,
      failures: summary.failures,
      retryableFailures: summary.retryableFailures,
      permanentFailures: summary.permanentFailures,
      deferred: summary.deferred,
    })
    return NextResponse.json(body, { status: httpStatus, headers: ctx.responseHeaders })
  } catch (err) {
    ctx.logError(500, err, { operation: 'run_sync_ads' })
    const recorded = await finishCronJobRun(run, {
      status: 'failed',
      error: err instanceof Error ? err.message : 'Internal server error',
      summary: { operation: 'run_sync_ads' },
    })
    if (!recorded) return ledgerUnconfirmed(ctx, { status: 'failed', operation: 'run_sync_ads' })
    return serverError(err, ctx.responseHeaders)
  }
}
