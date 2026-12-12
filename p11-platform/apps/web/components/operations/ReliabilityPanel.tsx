'use client'
import { useEffect, useState } from 'react'
import { formatWhen, label } from '@/utils/format/display'
import { EngineerOnly } from '@/components/layout/EngineerView'

type Status = {
  requests: Array<{ request_id: string; operation: string; state: string; created_at: string }>
  confirmations: Array<{
    booking_id: string
    state: string
    calendar_confirmed: boolean
    email_confirmed: boolean
  }>
  audits: Array<{
    run_id: string
    surface: string
    state: string
    coverage: { successful_executions?: number; expected_executions?: number }
  }>
  analysis?: Array<{ batch_id: string; state: string; attempts: number }>
  maintenance: Array<{ kind: string; last_success_at: string | null; failures: number; next_attempt_at: string }>
  reservedTokens: number
}
async function fetchStatus(
  url: string,
  signal: AbortSignal,
): Promise<{ status: Status; deliveryPaused: boolean }> {
  const response = await fetch(url, { cache: 'no-store', signal })
  if (!response.ok) throw new Error('Status could not be loaded')
  return response.json()
}
export function ReliabilityPanel({ propertyId, area }: { propertyId: string; area: 'luma' | 'geo' }) {
  const [data, setData] = useState<{ status: Status; deliveryPaused: boolean } | null>(null)
  const [error, setError] = useState(false)
  const [isLoading, setLoading] = useState(true)
  const [checked, setChecked] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    let busy = false
    const load = async () => {
      if (busy) return
      busy = true
      try {
        const result = await fetchStatus(
          `/api/operations/reliability?propertyId=${encodeURIComponent(propertyId)}`,
          controller.signal,
        )
        if (active) {
          setData(result)
          setChecked(new Date().toLocaleTimeString())
          setError(false)
        }
      } catch {
        if (active) setError(true)
      } finally {
        busy = false
        if (active) setLoading(false)
      }
    }
    void load()
    const interval = setInterval(() => void load(), 30000)
    return () => {
      active = false
      controller.abort()
      clearInterval(interval)
    }
  }, [propertyId, revision])

  const status = data?.status
  const needsAttention =
    area === 'luma'
      ? (status?.requests.filter((r) => r.state === 'review').length ?? 0) +
        (status?.confirmations.filter((r) => r.state === 'review').length ?? 0)
      : (status?.audits.filter((r) => ['partial', 'failed'].includes(r.state)).length ?? 0) +
        (status?.maintenance.filter((r) => r.failures > 0).length ?? 0) +
        (status?.analysis?.filter((r) => r.state === 'failed').length ?? 0)
  const pendingConfirmations =
    status?.confirmations.filter((r) => ['queued', 'running'].includes(r.state)).length ?? 0
  return (
    <section aria-label="Status" className="rounded-xl border border-border bg-card p-5 text-card-foreground">
      <h2 className="font-semibold">
        {isLoading
          ? 'Checking status…'
          : error || !status
            ? 'Status unknown'
            : needsAttention
              ? `${needsAttention} ${needsAttention === 1 ? 'item needs' : 'items need'} your attention`
              : area === 'luma' && data?.deliveryPaused
                ? 'Delivery paused'
                : area === 'geo' && !status.audits.length && !status.maintenance.length
                  ? 'No checks yet'
                  : pendingConfirmations && area === 'luma'
                    ? 'Confirmations in progress'
                    : 'No issues reported'}
      </h2>
      {isLoading ? null : error ? (
        <p className="mt-2 text-sm text-amber-700" role="alert">
          Status could not be loaded. {checked && <>Last checked at {checked}. </>}We’ll retry automatically.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setLoading(true)
              setRevision((n) => n + 1)
            }}
          >
            Retry now
          </button>
        </p>
      ) : status ? (
        <>
          {area === 'luma' && data?.deliveryPaused && (
            <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              Tour confirmations and follow-up messages are turned off for this community, so visitors are not
              being emailed.
            </p>
          )}
          {area === 'luma' ? (
            <div className="mt-3 space-y-2 text-sm">
              {pendingConfirmations > 0 && (
                <p>
                  {pendingConfirmations} tour{' '}
                  {pendingConfirmations === 1 ? 'confirmation is' : 'confirmations are'} being sent.
                </p>
              )}
              {status.requests
                .filter((r) => r.state === 'review')
                .map((r) => (
                  <p key={r.request_id} className="text-amber-700">
                    {r.operation === 'chat'
                      ? 'A chat reply'
                      : r.operation === 'lead'
                        ? 'A contact form'
                        : 'A tour request'}{' '}
                    may not have gone through. Check it in the message log under Troubleshooting (reference{' '}
                    {r.request_id.slice(0, 8)}).
                  </p>
                ))}
              {status.confirmations
                .filter((r) => r.state === 'review')
                .map((r) => (
                  <p key={r.booking_id} className="text-amber-700">
                    A tour confirmation needs checking: calendar invite{' '}
                    {r.calendar_confirmed ? 'sent' : 'not confirmed'}, email{' '}
                    {r.email_confirmed ? 'sent' : 'not confirmed'} (reference {r.booking_id.slice(0, 8)}).
                  </p>
                ))}
              <EngineerOnly>
                <details className="text-muted-foreground">
                  <summary className="cursor-pointer text-xs">Engineer notes</summary>
                  <p className="mt-2 text-xs">
                    AI allowance reserved today: {status.reservedTokens.toLocaleString()} token units (a
                    conservative reservation, not provider usage). Lists cover the 20 most recent items per
                    category. Pending confirmations: {pendingConfirmations}. Requests in review:{' '}
                    {status.requests.filter((r) => r.state === 'review').length}.
                  </p>
                </details>
              </EngineerOnly>
            </div>
          ) : (
            <div className="mt-3 space-y-2 text-sm">
              {status.audits
                .filter((r) => r.state !== 'completed')
                .map((r) => (
                  <p key={r.run_id}>
                    {label(r.surface)}:{' '}
                    {r.state === 'partial'
                      ? 'Finished with some answers missing'
                      : r.state === 'failed'
                        ? 'Failed'
                        : r.state === 'running'
                          ? 'In progress'
                          : 'Waiting to start'}{' '}
                    ({r.coverage.successful_executions ?? 0} of {r.coverage.expected_executions ?? 0} answers
                    collected).
                  </p>
                ))}
              {status.analysis
                ?.filter((r) => r.state !== 'completed')
                .map((r) => (
                  <p key={r.batch_id}>
                    Recommendations:{' '}
                    {r.state === 'failed'
                      ? 'Failed after several tries'
                      : r.state === 'running'
                        ? 'Being prepared'
                        : 'Waiting for the visibility check and website scan to finish'}
                    .
                  </p>
                ))}
              {status.maintenance.map((m, i) => (
                <p key={`${m.kind}-${i}`}>
                  {m.kind === 'knowledge' ? 'Website knowledge' : 'Competitor pricing'}:{' '}
                  {m.failures
                    ? 'The last update failed. It will retry automatically.'
                    : m.last_success_at
                      ? `Updated ${formatWhen(m.last_success_at)}.`
                      : 'Not updated yet.'}
                </p>
              ))}
              {!status.audits.length && !status.maintenance.length ? (
                <p className="text-muted-foreground">No checks have run yet.</p>
              ) : null}
            </div>
          )}
        </>
      ) : null}
    </section>
  )
}
