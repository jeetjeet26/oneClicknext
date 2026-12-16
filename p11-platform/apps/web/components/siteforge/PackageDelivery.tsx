'use client'
import { useRef, useState } from 'react'
import { ClientSignoff } from './ClientSignoff'
import Link from 'next/link'
import { deliveryForJob, type DeliveryView } from '@/utils/siteforge/packages/review-state'

export function PackageDelivery({
  propertyId,
  jobId,
  view,
  reload,
  changed,
  community,
}: {
  propertyId: string
  jobId: string
  view: DeliveryView | null
  reload: () => void
  changed: boolean
  community: string
}) {
  const [error, setError] = useState(''),
    [target, setTarget] = useState(''),
    [accepted, setAccepted] = useState(''),
    [busy, setBusy] = useState(false)
  const [approvedDestination,setApprovedDestination]=useState<string|null|undefined>(undefined)
  const canLaunch=approvedDestination===null || Boolean(target&&approvedDestination===target)
  const request = useRef<{ key: string; id: string } | null>(null)
  const { history, preview, approval, deployed, unresolved, superseded, owner } = deliveryForJob(view, jobId)
  const decisionKey = [
    jobId,
    preview?.id,
    approval?.id,
    owner?.id,
    changed,
    view?.targets.find((t) => t.id === target)?.url,
  ].join(':')
  const confirmed = accepted === decisionKey
  const setConfirmed = (next: boolean) => setAccepted(next ? decisionKey : '')
  const legacyPreview =
    history.some((r) => r.kind === 'preview' && r.state === 'succeeded' && !r.qualityVerified) &&
    !preview &&
    !superseded
  const staging = view?.targets.filter((t) => t.type === 'staging') ?? [],
    previewTarget = view?.targets.find((t) => t.id === preview?.targetId),
    production =
      view?.targets.filter(
        (t) =>
          t.type === 'production' && t.websiteId === previewTarget?.websiteId && t.url !== previewTarget?.url,
      ) ?? []
  async function act(kind: 'preview' | 'approve' | 'deploy') {
    if ((kind==='deploy'&&!canLaunch) || !confirmed || changed || !view || busy || unresolved || deployed || legacyPreview) return
    if (kind !== 'approve' && !options.some((option) => option.id === target)) return
    const targetId = kind === 'approve' ? preview?.targetId : target
    const body = {
      kind,
      propertyId,
      jobId,
      targetId,
      confirmed: true,
      ...(kind !== 'preview' ? { previewId: preview?.id } : {}),
      ...(kind === 'deploy' ? { approvalId: approval?.id } : {}),
    }
    const key = JSON.stringify(body)
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/siteforge/packages/delivery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, requestId: request.current.id }),
      })
      const d = await r.json()
      if (!r.ok) throw Error(d.error)
      request.current = null
      setConfirmed(false)
      setTarget('')
      reload()
    } catch (e) {
      setConfirmed(false)
      reload()
      setError(e instanceof Error ? e.message : 'Delivery was not confirmed.')
    } finally {
      setBusy(false)
    }
  }
  async function inspect() {
    const r = history.find((x) => x.state === 'running' || x.state === 'uncertain')
    if (!r) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/siteforge/packages/delivery', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ propertyId, releaseId: r.id }),
      })
      const body = await response.json()
      if (!response.ok) throw Error(body.error)
      reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Inspection unavailable.')
    } finally {
      setBusy(false)
    }
  }
  const kind = !preview ? 'preview' : !approval ? 'approve' : 'deploy',
    options = kind === 'preview' ? staging : production
  return (
    <div className="mt-4 rounded-xl border border-stone-200 bg-stone-50 p-4 text-sm">
      <p className="font-medium">
        {community} · Version {jobId.slice(0, 6)} · Preview → Approve → Deploy to Cloudways
      </p>
      {superseded && (
        <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900">
          This version no longer owns the staging preview.
          {owner && owner.jobId !== jobId && (
            <>
              {' '}
              <Link className="underline" href={`/dashboard/siteforge/versions/${propertyId}/${owner.jobId}`}>
                Open replacement version {owner.jobId.slice(0, 6)}
              </Link>
            </>
          )}
          {!changed && !deployed && ' Choose a destination below to restage this version.'}
        </p>
      )}
      {changed && (
        <p role="status" className="mt-3 text-amber-900">
          Community information has changed. Generate an updated version before approval or deployment.
        </p>
      )}
      <p className="mt-1 text-gray-600">
        Preview uses a connected staging WordPress site. Deployment pushes the reviewed staging site to its
        linked production site. The preview installs the complete pages and checks content, navigation, images
        and floorplans before design approval.
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-red-800">
          {error}
        </p>
      ) : null}

      {preview && !changed && !deployed ? (
        <p className="mt-3 font-medium text-green-900">
          Website checks passed · {approval ? 'Version approved' : 'Awaiting your design approval'}
        </p>
      ) : null}
      {preview ? (
        <a
          className="mt-3 inline-block underline"
          href={preview.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open WordPress preview
        </a>
      ) : null}
      {deployed ? (
        <p className="mt-3">
          Deployed:{' '}
          <a href={deployed.url} target="_blank" rel="noopener noreferrer" className="underline">
            Open website
          </a>
        </p>
      ) : null}
      {legacyPreview ? (
        <p className="mt-3 text-amber-900">
          This earlier version passed only theme installation. Generate a new version to use complete page
          installation and website checks.
        </p>
      ) : null}
      {!legacyPreview && history[0]?.message ? (
        <p className="mt-3 text-gray-600">{history[0].message}</p>
      ) : null}
      {unresolved ? (
        <p role="status" className="mt-3">
          {history.some((r) => r.state === 'uncertain')
            ? 'Delivery needs inspection before another attempt.'
            : 'Preparing WordPress. This may take several minutes.'}
        </p>
      ) : null}
      {unresolved ? (
        <button
          type="button"
          disabled={busy}
          className="mt-3 underline"
          onClick={() => void inspect()}
          aria-label="Check WordPress without redeploying"
        >
          Check
        </button>
      ) : null}
      {preview && !unresolved && !deployed && !changed &&
        <ClientSignoff key={preview.id} propertyId={propertyId} previewId={preview.id} jobId={jobId}
          targets={production} onStatus={setApprovedDestination}/>}
      {view && !unresolved && !deployed && !legacyPreview && !changed ? (
        <>
          {kind !== 'approve' ? (
            <label className="mt-3 block">
              {kind === 'preview' ? 'Preview destination' : 'Production destination'}
              <select
                value={target}
                onChange={(e) => {
                  setTarget(e.target.value)
                  setConfirmed(false)
                }}
                className="mt-1 block w-full rounded-lg border bg-white p-2"
                disabled={busy}
              >
                <option value="">Select a connected WordPress site</option>
                {options.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.url}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {kind !== 'approve' && !options.length ? (
            <p className="mt-3 text-amber-900">
              No connected {kind === 'preview' ? 'staging' : 'production'} destination is available for this
              property. Connect the Cloudways WordPress destination before continuing. Your package is still
              available to download.
            </p>
          ) : (
            <>
              <label className="mt-3 flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                <span>
                  {kind === 'preview'
                    ? 'Install this package on the selected staging site for review. This installs its theme and complete pages, and keeps conflicting earlier staging pages as drafts.'
                    : kind === 'approve'
                      ? 'I reviewed this WordPress preview, its pages, content and editing workflow, and approve this exact package.'
                      : 'Replace the selected production site’s files and database with the reviewed staging site. Cloudways will take a backup first.'}
                </span>
              </label>
              {kind==='deploy'&&!canLaunch&&<p className="mt-3 text-amber-900">Check the client review status and choose the approved launch destination.</p>}
              <button
                type="button"
                disabled={busy || !confirmed || (kind !== 'approve' && !target) || (kind==='deploy' && !canLaunch)}
                onClick={() => void act(kind)}
                className="mt-3 rounded-lg bg-gray-900 px-4 py-2 text-white disabled:opacity-50"
              >
                {busy
                  ? 'Saving…'
                  : kind === 'preview'
                    ? superseded
                      ? 'Restage this version'
                      : 'Create WordPress preview'
                    : kind === 'approve'
                      ? 'Approve this version'
                      : 'Deploy to Cloudways'}
              </button>
            </>
          )}
        </>
      ) : null}
      <button
        type="button"
        onClick={() => {
          setError('')
          reload()
        }}
        className="mt-3 block underline"
        disabled={busy}
        aria-label="Refresh delivery status"
      >
        Refresh
      </button>
    </div>
  )
}
