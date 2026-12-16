'use client'

import Image from 'next/image'
import { use, useEffect, useState } from 'react'
import type { SignoffState } from '@/utils/siteforge/packages/signoff'

type Data = {
  name: string
  version: string
  state: SignoffState
  feedback: string | null
  pages: { title: string; text: string }[]
  destination: string
  expiresAt: string
}
const path = '/api/client-portal/website'
export default function WebsitePage({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const { id } = use(searchParams)
  return <Review key={String(id)} id={typeof id === 'string' ? id : ''} />
}
function Review({ id }: { id: string }) {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [viewed, setViewed] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [changes, setChanges] = useState(false)
  const [notes, setNotes] = useState('')
  useEffect(() => {
    const c = new AbortController()
    fetch(path + '?' + new URLSearchParams({ id }), { signal: c.signal, cache: 'no-store' })
      .then(async (response) => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error)
        if (!c.signal.aborted) setData(result)
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load this review.')
      })
    return () => c.abort()
  }, [id])
  const design = data?.state === 'design_pending'
  async function decide() {
    if (busy || !confirmed || !data || (!viewed && !changes)) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          stage: data.state,
          decision: changes ? 'changes' : 'approve',
          confirmed: true,
          feedback: changes ? notes.trim() : undefined,
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      setData({ ...data, state: result.state, feedback: changes ? notes.trim() : null })
      setChanges(false)
      setNotes('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not confirm your review. Reload the page.')
    } finally {
      setConfirmed(false)
      setBusy(false)
    }
  }
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-5 py-12 text-slate-900">
      <p className="text-sm text-slate-600">P11 · Website review</p>
      {error && (
        <div role="alert" className="rounded-xl bg-amber-50 p-4">
          {error}{' '}
          <button className="underline" type="button" onClick={() => location.reload()}>
            Refresh
          </button>
        </div>
      )}
      {!data && !error && <p role="status">Checking your review link…</p>}
      {data && (
        <>
          <h1 className="text-3xl font-semibold">{data.name}</h1>
          <p className="text-sm text-slate-600">
            Version {data.version} · Review link expires {new Date(data.expiresAt).toLocaleDateString()}
          </p>
          <section aria-label="Private design preview" className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              {(['desktop', 'mobile'] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  className="rounded-lg border px-4 py-2 capitalize aria-pressed:bg-slate-900 aria-pressed:text-white"
                  aria-pressed={viewport === size}
                  onClick={() => setViewport(size)}
                >
                  {size}
                </button>
              ))}
              <a
                className="underline"
                target="_blank"
                rel="noopener noreferrer"
                href={path + '?' + new URLSearchParams({ id, viewport })}
              >
                View full size
              </a>
            </div>
            <div className="max-h-[65vh] overflow-auto rounded-xl border bg-slate-50 p-2">
              <Image
                key={viewport}
                unoptimized
                priority
                width={viewport === 'desktop' ? 1440 : 390}
                height={900}
                className={viewport === 'desktop' ? 'h-auto w-full' : 'mx-auto h-auto w-full max-w-[390px]'}
                src={path + '?' + new URLSearchParams({ id, viewport })}
                alt={viewport + ' design preview for ' + data.name}
                onLoad={() => setViewed(true)}
                onError={() => {
                  setViewed(false)
                  setError(
                    'The private design preview could not be loaded. Refresh the page before approving.',
                  )
                }}
              />
            </div>
            <h2 className="text-xl font-semibold">Page content</h2>
            <p>Read the text from this website version alongside the desktop and mobile screenshots.</p>
            {data.pages.map((page, i) => (
              <details key={i} className="rounded-lg border p-3">
                <summary className="cursor-pointer font-medium">{page.title}</summary>
                <p className="mt-3 whitespace-pre-line break-words leading-7">{page.text}</p>
              </details>
            ))}
          </section>
          <section className="space-y-4 rounded-2xl border p-6">
            {data.state === 'changes_requested' ? (
              <>
                <h2 className="text-xl font-semibold">Changes requested</h2>
                <p className="whitespace-pre-wrap">{data.feedback}</p>
                <p>Your team can review this feedback before publishing.</p>
              </>
            ) : data.state === 'launch_approved' ? (
              <>
                <h2 className="text-xl font-semibold">Design and launch approved</h2>
                <p>Your P11 team manages publication. Your approval did not publish the website.</p>
              </>
            ) : (
              <>
                <h2 className="text-xl font-semibold">
                  {design ? '1 of 2 · Review the design' : '2 of 2 · Approve launch'}
                </h2>
                <p>
                  {design
                    ? 'Check the pages, images, floor plans and community details in the preview. You will review publication separately.'
                    : 'Design approved. Confirm that your P11 team may publish this exact preview at the address below.'}
                </p>
                <p className="break-words font-medium">{data.destination}</p>
                <button
                  className="underline"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setChanges(!changes)
                    setConfirmed(false)
                  }}
                >
                  {changes ? 'Return to approval' : 'Request changes instead'}
                </button>
                {changes && (
                  <label className="block">
                    What should change?
                    <textarea
                      className="mt-2 w-full rounded-lg border p-3"
                      value={notes}
                      maxLength={2000}
                      disabled={busy}
                      onChange={(e) => {
                        setNotes(e.target.value)
                        setConfirmed(false)
                      }}
                    />
                  </label>
                )}
                <label className="flex gap-3">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  {changes
                    ? 'Send this feedback to my P11 team for revision.'
                    : design
                      ? 'I reviewed and approve the design and content.'
                      : 'I authorize P11 to publish this version at the listed address.'}
                </label>
                <button
                  type="button"
                  className="rounded-lg bg-slate-900 px-5 py-3 text-white disabled:opacity-50"
                  disabled={busy || !confirmed || (!viewed && !changes) || (changes && !notes.trim())}
                  onClick={() => void decide()}
                >
                  {busy
                    ? 'Checking the preview…'
                    : changes
                      ? 'Request changes'
                      : design
                        ? 'Approve design'
                        : 'Approve launch'}
                </button>
              </>
            )}
          </section>
        </>
      )}
    </main>
  )
}
