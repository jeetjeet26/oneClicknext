'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle, Clock, FileEdit, Loader2, RefreshCw, XCircle } from 'lucide-react'
import {SavedDraft} from './SavedDraft'
import {GenerationRequests} from './GenerationRequests'
import { BriefBuilder } from './BriefBuilder'
import { ReviewStudio } from './ReviewStudio'

interface PackageSummary {
  id: string
  status: string
  concept_summary: string | null
  created_at: string
  currentRevision: {
    id: string
    revision_number: number
    approval_status: string
  } | null
  variants: Array<{ platform: string }>
  publications: Array<{ status: string }>
}

interface CampaignWorkspaceProps {
  active?:boolean
  onConnections?:()=>void
  propertyId: string
  initialAssetId?:string
  initialBriefId?:string
}

const PACKAGE_STATUS: Record<string, { label: string; className: string; icon: typeof Clock }> = {
  draft: { label: 'Draft', className: 'bg-slate-100 text-slate-600', icon: FileEdit },
  in_review: { label: 'Awaiting review', className: 'bg-amber-100 text-amber-700', icon: Clock },
  approved: { label: 'Approved', className: 'bg-green-100 text-green-700', icon: CheckCircle },
  scheduled: { label: 'Scheduled', className: 'bg-blue-100 text-blue-700', icon: Clock },
  published: { label: 'Published', className: 'bg-green-100 text-green-700', icon: CheckCircle },
  archived: { label: 'Archived', className: 'bg-slate-100 text-slate-500', icon: XCircle },
}

export function CampaignWorkspace({ active=true,onConnections,propertyId,initialAssetId,initialBriefId }: CampaignWorkspaceProps) {
  const [building,setBuilding] = useState(Boolean(initialAssetId))
  const [drafts,setDrafts] = useState<string[]>([])
  const onDraft = useCallback((id:string, dirty:boolean) => {
    setDrafts(ids => ids.includes(id) === dirty ? ids : dirty ? [...ids,id] : ids.filter(other=>other!==id))
  },[])
  const controller=useRef<AbortController|null>(null)
  const [generationRefresh,setGenerationRefresh]=useState(0)
  const [error,setError]=useState<string|null>(null)
  const [packages, setPackages] = useState<PackageSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [openPackageId, setOpenPackageId] = useState<string | null>(null)

  const load = useCallback(async () => {
    controller.current?.abort();const current=new AbortController();controller.current=current
    setLoading(true);setError(null)
    try {
      const res = await fetch(`/api/forgestudio/packages?propertyId=${propertyId}`,{signal:current.signal})
      const data = await res.json()
      if(!res.ok)throw new Error(data.error||'Saved campaigns could not be loaded.')
      if(!current.signal.aborted)setPackages(data.packages || [])
    } catch(error) {
      if(!current.signal.aborted){setError(error instanceof Error?error.message:'Saved campaigns could not be loaded.');setPackages([])}
    } finally {
      if(!current.signal.aborted)setLoading(false)
    }
  }, [propertyId])

  useEffect(() => {
    const task = window.setTimeout(()=>void load(), 0)
    return()=>{window.clearTimeout(task);controller.current?.abort()}
  }, [load])

  return (
    <div className="space-y-6">
      {initialBriefId&&<SavedDraft key={`${propertyId}:${initialBriefId}`} propertyId={propertyId} briefId={initialBriefId} onRequestChanged={()=>setGenerationRefresh(v=>v+1)} onGenerated={({packageId})=>{void load();setOpenPackageId(packageId)}}/>}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div><h2 className="text-lg font-semibold text-slate-900">Campaigns</h2><p className="mt-1 text-sm text-slate-600">Draft copy for any channel before connecting accounts. Only an approved revision can be scheduled.</p>
            {!loading && !error && <p className="text-sm text-slate-600">{packages.filter(pkg=>pkg.currentRevision?.approval_status==='pending').length} awaiting review · {packages.length} recent campaigns</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="console-action console-action-primary" aria-controls="campaign-brief" aria-expanded={building} onClick={()=>setBuilding(v=>!v)}>{building?'Hide brief':'New brief'}</button>
          <button
            onClick={load}
            className="flex items-center gap-2 px-3 py-1.5 text-sm text-slate-600 hover:text-slate-900"
          >
            <RefreshCw className="w-4 h-4" /> Reload saved campaigns
          </button>
          </div>
        </div>
        {drafts.map(id=><button type="button" className="mb-3 block w-full rounded-lg border border-amber-200 bg-amber-50 p-3 text-left text-sm text-amber-900" key={id} onClick={()=>setOpenPackageId(id)}>Resume unsaved edits · {packages.find(pkg=>pkg.id===id)?.concept_summary || 'Campaign revision'}</button>)}
        <div id="campaign-brief" hidden={!building} className="mb-5">
      <BriefBuilder active={active && building} onConnections={onConnections} initialAssetId={initialAssetId}
        propertyId={propertyId}
        onRequestChanged={()=>setGenerationRefresh(value=>value+1)}
        onGenerated={({ packageId }) => {
          setBuilding(false)
          void load()
          setOpenPackageId(packageId)
        }}
      />

        </div>
        {error&&<p role="alert" className="mb-3 rounded-lg border border-amber-300 p-3 text-sm">{error} Use Reload saved campaigns to recover.</p>}
        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="w-7 h-7 animate-spin text-violet-600" />
          </div>
        ) : error ? null : packages.length === 0 ? (
          <p className="text-sm text-slate-500 bg-slate-50 rounded-xl p-6 text-center">
            Choose New brief to draft your first campaign. You can connect accounts later, before scheduling.
          </p>
        ) : (
          <div className="space-y-3">
            {[...packages].sort((a,b)=>Number(b.currentRevision?.approval_status==='pending')-Number(a.currentRevision?.approval_status==='pending')).map((pkg) => {
              const status = PACKAGE_STATUS[pkg.status] ?? PACKAGE_STATUS.draft
              const StatusIcon = status.icon
              const publishedCount = pkg.publications.filter(
                (publication) => publication.status === 'published'
              ).length
              return (
                <button
                  key={pkg.id}
                  onClick={() => setOpenPackageId(pkg.id)}
                  className="w-full text-left bg-white border border-slate-200 rounded-xl p-4 hover:border-violet-300 transition-colors"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 truncate">
                        {pkg.concept_summary || 'Untitled concept'}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-slate-500">
                        <span>
                          Rev {pkg.currentRevision?.revision_number ?? '—'} ·{' '}
                          {pkg.currentRevision?.approval_status ?? 'none'}
                        </span>
                        <span className="capitalize">
                          {pkg.variants.map((variant) => variant.platform).join(', ')}
                        </span>
                        {pkg.publications.length > 0 && (
                          <span>
                            {publishedCount}/{pkg.publications.length} published
                          </span>
                        )}
                        <span>{new Date(pkg.created_at).toLocaleDateString()}</span>
                      </div>
                    </div>
                    <span
                      className={`flex items-center gap-1 text-xs px-2.5 py-1 rounded-full flex-shrink-0 ${status.className}`}
                    >
                      <StatusIcon className="w-3 h-3" />
                      {status.label}
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </div>

      <GenerationRequests key={propertyId} propertyId={propertyId} refreshKey={generationRefresh} onGenerated={({packageId})=>{void load();setOpenPackageId(packageId)}}/>

      {Array.from(new Set([...drafts,...(openPackageId?[openPackageId]:[])])).map(id=>(
        <ReviewStudio key={id} open={active && id===openPackageId} onDraft={onDraft}
          propertyId={propertyId}
          packageId={id}
          onClose={() => setOpenPackageId(null)}
          onChanged={load}
        />
      ))}
    </div>
  )
}
