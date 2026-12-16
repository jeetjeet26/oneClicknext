'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeliveryTarget } from '@/utils/siteforge/packages/review-state'
import type { SignoffState } from '@/utils/siteforge/packages/signoff'

type Review = {
  id: string
  clientId: string
  previewId: string
  active: boolean
  state: SignoffState
  feedback: string | null
  destination: string
  destinationId: string
  expiresAt: string
  expired: boolean
}
type Status = { clients: { id: string; name: string; email: string }[]; review: Review | null }
const route = '/api/siteforge/packages/client-review'
const labels: Record<SignoffState, string> = {
  design_pending: 'Awaiting design approval',
  design_approved: 'Design approved · awaiting launch approval',
  launch_approved: 'Client approved design and launch',
  changes_requested: 'Client requested changes',
}
const field = 'mt-1 block w-full rounded-lg border bg-white p-2'
export function ClientSignoff({
  propertyId,
  jobId,
  previewId,
  targets,
  onStatus,
}: {
  propertyId: string
  jobId: string
  previewId: string
  targets: DeliveryTarget[]
  onStatus: (destination: string | null | undefined) => void
}) {
  const [data, setData] = useState<Status | null>(null)
  const [clientId, setClientId] = useState('')
  const [destinationId, setDestinationId] = useState('')
  const [error, setError] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(true)
  const [copied, setCopied] = useState(false)
  const pending = useRef<{ key: string; requestId: string } | null>(null)
  const load = useCallback(
    async (signal?: AbortSignal) => {
      setError('')
      setBusy(true)
      setCopied(false)
      onStatus(undefined)
      try {
        const response = await fetch(route + '?' + new URLSearchParams({ propertyId, jobId }), {
          cache: 'no-store',
          signal,
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error)
        if (!signal?.aborted) {
          setData(result)
          const s: Review | null = result.review
          onStatus(
            !s
              ? null
              : s.active && s.previewId === previewId && s.state === 'launch_approved'
                ? s.destinationId
                : undefined,
          )
        }
      } catch (e) {
        if (!signal?.aborted) setError(e instanceof Error ? e.message : 'Could not load the client review.')
      } finally {
        if (!signal?.aborted) setBusy(false)
      }
    },
    [jobId, propertyId, previewId, onStatus],
  )
  useEffect(() => {
    const controller = new AbortController()
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(controller.signal)
    })
    return () => controller.abort()
  }, [load])
  const review = data?.review
  const requested = review && data.clients.find((c) => c.id === review.clientId)
  const link =
    review && review.active && review.previewId === previewId && !review.expired
      ? new URL('/client/website?id=' + review.id, window.location.origin).href
      : ''
  async function issue() {
    if (!confirmed || busy || !destinationId || !clientId) return
    const body = { propertyId, jobId, previewId, destinationId, clientId, confirmed: true }
    const key = JSON.stringify(body)
    if (pending.current?.key !== key) pending.current = { key, requestId: crypto.randomUUID() }
    setBusy(true)
    setError('')
    onStatus(undefined)
    try {
      const response = await fetch(route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, requestId: pending.current.requestId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      pending.current = null
      setConfirmed(false)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Refresh to check whether the review was saved.')
      setBusy(false)
    }
  }
  return (
    <section
      className="mt-4 space-y-3 rounded-xl border bg-white p-4 text-sm"
      aria-label="Client website approval"
    >
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Client approval</h4>
        <button className="underline" type="button" disabled={busy} onClick={() => void load()}>
          Refresh review
        </button>
      </div>
      {busy && <p role="status">Checking client review…</p>}
      {error && (
        <p role="alert" className="text-red-800">
          {error}
        </p>
      )}
      {review && (
        <>
          <p>
            <strong>
              {!review.active || review.previewId !== previewId ? 'New review needed' : labels[review.state]}
            </strong>{' '}
            · {requested?.name || 'Previous reviewer'}
          </p>
          <p className="break-all">Launch destination · {review.destination}</p>
          {review.feedback && (
            <blockquote className="whitespace-pre-wrap border-l-2 pl-3">{review.feedback}</blockquote>
          )}
          {link ? (
            <>
              <label className="block">
                Private review link · expires {new Date(review.expiresAt).toLocaleDateString()}
                <input className={field} value={link} readOnly onFocus={(e) => e.target.select()} />
              </label>
              <button
                type="button"
                className="underline"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(link)
                    setCopied(true)
                  } catch {
                    setError('Select and copy the link above.')
                  }
                }}
              >
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </>
          ) : (
            <p>Issue a new link if another decision is needed.</p>
          )}
        </>
      )}
      {data && (
        <details>
          <summary className="cursor-pointer font-medium">
            {review ? 'Replace the review link' : 'Request client design and launch approval'}
          </summary>
          <div className="mt-3 space-y-3">
            {!data.clients.length ? (
              <p>Assign an active client to this community in Client access first.</p>
            ) : !targets.length ? (
              <p>Connect the production destination first.</p>
            ) : (
              <>
                <label className="block">
                  Client reviewer
                  <select
                    className={field}
                    disabled={busy}
                    value={clientId}
                    onChange={(e) => {
                      setClientId(e.target.value)
                      setConfirmed(false)
                    }}
                  >
                    <option value="">Choose a client</option>
                    {data.clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} · {c.email}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  Launch destination
                  <select
                    className={field}
                    disabled={busy}
                    value={destinationId}
                    onChange={(e) => {
                      setDestinationId(e.target.value)
                      setConfirmed(false)
                    }}
                  >
                    <option value="">Choose a destination</option>
                    {targets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.url}
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  Only this client can use the link. Share it yourself. Nothing is sent or published
                  automatically.
                </p>
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={!clientId || !destinationId || busy}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  Require both client approvals before publishing this version. This replaces any earlier
                  review link and its decisions.
                </label>
                <button
                  className="console-action"
                  type="button"
                  disabled={busy || !confirmed}
                  onClick={() => void issue()}
                >
                  Create private review link
                </button>
              </>
            )}
          </div>
        </details>
      )}
    </section>
  )
}
