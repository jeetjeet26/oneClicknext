'use client'

import { useEffect, useState } from 'react'
import { fileSize } from '@/utils/knowledge/presentation'
import { formatWhen, humanize } from '@/utils/format/display'

type FileRow={id:string;input:{fileName:string;title:string;size?:number};state:string;created_at:string;accepted_version_id:string|null;latest_extraction_id:string|null;assets:{id:string}[]}
type Listing={files:FileRow[];offset:number;total:number;limit:number}
type Folder={id:string;provider:string;external_folder_name:string|null}
const control='block mt-1 w-full min-w-0 rounded-lg border bg-background p-2 text-sm'
const initial={q:'',kind:'',status:'',folder:'',since:'',offset:0}

export function FileReviewList({propertyId,revision,busy,onOpen}:{
  propertyId:string;revision:number;busy:boolean;onOpen:(id:string)=>void
}){
  const [filters,setFilters]=useState(initial)
  const [folders,setFolders]=useState<Folder[]>([])
  const [page,setPage]=useState<Listing|null>(null)
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  useEffect(()=>{
    const c=new AbortController()
    void fetch('/api/community-brain/sources?propertyId='+propertyId,{signal:c.signal,cache:'no-store'})
      .then(async r=>{if(r.ok&&!c.signal.aborted)setFolders((await r.json()).sources||[])})
      .catch(()=>{ /* Folder filtering is optional when the provider is unavailable. */ })
    return()=>c.abort()
  },[propertyId,revision])
  useEffect(()=>{
    const c=new AbortController()
    const timer=setTimeout(async()=>{
      setPage(null);setError('')
      const params=new URLSearchParams({propertyId,view:'files'})
      for(const [key,value] of Object.entries(filters))if(value)params.set(key,String(value))
      try{
        const r=await fetch('/api/community-brain/review?'+params,{signal:c.signal,cache:'no-store'})
        const value=await r.json()
        if(!r.ok)throw new Error(value.error)
        if(!c.signal.aborted)setPage(value)
      }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Files unavailable.')}
    },filters.q?220:0)
    return()=>{clearTimeout(timer);c.abort()}
  },[filters,propertyId,revision,retry])
  const patch=(key:keyof typeof initial,value:string)=>setFilters(old=>({...old,[key]:value,offset:0}))
  return <section className="space-y-3" aria-label="File review queue">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-xl font-semibold">Original files</h3>
      <button className="console-action" disabled={busy} onClick={()=>setRetry(n=>n+1)}>Refresh files</button></div>
    <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
      <label className="sm:col-span-2">Search all files<input type="search" maxLength={140} value={filters.q} onChange={e=>patch('q',e.target.value)} className={control} placeholder="Title or file name"/></label>
      <label>Type<select className={control} value={filters.kind} onChange={e=>patch('kind',e.target.value)}>
        <option value="">All types</option>{['image','document','spreadsheet','video','font'].map(k=><option key={k} value={k}>{humanize(k)}</option>)}
      </select></label>
      <label>Review status<select className={control} value={filters.status} onChange={e=>patch('status',e.target.value)}>
        <option value="">Any status</option><option value="unreviewed">Needs review</option><option value="accepted">Reviewed text</option><option value="asset">Approved asset</option>
      </select></label>
      <label>Folder<select className={control} value={filters.folder} onChange={e=>patch('folder',e.target.value)}>
        <option value="">All folders and uploads</option>{folders.map(folder=><option key={folder.id} value={folder.id}>{folder.external_folder_name||humanize(folder.provider)}</option>)}
      </select></label>
      <label>Added since<input className={control} type="date" value={filters.since} onChange={e=>patch('since',e.target.value)}/></label>
    </div>
    <button className="text-sm underline" onClick={()=>setFilters(initial)}>Clear filters</button>
    {error?<p role="alert">{error} <button className="underline" onClick={()=>setRetry(n=>n+1)}>Try again</button></p>
      :!page?<p role="status">Finding files…</p>:<>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <p role="status">{page.files.length?`Showing ${page.offset+1}–${page.offset+page.files.length} of ${page.total} files`:page.total?'No more files on this page.':'No matching files.'}</p>
          {page.offset>0&&<button className="console-action" disabled={busy} onClick={()=>setFilters({...filters,offset:Math.max(0,page.offset-page.limit)})}>Previous</button>}
          {page.offset+page.limit<page.total&&<button className="console-action" disabled={busy} onClick={()=>setFilters({...filters,offset:page.offset+page.limit})}>Next {Math.min(page.limit,page.total-page.offset-page.limit)}</button>}
        </div>
        <ul className="divide-y rounded-xl border">{page.files.map(file=><li className="flex flex-wrap items-center justify-between gap-3 p-3" key={file.id}>
          <div className="min-w-0 flex-1 break-words"><p className="font-medium">{file.input.title||file.input.fileName}</p>
            <p className="text-sm text-muted-foreground">{file.input.title!==file.input.fileName&&file.input.fileName+' · '}{typeof file.input.size==='number'&&fileSize(file.input.size)+' · '}{formatWhen(file.created_at)} · {file.assets.length?'Approved asset':file.accepted_version_id?'Text reviewed':humanize(file.state)}</p></div>
          <button className="console-action" disabled={busy} onClick={()=>onOpen(file.id)}>Review file</button>
        </li>)}</ul>
      </>}
  </section>
}
