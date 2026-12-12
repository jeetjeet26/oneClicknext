'use client'
import { publicationPreview } from '@/utils/forgestudio/editor-state'
import { useUnsavedChanges } from '@/utils/use-unsaved-changes'
import { confirmAction } from '@/components/ui/AppDialogs'
import {PublicationRecovery} from './PublicationRecovery'
import {savedEditorialRequest} from '@/utils/forgestudio/client'

import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  Calendar,
  CheckCircle,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
} from 'lucide-react'

interface PublicationRow {
  id: string
  platform: string
  status: string
  scheduled_for: string
  updated_at:string
  timezone: string
  attempt_count: number
  max_attempts: number
  last_error: string | null
  remote_post_url: string | null
  published_at: string | null
  social_content_variants: Parameters<typeof publicationPreview>[0] | null
  social_connections: {
    account_name: string
    account_username: string | null
  } | null
}

interface PublicationCalendarProps {
  propertyId: string
  refreshTrigger?: number
  onDraft?: (dirty:boolean)=>void
}

const STATUS_STYLES: Record<string, { label: string; className: string }> = {
  scheduled: { label: 'Scheduled', className: 'bg-blue-100 text-blue-700' },
  queued: { label: 'Queued', className: 'bg-blue-100 text-blue-700' },
  publishing: { label: 'Publishing…', className: 'bg-amber-100 text-amber-700' },
  reconciling: { label: 'Needs review', className: 'bg-amber-100 text-amber-700' },
  published: { label: 'Published', className: 'bg-green-100 text-green-700' },
  failed: { label: 'Failed', className: 'bg-red-100 text-red-700' },
  cancelled: { label: 'Cancelled', className: 'bg-slate-100 text-slate-500' },
}

export function PublicationCalendar({ propertyId, refreshTrigger, onDraft }: PublicationCalendarProps) {
  const [view,setView]=useState<'upcoming'|'history'>('upcoming')
  const [publications, setPublications] = useState<PublicationRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rescheduleId, setRescheduleId] = useState<string | null>(null)
  const [rescheduleAt, setRescheduleAt] = useState('')
  const [nextCursor,setNextCursor]=useState<string|null>(null)
  const [loadingMore,setLoadingMore]=useState(false)
  const [reviewId,setReviewId]=useState<string|null>(null)
  const [notice,setNotice] = useState('')

  const [now,setNow] = useState(()=>Date.now())
  useUnsavedChanges(Boolean(rescheduleAt))
  useEffect(()=>{onDraft?.(Boolean(rescheduleAt))},[rescheduleAt,onDraft])
  useEffect(()=>{
    if(!rescheduleAt)return
    const timer=setInterval(()=>setNow(Date.now()),10000)
    return ()=>clearInterval(timer)
  },[rescheduleAt])
  const load = useCallback(async (signal?:AbortSignal,cursor?:string) => {
    if(cursor)setLoadingMore(true);else setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/forgestudio/publications?${new URLSearchParams({propertyId,view,...(cursor?{cursor}:{})})}`,{signal})
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to load publications')
      if(!signal?.aborted){setPublications(previous=>cursor?[...previous,...(data.publications||[]).filter((row:PublicationRow)=>!previous.some(p=>p.id===row.id))]:(data.publications||[]));setNextCursor(data.nextCursor??null)}
    } catch (err) {
      if(!signal?.aborted){if(!cursor){setPublications([]);setNextCursor(null)};setError(err instanceof Error ? err.message : 'Failed to load publications')}
    } finally {
      if(!signal?.aborted){setLoading(false);setLoadingMore(false)}
    }
  }, [propertyId, view])

  useEffect(() => {
    const controller = new AbortController()
    const task = setTimeout(()=>void load(controller.signal),0)
    return()=>{clearTimeout(task);controller.abort()}
  }, [load, refreshTrigger])

  const patchPublication = async (publicationId: string, body: Record<string, unknown>) => {
    if (body.action === 'reschedule' && !(Date.parse(String(body.scheduledFor)) > new Date().getTime())) {
      setError('Choose a future publication time.')
      return
    }
    setNotice('')
    setBusyId(publicationId)
    setError(null)
    try {
      const publication=publications.find(p=>p.id===publicationId)
      if(!publication)throw new Error('Reload the saved publication before changing it.')
      const request=await savedEditorialRequest('publication-'+publicationId,{...body,expectedUpdatedAt:publication.updated_at})
      const res = await fetch(`/api/forgestudio/publications/${publicationId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Update failed')
      request.acknowledge()
      setNotice(body.action==='cancel'?'Post cancelled. Find it in History and failed posts.':'New publication time saved.')
      setRescheduleId(null)
      setRescheduleAt('')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setBusyId(null)
    }
  }

  const upcoming = publications.filter((publication) =>
    ['scheduled', 'queued', 'publishing', 'reconciling'].includes(publication.status)
  )
  const history = publications
    .filter((publication) => ['published', 'failed', 'cancelled'].includes(publication.status))
    .sort((a, b) => (a.scheduled_for < b.scheduled_for ? 1 : -1))

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-8 h-8 animate-spin text-violet-600" />
      </div>
    )
  }

  const renderRow = (publication: PublicationRow, editable: boolean) => {
    const status = STATUS_STYLES[publication.status] ?? {
      label: publication.status,
      className: 'bg-slate-100 text-slate-600',
    }
    const isBusy = busyId !== null || loadingMore
    const preview = publication.social_content_variants ? publicationPreview(publication.social_content_variants) : null
    const account = publication.social_connections?.account_username || publication.social_connections?.account_name || 'Unknown account'
    const savedTime = new Date(publication.scheduled_for).toLocaleString(undefined,{timeZone:publication.timezone}) + ' ('+publication.timezone+')'
    const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return (
      <div
        key={publication.id}
        className="bg-white border border-slate-200 rounded-xl p-4"
      >
        <div className="flex flex-col items-start justify-between gap-3 sm:flex-row">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-semibold text-slate-900 capitalize">
                {publication.platform}
              </span>
              <span className="text-xs text-slate-500">
                {account}
              </span>
              <span className={`text-xs px-2 py-0.5 rounded-full ${status.className}`}>
                {status.label}
              </span>
            </div>
            {preview ? <details className="mt-2 text-sm text-slate-700">
              <summary className="cursor-pointer truncate">View post · {publication.social_content_variants?.caption}</summary>
              <p className="mt-2 whitespace-pre-wrap break-words">{preview.caption}</p>
              {preview.link&&<p className="break-all">{preview.link}</p>}
              <div className="flex flex-wrap gap-3">{preview.media.map((url,i)=>/^https?:\/\//i.test(url)&&<a className="underline" key={url+i} target="_blank" rel="noopener noreferrer" href={url}>Open media {i+1}</a>)}</div>
            </details>:<p>Post content unavailable.</p>}
            <div className="flex flex-wrap items-center gap-3 mt-2 text-xs text-slate-500">
              <span className="flex items-center gap-1">
                <Clock className="w-3 h-3" />
                {savedTime}
              </span>
              {publication.attempt_count > 0 && (
                <span>
                  attempt {publication.attempt_count}/{publication.max_attempts}
                </span>
              )}
              {publication.remote_post_url && (
                <a
                  href={publication.remote_post_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 text-violet-600 hover:text-violet-700"
                >
                  View post <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
            {publication.last_error && (
              <p className="text-xs text-red-600 mt-1 flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" /> {publication.last_error}
              </p>
            )}
          </div>

          {editable && ['scheduled','queued'].includes(publication.status) && (
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                onClick={() => {
                  setRescheduleId(rescheduleId === publication.id ? null : publication.id)
                  setRescheduleAt('')
                }}
                disabled={isBusy || Boolean(rescheduleAt && rescheduleId!==publication.id)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg text-slate-600 hover:bg-slate-50"
              >
                Reschedule
              </button>
              <button
                onClick={async () => {
                  if (await confirmAction(`Cancel the ${publication.platform} post to ${account} scheduled for ${savedTime}?

${preview?.caption ?? ''}`, 'Cancel publication')) {
                    patchPublication(publication.id, { action: 'cancel' })
                  }
                }}
                disabled={isBusy || Boolean(rescheduleAt && rescheduleId!==publication.id)}
                className="px-2.5 py-1.5 text-xs text-red-600 border border-red-200 rounded-lg hover:bg-red-50"
              >
                {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Cancel'}
              </button>
            </div>
          )}
        </div>

        <button type="button" className="mt-3 text-sm text-violet-700 underline" onClick={()=>setReviewId(reviewId===publication.id?null:publication.id)}>Review saved evidence</button>
        {reviewId===publication.id&&<div className="mt-3"><PublicationRecovery key={publication.id} publicationId={publication.id} onSaved={()=>{setReviewId(null);setNotice('Publication review saved. Check History and failed posts for completed posts.');void load()}}/></div>}
        {rescheduleId === publication.id && (
          <div className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-slate-100">
            <label className="grid gap-1 text-sm">New time in {localZone}
            <input
              aria-label="New publication time"
              type="datetime-local"
              value={rescheduleAt}
              onChange={(event) => {setNow(Date.now());setRescheduleAt(event.target.value)}}
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900"
            /></label>
            {rescheduleAt && (Date.parse(rescheduleAt)>now ?
              <p className="text-sm">{account} · {new Date(rescheduleAt).toLocaleString(undefined,{timeZone:publication.timezone})} ({publication.timezone})</p>
              : <p role="alert" className="text-sm text-red-700">Choose a future time.</p>)}
            <button
              onClick={() =>
                rescheduleAt &&
                patchPublication(publication.id, {
                  action: 'reschedule',
                  scheduledFor: new Date(rescheduleAt).toISOString(),
                })
              }
              disabled={!(Date.parse(rescheduleAt)>now) || isBusy}
              className="px-3 py-1.5 text-sm bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50"
            >
              Save new time
            </button>
            <button disabled={isBusy} type="button" className="text-sm underline" onClick={()=>{setRescheduleAt('');setRescheduleId(null)}}>Keep original time</button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-slate-900">
            Publication schedule
          </h3>
          <p className="text-sm text-slate-500">
            Schedule approved posts in Campaigns. Move or cancel upcoming posts here.
          </p>
        </div>
        <button
          onClick={async()=>{
            if(rescheduleAt && !(await confirmAction('Discard the new time and reload the saved schedule?', 'Discard and reload')))return
            setNotice('');setRescheduleAt('');setRescheduleId(null);void load()
          }}
          aria-label="Refresh publication schedule"
          disabled={loadingMore || !!busyId}
          className="flex items-center gap-2 px-3 py-1.5 text-sm text-slate-600 hover:text-slate-900"
        >
          <RefreshCw className="w-4 h-4" /> Refresh
        </button>
      </div>

      <nav aria-label="Publication history" className="workspace-tabs">
        {(['upcoming','history'] as const).map(tab=><button key={tab} type="button"
          disabled={loadingMore || !!busyId || !!rescheduleAt} aria-current={tab===view?'page':undefined}
          onClick={()=>{
            if(view===tab)return
            setNotice('');setReviewId(null);setRescheduleId(null);setLoading(true);setView(tab)
          }}>{tab==='upcoming'?'Upcoming':'History and failed posts'}</button>)}
      </nav>
      {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-900">{notice}</p>}
      {error && <div role="alert" className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">{error}</div>}
      {view==='upcoming' ? <div>
        <h4 className="text-sm font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
          <Calendar className="w-4 h-4" /> Upcoming ({upcoming.length}{nextCursor?'+':''})
        </h4>
        {!error && !upcoming.length && <p className="text-sm text-slate-600 bg-slate-50 rounded-xl p-6 text-center">Nothing scheduled. Open an approved campaign to select accounts and a time.</p>}
        <div className="space-y-3">{upcoming.map((publication) => renderRow(publication, true))}</div>
      </div> : <div>
        <h4 className="text-sm font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
          <CheckCircle className="w-4 h-4" /> History ({history.length}{nextCursor?'+':''})
        </h4>
        {!error && !history.length && <p className="text-sm text-slate-600">No published, failed or cancelled posts yet.</p>}
        <div className="space-y-3">{history.map((publication) => renderRow(publication, false))}</div>
      </div>}
      {nextCursor&&<button disabled={loadingMore || !!busyId} onClick={()=>void load(undefined,nextCursor)} className="rounded border border-slate-300 px-4 py-2 text-sm">{loadingMore?'Loading more publications…':'Load more publications'}</button>}
    </div>
  )
}
