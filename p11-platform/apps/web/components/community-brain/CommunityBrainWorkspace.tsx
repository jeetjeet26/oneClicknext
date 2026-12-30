'use client'
import {useUnsavedChanges,mayLeaveEditor} from '@/utils/use-unsaved-changes'
import { assistantSources as operations, sourceLabel, suggestAssistantSource, type AssistantSource } from '@/utils/community-brain/assistant-intent'
import { completedPeriod, isoDay, reportHref, DAY_MS, type ReportScope } from '@/utils/analytics/reporting-period'
import { describeSegment, selectedSegment, type ReportSegment } from '@/utils/analytics/report-segment'
import { FileReviewList } from './FileReviewList'
import { humanize } from '@/utils/format/display'
import {useEffect,useRef,useState,type FormEvent} from 'react'
import Link from 'next/link'
import {CommunityPrograms} from './CommunityPrograms'
import {PortfolioAttentionQueue} from '@/components/intelligence/PortfolioAttentionQueue'
import {CommunityAccess} from './CommunityAccess'
import {CommunitySources} from './CommunitySources'
import {CommunityOperations} from './CommunityOperations'
import {CommunityReconciliation} from './CommunityReconciliation'
import {createClient} from '@/utils/supabase/client'
import {WorkspaceDisclosure} from '@/components/ui/WorkspaceSection'
import {intakeAccept,intakeFormat} from '@/utils/community-brain/formats'
import {getMarketingChannelLabel} from '@/utils/analytics/channel-identity'
import {formatConversions} from '@/utils/analytics/marketing-fact'
import {metricCurrency,metricPercent,type BiReport} from '@/utils/analytics/report-data'

type Community={id:string;name:string;capabilities:string[];group?:string|null}
type Row=Record<string,unknown>
type Answer={sessionId:string;propertyIds:string[];operation:string;groups:Array<{propertyId:string;name:string;state:string;data:Row;evidenceKey:string}>;answer:{summary:string;insights:Array<{observation:string;communityIds:string[];evidenceKeys:string[];sourceIds?:string[]}>;missingData?:string[];recommendations:string[]}|null;modelState:string;coverage:{selected:number;returned:number;unavailable:number;nextOffset:number|null}}
type Detail={file:{id:string;input:{title:string;fileName:string;byteHash:string};state:string};extraction:{id:string;state:string;receipt_hash:string|null;revision:number;receipt:{text:string;limitations:string[];errorCode:string|null}|null}|null;renditions:Array<{id:string;page:number;kind:string;mime_type:string}>;units:Array<{id:string;name:string;hash:string}>}
async function request<T>(url:string,value?:unknown):Promise<T>{const r=await fetch(url,{method:value?'POST':'GET',headers:value?{'Content-Type':'application/json'}:undefined,body:value?JSON.stringify(value):undefined,cache:'no-store'});const data=await r.json();if(!r.ok)throw new Error(data.error??'This operation could not be confirmed.');return data}
type Submission = {
  query: string; operation: AssistantSource; start?: string; end?: string; segment?: ReportSegment; propertyIds: string[]
}
const examples=[['campaigns','Compare campaign performance and explain the gaps in the available data.'],['facts','What are the current pricing and specials?'],['search','What do these communities say about pet policies?']] as const
const control='w-full rounded-lg border border-border bg-background px-3 py-2 text-sm'
const button='rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50'
export function CommunityBrainWorkspace({propertyId,propertyName,initialScope,portfolio=false,showFolders=false,showUpload=false}:{propertyId?:string;propertyName?:string;initialScope?:ReportScope;portfolio?:boolean;showFolders?:boolean;showUpload?:boolean}){
 const [communities,setCommunities]=useState<Community[]>([]),[selected,setSelected]=useState<string[]>([]),[community]=useState(propertyId??''),[mode,setMode]=useState<'portfolio'|'knowledge'|'programs'|'access'>(portfolio?'portfolio':'knowledge')
 const [query,setQuery]=useState(''), [override,setOverride]=useState<AssistantSource | 'auto'>(initialScope ? 'campaigns' : 'auto')
 const [communityQuery,setCommunityQuery]=useState(''), [start,setStart]=useState(()=>initialScope?.start ?? completedPeriod().start), [end,setEnd]=useState(()=>initialScope?.end ?? completedPeriod().end)
 const [segment,setSegment]=useState(()=>selectedSegment(initialScope)), [submitted,setSubmitted]=useState<Submission>()
 const [loadingCommunities,setLoadingCommunities]=useState(portfolio)
 const suggested = suggestAssistantSource(query)
 const operation = override === 'auto' ? suggested : override
 const today = isoDay(new Date())
 const invalidDates = operation === 'campaigns' && (!start || !end || end < start || end > today || Date.parse(end) - Date.parse(start) > 365 * DAY_MS)
 const input: Submission = { propertyIds: selected, query: query.trim(), operation, ...(operation === 'campaigns' ? { start, end, segment } : {}) }
 const stale = !!submitted && JSON.stringify(input) !== JSON.stringify(submitted)
 const [result,setResult]=useState<Answer|null>(null),[session,setSession]=useState<string>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[fileRevision,setFileRevision]=useState(0),[detail,setDetail]=useState<Detail|null>(null)
 const [assetDirty,setAssetDirty]=useState(false)
 useUnsavedChanges(assetDirty)
 const [role,setRole]=useState('gallery'),[rendition,setRendition]=useState(''),[unit,setUnit]=useState(''),[fileName,setFileName]=useState(''),[description,setDescription]=useState(''),[rights,setRights]=useState(''),[license,setLicense]=useState(''),[confirmed,setConfirmed]=useState(false),[isGenerated,setIsGenerated]=useState(false)
 const epoch=useRef(0),fileInput=useRef<HTMLInputElement>(null)
 useEffect(()=>{
   if (!portfolio) return
   let active = true
   request<{communities: Community[]}>('/api/community-brain/communities?portfolio=true').then(({communities})=>{
     if (!active) return
     setCommunities(communities)
     if (initialScope) {
       if (communities.some(c=>c.id===initialScope.propertyId && c.capabilities.includes('portfolio'))) setSelected([initialScope.propertyId])
       else {
         setSegment(undefined)
         setError('That community is unavailable in the portfolio assistant. Choose an accessible community below.')
       }
     }
   }).catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setLoadingCommunities(false)})
   return ()=>{active=false}
 },[portfolio, initialScope])
 function changeSelection(ids:string[]){
   epoch.current++;setSelected(ids);setSegment(undefined);setResult(null);setSubmitted(undefined);setSession(undefined);setError('')
 }
 async function run(offset=0,assetOffset=0){
   if (invalidDates || !input.propertyIds.length || !input.query && operation==='search') return
   const version = epoch.current
   setBusy(true);setError('')
   try {
     const answer=await request<Answer>('/api/community-brain/portfolio',{requestId:crypto.randomUUID(), ...input, offset,assetOffset,sessionId:session})
     if(version===epoch.current){setResult(answer);setSubmitted(input);setSession(answer.sessionId)}
   }catch(e){if(version===epoch.current)setError(e instanceof Error?e.message:'Portfolio request failed.')}
   finally{setBusy(false)}
 }
 async function downloadBundle(){if(!result)return;setBusy(true);setError('');try{
 const assets=result.groups.flatMap(g=>((g.data.items??[]) as Row[]).flatMap(a=>typeof a.asset_id==='string'?[{propertyId:g.propertyId,assetId:a.asset_id}]:[]))
 if(!assets.length||assets.length>50)throw Error('Choose a result page containing 1–50 exact assets, or download files individually.')
 const response=await fetch('/api/community-brain/bundles',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:result.sessionId,propertyIds:result.propertyIds,assets})})
 if(!response.ok){const value=await response.json();throw Error(value.error)}const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=url;link.download='community-assets.zip';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
 }catch(e){setError(e instanceof Error?e.message:'Asset bundle could not be confirmed.')}finally{setBusy(false)}}
 function refreshFiles(){setFileRevision(value=>value+1)}
 async function openFile(id:string){if(assetDirty&&!await mayLeaveEditor('open another original'))return;const version=epoch.current;setBusy(true);setError('');try{const d=await request<Detail>(`/api/community-brain/review?propertyId=${community}&fileId=${id}`);if(version!==epoch.current)return;setAssetDirty(false);setDetail(d);setRights('');setRole('gallery');setLicense('');setDescription('');setIsGenerated(false);requestAnimationFrame(()=>document.getElementById('file-review-detail')?.focus());setFileName(d.file.input.title);setRendition(d.renditions[0]?.id??'');setUnit('');setConfirmed(false)}catch(e){setError(e instanceof Error?e.message:'File unavailable.')}finally{setBusy(false)}}
 async function upload(event:FormEvent<HTMLFormElement>){event.preventDefault();const file=fileInput.current?.files?.[0];if(!file||!community)return;setBusy(true);setError('');setMessage('Checking the original file…');try{
  intakeFormat(file.name,file.size);const bytes=await file.arrayBuffer(),digest=await crypto.subtle.digest('SHA-256',bytes),byteHash=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join(''),id=crypto.randomUUID()
  const saved=await request<{state:string;fileId:string;bucket:string;path:string;token:string;mimeType:string}>('/api/community-brain/uploads',{operation:'prepare',propertyId:community,requestId:id,fileName:file.name,title:file.name,size:file.size,byteHash,reason:'Keep community original for extraction and review'})
  if(saved.state==='prepared'){setMessage('Uploading the private original…');const {error}=await createClient().storage.from(saved.bucket).uploadToSignedUrl(saved.path,saved.token,file,{contentType:saved.mimeType,upsert:false});if(error)throw new Error('The upload was interrupted. The kept request can be recovered from the community knowledge workspace.')}
  await request('/api/community-brain/uploads',{operation:'finalize',propertyId:community,fileId:saved.fileId});setMessage('Original verified. Processing is queued; refresh its review when processing finishes.');await refreshFiles();await openFile(saved.fileId)
 }catch(e){setError(e instanceof Error?e.message:'Upload could not be confirmed.')}finally{setBusy(false)}}
 async function approve(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!detail)return;setBusy(true);setError('');try{const selectedUnit=detail.units.find(v=>v.id===unit);const saved=await request<{assetId:string}>('/api/community-brain/review',{operation:'asset',propertyId:community,requestId:crypto.randomUUID(),asset:{fileId:detail.file.id,originalHash:detail.file.input.byteHash,renditionId:rendition||null,role,name:fileName,description,isGenerated,rights,license,unitId:selectedUnit?.id??null,unitHash:selectedUnit?.hash??null,reason:'Reviewed the original, selected representation, community ownership and usage rights',confirmed}});setMessage(`Approved ${fileName}. It is available in this community’s asset library${unit?' and linked to the selected floorplan':''}.`);setAssetDirty(false);setConfirmed(false);void saved;await refreshFiles()}catch(e){setError(e instanceof Error?e.message:'Asset review was not confirmed.')}finally{setBusy(false)}}
 const eligible=communities.filter(c=>c.capabilities.includes('portfolio')),matching=eligible.filter(c=>(c.name+' '+(c.group??'')).toLowerCase().includes(communityQuery.trim().toLowerCase()))
 const grouped=new Map<string,Community[]>()
 for(const c of matching){
   const label=c.group||'Owner or manager not recorded'
   grouped.set(label,[...(grouped.get(label)??[]),c])
 }
 return <div className="space-y-6">
  <header><p className="text-sm text-muted-foreground">{portfolio?'Portfolio scope · choose communities below':propertyName}</p>{portfolio?<h1 className="mt-1 text-3xl font-semibold">Portfolio assistant</h1>:<h2 className="mt-1 text-2xl font-semibold">Community files and assets</h2>}<p className="mt-2 max-w-3xl text-muted-foreground">{portfolio?'Select the communities you want to compare, then ask a question.':'Review originals, approved assets and source updates for the selected community.'}</p></header>
  {portfolio&&<PortfolioAttentionQueue/>}
  {!portfolio&&<nav aria-label="Community file sections" className="workspace-tabs">{(['knowledge','programs','access'] as const).map(tab=><button key={tab} type="button" aria-pressed={mode===tab} disabled={busy} onClick={()=>{epoch.current++;setMode(tab);setError('');setMessage('')}}>{({knowledge:'Files and review',programs:'Marketing plans',access:'Permissions'})[tab]}</button>)}</nav>}
  {error&&<p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-900">{error}</p>}{message&&<p role="status" className="rounded-xl border p-4">{message}</p>}
  {mode==='programs'||mode==='access'?<section className="space-y-5">{community&&(mode==='programs'?<CommunityPrograms key={community} propertyId={community}/>:<CommunityAccess key={community} propertyId={community}/>)}</section>:mode==='portfolio'?<>
   <form onSubmit={e=>{e.preventDefault();void run()}} className="grid gap-5 rounded-2xl border bg-card p-5 md:grid-cols-[300px_1fr]">
    <fieldset disabled={busy} className="min-w-0"><legend className="mb-2 font-medium">Communities ({selected.length} of {eligible.length} selected)</legend>
     {eligible.length>0&&<>
      <input type="search" aria-label="Search communities" placeholder="Search community, owner or manager" className={control} value={communityQuery} onChange={e=>setCommunityQuery(e.target.value)}/>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm"><button type="button" className="underline disabled:opacity-50" disabled={!matching.some(c=>!selected.includes(c.id))} onClick={()=>changeSelection([...new Set([...selected,...matching.map(c=>c.id)])])}>{communityQuery.trim()?`Select ${matching.length} matching`:'Select all'}</button><button type="button" className="underline disabled:opacity-50" disabled={!selected.length} onClick={()=>changeSelection([])}>Clear</button></div>
      <div className="mt-2 max-h-72 space-y-1 overflow-auto rounded-lg border border-border p-2" role="group" aria-label="Communities">
       {Array.from(grouped.entries()).sort(([a],[b])=>a.localeCompare(b)).map(([group,rows])=>
         <div key={group}>
           <p className="px-1 pt-2 text-xs font-semibold text-muted-foreground">{group}</p>
           {rows.map(c=><label key={c.id} className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted"><input type="checkbox" checked={selected.includes(c.id)} onChange={e=>changeSelection(e.target.checked?[...selected,c.id]:selected.filter(id=>id!==c.id))}/>{c.name}</label>)}
         </div>)}
       {!matching.length&&<p className="p-1 text-sm text-muted-foreground">No community matches this search.</p>}</div>
     </>}
     {loadingCommunities && <p className="text-sm" role="status">Loading available communities…</p>}
     {!loadingCommunities&&!eligible.length&&!error&&<p className="text-sm text-muted-foreground">Portfolio access needs an explicit community grant from an administrator.</p>}</fieldset>
    <div className="min-w-0 space-y-4">
     {selected.length>0&&<div className="flex flex-wrap gap-2" aria-label="Selected communities">{selected.slice(0,12).map(id=><button key={id} type="button" disabled={busy} onClick={()=>changeSelection(selected.filter(v=>v!==id))} className="rounded-full bg-accent px-3 py-1 text-sm text-accent-foreground" aria-label={`Remove ${communities.find(c=>c.id===id)?.name??'community'}`}>{communities.find(c=>c.id===id)?.name} ×</button>)}{selected.length>12&&<span className="px-1 py-1 text-sm text-muted-foreground">and {selected.length-12} more</span>}</div>}
     <label className="block text-sm font-medium">Question<textarea className={control+' mt-1 min-h-24'} required={operation==='search'} value={query} maxLength={4000} onChange={e=>setQuery(e.target.value)} placeholder="Ask about the selected communities"/></label>
     {!query&&<div className="flex flex-wrap gap-2" aria-label="Example questions">{examples.map(([id,text])=><button key={id} type="button" disabled={busy} onClick={()=>{setOverride('auto');setQuery(text)}} className="rounded-lg border border-border px-3 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted">{text}</button>)}</div>}
     <label className="block text-sm font-medium">Source
       <select className={control+' mt-1'} value={override} onChange={e=>setOverride(e.target.value as typeof override)}>
         <option value="auto">Automatic · {sourceLabel(suggested)}</option>
         {operations.map(([id,label])=><option key={id} value={id}>{label}</option>)}
       </select>
     </label>
     {override!=='auto'&&query&&suggested!==operation&&suggested!=='search'&&<p className="text-sm" role="status">Using {sourceLabel(operation)}. <button type="button" className="underline" onClick={()=>setOverride('auto')}>Use {sourceLabel(suggested)} instead</button></p>}
     {operation==='campaigns'&&<div className="space-y-2">
       <p className="text-sm">{describeSegment(segment)} {segment&&<button type="button" className="underline" onClick={()=>setSegment(undefined)}>Use all campaigns</button>}</p>
       <div className="grid gap-3 sm:grid-cols-2">
         <label className="text-sm">From (UTC)<input className={control} type="date" required max={end} value={start} onChange={e=>setStart(e.target.value)}/></label>
         <label className="text-sm">Through (UTC)<input className={control} type="date" required min={start} max={today} value={end} onChange={e=>setEnd(e.target.value)}/></label>
       </div>
       {invalidDates?<p role="alert" className="text-sm">Choose up to 366 days through today.</p>:end===today&&<p className="text-sm">Live dates include today. Today’s records may be incomplete.</p>}
     </div>}
     <button className={button} disabled={busy||!selected.length||invalidDates||(!query.trim()&&operation==='search')}>{busy?'Reading selected communities…':'Ask the portfolio assistant'}</button><p className="text-xs text-muted-foreground">This conversation stays in the internal portfolio workspace. It does not update community facts or authorize marketing actions.</p>
    </div>
   </form>
   {result&&submitted&&<section aria-live="polite" className="space-y-5"><div><h2 className="text-xl font-semibold">Results</h2>
      {stale&&<p role="status" className="my-3 rounded-lg border border-amber-500 p-3 text-sm">Your question or filters have changed. These results still reflect the previous request. Ask again to update them.</p>}
      <p className="mt-2 whitespace-pre-wrap break-words font-medium">{submitted.query || sourceLabel(submitted.operation)}</p>
      <p className="text-sm">{sourceLabel(submitted.operation)}{submitted.start && ' · '+submitted.start+' to '+submitted.end+' UTC · '+describeSegment(submitted.segment)}</p>
      <p className="text-sm text-muted-foreground">Showing {result.coverage.returned} of {result.coverage.selected} selected communities. {result.coverage.unavailable>0&&`${result.coverage.unavailable} sources unavailable.`}</p></div>
    {result.operation==='campaigns'&&['analysis_unverified','no_usable_answer'].includes(result.modelState)&&<p className="rounded-xl border p-4 text-sm">The assistant couldn’t verify its written analysis. The campaign breakdown below uses the saved report.</p>}
    {result.answer&&<article className="space-y-3 rounded-xl border p-5"><p className="whitespace-pre-wrap">{result.answer.summary}</p>{result.answer.insights.map((insight,i)=><div key={i}><p>{insight.observation}</p><p className="text-xs text-muted-foreground">{insight.communityIds.map(id=>communities.find(c=>c.id===id)?.name).join(' · ')}{insight.sourceIds?.map(id=>{const source=result.groups.flatMap(g=>(g.data.sources??[]) as Array<{id:string;title:string;date:string|null}>).find(s=>s.id===id);return source?<span className="block" key={id}>Source: {source.title} · {source.date??'See dated records below; source date may be unknown'}</span>:null})}</p></div>)}{!!result.answer.missingData?.length&&<div><h3 className="font-medium">Missing data and limitations</h3><ul className="list-disc pl-5">{result.answer.missingData.map((v,i)=><li key={i}>{v}</li>)}</ul></div>}{result.answer.recommendations.length>0&&<div><h3 className="font-medium">Suggestions for review</h3><ul className="mt-2 list-disc space-y-1 pl-5">{result.answer.recommendations.map((v,i)=><li key={i}>{v}</li>)}</ul></div>}</article>}
    {result.modelState==='evidence_too_large_select_fewer_communities'&&<p>These sources exceed the analysis budget. Select fewer communities; no sources have been silently dropped.</p>}{result.groups.map(g=><div key={`sources:${g.propertyId}`}>{((g.data.sources??[]) as Array<{id:string;title:string;date:string|null;content:unknown}>).map(s=><details key={s.id} className="rounded-lg border p-3"><summary>{s.title} · {s.date??'Dates and provenance in source record'}</summary><pre className="mt-2 whitespace-pre-wrap break-words text-xs">{JSON.stringify(s.content,null,2)}</pre></details>)}</div>)}{result.modelState==='model_not_configured' &&<p className="text-sm">The language model is not configured. Verified source results remain available below.</p>}
    {['floorplans','assets'].includes(result.operation)&&<button className={button} disabled={busy||stale} onClick={()=>void downloadBundle()}>Download these files</button>}{result.groups.map(group=><article key={group.propertyId} className="rounded-xl border bg-card p-5"><h3 className="text-lg font-semibold">{group.name}</h3>
      {submitted.start && submitted.end && <Link className="inline-block py-2 text-sm underline" href={reportHref('campaigns',{ propertyId:group.propertyId,start:submitted.start,end:submitted.end,...submitted.segment,compare:false })}>Open campaign evidence for {group.name}</Link>}
      {group.state!=='ready'?<p className="mt-2 text-sm">The source is unavailable. No values have been inferred.</p>:<EvidenceCards operation={result.operation} data={group.data}/>}</article>)}
    {result.groups.some(g=>typeof g.data.nextOffset==='number')&&<button className={button} disabled={busy||stale} onClick={()=>void run(Math.max(0,result.propertyIds.indexOf(result.groups[0].propertyId)),Math.min(...result.groups.flatMap(g=>typeof g.data.nextOffset==='number'?[g.data.nextOffset]:[])))}>Next assets for these communities</button>}{result.coverage.nextOffset!==null&&<button className={button} disabled={busy||stale} onClick={()=>void run(result.coverage.nextOffset!)}>Next selected communities</button>}
   </section>}
  </>:<section className="space-y-5">
   
   {community&&<>
    <div className="flex flex-wrap items-center gap-3">
      <a href="#connected-folders" className="console-action" onClick={()=>{const panel=document.getElementById('connected-folders');if(panel instanceof HTMLDetailsElement)panel.open=true}}>Connect Drive or Dropbox</a>
      <Link className="console-action" href={`/dashboard/forgestudio?tab=assets&propertyId=${community}`}>Open generated and campaign assets</Link>
      <Link className="console-action" href={`/dashboard/community?section=knowledge&sourceView=files&propertyId=${community}`}>Review document text</Link>
    </div>
    <p className="text-sm text-muted-foreground">Originals and reviewed document text share the same files. Upload once. Choose Review file to approve a drawing and link it to its floor plan.</p>
    <FileReviewList propertyId={community} revision={fileRevision} busy={busy} onOpen={openFile}/>
   <WorkspaceDisclosure title="Upload a file" id="upload-original" open={showUpload}><form onSubmit={upload} className="space-y-3 rounded-xl border p-5"><label className="block font-medium">Add a document, floorplan, image, logo, font or video<input ref={fileInput} className="mt-3 block w-full text-sm" type="file" accept={intakeAccept} required disabled={busy}/></label><p className="text-sm text-muted-foreground">Documents up to 25 MiB; images 20 MiB; fonts 5 MiB; video 100 MiB; text, CSV and SVG 1 MiB. Originals stay private. Extracted content needs review.</p><button className={button} disabled={busy}>Upload and process</button></form>
</WorkspaceDisclosure>
   </>}
   {detail&&<article id="file-review-detail" tabIndex={-1} className="space-y-4 rounded-xl border p-5"><div className="flex justify-between gap-3"><h2 className="text-xl font-semibold">{detail.file.input.title}</h2><button className="text-sm underline" onClick={()=>void openFile(detail.file.id)} disabled={busy} aria-label="Refresh processing">Refresh</button></div><p>Processing: {detail.extraction?.state??'Awaiting extraction'}</p>{detail.extraction?.receipt?.errorCode&&<p role="alert">Processing needs review: {humanize(detail.extraction.receipt.errorCode)}</p>}
    {detail.extraction?.receipt?.limitations.map((v,i)=><p key={i} className="text-sm text-muted-foreground">{v}</p>)}
    <a className="inline-block text-sm underline" href={`/api/community-brain/files?propertyId=${community}&fileId=${detail.file.id}`}>Download original</a>
    {detail.renditions.length>0&&<div className="flex flex-wrap gap-3">{detail.renditions.map(r=><a key={r.id} href={`/api/community-brain/files?propertyId=${community}&fileId=${detail.file.id}&renditionId=${r.id}`} target="_blank" rel="noreferrer" className="rounded-lg border px-3 py-2 text-sm">{r.kind==='embedded'?'Embedded asset':'Page'} {r.page} · {r.kind==='page'?'Drawing':r.kind}</a>)}</div>}
    {detail.extraction?.receipt?.text&&<details><summary className="cursor-pointer text-sm font-medium">Extracted text for review</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-sm">{detail.extraction.receipt.text}</pre></details>}
    {detail.extraction?.state==='ready'&&<form key={detail.file.id} onChange={()=>setAssetDirty(true)} onSubmit={approve} className="grid gap-3 border-t pt-4 sm:grid-cols-2"><h3 className="font-medium sm:col-span-2">Approve an asset</h3><label className="text-sm">Name<input className={control} required value={fileName} onChange={e=>setFileName(e.target.value)}/></label><label className="text-sm">Use<select className={control} value={role} onChange={e=>setRole(e.target.value)}>{['gallery','floorplan','primary_logo','secondary_logo','font','hero','interior','exterior','amenity','brand_mark'].map(v=><option key={v} value={v}>{humanize(v)}</option>)}</select></label>
     <label className="text-sm">Representation<select className={control} value={rendition} onChange={e=>setRendition(e.target.value)}><option value="">Kept original</option>{detail.renditions.map(r=><option key={r.id} value={r.id}>{r.kind==='embedded'?'Embedded asset':'Page'} {r.page} · {r.kind}</option>)}</select></label>
     {role==='floorplan'&&<label className="text-sm">Link to floorplan<select className={control} value={unit} onChange={e=>setUnit(e.target.value)}><option value="">Keep in library without a plan link</option>{detail.units.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label>}
     <label className="text-sm">Usage rights<select className={control} value={rights} onChange={e=>setRights(e.target.value)}><option value="">Choose usage rights…</option><option value="owned">Owned by this community</option><option value="licensed">Licensed for this use</option></select></label>{rights==='licensed'&&<label className="text-sm">License reference<input className={control} required value={license} onChange={e=>setLicense(e.target.value)}/></label>}
     <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={isGenerated} onChange={e=>setIsGenerated(e.target.checked)}/>This is AI-generated or an artist’s rendering (cannot be used as a real floorplan)</label><label className="text-sm sm:col-span-2">Description and accessible text<textarea className={control} value={description} onChange={e=>setDescription(e.target.value)}/></label><label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I checked this file or page, its community, its floor plan link and usage rights.</label><div className="sm:col-span-2"><button className={button} disabled={busy||!confirmed||!rights||(isGenerated&&role==='floorplan')}>Approve selected asset</button></div>
    </form>}
    {detail.extraction?.state==='ready' && <Link href={`/dashboard/community?propertyId=${community}&section=knowledge&knowledgeFile=${detail.file.id}&knowledgeExtraction=${detail.extraction.id}`} className="console-action">Review extracted text for {detail.file.input.fileName}</Link>}
   </article>}
   {community&&<>
    <WorkspaceDisclosure id="connected-folders" open={showFolders} title="Connected folders"><CommunitySources key={community} propertyId={community}/></WorkspaceDisclosure>
    <Link href={`/dashboard/community?section=knowledge&propertyId=${community}&reviewMaterial=all`} className="console-action">Review how sources may be used</Link>
    <WorkspaceDisclosure title="Processing and administration" description="Processing status and record reconciliation"><CommunityOperations key={`status:${community}`} propertyId={community}/><CommunityReconciliation key={`reconciliation:${community}`} propertyId={community}/></WorkspaceDisclosure>
   </>}
  </section>}
 </div>
}
function EvidenceCards({operation,data}:{operation:string;data:Row}){
 if(operation==='floorplans'||operation==='assets'){const items=(data.items??[]) as Row[];return <div className="mt-4 grid gap-3 sm:grid-cols-2">{items.length?items.map(item=><div key={String(item.id)} className="rounded-lg border p-3"><p className="font-medium">{String(item.name)}</p>{operation==='floorplans'&&<p className="text-sm text-muted-foreground">{String(item.bedrooms??'Unknown')} beds · {String(item.bathrooms??'Unknown')} baths · {String(item.sqft_min??'Unknown')}–{String(item.sqft_max??'Unknown')} sq ft</p>}<p className="text-xs text-muted-foreground">{String(item.review_status??item.approval_status??'')} · source revision {String(item.source_revision??'unlinked')}{item.original_page?` · page ${item.original_page}`:''}</p>{typeof item.downloadUrl==='string'?<a className="mt-2 inline-block text-sm underline" href={item.downloadUrl}>Download file</a>:<p className="mt-2 text-sm">No verified drawing is linked. Review the community original.</p>}</div>):<p className="text-sm">No matching records are available.</p>}{data.nextOffset!==null&&<p className="text-sm">Additional assets are available. Narrow the community selection or use the community library.</p>}</div>}
 if(operation==='campaigns'){
  const totals=data.totals as Row|null,coverage=data.coverage as BiReport['coverage']
  const channels=(data.channels??[]) as Array<BiReport['channels'][number]&{observedDays?:number}>
  return <div className="mt-3 space-y-3">
   {coverage?.accounts?.length > 0 && <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
     {coverage.accounts.map(a=><li key={JSON.stringify([a.channel,a.account])}>{getMarketingChannelLabel(a.channel)} · {a.account || 'Account unknown'} · {a.days}/{coverage.requestedDays} observed days</li>)}
   </ul>}
   {totals?<dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[['spend','Confirmed USD spend'],['impressions','Impressions'],['clicks','Clicks'],['conversions','Reported conversions']].map(([key,label])=><div key={key}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-lg font-medium">{totals[key]===null?'Unavailable':Number(totals[key]).toLocaleString(undefined,{maximumFractionDigits:2})}</dd></div>)}</dl>:<p>No usable observations for this period.</p>}
   {channels.length>0&&<div className="overflow-x-auto">
    <table className="w-full text-left text-sm">
     <caption className="mb-2 text-left font-medium">Performance by channel</caption>
     <thead><tr className="border-b text-xs text-muted-foreground">{['Channel','Observed days','Impressions','Clicks','USD spend','Reported conversions','CTR','CPC','CPA'].map(label=><th key={label} scope="col" className="px-2 py-2 font-medium">{label}</th>)}</tr></thead>
     <tbody>{channels.map(channel=><tr key={channel.channel} className="border-b">
      <th scope="row" className="px-2 py-2 font-medium">{getMarketingChannelLabel(channel.channel)}</th>
      <td className="px-2 py-2">{channel.observedDays??'Unavailable'}</td>
      <td className="px-2 py-2">{channel.impressions.toLocaleString()}</td>
      <td className="px-2 py-2">{channel.clicks.toLocaleString()}</td>
      <td className="px-2 py-2">{metricCurrency(channel.spend)}</td>
      <td className="px-2 py-2">{formatConversions(channel.conversions)}</td>
      <td className="px-2 py-2">{metricPercent(channel.ctr)}</td>
      <td className="px-2 py-2">{metricCurrency(channel.cpc)}</td>
      <td className="px-2 py-2">{metricCurrency(channel.cpa)}</td>
     </tr>)}</tbody>
    </table>
   </div>}
   <p className="text-sm">{String(coverage?.observedDays??0)} observed days of {String(coverage?.requestedDays??0)} requested. Provider coverage · {String(data.providerCoverage??'unconfirmed')}</p>
   <p className="text-sm text-muted-foreground">Each platform reports conversions according to its own attribution rules. Totals reflect the days with saved observations.</p>
  </div>
 }
 const competitors=(data.competitors??[]) as Array<{id:string;name:string}>
 const canonical=data.canonical as {facts?:Array<{id:string;key:string;payload:Row}>}|undefined,evidence=data.evidence as Array<{id:string;content:string;authority:string}>|undefined
 return <div className="mt-3 space-y-3">{!!competitors.length&&<div><p className="font-medium">Saved competitors</p><ul className="list-disc pl-5">{competitors.map(c=><li key={c.id}>{c.name}</li>)}</ul></div>}{canonical?.facts?.map(f=><p key={f.id}><strong>{f.key}: </strong>{String(f.payload.value??'Reviewed fact')}</p>)}{evidence?.map(e=><details key={e.id}><summary className="text-sm">{e.authority} evidence</summary><p className="mt-2 whitespace-pre-wrap text-sm">{e.content}</p></details>)}{!competitors.length&&!canonical?.facts?.length&&!evidence?.length&&<p className="text-sm">Nothing matched this request.</p>}</div>
}
