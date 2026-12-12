'use client'
import { formatWhen } from '@/utils/format/display'

import Image from 'next/image'
import { useCallback, useEffect, useState, useRef } from 'react'
import { Loader2, Plus, RefreshCw, Save } from 'lucide-react'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import {
  InventoryRevisionPreview,
  type InventoryPreviewBlock,
} from '@/components/siteforge/InventoryRevisionPreview'

import { labelsFor, planPayload, readPlan, planDiff, type Draft } from './manual-plan'
import { PropertyUnitsWorkbench } from '@/components/community/PropertyUnitsWorkbench'
import { confirmAction } from '@/components/ui/AppDialogs'
import { useUnsavedChanges } from '@/utils/use-unsaved-changes'
import Link from 'next/link'

type Website = {
  version: number | null
  target_domain: string | null
  created_at: string | null
  id: string
  current_artifact_version_id: string
  generation_status: string | null
}

type ImportPreview = {
  importId: string
  rows: Array<Record<string, unknown>>
  errors: Array<{ row: number; field?: string; message: string }>
  canConfirm: boolean
}

type RevisionPreview = {
  artifactId: string
  candidateContentHash: string
  inventoryContentHash: string
  capturedAt: string
  changedBlockCount: number
  blocks: InventoryPreviewBlock[]
}

export function ManualFloorPlansConsole() {
  const { currentProperty, loading: propertyLoading } = usePropertyContext()
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [plans, setPlans] = useState<Draft[]>([])
  const [original, setOriginal] = useState<Draft | null>(null)
  const [archive, setArchive] = useState<Draft | null>(null)
  const [revision, setRevision] = useState(0)
  const [reviewing, setReviewing] = useState(false)
  const editor = useRef<HTMLDivElement>(null)
  const propertyId=currentProperty.id
  const transaction = currentProperty.model?.transaction ?? 'unknown'
  const sale = transaction === 'for_sale' && currentProperty.model?.source !== 'legacy_property_type'
  const pricing = (sale || transaction === 'rental') && currentProperty.model?.source !== 'legacy_property_type'
  const labels = labelsFor(pricing ? transaction : 'unknown', drafts[0]?.key ?? '')
  const changed = original && drafts[0] ? planDiff(original, drafts[0]) : []
  useUnsavedChanges(changed.length > 0)
  const [websites, setWebsites] = useState<Website[]>([])
  const [websiteId, setWebsiteId] = useState('')
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [canManage,setCanManage] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [revisionPreview, setRevisionPreview] = useState<RevisionPreview | null>(null)

  const load = useCallback(async () => {
    if (!propertyId) return
    setLoading(true)
    setLoadFailed(false)
    setError(null)
    try {
      const response = await fetch(
        `/api/siteforge/floor-plans/manual?propertyId=${encodeURIComponent(propertyId)}`
      )
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Failed to load floor plans')
      setCanManage(body.canManage===true)
      setPlans((body.units || []).map(readPlan))
      const nextWebsites = (body.websites || []) as Website[]
      setWebsites(nextWebsites)
      setWebsiteId((current) =>
        nextWebsites.some((website) => website.id === current)
          ? current
          : nextWebsites[0]?.id || ''
      )
      setImportPreview(null)
      setRevisionPreview(null)
    } catch (cause) {
      setLoadFailed(true)
      setError(cause instanceof Error ? cause.message : 'Failed to load floor plans')
    } finally {
      setLoading(false)
    }
  }, [propertyId,setWebsiteId,setRevisionPreview])

  useEffect(() => {
    if (propertyLoading)return
    let cancelled=false
    queueMicrotask(()=>{if(!cancelled)void load()})
    return()=>{cancelled=true}
  }, [load, propertyLoading])

  const update = (key: string, field: keyof Draft, value: string) => {
    setArchive(null)
    setDrafts((rows) => rows.map((row) => row.key === key ? { ...row, [field]: value } : row))
    setImportPreview(null)
    setRevisionPreview(null)
    setNotice(null)
  }

  async function openPlan(id?:string, homesite=false) {
    if (changed.length && !(await confirmAction('Discard unsaved floor plan changes?', 'Discard changes'))) return
    const row = id ? plans.find(plan=>plan.id===id) : readPlan({})
    if (!row) { setError('Refresh inventory before editing this plan.'); return }
    // Every homesite has a separate stable identifier and price from the base plan.
    const next = homesite ? {...row, key:'homesite-'+row.key} : row
    setDrafts([next]); setOriginal(next); setArchive(null)
    setImportPreview(null); setRevisionPreview(null); setError(null); setNotice(null)
    requestAnimationFrame(()=>editor.current?.scrollIntoView({block:'start'}))
  }
  function closePlan() {
    setDrafts([]); setOriginal(null); setArchive(null); setImportPreview(null); setRevisionPreview(null)
  }
  async function confirmArchive(plan: Draft) {
    setBusy(true); setError(null)
    try {
      const response = await fetch('/api/siteforge/floor-plans/manual', {
        method:'PATCH', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({propertyId:currentProperty.id,planId:plan.id,name:plan.name,
          action:plan.active?'archive':'restore',updatedAt:plan.updatedAt,confirmed:true}),
      })
      const body=await response.json()
      if (!response.ok) throw new Error(body.error || 'Check the current status before trying again.')
      closePlan()
      setNotice(plan.name+(plan.active?' archived. Restore it from Archived plans.':' restored.'))
      await load(); setRevision(v=>v+1)
    } catch (e) { setError(e instanceof Error?e.message:'Could not confirm the inventory change.') }
    finally { setBusy(false) }
  }

  async function uploadImage(key: string, file?: File) {
    if (!file) return
    setError(null)
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) {
      setError('Choose a JPG, PNG or WebP image, up to 20 MB.')
      return
    }
    setUploading(key)
    setImportPreview(null)
    setRevisionPreview(null)
    setNotice(null)
    try {
      const form = new FormData()
      form.set('propertyId', currentProperty.id)
      form.set('category', 'floorplan')
      form.set('file', file)
      form.set('altText', `${drafts.find(row => row.key === key)?.name || 'Floor plan'} layout`)
      const response = await fetch('/api/siteforge/assets', { method: 'POST', body: form })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Image upload failed. Please try again.')
      if (!body.asset?.url || !body.asset?.id) throw new Error('The upload did not return an image. Please try again.')
      setDrafts(rows => rows.map(row => row.key === key ? { ...row, imageUrl: body.asset.url, imageAssetId: body.asset.id, imageAlt:row.name + ' floor plan' } : row))
      setNotice('Image uploaded. Review and save the floor plan to attach it.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Image upload failed. Please try again.')
    } finally {
      setUploading(null)
    }
  }

  async function previewChanges() {
    const row=drafts[0]
    if (!row?.name.trim() || row.bedrooms === '') {setError('Enter a plan name and number of bedrooms. Enter 0 for a studio.');return}
    if (!changed.length) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/siteforge/floor-plans/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          propertyId: currentProperty.id,
          sourceType: 'manual',
          sourceIdentity: 'property-console',
          base: row.id ? {id:row.id, updatedAt:row.updatedAt} : null,
          rows: [{ ...planPayload(row), sourceUpdatedAt: new Date().toISOString() }],
        }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Preview failed')
      setImportPreview(body)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preview failed')
    } finally {
      setBusy(false)
    }
  }

  async function confirmChanges() {
    if (!importPreview?.canConfirm) return
    setBusy(true)
    setError(null)
    try {
      const response = await fetch('/api/siteforge/floor-plans/import/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          propertyId: currentProperty.id,
          importId: importPreview.importId,
        }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Confirmation failed')
      setNotice(drafts[0].name + " saved. Your website has not changed.")
      closePlan()
      await load()
      setRevision(v=>v+1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Confirmation failed')
    } finally {
      setBusy(false)
    }
  }

  async function previewWebsiteRefresh() {
    if (!websiteId) return
    setBusy(true)
    setError(null)
    try {
      const response = await fetch('/api/siteforge/floor-plans/revision/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ propertyId: currentProperty.id, websiteId }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Website preview failed')
      setRevisionPreview(body)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Website preview failed')
    } finally {
      setBusy(false)
    }
  }

  async function publishWebsiteRefresh() {
    if (!revisionPreview || !websiteId) return
    setBusy(true)
    setError(null)
    try {
      const response = await fetch('/api/siteforge/floor-plans/revision/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          propertyId: currentProperty.id,
          websiteId,
          expectedArtifactId: revisionPreview.artifactId,
          expectedCandidateContentHash: revisionPreview.candidateContentHash,
          expectedInventoryContentHash: revisionPreview.inventoryContentHash,
          capturedAt: revisionPreview.capturedAt,
        }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Website publish failed')
      setNotice(`Published inventory-only SiteForge revision ${body.version}.`)
      setRevisionPreview(null)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Website publish failed')
    } finally {
      setBusy(false)
    }
  }

  if (loading || propertyLoading) {
    return <div className="flex min-h-64 items-center justify-center"><Loader2 className="animate-spin text-indigo-600" /></div>
  }

  if (loadFailed) {
    return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
      <p>Floor plan editing could not be loaded: {error}</p>
      <button type="button" onClick={() => void load()} className="mt-2 underline">Retry loading floor plan editing</button>
    </div>
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-700">{notice}</div>}

      <section className="console-panel space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-xl font-semibold">{sale ? 'Plans and homesites' : 'Floor plans'}</h2>
            <p className="text-sm text-muted-foreground">{pricing ? sale ? 'Keep starting prices separate from individual homesite asking prices.' : 'Enter monthly base rent. List lease terms and fees separately.' : 'You can collect plans and images before entering a residential price.'}</p>
          </div>
          {canManage?<div className="flex flex-wrap gap-2">
            <button type="button" className="console-action console-action-primary" disabled={busy||reviewing||!!uploading} onClick={()=>openPlan()}><Plus size={16}/> Add floor plan</button>
            {sale && <button className="console-action" disabled={busy||reviewing||!!uploading} onClick={()=>openPlan(undefined,true)}>Add homesite</button>}
          </div>:<p className="text-sm text-muted-foreground">A community manager can change inventory.</p>}
        </div>
        {!pricing && <p className="text-sm">{currentProperty.model?.source==='legacy_property_type' ? (transaction==='for_sale'?'For sale':'Rental')+' is suggested by the building style. ' : 'Price basis unconfirmed. '}<Link className="underline" href={`/dashboard/properties/${currentProperty.id}/edit#purpose`}>Review community purpose</Link> before changing prices or inquiry links.</p>}
        {plans.some(p=>!p.active)&&<details><summary className="cursor-pointer text-sm font-medium">Archived plans ({plans.filter(p=>!p.active).length})</summary>
          {plans.filter(p=>!p.active).map(plan=><div key={plan.key} className="mt-3 flex flex-wrap items-center justify-between gap-3">{plan.name}<button className="console-action" disabled={!canManage||busy||reviewing||!!drafts.length} onClick={()=>setArchive(plan)}>Restore {plan.name}</button></div>)}
        </details>}
        <div ref={editor} className="scroll-mt-3 space-y-3">
          {drafts.map((row) => (
            <fieldset disabled={busy || !!uploading} key={row.key} className="grid gap-3 rounded-lg border border-slate-200 p-4 md:grid-cols-4">
              <legend className="px-2 text-sm font-medium text-slate-700">{row.name || 'New floor plan'}</legend>
              <Field label="Name" value={row.name} required onChange={(value) => update(row.key, 'name', value)} />
              <Field label="Beds" value={row.bedrooms} type="number" required onChange={(value) => update(row.key, 'bedrooms', value)} />
              <Field label="Baths" value={row.bathrooms} type="number" step="0.5" onChange={(value) => update(row.key, 'bathrooms', value)} />
              <Field label={labels.sqft} value={row.sqft} type="number" onChange={(value) => update(row.key, 'sqft', value)} />
              <Field label={labels.sqftMax} value={row.sqftMax} type="number" onChange={(value)=>update(row.key,'sqftMax',value)} />
              <p className="md:col-span-4 text-sm text-muted-foreground">For an exact value, enter it in both boxes. Leave an unknown bound empty.</p>
              <Field label={labels.rent} readOnly={!pricing} value={row.rent} type="number" step="0.01" onChange={(value) => update(row.key, 'rent', value)} />
              <Field label={labels.rentMax} value={row.rentMax} type="number" step="0.01" readOnly={!pricing} onChange={(value)=>update(row.key,'rentMax',value)} />
              <Field label="Available count" value={row.availableCount} type="number" onChange={(value) => update(row.key, 'availableCount', value)} />
              <div className="space-y-2 md:col-span-4">
                <label className="block text-sm font-medium text-slate-700">
                  Floorplan image
                  <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || !!uploading} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void uploadImage(row.key, file) }} className="mt-2 block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-4 file:py-2 file:font-medium file:text-indigo-700" />
                </label>
                <p className="text-xs text-slate-500">Upload a JPG, PNG or WebP image, up to 20 MB.</p>
                {uploading === row.key && <p role="status" className="text-sm text-indigo-700">Uploading floorplan image…</p>}
                {row.imageUrl && <Image src={row.imageUrl} alt={`${row.name || 'Floor plan'} layout`} width={640} height={480} unoptimized className="max-h-64 w-auto max-w-full rounded-lg border border-slate-200 object-contain" />}
              </div>
              <Field label="Availability URL" value={row.availabilityUrl} type="url" onChange={(value) => update(row.key, 'availabilityUrl', value)} />
              <Field label={labels.applyUrl} readOnly={!pricing} value={row.applyUrl} type="url" onChange={(value) => update(row.key, 'applyUrl', value)} />
              <Field label="Effective" value={row.effectiveAt} type="datetime-local" onChange={(value) => update(row.key, 'effectiveAt', value)} />
              <p className="text-sm">Confirmed through {row.expiresAt?formatWhen(new Date(row.expiresAt).toISOString()):'an unspecified date'}. Set expiry when reviewing the saved plan details.</p>
              <label className="md:col-span-3 text-sm font-medium text-slate-700">
                {labels.specials}
                <textarea value={row.specials} onChange={(event) => update(row.key, 'specials', event.target.value)} maxLength={2000} rows={2} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" />
              </label>
              {row.imageUrl&&<Field label="Image description" value={row.imageAlt} onChange={value=>update(row.key,'imageAlt',value)} />}
            </fieldset>
          ))}
          {!!drafts.length&&<div className="flex flex-wrap gap-3">
            <button className="console-action console-action-primary" disabled={busy||!!uploading||!changed.length} onClick={previewChanges}><Save size={16}/>Review changes</button>
            <button className="console-action" disabled={busy||!!uploading} onClick={async()=>{if (!changed.length||await confirmAction('Discard unsaved floor plan changes?', 'Discard changes')) closePlan()}}>Cancel</button>
            {original?.id&&<button className="console-action text-red-700" disabled={busy||!!uploading||!!changed.length} onClick={()=>setArchive(original)}>Archive {original.name}</button>}
          </div>}
          {archive&&<div role="group" aria-label="Confirm inventory change" className="space-y-2 rounded-lg border border-amber-400 p-4">
            <p className="font-medium">{archive.active?'Archive':'Restore'} {archive.name} in {currentProperty.name}?</p>
            <p className="text-sm">Only this plan will change. Archived plans remain available for restoration. Website publication is separate.</p>
            <button className="console-action mr-3" disabled={busy} onClick={()=>setArchive(null)}>Cancel</button>
            <button className="console-action console-action-primary" disabled={busy} onClick={()=>void confirmArchive(archive)}>Confirm {archive.active?'archive':'restore'}</button>
          </div>}
          {importPreview&&original&&drafts[0]&&<section className="space-y-3 rounded-xl border p-4" aria-live="polite">
            <h3 className="font-semibold">{original.id?'Update':'Add'} {drafts[0].name} · {currentProperty.name}</h3>
            {importPreview.errors.map((e,i)=><p key={i} className="text-sm text-red-700">{e.message.replaceAll('rentMax',labels.rentMax).replaceAll('rentMin',labels.rent).replaceAll('sqftMax',labels.sqftMax).replaceAll('sqftMin',labels.sqft)}</p>)}
            <dl className="divide-y">{changed.map(k=><div key={k} className="grid gap-2 py-2 text-sm sm:grid-cols-3"><dt className="font-medium">{labels[k]}</dt><dd className="break-all">Before · {original[k]||'Empty'}</dd><dd className="break-all">After · {drafts[0][k]||'Empty'}</dd></div>)}</dl>
            <p className="text-sm">Other plans and the published website will stay unchanged.</p>
            {importPreview.canConfirm&&<button className="console-action console-action-primary" disabled={busy||!!uploading} onClick={confirmChanges}>Save {drafts[0].name}</button>}
          </section>}
        </div>
      </section>
      <div inert={!!drafts.length||!!archive||busy} className={drafts.length||archive?'opacity-60':''}>
        <PropertyUnitsWorkbench key={revision} propertyId={currentProperty.id} allowCreate={false} onEditing={setReviewing} onManualEdit={canManage?id=>void openPlan(id):undefined}/>
      </div>
      <details inert={!!drafts.length||!!archive||reviewing} className="console-panel p-5">
        <summary className="cursor-pointer font-semibold">Publish inventory changes to a website</summary>
        <section className="mt-4">
        <p className="mt-1 text-sm text-slate-500">Update floor plan prices and availability on an existing website. Its design and other content stay unchanged.</p>
        {websites.length ? (
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label className="text-sm font-medium text-slate-700">
              Website
              <select value={websiteId} onChange={(event) => { setWebsiteId(event.target.value); setRevisionPreview(null) }} className="mt-1 block w-full max-w-full rounded-lg border border-slate-300 px-3 py-2 font-normal">
                {websites.map((website, index) => (
                  <option key={website.id} value={website.id}>
                    {website.target_domain || currentProperty.name} · {website.version ? `Version ${website.version}` : 'Website'}
                    {website.created_at ? ` · ${formatWhen(website.created_at)}` : ''}
                    {' · '}{(website.generation_status || 'Status unknown').replaceAll('_', ' ')} · #{index + 1}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy || !!uploading || !websiteId || !!drafts.length} onClick={previewWebsiteRefresh} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              <RefreshCw size={16} /> Preview website changes
            </button>
          </div>
        ) : <p className="mt-4 rounded-lg bg-amber-50 p-4 text-sm text-amber-800">This community has no website version to update yet.</p>}

        {revisionPreview && (
          <div className="mt-6 space-y-4">
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900">
              Check all {revisionPreview.changedBlockCount} affected sections before publishing to the selected website.
            </div>
            <InventoryRevisionPreview blocks={revisionPreview.blocks} />
            <button disabled={busy || !!uploading} onClick={publishWebsiteRefresh} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              Publish these inventory changes
            </button>
          </div>
        )}
      </section>
      </details>
    </div>
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  step,
  required,
  readOnly,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  step?: string
  required?: boolean
  readOnly?: boolean
}) {
  return (
    <label className="text-sm font-medium text-slate-700">
      {label}
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        type={type}
        step={step}
        readOnly={readOnly}
        required={required}
        min={type === 'number' ? 0 : undefined}
        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
      />
    </label>
  )
}
