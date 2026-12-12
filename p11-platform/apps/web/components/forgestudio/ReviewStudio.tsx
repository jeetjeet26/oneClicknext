'use client'
import { CreativeDialog } from './CreativeDialog'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import { useUnsavedChanges } from '@/utils/use-unsaved-changes'
import { canScheduleRevision, hasPublication, publicationPreview } from '@/utils/forgestudio/editor-state'
import { formatWhen } from '@/utils/format/display'

import {loadSocialConnections} from '@/utils/forgestudio/connections-client'

import {SourceReview} from './SourceReview'
import {revisionContentSchema} from '@/utils/forgestudio/content-contract'
import {PublicationRecovery} from './PublicationRecovery'
import {savedEditorialRequest} from '@/utils/forgestudio/client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookOpenCheck,
  Calendar,
  Check,
  CheckCircle,
  Loader2,
  Pencil,
  ShieldCheck,
  ThumbsDown,
  X,
} from 'lucide-react'

interface Variant {
  id: string
  variant_key: string
  sequence_index: number
  platform: string
  caption: string
  hashtags: string[]
  call_to_action: string | null
  link_url: string | null
  asset_ids: string[]
  media_urls: string[]
  alt_text: string | null
  content_format: string
  storyboard: Array<{
    index: number
    description: string
    durationSeconds?: number | null
    overlayText?: string | null
  }>
  overlay_text: string[]
  safe_area: {
    topPercent: number
    rightPercent: number
    bottomPercent: number
    leftPercent: number
  }
  subtitle_text: string | null
  thumbnail_asset_id: string | null
  platform_options: Record<string, unknown>
  validation: { issues?: Array<{ code: string; message: string }> } | null
}

interface Revision {
  id: string
  revision_number: number
  content_hash: string
  approval_status: 'pending' | 'approved' | 'denied' | 'superseded'
  authored_by_kind: 'llm' | 'user'
  approved_at: string | null
  approval_note: string | null
  claims: Array<{
    text: string
    type: string
    citations: Array<{ sourceType: string; sourceId: string }>
  }>
  content: {
    conceptSummary?: string
    variants?: Array<Record<string, unknown>>
    claims?: unknown[]
  }
}

interface Publication {
  connection_id:string
  id: string
  variant_id: string
  platform: string
  status: string
  scheduled_for: string
  updated_at:string
  remote_post_url: string | null
  last_error: string | null
}

interface Connection {
  account_id: string
  id: string
  platform: string
  account_name: string | null
  account_username: string | null
  is_active: boolean | null
}

interface PackageDetail {
  id: string
  status: string
  concept_summary: string | null
  current_revision_id: string | null
  currentRevision: Revision | null
  variants: Variant[]
  publications: Publication[]
}

interface ReviewStudioProps {
  open?: boolean
  onDraft?: (id: string, dirty: boolean) => void
  propertyId: string
  packageId: string
  onClose: () => void
  onChanged: () => void
}

const CLAIM_LABELS: Record<string, string> = {
  pricing: 'Pricing',
  concession: 'Special / concession',
  availability: 'Availability',
  testimonial: 'Testimonial',
  accessibility: 'Accessibility',
  neighborhood: 'Neighborhood',
  amenity: 'Amenity',
  general: 'General',
}

function channelKey(platform: string): string {
  return platform === 'twitter' ? 'x' : platform
}

function AttachedMedia({variant}: {variant:Variant}) {
  const {media,video} = publicationPreview(variant)
  if (!media.length) return null
  return <div className="grid gap-2 sm:grid-cols-2">
    {media.map((url,index) => /^https?:\/\//i.test(url) && <figure key={url+index}>
      {video
        ? <video controls preload="none" src={url} className="max-h-48 w-full rounded-lg bg-slate-100"/>
        : (
          // External provider URLs may expire. The original file is also accessible below.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={variant.alt_text || 'Attachment '+(index+1)} loading="lazy" className="h-36 w-full rounded-lg bg-slate-100 object-contain"/>
        )}
      <figcaption><a className="text-sm underline" target="_blank" rel="noopener noreferrer" href={url}>Open media {index+1}</a></figcaption>
    </figure>)}
  </div>
}

export function ReviewStudio({ propertyId, packageId, onClose, onChanged, open = true, onDraft }: ReviewStudioProps) {
  const { currentProperty } = usePropertyContext()
  const [savingSources, setSavingSources] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [sourceVersion, setSourceVersion] = useState(0)
  const [sourcesReady,setSourcesReady]=useState(false)
  const [sourceEdits,setSourceEdits]=useState(false)
  const [detail, setDetail] = useState<PackageDetail | null>(null)
  const [connections, setConnections] = useState<Connection[]>([])
  const [accountProblem,setAccountProblem]=useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [editingVariantId, setEditingVariantId] = useState<string | null>(null)
  const [editedCaptions, setEditedCaptions] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  const [reviewNote, setReviewNote] = useState('')
  const [reviewing, setReviewing] = useState<'approved' | 'denied' | null>(null)

  const controller=useRef<AbortController|null>(null)
  const [scheduleAt, setScheduleAt] = useState('')
  const [scheduleTargets, setScheduleTargets] = useState<string[]>([])
  const [experimentKey, setExperimentKey] = useState('')
  const [experimentGroup, setExperimentGroup] = useState<'control' | 'treatment'>('treatment')
  const [cancelId,setCancelId]=useState<string|null>(null)
  const [scheduling, setScheduling] = useState(false)

  const load = useCallback(async () => {
    controller.current?.abort();const current=new AbortController();controller.current=current
    setSourcesReady(false)
    setLoading(true)
    setError(null)
    try {
      const [packagesRes, connectionsData] = await Promise.all([
        fetch(`/api/forgestudio/packages?propertyId=${propertyId}`,{signal:current.signal}),
        loadSocialConnections(propertyId,current.signal).catch(()=>null),
      ])
      const packagesData = await packagesRes.json()
      if (!packagesRes.ok) throw new Error(packagesData.error || 'Failed to load package')

      const pkg = (packagesData.packages || []).find(
        (item: PackageDetail) => item.id === packageId
      )
      if (!pkg) throw new Error('Package not found')
      if(current.signal.aborted)return
      setScheduleAt('')
      setCancelId(null)
      setScheduleTargets([])
      setDetail(pkg)
      setAccountProblem(!connectionsData)
      setConnections(
        (connectionsData?.connections || []).filter((conn: Connection) => conn.is_active)
      )
    } catch (err) {
      if(!current.signal.aborted){setError(err instanceof Error ? err.message : 'Failed to load');setDetail(null)}
    } finally {
      if(!current.signal.aborted)setLoading(false)
    }
  }, [propertyId, packageId])

  useEffect(() => {
    const task = window.setTimeout(()=>void load(), 0)
    return()=>{window.clearTimeout(task);controller.current?.abort()}
  }, [load])

  const revision = detail?.currentRevision ?? null
  const isPending = revision?.approval_status === 'pending'
  const isApproved = revision?.approval_status === 'approved'

  const unsupportedClaims = useMemo(
    () =>
      (revision?.claims ?? []).filter(
        (claim) =>
          ['pricing', 'concession', 'availability', 'testimonial', 'accessibility', 'neighborhood'].includes(
            claim.type
          ) && claim.citations.length === 0
      ),
    [revision]
  )

  const validationIssues = useMemo(
    () =>
      (detail?.variants ?? []).flatMap((variant) =>
        (variant.validation?.issues ?? []).map((issue) => ({
          platform: variant.platform,
          ...issue,
        }))
      ),
    [detail]
  )

  const eligibleConnections = useMemo(() => {
    const variantPlatforms = new Set((detail?.variants ?? []).map((variant) => variant.platform))
    return connections.filter((conn) => variantPlatforms.has(channelKey(conn.platform)))
  }, [connections, detail])

  const hasEdits = Object.entries(editedCaptions).some(([variantId, caption]) => {
    const variant = detail?.variants.find((item) => item.id === variantId)
    return variant && caption !== variant.caption
  })

  function editableContent(){
    if(!detail||!revision)throw new Error('Reload the revision')
    return revisionContentSchema.safeParse({
        conceptSummary:
          (revision.content.conceptSummary as string) || detail.concept_summary || 'Updated concept',
        variants: detail.variants.map((variant) => ({
          platform: variant.platform,
          variantKey: variant.variant_key,
          sequenceIndex: variant.sequence_index,
          caption: editedCaptions[variant.id]?.trim() ? editedCaptions[variant.id] : variant.caption,
          hashtags: variant.hashtags,
          callToAction: variant.call_to_action,
          linkUrl: variant.link_url,
          assetIds: variant.asset_ids,
          mediaUrls: variant.media_urls,
          altText: variant.alt_text,
          contentFormat: variant.content_format,
          platformOptions: variant.platform_options,
          storyboard: variant.storyboard,
          overlayText: variant.overlay_text,
          safeArea: variant.safe_area,
          subtitleText: variant.subtitle_text,
          thumbnailAssetId: variant.thumbnail_asset_id,
        })),
        claims: revision.claims,
      })
  }

  const parsed = detail && revision ? editableContent() : null
  const blankCaption = detail?.variants.some(v => !(editedCaptions[v.id] ?? v.caption).trim())
  const valid = !!parsed?.success && !blankCaption
  const shortNote = !!reviewNote.trim() && reviewNote.trim().length<3
  const dirty = hasEdits || sourceEdits || !!reviewNote.trim()
  const busy = loading || saving || savingSources || scheduling || reviewing !== null
  useUnsavedChanges(dirty)
  useEffect(() => { onDraft?.(packageId, dirty) }, [dirty, packageId, onDraft])
  const destinations = scheduleTargets.flatMap(target => {
    const [connectionId, variantId] = target.split(':')
    const connection = eligibleConnections.find(c => c.id === connectionId)
    const variant = detail?.variants.find(v => v.id === variantId)
    return connection && variant && detail && channelKey(connection.platform) === variant.platform &&
      !hasPublication(detail.publications, connectionId, variantId) ? [{connection, variant}] : []
  })
  const schedulingIssue = destinations.some(({variant})=>publicationPreview(variant).issue)
  const [now,setNow] = useState(()=>Date.now())
  useEffect(()=>{
    if(!scheduleAt || !open)return
    const timer=setInterval(()=>setNow(Date.now()),10000)
    return()=>clearInterval(timer)
  }, [scheduleAt,open])
  const canSchedule = (at?:number) => canScheduleRevision({
    approved: isApproved && revision?.id === detail?.current_revision_id && propertyId === currentProperty.id,
    captionEdits: hasEdits, sourceEdits, currentSources: sourcesReady, busy, time: scheduleAt,
    valid: valid && !schedulingIssue && !unsupportedClaims.length && !validationIssues.length,
    targetCount: scheduleTargets.length, resolvedCount: destinations.length,
  }, at)
  function discard() {
    setEditedCaptions({})
    setEditingVariantId(null)
    setReviewNote('')
    setSourcesReady(false)
    setSourceEdits(false)
    setSourceVersion(v => v + 1)
    setDiscarding(false)
  }
  const close = () => { if (!busy) { setDiscarding(false); setCancelId(null); onClose() } }
  const saveEditsAsNewRevision = async () => {
    if (!detail || !revision || !parsed?.success || !valid || busy || shortNote || sourceEdits || !hasEdits) return
    setSaving(true)
    setError(null)
    try {
      const content = parsed.data
      const request=await savedEditorialRequest('revision-'+packageId,{content,modificationReason:reviewNote.trim(),expectedRevisionId:revision.id})
      const res = await fetch(`/api/forgestudio/packages/${packageId}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to save revision')
      request.acknowledge()
      setEditedCaptions({})
      setEditingVariantId(null)
      setReviewNote('')
      await load()
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const submitReview = async (decision: 'approved' | 'denied') => {
    if (!revision || !isPending || hasEdits || sourceEdits || shortNote || busy) return
    if (decision === 'approved' && (!valid || !sourcesReady || unsupportedClaims.length || validationIssues.length)) return
    if (decision === 'denied' && !reviewNote.trim()) {
      setError('Explain what needs to change before rejecting this revision.')
      return
    }
    setReviewing(decision)
    setError(null)
    try {
      const request=await savedEditorialRequest('review-'+revision.id,{contentHash:revision.content_hash,decision,note:reviewNote.trim()})
      const res = await fetch(`/api/forgestudio/revisions/${revision.id}/approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Review failed')
      request.acknowledge()
      setReviewNote('')
      await load()
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review failed')
    } finally {
      setReviewing(null)
    }
  }

  const submitSchedule = async () => {
    if (!revision || !canSchedule()) {
      setError('Review the saved revision, destinations and a future time before scheduling.')
      return
    }
    setScheduling(true)
    setError(null)
    try {
      const scheduledFor = new Date(scheduleAt).toISOString()
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
      const request=await savedEditorialRequest('schedule',{
          revisionId: revision.id,contentHash:revision.content_hash,
          destinations: destinations.map(({connection, variant}) => {
            const connectionId = connection.id, variantId = variant.id
            return {
              connectionId,
              variantId,
              scheduledFor,
              timezone,
              experimentKey: experimentKey.trim() || undefined,
              experimentGroup: experimentKey.trim() ? experimentGroup : undefined,
            }
          })
      })
      const res=await fetch('/api/forgestudio/publications',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request.body)})
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Scheduling failed')
      request.acknowledge()
      setScheduleAt('')
      setCancelId(null)
      setScheduleTargets([])
      await load()
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scheduling failed')
    } finally {
      setScheduling(false)
    }
  }

  const updatePublication = async (
    publicationId: string,
    action: 'cancel'
  ) => {
    if(dirty||busy||cancelId!==publicationId)return
    setScheduling(true)
    setError(null)
    try {
      const publication=detail?.publications.find(p=>p.id===publicationId)
      if(!publication)throw new Error('Reload the saved publication before changing it.')
      const request=await savedEditorialRequest('publication-'+publicationId,{action,expectedUpdatedAt:publication.updated_at})
      const response = await fetch(`/api/forgestudio/publications/${publicationId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request.body),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || `Failed to ${action} publication`)
      request.acknowledge()
      await load()
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} publication`)
    } finally {
      setScheduling(false)
    }
  }

  return (
    <CreativeDialog open={open} label="Review Studio" onDismiss={close}>
      <div className="bg-white rounded-2xl w-full max-w-5xl shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-slate-200">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">Review Studio · {currentProperty.name}</h3>
            {dirty && <p role="status" className="text-sm font-medium text-amber-800">Unsaved edits · Kept while you switch Content tabs</p>}
            {detail && (
              <p className="text-sm text-slate-500">
                Revision {revision?.revision_number ?? '—'} ·{' '}
                <span
                  className={
                    isApproved
                      ? 'text-green-600'
                      : isPending
                        ? 'text-amber-600'
                        : 'text-slate-500'
                  }
                >
                  {revision?.approval_status ?? 'unknown'}
                </span>
              </p>
            )}
          </div>
          <button aria-label="Close review" disabled={busy} onClick={close} className="p-2 text-slate-400 hover:text-slate-600">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          <button className="rounded-lg border px-3 py-2 text-sm" disabled={busy} onClick={()=>{if(dirty)setDiscarding(true);else void load()}} aria-label="Reload saved revision">Refresh</button>
          {discarding && <div role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            Reloading replaces your unsaved edits with the most recent saved revision.
            <div className="mt-2 flex flex-wrap gap-3">
              <button type="button" className="console-action" onClick={()=>setDiscarding(false)}>Keep editing</button>
              <button type="button" className="console-action" disabled={busy} onClick={()=>{discard();void load()}}>Discard and reload</button>
            </div>
          </div>}
          {error && (
            <div role="alert" className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-8 h-8 animate-spin text-violet-600" />
            </div>
          ) : detail && revision ? (
            <>
              {/* Concept + trust signals */}
              <div className="bg-slate-50 rounded-xl p-4">
                <p className="text-sm text-slate-700">
                  {detail.concept_summary}
                </p>
                <div className="flex flex-wrap gap-3 mt-3 text-xs">
                  <span className="flex items-center gap-1 text-slate-500">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {revision.authored_by_kind === 'llm' ? 'AI drafted' : 'User edited'} — you
                    approve before anything is scheduled
                  </span>
                  {unsupportedClaims.length === 0 ? (
                    <span className="flex items-center gap-1 text-green-600">
                      <BookOpenCheck className="w-3.5 h-3.5" />
                      Sensitive claim citations are present
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-red-600">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {unsupportedClaims.length} claim(s) missing sources — approval is blocked
                    </span>
                  )}
                </div>
              </div>

              {parsed?.success ? <SourceReview propertyId={propertyId} onDraftChanged={setSourceEdits}
                key={revision.id+':'+sourceVersion} packageId={packageId} revisionId={revision.id}
                content={parsed.data} invalidCaption={!valid} onSaving={setSavingSources}
                onStatus={setSourcesReady} onSaved={()=>{discard();void load();onChanged()}}/>
              : <p role="alert">This revision contains invalid fields. Refresh the saved revision before approving or scheduling.</p>}
              {/* Claims with citations */}
              {revision.claims.length > 0 && (
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 mb-2">
                    Factual claims
                  </h4>
                  <ul className="space-y-1.5">
                    {revision.claims.map((claim, index) => (
                      <li
                        key={index}
                        className="flex items-start gap-2 text-sm bg-slate-50 rounded-lg px-3 py-2"
                      >
                        {claim.citations.length > 0 ? (
                          <CheckCircle className="w-4 h-4 text-green-500 mt-0.5 flex-shrink-0" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-red-500 mt-0.5 flex-shrink-0" />
                        )}
                        <div>
                          <span className="text-slate-700">{claim.text}</span>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {CLAIM_LABELS[claim.type] || claim.type}
                            {claim.citations.length > 0 && (
                              <> · sources: {claim.citations.map((c) => c.sourceId).join(', ')}</>
                            )}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Validation warnings */}
              {validationIssues.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                  <ul className="text-sm text-amber-800 space-y-1">
                    {validationIssues.map((issue, index) => (
                      <li key={index}>
                        <span className="font-medium">{issue.platform}:</span> {issue.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Channel variants side by side */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {detail.variants.map((variant) => {
                  const isEditing = editingVariantId === variant.id
                  const caption = editedCaptions[variant.id] ?? variant.caption
                  const preview = publicationPreview(variant)
                  return (
                    <div
                      key={variant.id}
                      className="border border-slate-200 rounded-xl p-4 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-slate-900 capitalize">
                          {variant.platform}
                          <span className="ml-2 text-xs font-normal text-slate-500">
                            {variant.content_format} · {variant.variant_key}
                          </span>
                        </span>
                        {(isPending||isApproved||revision.approval_status==='denied') && (
                          <button disabled={busy} aria-label={`Edit ${variant.platform} caption`}
                            onClick={() =>
                              setEditingVariantId(isEditing ? null : variant.id)
                            }
                            className="text-slate-400 hover:text-violet-600"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                        )}
                      </div>

                      <AttachedMedia variant={variant}/>
                      {preview.issue && <p className="text-sm text-amber-900">{preview.issue}</p>}
                      {isEditing ? (
                        <textarea aria-label={`${variant.platform} caption`}
                          disabled={busy}
                          aria-invalid={!caption.trim()}
                          value={caption}
                          onChange={(event) =>
                            setEditedCaptions((prev) => ({
                              ...prev,
                              [variant.id]: event.target.value,
                            }))
                          }
                          rows={5}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
                        />
                      ) : (
                        <p className="text-sm text-slate-700 whitespace-pre-wrap">
                          {caption}
                        </p>
                      )}

                      {!caption.trim() && <p role="alert" className="text-sm text-red-700">Enter a caption before saving this revision.</p>}
                      {variant.hashtags.length > 0 && (
                        <p className="text-xs text-violet-600">
                          {variant.hashtags.map((tag) => tag.startsWith('#')?tag:'#'+tag).join(' ')}
                        </p>
                      )}
                      {variant.call_to_action && (
                        <p className="text-sm text-slate-600">Suggested call to action · {variant.call_to_action}. Include it in the caption to publish it.</p>
                      )}
                      {variant.link_url && <p className="break-all text-sm text-slate-600">{preview.link?'Attached link':'Reference only · include in caption if needed'} · {variant.link_url}</p>}
                      {variant.overlay_text.length > 0 && (
                        <p className="text-xs text-slate-500">
                          Overlays: {variant.overlay_text.join(' · ')}
                        </p>
                      )}
                      {variant.storyboard.length > 0 && (
                        <ol className="text-xs text-slate-500 list-decimal list-inside space-y-1">
                          {variant.storyboard.map((frame) => (
                            <li key={frame.index}>{frame.description}</li>
                          ))}
                        </ol>
                      )}
                      {variant.subtitle_text && (
                        <p className="text-xs text-slate-500 line-clamp-3">
                          Subtitles: {variant.subtitle_text}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>

              {/* Save edits → new revision */}
              {shortNote && <p role="alert" className="text-sm text-amber-900">Write at least three characters or leave the note blank.</p>}
              {hasEdits && <label className="block text-sm">Revision note (optional)<input disabled={busy} value={reviewNote} onChange={event=>setReviewNote(event.target.value)} maxLength={2000} className="mt-1 block w-full rounded-lg border bg-transparent px-3 py-2"/></label>}
              {hasEdits && (
                <div className="flex flex-wrap gap-3 items-center justify-between bg-violet-50 border border-violet-200 rounded-lg p-3">
                  <p className="text-sm text-violet-800">
                    Saving edits creates a new revision — prior approvals and schedules for the old
                    text are superseded automatically.
                  </p>
                  <button type="button" className="console-action" disabled={busy} onClick={() => {setEditedCaptions({});setEditingVariantId(null);if(!isPending)setReviewNote('')}}>Discard caption edits</button>
                  {sourceEdits && <p className="text-sm">Save the refreshed revision in Sources to include both changes, or discard your source edits.</p>}
                  <button
                    onClick={saveEditsAsNewRevision}
                    disabled={busy || !valid || shortNote || sourceEdits}
                    className="flex items-center gap-1.5 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm hover:bg-violet-700 flex-shrink-0"
                  >
                    {saving ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    Save as revision {revision.revision_number + 1}
                  </button>
                </div>
              )}

              {/* Approval */}
              {isPending && !hasEdits && (
                <div className="border-t border-slate-200 pt-4 space-y-3">
                  <h4 className="text-sm font-semibold text-slate-900">
                    Approval decision
                  </h4>
                  <input
                    value={reviewNote}
                    onChange={(event) => setReviewNote(event.target.value)}
                    aria-label="Review note" maxLength={2000} disabled={busy} placeholder="Optional for approval; explain what must change when rejecting"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={() => submitReview('approved')}
                      disabled={
                        busy || !valid || shortNote || !sourcesReady || sourceEdits ||
                        unsupportedClaims.length > 0 ||
                        validationIssues.length > 0
                      }
                      className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium ${
                        unsupportedClaims.length > 0 || validationIssues.length > 0
                          ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                          : 'bg-primary text-primary-foreground hover:brightness-95'
                      }`}
                    >
                      {reviewing === 'approved' ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle className="w-4 h-4" />
                      )}
                      Approve this exact revision
                    </button>
                    <button
                      onClick={() => submitReview('denied')}
                      disabled={busy || sourceEdits || shortNote || !reviewNote.trim()}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium text-red-600 border border-red-200 hover:bg-red-50"
                    >
                      {reviewing === 'denied' ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <ThumbsDown className="w-4 h-4" />
                      )}
                      Deny
                    </button>
                  </div>
                </div>
              )}

              {/* Scheduling — only for the approved current revision */}
              {isApproved && (
                <div className="border-t border-slate-200 pt-4 space-y-3">
                  <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                    <Calendar className="w-4 h-4" /> Schedule publications
                  </h4>
                  <div className="space-y-3">
                    {accountProblem ? <p role="alert" className="text-sm">Account status unavailable. Save your edits and refresh this revision before scheduling.</p> : eligibleConnections.length === 0 && <p className="text-sm">No matching account is connected. Close this review and open Connections to authorize a destination.</p>}
                  {eligibleConnections.map((connection) => {
                      const platform = channelKey(connection.platform)
                      const variants = detail.variants.filter(
                        (variant) => variant.platform === platform
                      )
                      return (
                        <div
                          key={connection.id}
                          className="rounded-lg border border-slate-200 p-3"
                        >
                          <p className="text-sm font-medium capitalize mb-2">
                            {platform} · {connection.account_username || connection.account_name || connection.account_id}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {variants.map((variant) => {
                              const target = `${connection.id}:${variant.id}`
                              const selected = scheduleTargets.includes(target)
                              const alreadyScheduled = hasPublication(detail.publications, connection.id, variant.id)
                              return (
                                <button
                                  key={variant.id}
                                  type="button"
                                  onClick={() =>
                                    setScheduleTargets((current) =>
                                      selected
                                        ? current.filter((value) => value !== target)
                                        : [...current, target]
                                    )
                                  }
                                  disabled={busy || alreadyScheduled} aria-pressed={selected}
                                  className={`px-3 py-1.5 rounded-full text-xs border ${
                                    alreadyScheduled
                                      ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                      : selected
                                        ? 'bg-violet-600 text-white border-violet-600'
                                        : 'border-slate-300'
                                  }`}
                                >
                                  {variant.content_format} #{variant.sequence_index + 1}
                                  {alreadyScheduled && ' (scheduled)'}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <label className="block space-y-2 text-sm">Publication time in {Intl.DateTimeFormat().resolvedOptions().timeZone}
                    <input disabled={busy}
                      aria-label="Publication schedule time" type="datetime-local"
                      value={scheduleAt}
                      onChange={(event) => {setNow(Date.now());setScheduleAt(event.target.value)}}
                      className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
                    />
                  </label>
                  <details><summary className="cursor-pointer text-sm">Optional experiment</summary>
                  <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2">
                    <input aria-label="Experiment key" maxLength={200} disabled={busy}
                      value={experimentKey}
                      onChange={(event) => setExperimentKey(event.target.value)}
                      placeholder="Optional experiment key"
                      className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-sm"
                    />
                    <select
                      value={experimentGroup}
                      onChange={(event) =>
                        setExperimentGroup(event.target.value as 'control' | 'treatment')
                      }
                      disabled={busy || !experimentKey.trim()} aria-label="Experiment group"
                      className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-sm disabled:opacity-50"
                    >
                      <option value="treatment">Treatment</option>
                      <option value="control">Control</option>
                    </select>
                  </div>
                  </details>
                  {hasEdits || sourceEdits ? <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Unsaved edits. Save and approve a new revision, or discard your edits to schedule the approved version.</p> :
                    destinations.length > 0 && <section aria-label="Final publication preview" className="space-y-3 rounded-xl border bg-stone-50 p-4 text-sm">
                      <h4 className="font-semibold">{currentProperty.name} · Approved revision {revision.revision_number}</h4>
                      <p>{scheduleAt ? new Date(scheduleAt).toLocaleString(undefined, { dateStyle:'full', timeStyle:'short' }) : 'Select a time'} · {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
                      {scheduleAt && !(Date.parse(scheduleAt) > now) && <p role="alert" className="text-red-700">Choose a future time.</p>}
                      {destinations.length>20 && <p role="alert" className="text-red-700">Choose up to 20 posts at a time.</p>}
                      {destinations.map(({connection,variant})=>{
                        const preview=publicationPreview(variant)
                        return <article key={connection.id+variant.id} className="space-y-2 break-words border-t pt-3">
                          <h5 className="font-semibold">{variant.platform} · {connection.account_username || connection.account_name || connection.account_id} · {variant.content_format}</h5>
                          <p className="whitespace-pre-wrap">{preview.caption}</p>
                          {preview.link && <p>{preview.link}</p>}
                          {preview.issue && <p role="alert" className="text-red-700">{preview.issue}</p>}
                          <AttachedMedia variant={variant}/>
                        </article>
                      })}
                    </section>}
                    <button
                      onClick={submitSchedule}
                      disabled={!canSchedule(now)}
                      className="flex items-center gap-1.5 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm hover:bg-violet-700 disabled:opacity-50"
                    >
                      {scheduling ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Calendar className="w-4 h-4" />
                      )}
                      Schedule
                    </button>
                </div>
              )}

              {/* Existing publications for this package */}
              {detail.publications.length > 0 && (
                <div className="border-t border-slate-200 pt-4">
                  <h4 className="text-sm font-semibold text-slate-900 mb-2">
                    Publications
                  </h4>
                  <ul className="space-y-1.5 text-sm">
                    {detail.publications.map((publication) => (
                      <li
                        key={publication.id}
                        className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 rounded-lg px-3 py-2"
                      >
                        <span className="break-words text-slate-700">
                          {publication.platform} · {connections.find(c=>c.id===publication.connection_id)?.account_username || connections.find(c=>c.id===publication.connection_id)?.account_name || 'Saved account'} · {formatWhen(publication.scheduled_for)}
                        </span>
                        <div className="flex items-center gap-2">
                          {['failed','reconciling','publishing'].includes(publication.status)&&<details className="max-w-md"><summary className="cursor-pointer text-xs text-amber-700">Review saved evidence</summary>{dirty||busy?<p>Save or discard your edits before changing this publication.</p>:<PublicationRecovery publicationId={publication.id} onSaved={()=>void load()}/>}</details>}
                          {['scheduled', 'queued'].includes(publication.status) && (
                            <button
                              type="button"
                              disabled={dirty || busy} onClick={() => setCancelId(cancelId===publication.id ? null : publication.id)}
                              className="text-sm text-red-700 hover:underline"
                            >
                              {cancelId===publication.id?'Keep scheduled':'Cancel'}
                            </button>
                          )}
                          <span
                            className={`text-xs px-2 py-0.5 rounded-full ${
                              publication.status === 'published'
                                ? 'bg-green-100 text-green-700'
                                : publication.status === 'failed'
                                  ? 'bg-red-100 text-red-700'
                                  : publication.status === 'cancelled'
                                    ? 'bg-slate-100 text-slate-500'
                                    : 'bg-amber-100 text-amber-700'
                            }`}
                          >
                            {publication.status}
                          </span>
                        </div>
                        {cancelId===publication.id && <div className="w-full rounded-lg border border-red-200 bg-white p-3">
                          <p>Cancel this scheduled post for {currentProperty.name}?</p>
                          <p className="my-2 whitespace-pre-wrap break-words">{detail.variants.find(v=>v.id===publication.variant_id)?.caption}</p>
                          <button type="button" className="console-action text-red-700" disabled={dirty || busy} onClick={()=>void updatePublication(publication.id,'cancel')}>Cancel publication</button>
                        </div>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-slate-500 py-8 text-center">Package not found.</p>
          )}
        </div>
      </div>
    </CreativeDialog>
  )
}
