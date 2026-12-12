"use client"
import { CreativeDialog } from '@/components/forgestudio/CreativeDialog'
import { useUnsavedChanges } from '@/utils/use-unsaved-changes'
import { formatWhen } from '@/utils/format/display'
import {useCallback,useEffect,useRef,useState}from 'react'
import Link from 'next/link'
import {AssetGallery}from '@/components/forgestudio/AssetGallery'
import type {LibraryAsset}from '@/utils/forgestudio/asset-library'
import {savedEditorialRequest}from '@/utils/forgestudio/client'
type Version={revision:number;created_at:string;snapshot:LibraryAsset}
const button='rounded-lg border px-3 py-2 text-sm disabled:opacity-50'
async function read(query:Record<string,string>,signal?:AbortSignal){const r=await fetch('/api/brandforge/content-assets?'+new URLSearchParams(query),{signal,cache:'no-store'}),data=await r.json();if(!r.ok)throw new Error(data.error||'The brand library is unavailable.');return data}
export function BrandAssetLibrary({propertyId}:{propertyId:string}){
 const[assets,setAssets]=useState<LibraryAsset[]>([]),[cursor,setCursor]=useState<string|null>(null),[total,setTotal]=useState<number|null>(null),[search,setSearch]=useState(''),[draft,setDraft]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState(''),[selected,setSelected]=useState<LibraryAsset|null>(null),[shared,setShared]=useState(false),[notice,setNotice]=useState(''),[pending,setPending]=useState(''),[checking,setChecking]=useState(false)
 const controller=useRef<AbortController|null>(null),key='p11:brand-asset-decision:'+propertyId
 const load=useCallback(async(after?:string)=>{controller.current?.abort();const request=new AbortController();controller.current=request;setLoading(true);setError('');if(!after){setAssets([]);setCursor(null);setTotal(null)}try{const data=await read({propertyId,search,...(after?{cursor:after}:{})},request.signal);if(request.signal.aborted)return;setAssets(old=>after?[...old,...data.assets.filter((v:LibraryAsset)=>!old.some(a=>a.id===v.id))]:data.assets);setCursor(data.nextCursor);if(!after)setTotal(data.remainingCount)}catch(e){if(!request.signal.aborted)setError(e instanceof Error?e.message:'Library unavailable.')}finally{if(!request.signal.aborted)setLoading(false)}},[propertyId,search])
 useEffect(()=>{const task = window.setTimeout(()=>void load(), 0)
    return()=>{window.clearTimeout(task);controller.current?.abort()}},[load])
 useEffect(()=>{
   const task=window.setTimeout(()=>{try{setPending(localStorage.getItem(key)||'')}catch{/* Same-page recovery remains available. */}},0)
   return()=>window.clearTimeout(task)
 },[key])
 function remember(id:string){setPending(id);try{localStorage.setItem(key,id)}catch{/* Same-page recovery remains available. */}}
 function forget(){setPending('');try{localStorage.removeItem(key)}catch{/* No persisted identity. */}}
 async function checkDecision(){setChecking(true);setError('');try{const data=await read({propertyId,mode:'decision',requestId:pending});if(!data.decision){setNotice('No confirmed decision was found for this account. Reload the latest asset before making a new review.');return}const result=data.decision.result as{assetId:string;revision:number};setNotice(`Saved brand review confirmed: version ${result.revision}. Current asset status is shown in the library.`);forget();await load()}catch(e){setError(e instanceof Error?e.message:'The saved decision could not be checked.')}finally{setChecking(false)}}
 return <section aria-label="Brand asset library" className="space-y-5">
  <div><h1 className="text-2xl font-semibold">Brand assets</h1><p className="mt-2 text-sm text-slate-600">Review logos, fonts and imagery for this property. Brand approval requires cleared rights and an unexpired permission. Withdrawing approval stops new brand imports; existing brand books keep their saved sources.</p></div>
  <div className="flex flex-wrap gap-2"><Link className={button} href={`/dashboard/brandforge/${propertyId}`}>Back to brand book</Link><Link className={button} href={`/dashboard/brandforge/${propertyId}/import`}>Import brand files</Link><button className={button} onClick={()=>setShared(v=>!v)}>{shared?'Close shared file controls':'Manage files and replacements'}</button></div>
  {shared&&<section aria-label="Shared file controls" className="space-y-3 rounded-xl border p-4"><p className="text-sm">Uploads, replacements, archive and restoration use the same property library as ForgeStudio. Restored and replacement files need a new approval. Return below for BrandForge’s rights review.</p><AssetGallery key={propertyId} propertyId={propertyId}/><button className={button} onClick={()=>{setShared(false);void load()}}>Return to brand review and reload</button></section>}
  <form className="flex gap-2" onSubmit={e=>{e.preventDefault();setSelected(null);setSearch(draft.trim())}}><input aria-label="Search brand assets" className="min-w-0 flex-1 rounded-lg border bg-transparent p-2" placeholder="Search asset names" maxLength={200} value={draft} onChange={e=>setDraft(e.target.value)}/><button className={button}>Search</button><button type="button" disabled={loading} className={button} onClick={()=>{setSelected(null);void load()}} aria-label="Reload assets">Refresh</button></form>
  {pending&&<div className="rounded-lg border border-amber-300 p-3 text-sm"><p>A brand review may have been saved before its reply arrived.</p><button className={button} disabled={checking} onClick={()=>void checkDecision()}>{checking?'Checking…':'Check saved brand review'}</button></div>}
  {notice&&<p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-900">{notice}</p>}{error&&<p role="alert" className="rounded-lg border border-red-300 p-3 text-sm">{error}</p>}{loading&&<p>Loading brand assets…</p>}
  {total!==null&&<p className="text-sm text-slate-600">Showing {assets.length} of {total} matching assets at the last reload, including archived files. Reload for changes made while paging.</p>}
  {!loading&&!error&&assets.length===0&&<p>No saved assets match this search.</p>}
  <ul className="grid gap-3 sm:grid-cols-2">{assets.map(a=><li key={a.id} className="min-w-0 space-y-2 rounded-xl border p-4"><h2 className="break-words font-semibold">{a.name}</h2><p className="text-sm">{a.asset_role||a.asset_type} · {a.archived_at?'Archived':a.approval_status} · rights {a.rights_status}</p><p className="text-sm text-slate-600">Version {a.governance_revision}{a.expires_at?` · expires ${new Date(a.expires_at).toLocaleDateString()}`:''}</p><button disabled={loading||!!error} className={button} onClick={()=>setSelected(a)} aria-label={`Review brand asset ${a.name}`}>Review brand asset</button></li>)}</ul>
  {cursor&&<button disabled={loading||!!error} className={button} onClick={()=>void load(cursor)} aria-label="Load more brand assets">Show more</button>}
  {selected&&<BrandReview key={`${propertyId}:${selected.id}:${selected.governance_revision}`} propertyId={propertyId} asset={selected} onReplacement={async(id)=>{const data=await read({propertyId,mode:'asset',assetId:id});setSelected(data.asset)}} onClose={()=>setSelected(null)} onPending={remember} onSaved={(asset,message)=>{forget();setNotice(message);setSelected(asset);void load()}} onReload={async()=>{const data=await read({propertyId,mode:'asset',assetId:selected.id});setSelected(data.asset)}}/>}
 </section>
}
function BrandReview({asset,propertyId,onClose,onSaved,onPending,onReload,onReplacement}:{onReplacement:(id:string)=>Promise<void>;asset:LibraryAsset;propertyId:string;onClose:()=>void;onSaved:(asset:LibraryAsset,message:string)=>void;onPending:(id:string)=>void;onReload:()=>Promise<void>}){
 const[rights,setRights]=useState(asset.rights_status),[license,setLicense]=useState(String((asset.rights_metadata as Record<string,unknown>)?.license||'')),[expires,setExpires]=useState(asset.expires_at?.slice(0,10)||''),[expiryChanged,setExpiryChanged]=useState(false),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[history,setHistory]=useState<Version[]>([]),[next,setNext]=useState<number|null>(null),[historyLoading,setHistoryLoading]=useState(false),[historyLoaded,setHistoryLoaded]=useState(false)
 const permissions=asset.rights_metadata as Record<string,unknown>|null
 const channels=permissions?.allowedChannels??permissions?.allowed_channels
 const file=/^https?:\/\//i.test(asset.file_url??'')?asset.file_url:null
 const dirty=Boolean(reason||expiryChanged||license!==String(permissions?.license||'')||rights!==asset.rights_status)
 const [discarding,setDiscarding]=useState(false)
 const dismiss=()=>{if(!busy){if(dirty)setDiscarding(true);else onClose()}}
 useUnsavedChanges(dirty)
 const live=useRef(true)
 useEffect(()=>{live.current=true;return()=>{live.current=false}},[])
 async function decide(approvalStatus:'approved'|'rejected'){
  setBusy(true);setError('');try{
   const request=await savedEditorialRequest('brand-review-'+asset.id,{propertyId,assetId:asset.id,revision:asset.governance_revision,approvalStatus,rightsStatus:rights,rightsMetadata:{...(asset.rights_metadata as Record<string,unknown>),license,brandReviewReason:reason.trim()},...(expiryChanged?{expiresAt:expires?`${expires}T23:59:59.999Z`:null}:{})});onPending(request.body.requestId)
   const response=await fetch('/api/brandforge/content-assets',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(request.body)}),data=await response.json();if(!response.ok)throw new Error(data.error||'The review could not be confirmed. Check the saved review or retry this same decision.');request.acknowledge();if(live.current)onSaved(data.asset,`Brand review saved as version ${data.revision}. ${approvalStatus==='approved'?'Asset approved for brand use.':'Approval withdrawn for future brand use.'}`)
  }catch(e){if(live.current)setError(e instanceof Error?e.message:'Review unavailable.')}finally{if(live.current)setBusy(false)}
 }
 async function versions(before?:number){setHistoryLoading(true);setError('');try{const data=await read({propertyId,mode:'history',assetId:asset.id,...(before?{before:String(before)}:{})});if(!live.current)return;setHistory(old=>before?[...old,...data.history]:data.history);setNext(data.nextRevision);setHistoryLoaded(true)}catch(e){if(live.current)setError(e instanceof Error?e.message:'Saved versions unavailable.')}finally{if(live.current)setHistoryLoading(false)}}
 return <CreativeDialog label="Brand asset review" onDismiss={dismiss}><div className="mx-auto max-w-2xl space-y-4 rounded-xl bg-white p-5">
  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><h2 className="break-words text-lg font-semibold">{asset.name}</h2><p className="text-sm">Saved version {asset.governance_revision} · {asset.archived_at?'Archived':asset.approval_status}</p></div><button disabled={busy} className={button} onClick={dismiss}>Close review</button></div>
  {error&&<p role="alert" className="rounded border border-red-300 p-3 text-sm">{error}</p>}
  {discarding && <div className="rounded-lg bg-amber-50 p-3 text-sm"><p>Discard unsaved permission changes?</p><button className={button} onClick={()=>setDiscarding(false)}>Keep editing</button> <button className={button} onClick={onClose}>Discard and close</button></div>}
  <section className="space-y-2 rounded-xl border bg-stone-50 p-4 text-sm">
    {file && ['image','gif'].includes(asset.asset_type) && (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={file} className="mx-auto max-h-64 max-w-full object-contain" alt={asset.alt_text || asset.name}/>
    )}
    {file && asset.asset_type==='video' && <video src={file} className="max-h-64 w-full" controls preload="none"/>}
    {file ? <a className="inline-block break-words underline" href={file} target="_blank" rel="noopener noreferrer">Open original file · {asset.name} ↗</a> : <p role="alert">The original file is unavailable for review.</p>}
    <p className="break-words">Source · {asset.source_identity || asset.folder || (asset.is_ai_generated?'Generated asset':'Community library')}</p>
    <p>Recorded uses · {asset.usage_count ?? 'Unknown'}{asset.last_used_at && ' · Last used '+formatWhen(asset.last_used_at)}</p>
    <p>Allowed channels · {Array.isArray(channels) ? channels.join(', ') || 'None listed' : typeof channels==='string' ? channels : 'Unspecified. Check the permission notes before reuse.'}</p>
    {typeof permissions?.restrictions==='string' && permissions.restrictions && <p>Restrictions · {permissions.restrictions}</p>}
    {asset.replacement_asset_id && <button className="underline" disabled={dirty || busy} onClick={async()=>{
      setBusy(true)
      try{await onReplacement(asset.replacement_asset_id!)}catch{setError('The replacement could not be opened. Check the library.')}finally{if(live.current)setBusy(false)}
    }}>Open replacement file</button>}
    {dirty && <p>Save this decision or discard changes before reloading or opening another file.</p>}
  </section>
  <button disabled={busy || dirty} className={button} onClick={async()=>{setError('');try{await onReload()}catch(e){if(live.current)setError(e instanceof Error?e.message:'Saved asset unavailable.')}}} aria-label="Reload saved brand asset">Refresh</button>
  {asset.archived_at?<p>Restore this file through shared file controls before approving it again.</p>:<>
   <label className="block text-sm">Brand rights status<select className="mt-1 block w-full rounded border bg-transparent p-2" value={rights} onChange={e=>setRights(e.target.value)}>{['unknown','owned','licensed','generated','restricted'].map(v=><option key={v}>{v}</option>)}</select></label>
   <label className="block text-sm">Brand license or permission notes<textarea className="mt-1 block w-full rounded border bg-transparent p-2" value={license} onChange={e=>setLicense(e.target.value)} maxLength={4000}/></label>
   <label className="block text-sm">Permission expiry (end of day, UTC)<input type="date" className="mt-1 block w-full rounded border bg-transparent p-2" value={expires} onChange={e=>{setExpires(e.target.value);setExpiryChanged(true)}}/></label>
   <label className="block text-sm">Reason for this brand asset decision (3 characters minimum)<textarea className="mt-1 block w-full rounded border bg-transparent p-2" maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
   <div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!file||!!asset.replacement_asset_id||reason.trim().length<3} onClick={()=>void decide('approved')}>Approve for brand use</button><button className={button} disabled={busy||reason.trim().length<3} onClick={()=>void decide('rejected')}>Withdraw brand approval</button></div>
  </>}
  <section aria-label="Saved brand asset versions" className="space-y-3 border-t pt-3"><button className={button} disabled={historyLoading} onClick={()=>void versions()} aria-label="Load brand asset history">History</button>{history.map(v=><article key={v.revision} className="space-y-2 rounded border p-3 text-sm"><h3 className="font-semibold">Version {v.revision} · {v.snapshot.approval_status}</h3><p>Rights: {v.snapshot.rights_status}. Recorded {formatWhen(v.created_at)}.</p><p className="whitespace-pre-wrap break-words">{String((v.snapshot.rights_metadata as Record<string,unknown>)?.license||'No license notes recorded.')}</p><p className="whitespace-pre-wrap break-words">{String((v.snapshot.rights_metadata as Record<string,unknown>)?.brandReviewReason||'No brand review reason recorded in this version.')}</p></article>)}{next&&<button className={button} disabled={historyLoading} onClick={()=>void versions(next)}>Load older brand asset versions</button>}{historyLoaded&&!historyLoading&&history.length===0&&<p className="text-sm">This older asset has no recorded versions yet. Its original history is unknown.</p>}</section>
 </div></CreativeDialog>
}
